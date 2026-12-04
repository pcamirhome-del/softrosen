import {
    onValue,
    onChildAdded,
    onChildChanged,
    onChildRemoved,
    query,
    limitToLast,
    set,
    ref,
    goOnline,
    DatabaseReference,
    DataSnapshot
} from "firebase/database";
import { db } from "./firebase";

export const FIREBASE_DB_URL = "https://happyhome-bc5e7-default-rtdb.firebaseio.com";

type SubscriberCallback = (snapshot: any, isCached?: boolean) => void;

const memoryCache = new Map<string, any>();
const memorySignatures = new Map<string, string>();
const pendingStorageTimers = new Map<string, ReturnType<typeof setTimeout>>();
const activeSubscribers = new Map<string, Set<SubscriberCallback>>();
const activeFirebaseListeners = new Map<string, () => void>();
const activeRefs = new Map<string, DatabaseReference>();

// Cross-tab & PWA window instant broadcast channel
const syncChannel: BroadcastChannel | null =
    typeof window !== "undefined" && "BroadcastChannel" in window
        ? new BroadcastChannel("soft_rose_realtime_sync")
        : null;

const IDB_NAME = "SoftRoseLocalCacheDB";
const IDB_VERSION = 1;
const IDB_STORE = "firebase_cache";
const MAX_LOCALSTORAGE_CHARS = 200_000;

let idbPromise: Promise<IDBDatabase | null> | null = null;
let hydrationPromise: Promise<void> | null = null;
let lastProcessedPulseTime = 0;
let pulseListenerInitialized = false;

const getLocalStorage = () => {
    try {
        return window.localStorage;
    } catch (e) {
        return null;
    }
};

// Request persistent storage on phone/browser so OS never evicts local database
const requestPersistentStorage = () => {
    try {
        if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(() => {});
        }
    } catch (e) {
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
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch (e) {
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
        } catch (e) {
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
        } catch (e) {
            resolve();
        }
    });
};

const computeQuickSignature = (data: any): string => {
    if (data === null || data === undefined) return "null";
    if (typeof data !== "object") return `${typeof data}:${String(data)}`;
    try {
        const keys = Object.keys(data);
        const len = keys.length;
        if (len === 0) return "obj:0";
        const firstKey = keys[0];
        const lastKey = keys[len - 1];
        const firstSample = JSON.stringify(data[firstKey])?.slice(0, 120) || "";
        const lastSample = JSON.stringify(data[lastKey])?.slice(0, 120) || "";
        return `obj:${len}:${firstKey}:${lastKey}:${firstSample}:${lastSample}`;
    } catch (e) {
        return String(Date.now());
    }
};

// Pre-hydrate all cached collections from IndexedDB into memory immediately on startup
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
            } catch (e) {
                resolve();
            }
        });
    })();
    return hydrationPromise;
};

hydrateMemoryFromIDB();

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
                if (cacheKey === "sales") {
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
        } catch (e) {
            /* ignore localStorage quota errors since IndexedDB stores the full data */
        }
    }, 60);

    pendingStorageTimers.set(cacheKey, timer);
};

