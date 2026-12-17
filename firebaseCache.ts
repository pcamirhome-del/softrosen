import {
    onValue,
    query,
    set,
    update,
    remove,
    ref,
    runTransaction,
    goOnline,
    goOffline,
    DatabaseReference,
    DataSnapshot,
    Query
} from "firebase/database";
import { db } from "./firebase";
import { mapFirebaseWriteToActivityLabel, recordActivityAction } from "./utils/activityLogger";

export const FIREBASE_DB_URL = "https://happyhome-bc5e7-default-rtdb.firebaseio.com";

type SubscriberCallback = (snapshot: any, isCached?: boolean) => void;

export type OutboxOp =
    | { id?: number; type: "set"; path: string; payload: any; createdAt: number }
    | { id?: number; type: "update"; path: string; payload: Record<string, any>; createdAt: number }
    | { id?: number; type: "remove"; path: string; createdAt: number }
    | { id?: number; type: "transaction_inc"; path: string; delta: number; fallbackBase?: number; createdAt: number }
    | { id?: number; type: "transaction_sale_reaction"; path: string; userKey: string; reaction: "like" | "dislike"; createdAt: number }
    | { id?: number; type: "transaction_sale_comment_add"; path: string; comment: any; createdAt: number }
    | { id?: number; type: "transaction_sale_comment_delete"; path: string; commentId: string; commentIdxKey?: string; createdAt: number }
    | { id?: number; type: "transaction_sale_comment_edit"; path: string; commentId: string; text: string; editedAt: number; createdAt: number }
    | { id?: number; type: "transaction_sale_comment_like"; path: string; commentId: string; createdAt: number }
    | { id?: number; type: "transaction_leave_balance_delta"; path: string; deltas: Record<string, number>; fallbackBase: any; createdAt: number }
    | { id?: number; type: "transaction_attendance_break"; path: string; breakMode: "out" | "return"; timeStr: string; ts: number; baseRecord: any; createdAt: number }
    | { id?: number; type: "transaction_attendance_visit"; path: string; visit: any; patch: Record<string, any>; noteAddition?: string; baseRecord: any; isCheckOut?: boolean; createdAt: number };

const memoryCache = new Map<string, any>();
const memorySignatures = new Map<string, string>();
const pendingStorageTimers = new Map<string, ReturnType<typeof setTimeout>>();
const activeSubscribers = new Map<string, Set<SubscriberCallback>>();
const activeFirebaseListeners = new Map<string, () => void>();
const activeQueries = new Map<string, DatabaseReference | Query>();
const pendingListenerCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
const LISTENER_GRACE_PERIOD_MS = 60_000;

// Cross-tab & PWA window instant broadcast channel (zero Firebase DB polling)
const syncChannel: BroadcastChannel | null =
    typeof window !== "undefined" && "BroadcastChannel" in window
        ? new BroadcastChannel("soft_rose_realtime_sync")
        : null;

const IDB_NAME = "SoftRoseLocalCacheDB";
const IDB_VERSION = 2;
const IDB_STORE = "firebase_cache";
const IDB_OUTBOX_STORE = "outbox";
const MAX_LOCALSTORAGE_CHARS = 200_000;

let idbPromise: Promise<IDBDatabase | null> | null = null;
let hydrationPromise: Promise<void> | null = null;
let isFlushingOutbox = false;

export const getAttendanceBusinessDateStr = (dateObj: Date = new Date()): string => {
    const shifted = new Date(dateObj.getTime() - 60 * 60 * 1000);
    const year = shifted.getFullYear();
    const month = String(shifted.getMonth() + 1).padStart(2, "0");
    const day = String(shifted.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
};

export const getSalesRecentCutoffMs = (): number => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() - 2, 1, 0, 0, 0, 0).getTime();
};

export const getCompetitorRecentCutoffMs = (): number => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() - 3, Math.max(1, now.getDate() - 3), 0, 0, 0, 0).getTime();
};

export const getLeaveYearStartMs = (): number => {
    const now = new Date();
    return new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0).getTime();
};

const getLocalStorage = () => {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
};

const requestPersistentStorage = () => {
    try {
        if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(() => {});
        }
    } catch {
        /* ignore */
    }
};

const openCacheDB = (): Promise<IDBDatabase | null> => {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve) => {
        try {
            if (typeof window === "undefined" || !("indexedDB" in window)) {
                resolve(null);
                return;
            }
            const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
            req.onupgradeneeded = () => {
                const dbInstance = req.result;
                if (!dbInstance.objectStoreNames.contains(IDB_STORE)) {
                    dbInstance.createObjectStore(IDB_STORE);
                }
                if (!dbInstance.objectStoreNames.contains(IDB_OUTBOX_STORE)) {
                    dbInstance.createObjectStore(IDB_OUTBOX_STORE, { keyPath: "id", autoIncrement: true });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return idbPromise;
};

const readFromIDB = async (key: string): Promise<any> => {
    const dbInstance = await openCacheDB();
    if (!dbInstance) return undefined;
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(IDB_STORE, "readonly");
            const store = tx.objectStore(IDB_STORE);
            const req = store.get(key);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(undefined);
        } catch {
            resolve(undefined);
        }
    });
};

