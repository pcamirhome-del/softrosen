import { ref, onValue } from 'firebase/database';
import { db } from '../firebase';
import { enqueueOrExecuteWrite } from '../firebaseCache';

const DEVICE_ID_LS_KEY = 'soft_rose_device_id';
const TRUSTED_ADMIN_LS_KEY = 'soft_rose_trusted_admin';
const DEVICE_IDB_NAME = 'SoftRoseDeviceIdentityDB';
const DEVICE_IDB_VERSION = 1;
const DEVICE_IDB_STORE = 'identity';
const DEVICE_IDB_RECORD_KEY = 'device_id';

// Layer 3: Cache API persistent vault
const DEVICE_CACHE_VAULT_NAME = 'soft-rose-device-vault';
const DEVICE_CACHE_VAULT_KEY = '/__soft_rose_device_vault__/device_id';

let memoryDeviceId: string | null = null;
let pendingResolution: Promise<string> | null = null;
let idbDbPromise: Promise<IDBDatabase | null> | null = null;

let memoryHardwareSignature: string | null = null;
let pendingHardwareSignature: Promise<string> | null = null;

const generateUUID = (): string => {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return `dev_${crypto.randomUUID()}`;
        }
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
            return `dev_${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        }
    } catch {
        // Fallback below
    }
    const rnd = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
    return `dev_${Date.now().toString(36)}-${rnd()}${rnd()}-${rnd()}-${rnd()}-${rnd()}${rnd()}`;
};

// ======================== Layer 1: localStorage ========================

const readLocalStorageDeviceId = (): string | null => {
    try {
        const val = window.localStorage.getItem(DEVICE_ID_LS_KEY);
        return val && val.trim().length > 6 ? val.trim() : null;
    } catch {
        return null;
    }
};

const writeLocalStorageDeviceId = (id: string) => {
    try {
        window.localStorage.setItem(DEVICE_ID_LS_KEY, id);
    } catch {
        // Ignore storage quota / private mode restriction
    }
};

// ======================== Layer 2: IndexedDB ========================

const openDeviceIdentityDB = (): Promise<IDBDatabase | null> => {
    if (idbDbPromise) return idbDbPromise;
    idbDbPromise = new Promise((resolve) => {
        try {
            if (typeof window === 'undefined' || !('indexedDB' in window)) {
                resolve(null);
                return;
            }
            const req = window.indexedDB.open(DEVICE_IDB_NAME, DEVICE_IDB_VERSION);
            req.onupgradeneeded = () => {
                const dbInstance = req.result;
                if (!dbInstance.objectStoreNames.contains(DEVICE_IDB_STORE)) {
                    dbInstance.createObjectStore(DEVICE_IDB_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return idbDbPromise;
};

const readIdbDeviceId = async (): Promise<string | null> => {
    const dbInstance = await openDeviceIdentityDB();
    if (!dbInstance) return null;
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(DEVICE_IDB_STORE, 'readonly');
            const store = tx.objectStore(DEVICE_IDB_STORE);
            const req = store.get(DEVICE_IDB_RECORD_KEY);
            req.onsuccess = () => {
                const val = req.result;
                resolve(typeof val === 'string' && val.trim().length > 6 ? val.trim() : null);
            };
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
};

const writeIdbDeviceId = async (id: string): Promise<void> => {
    const dbInstance = await openDeviceIdentityDB();
    if (!dbInstance) return;
    return new Promise((resolve) => {
        try {
            const tx = dbInstance.transaction(DEVICE_IDB_STORE, 'readwrite');
            const store = tx.objectStore(DEVICE_IDB_STORE);
            store.put(id, DEVICE_IDB_RECORD_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        } catch {
            resolve();
        }
    });
};

// ======================== Layer 3: Cache API (soft-rose-device-vault) ========================

const getVaultCacheRequest = (): Request | string => {
    try {
        if (typeof window !== 'undefined' && window.location?.origin) {
            return new Request(`${window.location.origin}${DEVICE_CACHE_VAULT_KEY}`);
        }
    } catch {
        // Fallback to string key
    }
    return DEVICE_CACHE_VAULT_KEY;
};

const readCacheVaultDeviceId = async (): Promise<string | null> => {
    try {
        if (typeof window === 'undefined' || !('caches' in window)) return null;
        const cache = await window.caches.open(DEVICE_CACHE_VAULT_NAME);
        const match = await cache.match(getVaultCacheRequest());
        if (!match) return null;
        const text = await match.text();
        if (!text) return null;
        try {
            const parsed = JSON.parse(text);
            const id = typeof parsed?.deviceId === 'string' ? parsed.deviceId.trim() : '';
            return id.length > 6 ? id : null;
        } catch {
            const trimmed = text.trim();
            return trimmed.length > 6 ? trimmed : null;
        }
    } catch {
        return null;
    }
};

const writeCacheVaultDeviceId = async (id: string): Promise<void> => {
    try {
        if (typeof window === 'undefined' || !('caches' in window)) return;
        const cache = await window.caches.open(DEVICE_CACHE_VAULT_NAME);
        const payload = JSON.stringify({ deviceId: id, updatedAt: Date.now() });
        const response = new Response(payload, {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store'
            }
        });
        await cache.put(getVaultCacheRequest(), response);
    } catch {
        // Ignore Cache API errors in restricted/private contexts
    }
};

const syncDeviceIdAcrossAllLayers = async (
    resolvedId: string,
    currentLsId?: string | null,
    currentIdbId?: string | null,
    currentCacheId?: string | null
): Promise<void> => {
    if (currentLsId !== resolvedId) {
        writeLocalStorageDeviceId(resolvedId);
    }
    const writes: Promise<void>[] = [];
    if (currentIdbId !== resolvedId) {
        writes.push(writeIdbDeviceId(resolvedId));
    }
    if (currentCacheId !== resolvedId) {
        writes.push(writeCacheVaultDeviceId(resolvedId));
    }
    if (writes.length > 0) {
        await Promise.allSettled(writes);
    }
};

export const getOrCreatePersistentDeviceId = async (): Promise<string> => {
    if (memoryDeviceId) {
        if (!readLocalStorageDeviceId()) {
            writeLocalStorageDeviceId(memoryDeviceId);
        }
        return memoryDeviceId;
    }
    if (pendingResolution) return pendingResolution;

    pendingResolution = (async () => {
        const lsId = readLocalStorageDeviceId();
        const [idbId, cacheId] = await Promise.all([
            readIdbDeviceId(),
            readCacheVaultDeviceId()
        ]);

        // Recover from any surviving storage layer (IndexedDB -> Cache Vault -> localStorage), or mint a fresh UUID
        let resolvedId = idbId || cacheId || lsId;
        if (!resolvedId) {
            resolvedId = generateUUID();
        }

        await syncDeviceIdAcrossAllLayers(resolvedId, lsId, idbId, cacheId);

        memoryDeviceId = resolvedId;
        return resolvedId;
    })().finally(() => {
        pendingResolution = null;
    });

    return pendingResolution;
};

export const getCachedDeviceIdSync = (): string | null => {
    if (memoryDeviceId) return memoryDeviceId;
    const lsId = readLocalStorageDeviceId();
    if (lsId) {
        memoryDeviceId = lsId;
        return lsId;
    }
    return null;
};

// ======================== Hardware Fingerprint (SHA-256) ========================

const sha256FallbackHex = (input: string): string => {
    const bytes = new TextEncoder().encode(input);
    const K = new Uint32Array([
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ]);
    const H = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);

    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const W = new Uint32Array(64);
    const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            W[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
            const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
            W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }

        let [a, b, c, d, e, f, g, h] = H;
        for (let i = 0; i < 64; i++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0;
        H[1] = (H[1] + b) >>> 0;
        H[2] = (H[2] + c) >>> 0;
        H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0;
        H[5] = (H[5] + f) >>> 0;
        H[6] = (H[6] + g) >>> 0;
        H[7] = (H[7] + h) >>> 0;
    }

    return Array.from(H, (v) => v.toString(16).padStart(8, '0')).join('');
};

const sha256Hex = async (input: string): Promise<string> => {
    try {
        if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
            const encoded = new TextEncoder().encode(input);
            const digest = await crypto.subtle.digest('SHA-256', encoded);
            const arr = Array.from(new Uint8Array(digest));
            return arr.map((b) => b.toString(16).padStart(2, '0')).join('');
        }
    } catch {
        // Fallback to pure JS SHA-256 below
    }
    return sha256FallbackHex(input);
};

const getWebGLGpuInfo = (): { vendor: string; renderer: string } => {
    if (typeof document === 'undefined') {
        return { vendor: 'ssr', renderer: 'ssr' };
    }
    try {
        const canvas = document.createElement('canvas');
        const gl = (
            canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
            canvas.getContext('experimental-webgl')
        ) as WebGLRenderingContext | null;
        if (!gl) {
            return { vendor: 'no-webgl', renderer: 'no-webgl' };
        }

        let vendor = '';
        let renderer = '';
        try {
            const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
            if (debugExt) {
                vendor = String(gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL) || '');
                renderer = String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) || '');
            }
            if (!vendor) {
                vendor = String(gl.getParameter(gl.VENDOR) || '');
            }
            if (!renderer) {
                renderer = String(gl.getParameter(gl.RENDERER) || '');
            }
        } finally {
            try {
                gl.getExtension('WEBGL_lose_context')?.loseContext();
            } catch {
                // Ignore context release error
            }
        }
        return {
            vendor: vendor.trim() || 'unknown-vendor',
            renderer: renderer.trim() || 'unknown-renderer'
        };
    } catch {
        return { vendor: 'webgl-error', renderer: 'webgl-error' };
    }
};

export const computeHardwareSignature = async (): Promise<string> => {
    if (memoryHardwareSignature) return memoryHardwareSignature;
    if (pendingHardwareSignature) return pendingHardwareSignature;

    pendingHardwareSignature = (async () => {
        const gpu = getWebGLGpuInfo();

        const rawWidth = typeof screen !== 'undefined' ? Number(screen.width || 0) : 0;
        const rawHeight = typeof screen !== 'undefined' ? Number(screen.height || 0) : 0;
        // Orientation-invariant physical screen bounds so rotating the phone keeps the signature identical
        const screenMin = Math.min(rawWidth, rawHeight);
        const screenMax = Math.max(rawWidth, rawHeight);
        const colorDepth = typeof screen !== 'undefined' ? Number(screen.colorDepth || 0) : 0;
        const devicePixelRatio = typeof window !== 'undefined' ? Number((window.devicePixelRatio || 1).toFixed(2)) : 1;

        const nav = (typeof navigator !== 'undefined' ? navigator : {}) as any;
        const hardwareConcurrency = Number(nav.hardwareConcurrency || 0);
        const deviceMemory = nav.deviceMemory !== undefined && nav.deviceMemory !== null ? String(nav.deviceMemory) : 'na';
        const maxTouchPoints = Number(nav.maxTouchPoints || 0);
        const platform = String(nav.platform || nav.userAgentData?.platform || '').trim();

        let timeZone = '';
        try {
            timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        } catch {
            timeZone = '';
        }

        const canonicalSignals = JSON.stringify({
            webglVendor: gpu.vendor,
            webglRenderer: gpu.renderer,
            screenMin,
            screenMax,
            colorDepth,
            devicePixelRatio,
            hardwareConcurrency,
            deviceMemory,
            maxTouchPoints,
            platform,
            timeZone
        });

        const hashHex = await sha256Hex(canonicalSignals);
        const signature = `hw_${hashHex}`;
        memoryHardwareSignature = signature;
        return signature;
    })().finally(() => {
        pendingHardwareSignature = null;
    });

    return pendingHardwareSignature;
};

export const getHardwareSignature = computeHardwareSignature;

// ======================== Trusted Admin Devices ========================

export const isTrustedAdminLocalSync = (): boolean => {
    try {
        return typeof window !== 'undefined' && window.localStorage.getItem(TRUSTED_ADMIN_LS_KEY) === 'true';
    } catch {
        return false;
    }
};

export const registerTrustedAdminDevice = async (): Promise<string> => {
    try {
        if (typeof window !== 'undefined') {
            window.localStorage.setItem(TRUSTED_ADMIN_LS_KEY, 'true');
        }
    } catch {
        // Ignore storage quota / private mode restriction
    }

    const deviceId = await getOrCreatePersistentDeviceId();
    const safeDeviceKey = deviceId.replace(/[.#$/[\]]/g, '_');

    try {
        await Promise.race([
            enqueueOrExecuteWrite({
                type: 'set',
                path: `trusted_admin_devices/${safeDeviceKey}`,
                payload: true,
                createdAt: Date.now()
            }),
            new Promise<void>((resolve) => setTimeout(resolve, 1500))
        ]);
    } catch {
        // Non-fatal: local flag is set and offline outbox will sync when online
    }

    return deviceId;
};

export const isCurrentDeviceTrustedAdmin = async (knownDeviceId?: string): Promise<boolean> => {
    if (isTrustedAdminLocalSync()) return true;

    const deviceId = knownDeviceId || (await getOrCreatePersistentDeviceId());
    if (!deviceId) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

    const safeDeviceKey = deviceId.replace(/[.#$/[\]]/g, '_');
    const trustedRef = ref(db, `trusted_admin_devices/${safeDeviceKey}`);

    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (trusted: boolean) => {
            if (settled) return;
            settled = true;
            if (trusted) {
                try {
                    window.localStorage.setItem(TRUSTED_ADMIN_LS_KEY, 'true');
                } catch {
                    // Ignore
                }
            }
            resolve(trusted);
        };

        const timer = setTimeout(() => finish(false), 2500);
        try {
            onValue(
                trustedRef,
                (snap) => {
                    clearTimeout(timer);
                    finish(snap.exists() && snap.val() === true);
                },
                () => {
                    clearTimeout(timer);
                    finish(false);
                },
                { onlyOnce: true }
            );
        } catch {
            clearTimeout(timer);
            finish(false);
        }
    });
};

export const getDeviceReadableInfo = (): string => {
    if (typeof navigator === 'undefined') return 'Unknown Device';

    const ua = navigator.userAgent || '';
    const maxTouchPoints = (navigator as any).maxTouchPoints || 0;

    let osLabel = 'Unknown OS';
    if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) {
        osLabel = 'iPad (iPadOS)';
    } else if (/iPhone|iPod/i.test(ua)) {
        const match = ua.match(/OS (\d+)[_.](\d+)/i);
        osLabel = match ? `iPhone (iOS ${match[1]})` : 'iPhone (iOS)';
    } else if (/Android/i.test(ua)) {
        const match = ua.match(/Android\s+([\d.]+)/i);
        osLabel = match ? `Android ${match[1].split('.')[0]}` : 'Android';
    } else if (/Windows NT/i.test(ua)) {
        osLabel = 'Windows';
    } else if (/Macintosh|Mac OS X/i.test(ua)) {
        osLabel = 'macOS';
    } else if (/Linux/i.test(ua)) {
        osLabel = 'Linux';
    }

    let browserLabel = 'Browser';
    if (/SamsungBrowser/i.test(ua)) {
        browserLabel = 'Samsung Internet';
    } else if (/EdgA|EdgiOS|Edg\//i.test(ua)) {
        browserLabel = 'Edge';
    } else if (/OPR\/|Opera/i.test(ua)) {
        browserLabel = 'Opera';
    } else if (/FxiOS|Firefox/i.test(ua)) {
        browserLabel = 'Firefox';
    } else if (/CriOS|Chrome/i.test(ua)) {
        browserLabel = 'Chrome';
    } else if (/Safari/i.test(ua)) {
        browserLabel = 'Safari';
    }

    const isStandalone =
        typeof window !== 'undefined' &&
        (window.matchMedia?.('(display-mode: standalone)')?.matches ||
            (window.navigator as any)?.standalone === true);

    return `${osLabel} • ${browserLabel}${isStandalone ? ' (PWA)' : ''}`;
};

// Warm device ID (3-layer sync) and hardware signature on startup
if (typeof window !== 'undefined') {
    getOrCreatePersistentDeviceId().catch(() => {});
    computeHardwareSignature().catch(() => {});
}