const getEffectiveCacheKey = (refObj: DatabaseReference, fallbackKey: string): string => {
    try {
        const urlStr = refObj.toString();
        const pathPart = urlStr.replace(/^https?:\/\/[^/]+\/?/, "").replace(/[/.#$[\]]/g, "_");
        if (pathPart) return pathPart;
    } catch (e) {
        /* ignore */
    }
    return fallbackKey;
};

const getRawPathFromRef = (refObj: DatabaseReference, fallbackKey: string): string => {
    try {
        const urlStr = refObj.toString();
        const pathPart = urlStr.replace(/^https?:\/\/[^/]+\/?/, "");
        if (pathPart) return pathPart;
    } catch (e) {
        /* ignore */
    }
    return fallbackKey;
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

// تحديث فوري (0ms) لعنصر فرعي داخل الكاش (مثل إضافة أو تعديل بيعة في sales) وإرساله لكل المشتركين لحظياً
export const upsertCachedChild = (cacheKey: string, childKey: string, childValue: any) => {
    if (!cacheKey || !childKey) return;
    const current = memoryCache.get(cacheKey);
    const baseObj = current && typeof current === "object" ? { ...current } : {};
    baseObj[childKey] = childValue;

    memoryCache.set(cacheKey, baseObj);
    memorySignatures.set(cacheKey, computeQuickSignature(baseObj));
    scheduleDevicePersistence(cacheKey, baseObj);

    if (syncChannel) {
        try {
            syncChannel.postMessage({ key: cacheKey, data: baseObj, refKey: cacheKey });
        } catch (e) {
            /* ignore */
        }
    }

    emitToSubscribers(cacheKey, createFakeSnapshot(baseObj, cacheKey), false);
};

// حذف فوري (0ms) لعنصر فرعي داخل الكاش (مثل حذف بيعة من sales) وإرساله لكل المشتركين لحظياً
export const removeCachedChild = (cacheKey: string, childKey: string) => {
    if (!cacheKey || !childKey) return;
    const current = memoryCache.get(cacheKey);
    if (!current || typeof current !== "object" || !(childKey in current)) return;
    const baseObj = { ...current };
    delete baseObj[childKey];

    memoryCache.set(cacheKey, baseObj);
    memorySignatures.set(cacheKey, computeQuickSignature(baseObj));
    scheduleDevicePersistence(cacheKey, baseObj);

    if (syncChannel) {
        try {
            syncChannel.postMessage({ key: cacheKey, data: baseObj, refKey: cacheKey });
        } catch (e) {
            /* ignore */
        }
    }

    emitToSubscribers(cacheKey, createFakeSnapshot(baseObj, cacheKey), false);
};

// دمج تحديث جزئي فوري (0ms) لعنصر فرعي داخل الكاش وإبلاغ جميع المشتركين لحظياً قبل رد السيرفر (Optimistic UI)
export const optimisticMergeChild = (cacheKey: string, childKey: string, partialValue: Record<string, any>) => {
    if (!cacheKey || !childKey) return;
    const current = memoryCache.get(cacheKey);
    const baseObj = current && typeof current === "object" ? { ...current } : {};
    const existingChild = baseObj[childKey] && typeof baseObj[childKey] === "object" ? baseObj[childKey] : {};
    baseObj[childKey] = { ...existingChild, ...partialValue };

    memoryCache.set(cacheKey, baseObj);
    memorySignatures.set(cacheKey, computeQuickSignature(baseObj));
    scheduleDevicePersistence(cacheKey, baseObj);

    if (syncChannel) {
        try {
            syncChannel.postMessage({ key: cacheKey, data: baseObj, refKey: cacheKey });
        } catch (e) {
            /* ignore */
        }
    }

    emitToSubscribers(cacheKey, createFakeSnapshot(baseObj, cacheKey), false);
};

export const optimisticUpsertChild = upsertCachedChild;
export const optimisticRemoveChild = removeCachedChild;

// إرسال نبضة تزامن فورية عبر WebSocket + HTTP REST لضمان وصول المبيعات لتطبيق الموبايل PWA في نفس اللحظة (0ms)
export const broadcastSalesSyncPulse = (payload: {
    action: "upsert" | "delete";
    saleId: string;
    sale?: any;
    timestamp?: number;
}) => {
    const pulseData = {
        action: payload.action,
        saleId: payload.saleId,
        sale: payload.sale || null,
        timestamp: payload.timestamp || Date.now()
    };

    lastProcessedPulseTime = Math.max(lastProcessedPulseTime, pulseData.timestamp);

    try {
        set(ref(db, "sales_sync_pulse"), pulseData).catch(() => {});
    } catch (e) {
        /* ignore */
    }

    if (typeof fetch !== "undefined") {
        fetch(`${FIREBASE_DB_URL}/sales_sync_pulse.json`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(pulseData),
            cache: "no-store",
            keepalive: true
        }).catch(() => {});
    }
};

// معالجة نبضة المبيعات فور وصولها لدمج البيعة الجديدة أو التعديل في الكاش لحظياً دون انتظار تحميل الجدول بالكامل
const applyIncomingSalesPulse = (pulse: any) => {
    if (!pulse || typeof pulse !== "object" || !pulse.saleId) return;
    const pulseTime = Number(pulse.timestamp) || 0;
    if (pulseTime > 0 && pulseTime <= lastProcessedPulseTime) return;
    if (pulseTime > 0) {
        lastProcessedPulseTime = pulseTime;
    }

    if (pulse.action === "delete") {
        removeCachedChild("sales", String(pulse.saleId));
    } else if (pulse.action === "upsert" && pulse.sale) {
        upsertCachedChild("sales", String(pulse.saleId), pulse.sale);
    }
};

// جلب مباشر عبر HTTP REST يتجاوز أي خمول في WebSocket على تطبيقات الهاتف (PWA)
const fetchNodeViaRest = async (rawPath: string, effectiveKey: string, refKey: string | null) => {
    if (typeof fetch === "undefined" || !rawPath) return;
    try {
        const res = await fetch(`${FIREBASE_DB_URL}/${rawPath}.json?t=${Date.now()}`, {
            method: "GET",
            cache: "no-store",
            headers: {
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache"
            }
        });
        if (!res.ok) return;
        const data = await res.json();
        const newSig = computeQuickSignature(data);
        const oldSig = memorySignatures.get(effectiveKey);
        memoryCache.set(effectiveKey, data);
        memorySignatures.set(effectiveKey, newSig);
        scheduleDevicePersistence(effectiveKey, data);
        if (newSig !== oldSig) {
            emitToSubscribers(effectiveKey, createFakeSnapshot(data, refKey), false);
        }
    } catch (e) {
        /* ignore network errors */
    }
};

const checkPulseViaRest = async () => {
    if (typeof fetch === "undefined") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
        const res = await fetch(`${FIREBASE_DB_URL}/sales_sync_pulse.json?t=${Date.now()}`, {
            method: "GET",
            cache: "no-store",
            headers: {
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache"
            }
        });
        if (!res.ok) return;
        const pulse = await res.json();
        if (pulse && pulse.saleId && Number(pulse.timestamp) > lastProcessedPulseTime) {
            applyIncomingSalesPulse(pulse);
            fetchNodeViaRest("sales", "sales", "sales");
            fetchNodeViaRest("targets", "targets", "targets");
        }
    } catch (e) {
        /* ignore */
    }
};

const initRealtimeSalesPulseMonitor = () => {
    if (pulseListenerInitialized || typeof window === "undefined") return;
    pulseListenerInitialized = true;

    try {
        const pulseRef = ref(db, "sales_sync_pulse");
        onValue(pulseRef, (snap) => {
            if (snap.exists()) {
                applyIncomingSalesPulse(snap.val());
            }
        });
    } catch (e) {
        /* ignore */
    }

    // فحص فائق السرعة وخفيف جداً (أقل من 300 بايت) كل 1.2 ثانية لضمان وصول المبيعات لتطبيق الموبايل PWA في نفس اللحظة
    setInterval(() => {
        checkPulseViaRest();
    }, 1200);

    // تنشيط اتصال WebSocket باستمرار في وضع تطبيق الهاتف PWA لمنع خمول الاتصال
    setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "visible") {
            try {
                goOnline(db);
            } catch (e) {
                /* ignore */
            }
        }
    }, 10000);
};