const writeToIDB = async (key: string, value: any): Promise<void> => {
    const dbInstance = await openCacheDB();
    if (!dbInstance) return;
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(IDB_STORE, "readwrite");
            const store = tx.objectStore(IDB_STORE);
            if (value !== null && value !== undefined) {
                store.put(value, key);
            } else {
                store.delete(key);
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        } catch {
            resolve();
        }
    });
};

/**
 * Lightweight order-independent O(N) fingerprint using key counts and record timestamps/summaries.
 * Avoids deep recursive traversal and Object.keys().sort() on every real-time pulse.
 */
export const computeQuickSignature = (data: any): string => {
    if (data === null || data === undefined) return "empty";
    const t = typeof data;
    if (t === "string") return `s:${data.length}:${data.slice(0, 24)}:${data.slice(-16)}`;
    if (t === "number" || t === "boolean") return `${t[0]}:${String(data)}`;

    const hashString = (str: string): number => {
        let h = 0x811c9dc5;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h;
    };

    const summarizeItem = (val: any): number => {
        if (val === null || val === undefined) return 0;
        if (typeof val !== "object") return hashString(String(val));
        if (Array.isArray(val)) return (val.length * 2654435761) >>> 0;
        const ts =
            Number(val.updatedAt) ||
            Number(val.editedAt) ||
            Number(val.timestamp) ||
            Number(val.boundDeviceAt) ||
            Number(val.createdAt) ||
            0;
        if (ts > 0) {
            const itemsDigest = Array.isArray(val.items)
                ? val.items.reduce((acc: number, it: any, idx: number) => (acc + ((idx + 1) * ((Number(it?.qty) || 0) * 7 + (Number(it?.price) || 0) * 11))) >>> 0, 0)
                : 0;
            const commentsDigest = Array.isArray(val.comments)
                ? val.comments.reduce((acc: number, c: any) => (acc ^ (Number(c?.editedAt || c?.timestamp) >>> 0) ^ (c?.isLiked ? 1 : 0)) >>> 0, 0)
                : 0;
            const extra =
                (Number(val.total) || 0) +
                (Number(val.achieved) || 0) +
                (Number(val.finalTarget) || 0) +
                (Number(val.targetAmount) || 0) +
                itemsDigest +
                commentsDigest +
                (Array.isArray(val.likes) ? val.likes.length * 17 : (val.likes ? Object.keys(val.likes).length * 17 : 0)) +
                (Array.isArray(val.dislikes) ? val.dislikes.length * 19 : (val.dislikes ? Object.keys(val.dislikes).length * 19 : 0)) +
                (Array.isArray(val.comments) ? val.comments.length * 23 : (val.comments ? Object.keys(val.comments).length * 23 : 0)) +
                (Array.isArray(val.breaks) ? val.breaks.length * 29 : 0) +
                (Array.isArray(val.branchVisits) ? val.branchVisits.length * 31 : 0);
            const labelHash = hashString(`${val.status || ""}|${val.name || ""}|${val.market || ""}|${val.lastResetMonth || ""}`);
            return ((ts >>> 0) ^ (Math.round(extra) >>> 0) ^ (labelHash & 0xffff)) >>> 0;
        }
        const subKeys = Object.keys(val);
        let acc = subKeys.length * 101;
        for (let i = 0; i < subKeys.length; i++) {
            const sk = subKeys[i];
            const sv = val[sk];
            const subTs = sv && typeof sv === "object"
                ? (Number(sv.updatedAt) || Number(sv.timestamp) || Number(sv.checkOutTimestamp) || Number(sv.checkInTimestamp) || 0)
                : hashString(String(sv ?? ""));
            acc = (acc ^ (hashString(sk) + (subTs >>> 0))) >>> 0;
        }
        return acc;
    };

    try {
        if (Array.isArray(data)) {
            let xorAcc = 0;
            let sumAcc = 0;
            for (let i = 0; i < data.length; i++) {
                const s = summarizeItem(data[i]);
                xorAcc = (xorAcc ^ s) >>> 0;
                sumAcc = (sumAcc + s) >>> 0;
            }
            return `a:${data.length}:${xorAcc.toString(36)}_${sumAcc.toString(36)}`;
        }

        const keys = Object.keys(data);
        let xorAcc = 0;
        let sumAcc = 0;
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const entryHash = (hashString(k) ^ summarizeItem(data[k])) >>> 0;
            xorAcc = (xorAcc ^ entryHash) >>> 0;
            sumAcc = (sumAcc + entryHash) >>> 0;
        }
        return `o:${keys.length}:${xorAcc.toString(36)}_${sumAcc.toString(36)}`;
    } catch {
        return String(Date.now());
    }
};

