import React, { useState, useEffect, useRef } from 'react';
import { db } from '../firebase';
import { ref, push, set, onValue, runTransaction } from "firebase/database";
import { onCachedValue, upsertCachedChild, enqueueOrExecuteWrite } from '../firebaseCache';
import { User, DeviceRequest } from '../types';
import { Lock, User as UserIcon, Loader2, ShieldCheck, Smartphone, Send, CheckCircle2, Clock } from 'lucide-react';
import {
    getOrCreatePersistentDeviceId,
    getDeviceReadableInfo,
    registerTrustedAdminDevice,
    isCurrentDeviceTrustedAdmin,
    computeHardwareSignature
} from '../utils/deviceBinding';

interface Props {
    onLogin: (user: User) => void;
    theme: string;
}

interface BlockedBindingContext {
    userKey: string;
    username: string;
    employeeName: string;
    oldDeviceId: string;
    oldDeviceInfo: string;
    newDeviceId: string;
    newDeviceInfo: string;
    newHardwareSignature: string;
}

const Login: React.FC<Props> = ({ onLogin, theme }) => {
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [rememberMe, setRememberMe] = useState(false);
    const [usersMap, setUsersMap] = useState<Record<string, any> | null>(null);
    const usersMapRef = useRef<Record<string, any> | null>(null);
    const [usersSynced, setUsersSynced] = useState(false);
    const loginTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const [blockedDeviceCtx, setBlockedDeviceCtx] = useState<BlockedBindingContext | null>(null);
    const [sendingRequest, setSendingRequest] = useState(false);
    const [requestFeedback, setRequestFeedback] = useState<{ type: 'success' | 'pending' | 'error'; message: string } | null>(null);

    useEffect(() => {
        return () => {
            if (loginTimerRef.current) {
                clearInterval(loginTimerRef.current);
                loginTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        const savedUser = localStorage.getItem('soft_rose_user');
        if (savedUser) {
            (async () => {
                try {
                    let parsed: User = JSON.parse(savedUser);
                    if (parsed.role === 'admin') {
                        void registerTrustedAdminDevice();
                    } else {
                        const currentDeviceId = await getOrCreatePersistentDeviceId();
                        const trustedAdmin = await isCurrentDeviceTrustedAdmin(currentDeviceId);
                        if (cancelled) return;
                        if (!trustedAdmin) {
                            const currentHwSig = await computeHardwareSignature();
                            if (cancelled) return;

                            if (parsed.boundDeviceId && parsed.boundDeviceId !== currentDeviceId) {
                                // Silent Self-Healing if the hardware signature matches the bound phone
                                if (parsed.boundHardwareSignature && parsed.boundHardwareSignature === currentHwSig && parsed.key) {
                                    const healAt = Date.now();
                                    const currentInfo = getDeviceReadableInfo();
                                    const healPatch = {
                                        boundDeviceId: currentDeviceId,
                                        boundDeviceInfo: currentInfo,
                                        boundDeviceAt: healAt
                                    };
                                    parsed = { ...parsed, ...healPatch };
                                    localStorage.setItem('soft_rose_user', JSON.stringify(parsed));
                                    void enqueueOrExecuteWrite({
                                        type: 'update',
                                        path: `users/${parsed.key}`,
                                        payload: healPatch,
                                        createdAt: healAt
                                    });
                                    upsertCachedChild('users', parsed.key, parsed);
                                } else {
                                    localStorage.removeItem('soft_rose_user');
                                    setError('هذا الحساب مرتبط بهاتف آخر ولا يمكن فتحه من هذا الجهاز.');
                                    return;
                                }
                            } else if (parsed.key && parsed.boundDeviceId === currentDeviceId && !parsed.boundHardwareSignature) {
                                parsed = { ...parsed, boundHardwareSignature: currentHwSig };
                                localStorage.setItem('soft_rose_user', JSON.stringify(parsed));
                                void enqueueOrExecuteWrite({
                                    type: 'update',
                                    path: `users/${parsed.key}`,
                                    payload: { boundHardwareSignature: currentHwSig },
                                    createdAt: Date.now()
                                });
                            }
                        }
                    }
                    if (!cancelled) onLogin(parsed);
                } catch (e) {
                    localStorage.removeItem('soft_rose_user');
                }
            })();
        }
        
        const remembered = localStorage.getItem('soft_rose_remembered');
        if (remembered) {
            try {
                const parsed = JSON.parse(remembered);
                if (parsed.username && parsed.password) {
                    setUsername(parsed.username);
                    setPassword(parsed.password);
                    setRememberMe(true);
                }
            } catch (e) {
                localStorage.removeItem('soft_rose_remembered');
            }
        }
        return () => {
            cancelled = true;
        };
    }, [onLogin]);

    // Real-time + IndexedDB cached users listener (Zero get() calls, works 100% offline/online)
    useEffect(() => {
        const usersRef = ref(db, 'users');
        const unsub = onCachedValue(usersRef, 'users', (snapshot) => {
            const val = snapshot.exists() ? snapshot.val() : {};
            usersMapRef.current = val;
            setUsersMap(val);
            setUsersSynced(true);
        });
        return () => unsub();
    }, []);

    // Live check if blocked device request gets approved while user is waiting on login screen
    useEffect(() => {
        if (!blockedDeviceCtx) return;
        const reqsRef = ref(db, 'device_requests');
        const unsub = onValue(reqsRef, (snapshot) => {
            if (!snapshot.exists()) return;
            const data = snapshot.val() as Record<string, DeviceRequest>;
            const matching = Object.values(data).filter(
                (r) => r && r.userKey === blockedDeviceCtx.userKey && r.newDeviceId === blockedDeviceCtx.newDeviceId
            );
            if (matching.some((r) => r.status === 'pending')) {
                setRequestFeedback({
                    type: 'pending',
                    message: 'الطلب مرسل بالفعل لهذا الهاتف ويظل معلقاً لحين موافقة الإدارة.'
                });
            } else {
                const latest = matching.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
                if (latest?.status === 'approved') {
                    setBlockedDeviceCtx(null);
                    setError('');
                    setRequestFeedback({
                        type: 'success',
                        message: 'تمت الموافقة على إضافة هذا الهاتف! يمكنك الضغط على "تسجيل الدخول" الآن.'
                    });
                }
            }
        });
        return () => unsub();
    }, [blockedDeviceCtx]);

    const handleSendDeviceRequest = async () => {
        if (!blockedDeviceCtx || sendingRequest) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setRequestFeedback({
                type: 'error',
                message: 'يرجى الاتصال بالإنترنت لإرسال طلب إضافة الهاتف الجديد إلى الإدارة.'
            });
            return;
        }

        setSendingRequest(true);
        try {
            const reqsRef = ref(db, 'device_requests');
            const existingSnap = await new Promise<any>((resolve, reject) => {
                onValue(reqsRef, (snap) => resolve(snap), (err) => reject(err), { onlyOnce: true });
            });

            if (existingSnap && existingSnap.exists()) {
                const existingData = existingSnap.val() as Record<string, DeviceRequest>;
                const duplicatePending = Object.values(existingData).find(
                    (r) =>
                        r &&
                        r.userKey === blockedDeviceCtx.userKey &&
                        r.status === 'pending' &&
                        (
                            r.newDeviceId === blockedDeviceCtx.newDeviceId ||
                            (blockedDeviceCtx.newHardwareSignature && r.newHardwareSignature === blockedDeviceCtx.newHardwareSignature)
                        )
                );
                if (duplicatePending) {
                    setRequestFeedback({
                        type: 'pending',
                        message: 'الطلب مرسل بالفعل لهذا الهاتف ويظل معلقاً لحين موافقة الإدارة.'
                    });
                    return;
                }
            }

            const newReqRef = push(reqsRef);
            const nowTs = Date.now();
            const newRequest: DeviceRequest = {
                id: newReqRef.key || undefined,
                userKey: blockedDeviceCtx.userKey,
                username: blockedDeviceCtx.username,
                employeeName: blockedDeviceCtx.employeeName,
                newDeviceId: blockedDeviceCtx.newDeviceId,
                newDeviceInfo: blockedDeviceCtx.newDeviceInfo,
                newHardwareSignature: blockedDeviceCtx.newHardwareSignature,
                oldDeviceId: blockedDeviceCtx.oldDeviceId,
                oldDeviceInfo: blockedDeviceCtx.oldDeviceInfo,
                status: 'pending',
                createdAt: nowTs
            };
            await set(newReqRef, newRequest);
            upsertCachedChild('device_requests', newReqRef.key!, newRequest);

            // Notify Admin bell in real time
            try {
                const adminNotifRef = push(ref(db, 'notifications/admin_alerts'));
                await set(adminNotifRef, {
                    id: adminNotifRef.key,
                    sender: blockedDeviceCtx.employeeName,
                    message: `طلب إضافة هاتف جديد للموظف (${blockedDeviceCtx.employeeName}) - الجهاز: ${blockedDeviceCtx.newDeviceInfo}`,
                    timestamp: nowTs,
                    isRead: false,
                    actionType: 'device_request',
                    dateString: new Date(nowTs).toLocaleDateString('ar-EG'),
                    timeString: new Date(nowTs).toLocaleTimeString('ar-EG')
                });
            } catch {
                // Non-fatal if admin alert notification fails
            }

            setRequestFeedback({
                type: 'success',
                message: 'تم إرسال طلب إضافة الهاتف الجديد إلى الإدارة بنجاح، وسيظل معلقاً لحين الموافقة عليه.'
            });
        } catch (err) {
            console.error('Error submitting device request:', err);
            setRequestFeedback({
                type: 'error',
                message: 'تعذر إرسال الطلب الآن، تأكد من الاتصال بالإنترنت وحاول مجدداً.'
            });
        } finally {
            setSendingRequest(false);
        }
    };

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setBlockedDeviceCtx(null);
        setRequestFeedback(null);
        setLoading(true);

        const cleanUsername = username.trim();
        const cleanPassword = password.trim();

        if (!cleanUsername || !cleanPassword) {
            setError('يرجى إدخال البيانات المطلوبة');
            setLoading(false);
            return;
        }

        try {
            if (cleanUsername === 'admin' && cleanPassword === 'admin') {
                const adminUser: User = {
                    key: 'admin_root',
                    username: 'admin',
                    name: 'Admin',
                    role: 'admin',
                    canViewAllSales: true
                };
                localStorage.setItem('soft_rose_user', JSON.stringify(adminUser));
                await registerTrustedAdminDevice();
                if (rememberMe) {
                    localStorage.setItem('soft_rose_remembered', JSON.stringify({username: cleanUsername, password: cleanPassword}));
                } else {
                    localStorage.removeItem('soft_rose_remembered');
                }
                onLogin(adminUser);
                return;
            }

            // Wait briefly if live/cached listener hasn't emitted its initial snapshot yet
            let users = usersMapRef.current ?? usersMap;
            if (!usersSynced && !users) {
                await new Promise<void>((resolve) => {
                    const startWait = Date.now();
                    if (loginTimerRef.current) clearInterval(loginTimerRef.current);
                    loginTimerRef.current = setInterval(() => {
                        if (usersMapRef.current || Date.now() - startWait > 4000) {
                            if (loginTimerRef.current) {
                                clearInterval(loginTimerRef.current);
                                loginTimerRef.current = null;
                            }
                            resolve();
                        }
                    }, 50);
                });
                users = usersMapRef.current ?? usersMap;
            }

            if (users && Object.keys(users).length > 0) {
                const userKey = Object.keys(users).find(key => 
                    users[key].username?.toString().trim() === cleanUsername && 
                    users[key].password?.toString().trim() === cleanPassword
                );
                
                if (userKey) {
                    let userData: User = { ...users[userKey], key: userKey };

                    // Admin accounts automatically mark this device as a Trusted Admin Device
                    if (userData.role === 'admin') {
                        await registerTrustedAdminDevice();
                    } else {
                        const currentDeviceId = await getOrCreatePersistentDeviceId();
                        const trustedAdmin = await isCurrentDeviceTrustedAdmin(currentDeviceId);

                        // Trusted Admin Devices bypass device-binding checks and never touch the employee's boundDeviceId
                        if (!trustedAdmin) {
                            const currentDeviceInfo = getDeviceReadableInfo();
                            const currentHardwareSignature = await computeHardwareSignature();

                            if (!userData.boundDeviceId) {
                                const bindAt = Date.now();
                                const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
                                if (isOnline) {
                                    try {
                                        const txResult = await runTransaction(ref(db, `users/${userKey}`), (current) => {
                                            if (!current) return current;
                                            if (current.boundDeviceId && current.boundDeviceId !== currentDeviceId) {
                                                return;
                                            }
                                            return {
                                                ...current,
                                                boundDeviceId: currentDeviceId,
                                                boundDeviceInfo: currentDeviceInfo,
                                                boundDeviceAt: current.boundDeviceAt || bindAt,
                                                boundHardwareSignature: current.boundHardwareSignature || currentHardwareSignature
                                            };
                                        });

                                        const serverVal = txResult.snapshot?.val();
                                        if (!txResult.committed && serverVal?.boundDeviceId && serverVal.boundDeviceId !== currentDeviceId) {
                                            if (serverVal.boundHardwareSignature && serverVal.boundHardwareSignature === currentHardwareSignature) {
                                                // Silent Self-Healing for concurrent bind from same physical phone
                                                const healPatch = {
                                                    boundDeviceId: currentDeviceId,
                                                    boundDeviceInfo: currentDeviceInfo,
                                                    boundDeviceAt: bindAt
                                                };
                                                await enqueueOrExecuteWrite({
                                                    type: 'update',
                                                    path: `users/${userKey}`,
                                                    payload: healPatch,
                                                    createdAt: bindAt
                                                });
                                                userData = {
                                                    ...userData,
                                                    ...healPatch,
                                                    boundHardwareSignature: serverVal.boundHardwareSignature
                                                };
                                            } else {
                                                setBlockedDeviceCtx({
                                                    userKey,
                                                    username: userData.username || cleanUsername,
                                                    employeeName: userData.name || userData.username || cleanUsername,
                                                    oldDeviceId: serverVal.boundDeviceId,
                                                    oldDeviceInfo: serverVal.boundDeviceInfo || 'جهاز آخر',
                                                    newDeviceId: currentDeviceId,
                                                    newDeviceInfo: currentDeviceInfo,
                                                    newHardwareSignature: currentHardwareSignature
                                                });
                                                setError('هذا الحساب مرتبط بهاتف آخر ولا يمكن تسجيل الدخول من هذا الهاتف حتى لو كنت متواجداً في موقع العمل.');
                                                setLoading(false);
                                                return;
                                            }
                                        } else {
                                            userData = {
                                                ...userData,
                                                boundDeviceId: currentDeviceId,
                                                boundDeviceInfo: currentDeviceInfo,
                                                boundDeviceAt: serverVal?.boundDeviceAt || bindAt,
                                                boundHardwareSignature: serverVal?.boundHardwareSignature || currentHardwareSignature
                                            };
                                        }
                                    } catch {
                                        await enqueueOrExecuteWrite({
                                            type: 'update',
                                            path: `users/${userKey}`,
                                            payload: {
                                                boundDeviceId: currentDeviceId,
                                                boundDeviceInfo: currentDeviceInfo,
                                                boundDeviceAt: bindAt,
                                                boundHardwareSignature: currentHardwareSignature
                                            },
                                            createdAt: bindAt
                                        });
                                        userData = {
                                            ...userData,
                                            boundDeviceId: currentDeviceId,
                                            boundDeviceInfo: currentDeviceInfo,
                                            boundDeviceAt: bindAt,
                                            boundHardwareSignature: currentHardwareSignature
                                        };
                                    }
                                } else {
                                    await enqueueOrExecuteWrite({
                                        type: 'update',
                                        path: `users/${userKey}`,
                                        payload: {
                                            boundDeviceId: currentDeviceId,
                                            boundDeviceInfo: currentDeviceInfo,
                                            boundDeviceAt: bindAt,
                                            boundHardwareSignature: currentHardwareSignature
                                        },
                                        createdAt: bindAt
                                    });
                                    userData = {
                                        ...userData,
                                        boundDeviceId: currentDeviceId,
                                        boundDeviceInfo: currentDeviceInfo,
                                        boundDeviceAt: bindAt,
                                        boundHardwareSignature: currentHardwareSignature
                                    };
                                }
                                upsertCachedChild('users', userKey, {
                                    ...users[userKey],
                                    boundDeviceId: userData.boundDeviceId,
                                    boundDeviceInfo: userData.boundDeviceInfo,
                                    boundDeviceAt: userData.boundDeviceAt,
                                    boundHardwareSignature: userData.boundHardwareSignature
                                });
                            } else if (userData.boundDeviceId !== currentDeviceId) {
                                // Silent Self-Healing: if deviceId changed (e.g. Clear Site Data / app update)
                                // check if the physical hardware signature matches the bound hardware signature.
                                if (
                                    userData.boundHardwareSignature &&
                                    currentHardwareSignature &&
                                    userData.boundHardwareSignature === currentHardwareSignature
                                ) {
                                    const healAt = Date.now();
                                    const healPatch = {
                                        boundDeviceId: currentDeviceId,
                                        boundDeviceInfo: currentDeviceInfo,
                                        boundDeviceAt: healAt
                                    };
                                    await enqueueOrExecuteWrite({
                                        type: 'update',
                                        path: `users/${userKey}`,
                                        payload: healPatch,
                                        createdAt: healAt
                                    });
                                    userData = {
                                        ...userData,
                                        ...healPatch
                                    };
                                    upsertCachedChild('users', userKey, {
                                        ...users[userKey],
                                        ...healPatch
                                    });
                                } else {
                                    setBlockedDeviceCtx({
                                        userKey,
                                        username: userData.username || cleanUsername,
                                        employeeName: userData.name || userData.username || cleanUsername,
                                        oldDeviceId: userData.boundDeviceId,
                                        oldDeviceInfo: userData.boundDeviceInfo || 'جهاز آخر',
                                        newDeviceId: currentDeviceId,
                                        newDeviceInfo: currentDeviceInfo,
                                        newHardwareSignature: currentHardwareSignature
                                    });
                                    setError('هذا الحساب مرتبط بهاتف آخر ولا يمكن تسجيل الدخول من هذا الهاتف حتى لو كنت متواجداً في موقع العمل.');
                                    setLoading(false);
                                    return;
                                }
                            } else if (!userData.boundHardwareSignature && currentHardwareSignature) {
                                // Backfill hardware signature for previously bound phones
                                const backfillAt = Date.now();
                                await enqueueOrExecuteWrite({
                                    type: 'update',
                                    path: `users/${userKey}`,
                                    payload: { boundHardwareSignature: currentHardwareSignature },
                                    createdAt: backfillAt
                                });
                                userData = {
                                    ...userData,
                                    boundHardwareSignature: currentHardwareSignature
                                };
                                upsertCachedChild('users', userKey, {
                                    ...users[userKey],
                                    boundHardwareSignature: currentHardwareSignature
                                });
                            }
                        }
                    }

                    localStorage.setItem('soft_rose_user', JSON.stringify(userData));
                    if (rememberMe) {
                        localStorage.setItem('soft_rose_remembered', JSON.stringify({username: cleanUsername, password: cleanPassword}));
                    } else {
                        localStorage.removeItem('soft_rose_remembered');
                    }
                    onLogin(userData);
                } else {
                    setError('بيانات الدخول غير صحيحة');
                }
            } else {
                setError('لا يوجد مستخدمين مسجلين أو تعذر الاتصال بالخادم');
            }
        } catch (err) {
            setError('خطأ في الاتصال بالخادم');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-[#00182b]">
            {/* Lightweight Zero-Bandwidth CSS Gradient Backdrop */}
            <div 
                className="absolute inset-0 z-0"
                style={{ 
                    background: 'radial-gradient(circle at 20% 20%, rgba(14, 165, 233, 0.25), transparent 45%), radial-gradient(circle at 80% 80%, rgba(37, 99, 235, 0.28), transparent 50%), linear-gradient(135deg, #060d1f 0%, #0c1e3e 55%, #07142b 100%)'
                }}
            />

            {/* Glassmorphism Card */}
            <div className="w-full max-w-md z-10 relative group">
                <div className="absolute -inset-1 bg-gradient-to-r from-blue-600 to-cyan-500 rounded-3xl blur opacity-20 group-hover:opacity-40 transition duration-1000 group-hover:duration-200"></div>
                
                <div className="relative bg-black/40 backdrop-blur-2xl border border-white/20 p-8 md:p-10 rounded-3xl shadow-2xl text-white">
                    <div className="flex flex-col items-center mb-10">
                        <div className="w-20 h-20 bg-gradient-to-br from-blue-500/80 to-cyan-400/80 rounded-2xl flex items-center justify-center mb-6 shadow-2xl border border-white/30 transform -rotate-6 group-hover:rotate-0 transition-transform duration-500">
                            <ShieldCheck size={42} className="text-white drop-shadow-lg" />
                        </div>
                        <h2 className="text-3xl font-black text-center tracking-tight mb-2">سوفت روز</h2>
                        <div className="h-1 w-12 bg-blue-500 rounded-full mb-2"></div>
                        <p className="text-xs font-bold uppercase tracking-[0.3em] opacity-60">Modern Trade System</p>
                    </div>

                    <form onSubmit={handleLogin} className="space-y-6">
                        <div className="space-y-2">
                            <label className="block text-[10px] font-bold uppercase tracking-widest opacity-70 mr-1">اسم المستخدم</label>
                            <div className="relative group/input">
                                <UserIcon className="absolute right-4 top-1/2 -translate-y-1/2 text-white/40 group-focus-within/input:text-blue-400 transition-colors" size={18} />
                                <input 
                                    type="text"
                                    value={username}
                                    onChange={e => setUsername(e.target.value)}
                                    className="w-full pr-12 pl-4 py-4 rounded-xl bg-white/5 border border-white/10 focus:border-blue-500/50 focus:bg-white/10 outline-none text-white transition-all placeholder:text-white/20 text-sm font-medium"
                                    placeholder="Username"
                                    required
                                />
                            </div>
                        </div>

                        <div className="space-y-2">
                            <label className="block text-[10px] font-bold uppercase tracking-widest opacity-70 mr-1">كلمة المرور</label>
                            <div className="relative group/input">
                                <Lock className="absolute right-4 top-1/2 -translate-y-1/2 text-white/40 group-focus-within/input:text-blue-400 transition-colors" size={18} />
                                <input 
                                    type="password"
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    className="w-full pr-12 pl-4 py-4 rounded-xl bg-white/5 border border-white/10 focus:border-blue-500/50 focus:bg-white/10 outline-none text-white transition-all placeholder:text-white/20 text-sm font-medium"
                                    placeholder="••••••••"
                                    required
                                />
                            </div>
                        </div>
                        
                        <div className="flex items-center gap-2 mt-2">
                            <input 
                                type="checkbox" 
                                id="rememberMe" 
                                checked={rememberMe}
                                onChange={(e) => setRememberMe(e.target.checked)}
                                className="w-4 h-4 rounded bg-white/5 border-white/10 accent-blue-500"
                            />
                            <label htmlFor="rememberMe" className="text-xs font-bold text-white/70 cursor-pointer">
                                تذكر بيانات الدخول
                            </label>
                        </div>
                        
                        {error && (
                            <div className="bg-red-500/20 border border-red-500/40 text-red-200 px-4 py-3 rounded-xl text-[11px] text-center font-bold animate-in fade-in slide-in-from-top-1 space-y-2">
                                <div className="flex items-center justify-center gap-1.5">
                                    {blockedDeviceCtx && <Smartphone size={15} className="shrink-0 text-red-300" />}
                                    <span>{error}</span>
                                </div>
                                {blockedDeviceCtx && (
                                    <div className="text-[10px] text-red-100/80 font-semibold pt-1 border-t border-red-400/20">
                                        الهاتف المسجل: {blockedDeviceCtx.oldDeviceInfo}
                                        <br />
                                        الهاتف الحالي: {blockedDeviceCtx.newDeviceInfo}
                                    </div>
                                )}
                            </div>
                        )}

                        {blockedDeviceCtx && (
                            <button
                                type="button"
                                onClick={handleSendDeviceRequest}
                                disabled={sendingRequest || requestFeedback?.type === 'pending' || requestFeedback?.type === 'success'}
                                className="w-full bg-amber-500/90 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-black py-3.5 px-4 rounded-xl transition-all duration-200 flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(245,158,11,0.35)] text-xs sm:text-sm cursor-pointer"
                            >
                                {sendingRequest ? (
                                    <>
                                        <Loader2 className="animate-spin" size={17} />
                                        <span>جاري إرسال الطلب...</span>
                                    </>
                                ) : (
                                    <>
                                        <Send size={16} />
                                        <span>إرسال طلب إلى Admin لإضافة الهاتف الجديد</span>
                                    </>
                                )}
                            </button>
                        )}

                        {requestFeedback && (
                            <div
                                className={`px-4 py-3 rounded-xl text-[11px] text-center font-bold border animate-in fade-in flex items-center justify-center gap-2 ${
                                    requestFeedback.type === 'success'
                                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                                        : requestFeedback.type === 'pending'
                                            ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                                            : 'bg-red-500/20 border-red-500/40 text-red-200'
                                }`}
                            >
                                {requestFeedback.type === 'success' && <CheckCircle2 size={15} className="shrink-0" />}
                                {requestFeedback.type === 'pending' && <Clock size={15} className="shrink-0" />}
                                <span>{requestFeedback.message}</span>
                            </div>
                        )}

                        <button 
                            type="submit" 
                            disabled={loading}
                            className="w-full relative group/btn overflow-hidden bg-blue-600 hover:bg-blue-500 text-white font-bold py-4 rounded-xl transition-all duration-300 transform active:scale-[0.98] shadow-[0_0_20px_rgba(37,99,235,0.3)] hover:shadow-[0_0_30px_rgba(37,99,235,0.5)] flex items-center justify-center gap-3 mt-4"
                        >
                            <div className="absolute inset-0 w-1/2 h-full bg-white/20 -skew-x-[30deg] -translate-x-full group-hover/btn:animate-shine"></div>
                            {loading ? (
                                <>
                                    <Loader2 className="animate-spin" size={20} />
                                    <span className="text-sm">جاري المصادقة...</span>
                                </>
                            ) : (
                                <span className="text-sm tracking-wide">تسجيل الدخول</span>
                            )}
                        </button>
                    </form>

                    <div className="mt-10 pt-6 border-t border-white/10 text-center">
                        <p className="text-[10px] font-bold opacity-30 uppercase tracking-[0.2em]">
                            Soft Rose Trading © {new Date().getFullYear()}
                        </p>
                        <p className="text-[11px] font-bold text-blue-400 mt-2 opacity-60">
                            مع تحيات المطور Amir Lamay
                        </p>
                    </div>
                </div>
            </div>

            {/* Decorative Elements */}
            <div className="absolute top-[-10%] left-[-5%] w-64 h-64 bg-blue-600/20 rounded-full blur-[100px] z-0"></div>
            <div className="absolute bottom-[-10%] right-[-5%] w-96 h-96 bg-cyan-600/10 rounded-full blur-[120px] z-0"></div>
        </div>
    );
};

export default Login;