if (syncChannel) {
    syncChannel.onmessage = (event) => {
        const { key, data, refKey } = event.data || {};
        if (!key) return;
        memoryCache.set(key, data);
        memorySignatures.set(key, computeQuickSignature(data));
        emitToSubscribers(key, createFakeSnapshot(data, refKey || null), false);
    };
}

let lastWakeRefresh = 0;
export const refreshAllActiveListeners = () => {
    const now = Date.now();
    if (now - lastWakeRefresh < 300) return;
    lastWakeRefresh = now;

    try {
        goOnline(db);
    } catch (e) {
        /* ignore */
    }

    checkPulseViaRest();

    activeRefs.forEach((refObj, effectiveKey) => {
        const currentSubs = activeSubscribers.get(effectiveKey);
        if (!currentSubs || currentSubs.size === 0) return;

        const rawPath = getRawPathFromRef(refObj, effectiveKey);
        fetchNodeViaRest(rawPath, effectiveKey, refObj.key);
    });
};

if (typeof window !== "undefined") {
    initRealtimeSalesPulseMonitor();
    window.addEventListener("online", refreshAllActiveListeners);
    window.addEventListener("focus", refreshAllActiveListeners);
    window.addEventListener("pageshow", refreshAllActiveListeners);
    window.addEventListener("touchstart", () => {
        checkPulseViaRest();
    }, { passive: true });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            refreshAllActiveListeners();
        }
    });
}