// Pre-hydrate cached collections from IndexedDB into memory immediately on startup
const hydrateMemoryFromIDB = (): Promise<void> => {
    if (hydrationPromise) return hydrationPromise;
    requestPersistentStorage();
    hydrationPromise = (async () => {
        const dbInstance = await openCacheDB();
        if (!dbInstance) return;
        await new Promise<void>((resolve) => {
            try {
                const tx = dbInstance.transaction(IDB_STORE, "readonly");
                const store = tx.objectStore(IDB_STORE);
                const cursorReq = store.openCursor();
                cursorReq.onsuccess = (event) => {
                    const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
                    if (cursor) {
                        const k = String(cursor.key);
                        if (!memoryCache.has(k) && cursor.value !== undefined) {
                            memoryCache.set(k, cursor.value);
                            memorySignatures.set(k, computeQuickSignature(cursor.value));
                        }
                        cursor.continue();
                    } else {
                        resolve();
                    }
                };
                cursorReq.onerror = () => resolve();
            } catch {
                resolve();
            }
        });
    })();
    return hydrationPromise;
};

// ======================== Offline Outbox (IndexedDB) ========================

const addOutboxOpToIDB = async (op: OutboxOp): Promise<number | null> => {
    const dbInstance = await openCacheDB();
    if (!dbInstance) return null;
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(IDB_OUTBOX_STORE, "readwrite");
            const store = tx.objectStore(IDB_OUTBOX_STORE);
            const cleanOp = { ...op };
            delete (cleanOp as any).id;
            const req = store.add(cleanOp);
            let addedId: number | null = null;
            req.onsuccess = () => {
                addedId = typeof req.result === "number" ? req.result : null;
            };
            tx.oncomplete = () => resolve(addedId);
            tx.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
};

const getAllOutboxOpsFromIDB = async (): Promise<OutboxOp[]> => {
    const dbInstance = await openCacheDB();
    if (!dbInstance) return [];
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(IDB_OUTBOX_STORE, "readonly");
            const store = tx.objectStore(IDB_OUTBOX_STORE);
            const req = store.getAll();
            req.onsuccess = () => {
                const items = Array.isArray(req.result) ? req.result : [];
                items.sort((a: any, b: any) => (a.id || 0) - (b.id || 0));
                resolve(items);
            };
            req.onerror = () => resolve([]);
        } catch {
            resolve([]);
        }
    });
};

const removeOutboxOpFromIDB = async (id: number): Promise<void> => {
    const dbInstance = await openCacheDB();
    if (!dbInstance) return;
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(IDB_OUTBOX_STORE, "readwrite");
            const store = tx.objectStore(IDB_OUTBOX_STORE);
            store.delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        } catch {
            resolve();
        }
    });
};