export const onCachedValue = (
    refObj: DatabaseReference,
    cacheKey: string,
    callback: SubscriberCallback
) => {
    initRealtimeSalesPulseMonitor();
    const effectiveKey = getEffectiveCacheKey(refObj, cacheKey);
    let emittedFromCache = false;
    let isUnsubscribed = false;

    activeRefs.set(effectiveKey, refObj);

    // Register subscriber in shared pool so switching tabs never tears down & re-downloads Firebase data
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
        callback(createFakeSnapshot(memData, refObj.key), true);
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
                    callback(createFakeSnapshot(parsed, refObj.key), true);
                } catch (e) {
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
                    callback(createFakeSnapshot(memoryCache.get(effectiveKey), refObj.key), true);
                }
            });
        }
    }

    // 4. Attach a single shared Firebase listener per path for the whole app session
    if (!activeFirebaseListeners.has(effectiveKey)) {
        const unsubFirebase = onValue(refObj, (snapshot: DataSnapshot) => {
            emittedFromCache = true;
            const data = snapshot.val();
            const newSig = computeQuickSignature(data);

            memoryCache.set(effectiveKey, data);
            memorySignatures.set(effectiveKey, newSig);
            scheduleDevicePersistence(effectiveKey, data);

            if (syncChannel) {
                try {
                    syncChannel.postMessage({ key: effectiveKey, data, refKey: refObj.key });
                } catch (e) {
                    /* ignore */
                }
            }

            emitToSubscribers(effectiveKey, snapshot, false);
        });

        // لعقدة المبيعات (sales): إضافة مستمعات فرعية فورية (Incremental Child Listeners) لضمان استلام أي بيعة جديدة أو تعديل أو حذف في 0ms
        let unsubChildAdded: (() => void) | null = null;
        let unsubChildChanged: (() => void) | null = null;
        let unsubChildRemoved: (() => void) | null = null;

        if (effectiveKey === "sales") {
            const recentSalesQuery = query(refObj, limitToLast(25));
            unsubChildAdded = onChildAdded(recentSalesQuery, (childSnap) => {
                if (!childSnap.key) return;
                const val = childSnap.val();
                const currentSales = memoryCache.get("sales");
                if (currentSales && typeof currentSales === "object") {
                    const existing = currentSales[childSnap.key];
                    if (!existing || JSON.stringify(existing) !== JSON.stringify(val)) {
                        upsertCachedChild("sales", childSnap.key, val);
                    }
                }
            });

            unsubChildChanged = onChildChanged(refObj, (childSnap) => {
                if (!childSnap.key) return;
                upsertCachedChild("sales", childSnap.key, childSnap.val());
            });

            unsubChildRemoved = onChildRemoved(refObj, (childSnap) => {
                if (!childSnap.key) return;
                removeCachedChild("sales", childSnap.key);
            });

            // جلب فوري مباشر عبر REST عند بدء الاشتراك لضمان أحدث البيانات على تطبيق الهاتف PWA
            fetchNodeViaRest("sales", "sales", refObj.key);
        }

        activeFirebaseListeners.set(effectiveKey, () => {
            unsubFirebase();
            if (unsubChildAdded) unsubChildAdded();
            if (unsubChildChanged) unsubChildChanged();
            if (unsubChildRemoved) unsubChildRemoved();
        });
    }

    return () => {
        isUnsubscribed = true;
        const currentSubs = activeSubscribers.get(effectiveKey);
        if (currentSubs) {
            currentSubs.delete(callback);
        }
    };
};