const executeOutboxOpNow = async (op: OutboxOp): Promise<void> => {
    const targetRef = ref(db, op.path);

    switch (op.type) {
        case "set":
            await set(targetRef, op.payload);
            return;

        case "update":
            await update(targetRef, op.payload);
            return;

        case "remove":
            await remove(targetRef);
            return;

        case "transaction_inc": {
            await runTransaction(targetRef, (current) => {
                const base = typeof current === "number" ? current : (Number(current) || Number(op.fallbackBase) || 0);
                return base + (Number(op.delta) || 0);
            });
            return;
        }

        case "transaction_sale_reaction": {
            await runTransaction(targetRef, (current) => {
                if (!current) return current;
                let likes: string[] = Array.isArray(current.likes)
                    ? [...current.likes]
                    : (current.likes ? Object.values(current.likes) : []);
                let dislikes: string[] = Array.isArray(current.dislikes)
                    ? [...current.dislikes]
                    : (current.dislikes ? Object.values(current.dislikes) : []);

                if (op.reaction === "like") {
                    if (likes.includes(op.userKey)) {
                        likes = likes.filter((u) => u !== op.userKey);
                    } else {
                        likes.push(op.userKey);
                        dislikes = dislikes.filter((u) => u !== op.userKey);
                    }
                } else {
                    if (dislikes.includes(op.userKey)) {
                        dislikes = dislikes.filter((u) => u !== op.userKey);
                    } else {
                        dislikes.push(op.userKey);
                        likes = likes.filter((u) => u !== op.userKey);
                    }
                }
                return { ...current, likes, dislikes };
            });
            return;
        }

        case "transaction_sale_comment_add": {
            await runTransaction(targetRef, (current) => {
                if (!current) return current;
                const prevComments = Array.isArray(current.comments)
                    ? [...current.comments]
                    : (current.comments ? Object.values(current.comments) : []);
                if (op.comment?.id && prevComments.some((c: any) => c?.id === op.comment.id)) {
                    return current;
                }
                return { ...current, comments: [...prevComments, op.comment] };
            });
            return;
        }

        case "transaction_sale_comment_delete": {
            await runTransaction(targetRef, (current) => {
                if (!current) return current;
                const prevComments = Array.isArray(current.comments)
                    ? [...current.comments]
                    : (current.comments ? Object.values(current.comments) : []);
                const next = prevComments.filter((c: any, idx: number) =>
                    c?.id ? c.id !== op.commentId : `${idx}` !== (op.commentIdxKey ?? op.commentId)
                );
                return { ...current, comments: next };
            });
            return;
        }

        case "transaction_sale_comment_edit": {
            await runTransaction(targetRef, (current) => {
                if (!current) return current;
                const prevComments = Array.isArray(current.comments)
                    ? [...current.comments]
                    : (current.comments ? Object.values(current.comments) : []);
                const next = prevComments.map((c: any, idx: number) => {
                    const key = c?.id || `${idx}`;
                    if (key === op.commentId) {
                        return { ...c, text: op.text, editedAt: op.editedAt };
                    }
                    return c;
                });
                return { ...current, comments: next };
            });
            return;
        }

        case "transaction_sale_comment_like": {
            await runTransaction(targetRef, (current) => {
                if (!current) return current;
                const prevComments = Array.isArray(current.comments)
                    ? [...current.comments]
                    : (current.comments ? Object.values(current.comments) : []);
                const next = prevComments.map((c: any) =>
                    c?.id === op.commentId ? { ...c, isLiked: !c.isLiked } : c
                );
                return { ...current, comments: next };
            });
            return;
        }

        case "transaction_leave_balance_delta": {
            await runTransaction(targetRef, (current) => {
                const base = current && typeof current === "object"
                    ? { ...current }
                    : { ...(op.fallbackBase || { annual: 21, casual: 7, sick: 0, exams: 0, unpaid: 0 }) };
                Object.entries(op.deltas || {}).forEach(([field, delta]) => {
                    const nextVal = (Number(base[field]) || 0) + Number(delta || 0);
                    base[field] = Math.max(0, Math.round(nextVal * 100) / 100);
                });
                return base;
            });
            return;
        }

        case "transaction_attendance_break": {
            await runTransaction(targetRef, (current) => {
                const base = current && typeof current === "object"
                    ? { ...current }
                    : { ...(op.baseRecord || {}) };
                const existingBreaks = Array.isArray(base.breaks)
                    ? base.breaks.map((b: any) => ({ ...b }))
                    : [];

                if (op.breakMode === "out") {
                    const alreadyHasTs = existingBreaks.some((b: any) => b.outTimestamp === op.ts);
                    if (!alreadyHasTs) {
                        existingBreaks.push({ outTime: op.timeStr, outTimestamp: op.ts });
                    }
                    const notePiece = `خروج بريك (${op.timeStr})`;
                    const nextNote = base.note
                        ? (String(base.note).includes(notePiece) ? base.note : `${base.note} | ${notePiece}`)
                        : notePiece;
                    return {
                        ...base,
                        breakOutTime: op.timeStr,
                        breakOutTimestamp: op.ts,
                        breaks: existingBreaks,
                        status: base.status || "present",
                        note: nextNote
                    };
                } else {
                    const alreadyHasReturnTs = existingBreaks.some((b: any) => b.returnTimestamp === op.ts);
                    if (!alreadyHasReturnTs) {
                        const lastOpenIdx = existingBreaks.map((b: any) => !!b.outTime && !b.returnTime).lastIndexOf(true);
                        if (lastOpenIdx >= 0) {
                            existingBreaks[lastOpenIdx] = {
                                ...existingBreaks[lastOpenIdx],
                                returnTime: op.timeStr,
                                returnTimestamp: op.ts
                            };
                        } else {
                            existingBreaks.push({ returnTime: op.timeStr, returnTimestamp: op.ts });
                        }
                    }
                    const notePiece = `رجوع بريك (${op.timeStr})`;
                    const nextNote = base.note
                        ? (String(base.note).includes(notePiece) ? base.note : `${base.note} | ${notePiece}`)
                        : notePiece;
                    return {
                        ...base,
                        breakReturnTime: op.timeStr,
                        breakReturnTimestamp: op.ts,
                        breaks: existingBreaks,
                        status: base.status || "present",
                        note: nextNote
                    };
                }
            });
            return;
        }

        case "transaction_attendance_visit": {
            await runTransaction(targetRef, (current) => {
                const base = current && typeof current === "object"
                    ? { ...current }
                    : { ...(op.baseRecord || {}) };
                const existingVisits = Array.isArray(base.branchVisits)
                    ? base.branchVisits.map((v: any) => ({ ...v }))
                    : [];
                if (existingVisits.length === 0 && base.checkInTime && base.branchName && op.visit?.type !== "check_in") {
                    existingVisits.push({
                        branchName: base.branchName,
                        time: base.checkInTime,
                        timestamp: base.checkInTimestamp || op.visit?.timestamp || Date.now(),
                        type: "check_in",
                        isOutOfRange: !!base.isOutOfRange
                    });
                }
                if (op.visit && !existingVisits.some((v: any) => v.timestamp === op.visit.timestamp && v.type === op.visit.type)) {
                    existingVisits.push(op.visit);
                }

                let nextNote = base.note;
                if (op.noteAddition) {
                    nextNote = base.note
                        ? (String(base.note).includes(op.noteAddition) ? base.note : `${base.note} | ${op.noteAddition}`)
                        : op.noteAddition;
                }

                const merged: any = {
                    ...base,
                    ...op.patch,
                    branchVisits: existingVisits,
                    isOutOfRange: Boolean(op.patch?.isOutOfRange || base.isOutOfRange),
                    status: op.isCheckOut ? "departed" : (base.checkOutTime ? "departed" : "present")
                };
                if (nextNote !== undefined) {
                    merged.note = nextNote;
                }
                return merged;
            });
            return;
        }
    }
};

export const flushOfflineOutbox = async (): Promise<void> => {
    if (isFlushingOutbox) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;

    isFlushingOutbox = true;
    try {
        try {
            goOnline(db);
        } catch {
            /* ignore */
        }

        const pendingOps = await getAllOutboxOpsFromIDB();
        for (const op of pendingOps) {
            if (typeof navigator !== "undefined" && navigator.onLine === false) {
                break;
            }
            try {
                await executeOutboxOpNow(op);
                if (typeof op.id === "number") {
                    await removeOutboxOpFromIDB(op.id);
                }
            } catch (err: any) {
                const msg = String(err?.message || err || "").toLowerCase();
                // Permanent validation/permission errors shouldn't deadlock the rest of the queue
                if (msg.includes("permission_denied") || msg.includes("invalid path")) {
                    console.error("Dropping invalid outbox operation:", op, err);
                    if (typeof op.id === "number") {
                        await removeOutboxOpFromIDB(op.id);
                    }
                    continue;
                }
                // Network / disconnected failure: stop flushing and retry once online
                break;
            }
        }
    } finally {
        isFlushingOutbox = false;
    }
};

export const enqueueOrExecuteWrite = async (op: OutboxOp): Promise<{ queued: boolean }> => {
    const activityLabel = mapFirebaseWriteToActivityLabel(op.path, op.type);
    if (activityLabel) {
        recordActivityAction(activityLabel);
    }

    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const pendingBefore = await getAllOutboxOpsFromIDB();

    // If offline or there are already queued FIFO ops ahead of this one, persist to IndexedDB outbox first
    if (isOffline || pendingBefore.length > 0) {
        await addOutboxOpToIDB(op);
        if (!isOffline) {
            flushOfflineOutbox().catch(() => {});
        }
        return { queued: true };
    }

    try {
        await executeOutboxOpNow(op);
        return { queued: false };
    } catch {
        // Network drop during write: safely persist to IndexedDB outbox for guaranteed delivery later
        await addOutboxOpToIDB(op);
        return { queued: true };
    }
};

// Startup hydration + automatic outbox flush on boot
hydrateMemoryFromIDB().then(() => {
    if (typeof window !== "undefined") {
        flushOfflineOutbox().catch(() => {});
    }
});

// ======================== Cache Helpers & Listeners ========================

const createFakeSnapshot = (parsed: any, key: string | null): any => ({
    exists: () => parsed !== null && parsed !== undefined && (typeof parsed === "object" ? Object.keys(parsed).length > 0 : true),
    val: () => parsed,
    key,
    forEach: (childAction: any) => {
        if (parsed && typeof parsed === "object") {
            Object.keys(parsed).forEach((k) => {
                childAction(createFakeSnapshot(parsed[k], k));
            });
        }
    }
});

const scheduleDevicePersistence = (cacheKey: string, data: any) => {
    const existingTimer = pendingStorageTimers.get(cacheKey);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
        pendingStorageTimers.delete(cacheKey);
        writeToIDB(cacheKey, data);

        const storage = getLocalStorage();
        if (!storage) return;
        try {
            if (data !== null && data !== undefined) {
                if (cacheKey === "sales" || cacheKey === "sales_recent") {
                    storage.removeItem(`fb_cache_${cacheKey}`);
                    return;
                }
                const serialized = JSON.stringify(data);
                if (serialized.length <= MAX_LOCALSTORAGE_CHARS) {
                    storage.setItem(`fb_cache_${cacheKey}`, serialized);
                } else {
                    storage.removeItem(`fb_cache_${cacheKey}`);
                }
            } else {
                storage.removeItem(`fb_cache_${cacheKey}`);
            }
        } catch {
            /* ignore localStorage quota errors */
        }
    }, 60);

    pendingStorageTimers.set(cacheKey, timer);
};

const getEffectiveCacheKey = (queryOrRef: DatabaseReference | Query, fallbackKey: string): string => {
    if (fallbackKey && fallbackKey.trim()) {
        return fallbackKey.trim().replace(/[/.#$[\]]/g, "_");
    }
    try {
        const urlStr = queryOrRef.toString();
        const pathPart = urlStr.replace(/^https?:\/\/[^/]+\/?/, "").replace(/[/.#$[\]]/g, "_");
        if (pathPart) return pathPart;
    } catch {
        /* ignore */
    }
    return "default_cache";
};

const getSnapshotKey = (queryOrRef: DatabaseReference | Query, fallbackKey: string): string | null => {
    const anyRef = queryOrRef as any;
    if (typeof anyRef?.key === "string") return anyRef.key;
    if (typeof anyRef?.ref?.key === "string") return anyRef.ref.key;
    return fallbackKey || null;
};

const emitToSubscribers = (effectiveKey: string, snapshot: any, isCached: boolean) => {
    const currentSubs = activeSubscribers.get(effectiveKey);
    if (currentSubs) {
        currentSubs.forEach((subCallback) => {
            try {
                subCallback(snapshot, isCached);
            } catch (e) {
                console.error("Error in cached value subscriber:", e);
            }
        });
    }
};

// Keep paired base/recent cache keys synchronized during Optimistic UI mutations
const resolveMirrorCacheKeys = (cacheKey: string): string[] => {
    const pairs: Record<string, string[]> = {
        sales: ["sales", "sales_recent"],
        sales_recent: ["sales_recent", "sales"],
        competitor_prices: ["competitor_prices", "competitor_prices_recent"],
        competitor_prices_recent: ["competitor_prices_recent", "competitor_prices"],
        leave_history: ["leave_history", "leave_history_recent"],
        leave_history_recent: ["leave_history_recent", "leave_history"]
    };
    return pairs[cacheKey] || [cacheKey];
};

// تحديث فوري (0ms) لعنصر فرعي داخل الكاش وإبلاغ جميع التبويبات المشتركة بدون أي REST أو Polling
export const upsertCachedChild = (cacheKey: string, childKey: string, childValue: any) => {
    if (!cacheKey || !childKey) return;
    const targets = resolveMirrorCacheKeys(cacheKey);
    targets.forEach((key) => {
        if (key !== cacheKey && !memoryCache.has(key) && !activeSubscribers.has(key)) return;
        const current = memoryCache.get(key);
        const baseObj = current && typeof current === "object" ? { ...current } : {};
        baseObj[childKey] = childValue;

        memoryCache.set(key, baseObj);
        memorySignatures.set(key, computeQuickSignature(baseObj));
        scheduleDevicePersistence(key, baseObj);

        if (syncChannel) {
            try {
                syncChannel.postMessage({ key, data: baseObj, refKey: key });
            } catch {
                /* ignore */
            }
        }

        emitToSubscribers(key, createFakeSnapshot(baseObj, key), false);

        if (key === "targets") {
            const perUserKey = `targets_${childKey}`;
            if (memoryCache.has(perUserKey) || activeSubscribers.has(perUserKey)) {
                memoryCache.set(perUserKey, childValue);
                memorySignatures.set(perUserKey, computeQuickSignature(childValue));
                scheduleDevicePersistence(perUserKey, childValue);
                if (syncChannel) {
                    try {
                        syncChannel.postMessage({ key: perUserKey, data: childValue, refKey: childKey });
                    } catch {
                        /* ignore */
                    }
                }
                emitToSubscribers(perUserKey, createFakeSnapshot(childValue, childKey), false);
            }
        }
    });
};

// حذف فوري (0ms) لعنصر فرعي داخل الكاش وإرساله لكل المشتركين لحظياً
export const removeCachedChild = (cacheKey: string, childKey: string) => {
    if (!cacheKey || !childKey) return;
    const targets = resolveMirrorCacheKeys(cacheKey);
    targets.forEach((key) => {
        const current = memoryCache.get(key);
        if (current && typeof current === "object" && childKey in current) {
            const baseObj = { ...current };
            delete baseObj[childKey];

            memoryCache.set(key, baseObj);
            memorySignatures.set(key, computeQuickSignature(baseObj));
            scheduleDevicePersistence(key, baseObj);

            if (syncChannel) {
                try {
                    syncChannel.postMessage({ key, data: baseObj, refKey: key });
                } catch {
                    /* ignore */
                }
            }

            emitToSubscribers(key, createFakeSnapshot(baseObj, key), false);
        }

        if (key === "targets") {
            const perUserKey = `targets_${childKey}`;
            if (memoryCache.has(perUserKey) || activeSubscribers.has(perUserKey)) {
                memoryCache.set(perUserKey, null);
                memorySignatures.set(perUserKey, "empty");
                scheduleDevicePersistence(perUserKey, null);
                if (syncChannel) {
                    try {
                        syncChannel.postMessage({ key: perUserKey, data: null, refKey: childKey });
                    } catch {
                        /* ignore */
                    }
                }
                emitToSubscribers(perUserKey, createFakeSnapshot(null, childKey), false);
            }
        }
    });
};

// دمج تحديث جزئي فوري (0ms) لعنصر فرعي داخل الكاش وإبلاغ جميع المشتركين لحظياً قبل رد السيرفر
export const optimisticMergeChild = (cacheKey: string, childKey: string, partialValue: Record<string, any>) => {
    if (!cacheKey || !childKey) return;
    const targets = resolveMirrorCacheKeys(cacheKey);
    targets.forEach((key) => {
        if (key !== cacheKey && !memoryCache.has(key) && !activeSubscribers.has(key)) return;
        const current = memoryCache.get(key);
        const baseObj = current && typeof current === "object" ? { ...current } : {};
        const existingChild = baseObj[childKey] && typeof baseObj[childKey] === "object" ? baseObj[childKey] : {};
        const mergedChild = { ...existingChild, ...partialValue };
        baseObj[childKey] = mergedChild;

        memoryCache.set(key, baseObj);
        memorySignatures.set(key, computeQuickSignature(baseObj));
        scheduleDevicePersistence(key, baseObj);

        if (syncChannel) {
            try {
                syncChannel.postMessage({ key, data: baseObj, refKey: key });
            } catch {
                /* ignore */
            }
        }

        emitToSubscribers(key, createFakeSnapshot(baseObj, key), false);

        if (key === "targets") {
            const perUserKey = `targets_${childKey}`;
            if (memoryCache.has(perUserKey) || activeSubscribers.has(perUserKey)) {
                const existingSingle = memoryCache.get(perUserKey);
                const mergedSingle = existingSingle && typeof existingSingle === "object"
                    ? { ...existingSingle, ...partialValue }
                    : mergedChild;
                memoryCache.set(perUserKey, mergedSingle);
                memorySignatures.set(perUserKey, computeQuickSignature(mergedSingle));
                scheduleDevicePersistence(perUserKey, mergedSingle);
                if (syncChannel) {
                    try {
                        syncChannel.postMessage({ key: perUserKey, data: mergedSingle, refKey: childKey });
                    } catch {
                        /* ignore */
                    }
                }
                emitToSubscribers(perUserKey, createFakeSnapshot(mergedSingle, childKey), false);
            }
        }
    });
};

export const optimisticUpsertChild = upsertCachedChild;
export const optimisticRemoveChild = removeCachedChild;

// Local BroadcastChannel-only instant tab notification (zero Firebase REST/RTDB pulse writes)
export const broadcastSalesSyncPulse = (_payload: {
    action: "upsert" | "delete";
    saleId: string;
    sale?: any;
    timestamp?: number;
}) => {
    // Handled directly via upsertCachedChild/removeCachedChild BroadcastChannel sync
};

if (syncChannel) {
    syncChannel.onmessage = (event) => {
        const { key, data, refKey } = event.data || {};
        if (!key) return;
        const newSig = computeQuickSignature(data);
        if (memorySignatures.get(key) === newSig) return;
        memoryCache.set(key, data);
        memorySignatures.set(key, newSig);
        emitToSubscribers(key, createFakeSnapshot(data, refKey || null), false);
    };
}

let lastWakeRefresh = 0;
let lastHiddenAt = 0;
let lastSocketCycleAt = 0;

export const refreshAllActiveListeners = (forceReconnect = false) => {
    const now = Date.now();
    if (!forceReconnect && now - lastWakeRefresh < 1000) return;
    lastWakeRefresh = now;

    const wasSuspended = lastHiddenAt > 0 && (now - lastHiddenAt > 20_000);
    if (wasSuspended) {
        lastHiddenAt = 0;
    }

    try {
        if ((forceReconnect || wasSuspended) && navigator.onLine && now - lastSocketCycleAt > 15_000) {
            lastSocketCycleAt = now;
            goOffline(db);
            setTimeout(() => {
                try {
                    goOnline(db);
                } catch {
                    /* ignore */
                }
            }, 60);
        } else {
            goOnline(db);
        }
    } catch {
        /* ignore */
    }

    // Only flush queued offline IndexedDB operations — do NOT re-download full Firebase nodes via REST
    flushOfflineOutbox().catch(() => {});
};

// Cleanup any stale day-specific attendance listeners after 01:00 AM business-day rollover
const cleanupStaleDateListeners = () => {
    const currentBizDate = getAttendanceBusinessDateStr(new Date());
    activeFirebaseListeners.forEach((unsub, effectiveKey) => {
        const match = effectiveKey.match(/^attendance_(\d{4}-\d{2}-\d{2})$/);
        if (match && match[1] !== currentBizDate) {
            const subs = activeSubscribers.get(effectiveKey);
            if (!subs || subs.size === 0) {
                try {
                    unsub();
                } catch {
                    /* ignore */
                }
                activeFirebaseListeners.delete(effectiveKey);
                activeQueries.delete(effectiveKey);
            }
        }
    });
};

if (typeof window !== "undefined") {
    window.addEventListener("online", () => refreshAllActiveListeners(true));
    window.addEventListener("focus", () => refreshAllActiveListeners(false));
    window.addEventListener("pageshow", (e: PageTransitionEvent) => refreshAllActiveListeners(Boolean(e?.persisted)));
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            lastHiddenAt = Date.now();
        } else if (document.visibilityState === "visible") {
            cleanupStaleDateListeners();
            refreshAllActiveListeners(false);
        }
    });
    // Check once every 5 minutes for 01:00 AM stale day listener cleanup (zero network traffic)
    setInterval(cleanupStaleDateListeners, 5 * 60 * 1000);
}

export const hasCachedDataSync = (cacheKey: string): boolean => {
    const normalized = cacheKey.trim().replace(/[/.#$[\]]/g, "_");
    if (memoryCache.has(normalized)) return true;
    const storage = getLocalStorage();
    if (storage) {
        const cached = storage.getItem(`fb_cache_${normalized}`);
        if (cached && cached !== "undefined") return true;
    }
    return false;
};

export const onCachedValue = (
    queryOrRef: DatabaseReference | Query,
    cacheKey: string,
    callback: SubscriberCallback
) => {
    const effectiveKey = getEffectiveCacheKey(queryOrRef, cacheKey);
    const snapKey = getSnapshotKey(queryOrRef, cacheKey);
    let emittedFromCache = false;
    let isUnsubscribed = false;

    const pendingCleanup = pendingListenerCleanupTimers.get(effectiveKey);
    if (pendingCleanup) {
        clearTimeout(pendingCleanup);
        pendingListenerCleanupTimers.delete(effectiveKey);
    }

    activeQueries.set(effectiveKey, queryOrRef);

    let subs = activeSubscribers.get(effectiveKey);
    if (!subs) {
        subs = new Set<SubscriberCallback>();
        activeSubscribers.set(effectiveKey, subs);
    }
    subs.add(callback);

    // 1. Synchronous check in memoryCache (0ms instant delivery)
    if (memoryCache.has(effectiveKey)) {
        const memData = memoryCache.get(effectiveKey);
        emittedFromCache = true;
        callback(createFakeSnapshot(memData, snapKey), true);
    } else {
        // 2. Synchronous check in localStorage for small keys
        const storage = getLocalStorage();
        if (storage) {
            const cached = storage.getItem(`fb_cache_${effectiveKey}`);
            if (cached && cached !== "undefined") {
                try {
                    const parsed = JSON.parse(cached);
                    memoryCache.set(effectiveKey, parsed);
                    memorySignatures.set(effectiveKey, computeQuickSignature(parsed));
                    emittedFromCache = true;
                    callback(createFakeSnapshot(parsed, snapKey), true);
                } catch {
                    /* ignore */
                }
            }
        }

        // 3. Asynchronous load from IndexedDB on the phone/browser
        if (!emittedFromCache) {
            readFromIDB(effectiveKey).then((idbData) => {
                if (isUnsubscribed || emittedFromCache) return;
                if (idbData !== undefined && idbData !== null) {
                    if (!memoryCache.has(effectiveKey)) {
                        memoryCache.set(effectiveKey, idbData);
                        memorySignatures.set(effectiveKey, computeQuickSignature(idbData));
                    }
                    emittedFromCache = true;
                    callback(createFakeSnapshot(memoryCache.get(effectiveKey), snapKey), true);
                }
            });
        }
    }

    // 4. Attach a single shared Firebase WebSocket listener per query/path
    if (!activeFirebaseListeners.has(effectiveKey)) {
        const unsubFirebase = onValue(queryOrRef, (snapshot: DataSnapshot) => {
            emittedFromCache = true;
            const data = snapshot.val();
            const newSig = computeQuickSignature(data);

            memoryCache.set(effectiveKey, data);
            memorySignatures.set(effectiveKey, newSig);
            scheduleDevicePersistence(effectiveKey, data);

            if (syncChannel) {
                try {
                    syncChannel.postMessage({ key: effectiveKey, data, refKey: snapKey });
                } catch {
                    /* ignore */
                }
            }

            emitToSubscribers(effectiveKey, snapshot, false);
        });

        activeFirebaseListeners.set(effectiveKey, unsubFirebase);
    }

    return () => {
        isUnsubscribed = true;
        const currentSubs = activeSubscribers.get(effectiveKey);
        if (currentSubs) {
            currentSubs.delete(callback);
            if (currentSubs.size === 0) {
                activeSubscribers.delete(effectiveKey);
                const existingGrace = pendingListenerCleanupTimers.get(effectiveKey);
                if (existingGrace) clearTimeout(existingGrace);
                const graceTimer = setTimeout(() => {
                    pendingListenerCleanupTimers.delete(effectiveKey);
                    const latestSubs = activeSubscribers.get(effectiveKey);
                    if (latestSubs && latestSubs.size > 0) return;
                    const unsubFb = activeFirebaseListeners.get(effectiveKey);
                    if (unsubFb) {
                        try {
                            unsubFb();
                        } catch {
                            /* ignore */
                        }
                        activeFirebaseListeners.delete(effectiveKey);
                    }
                    activeQueries.delete(effectiveKey);
                }, LISTENER_GRACE_PERIOD_MS);
                pendingListenerCleanupTimers.set(effectiveKey, graceTimer);
            }
        }
    };
};
