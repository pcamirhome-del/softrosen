import { onCachedValue, enqueueOrExecuteWrite, optimisticMergeChild } from "../firebaseCache";

import React, { useState, useEffect } from 'react';
import { db } from '../firebase';
import { ref, set, push, onValue, remove, update } from "firebase/database";
import { User, AppSettings, UserPermissions, AppNotification, DeviceRequest, UserActivitySession } from '../types';
import { 
  Save, Trash2, UserPlus, Shield, Edit2, Plus, X, 
  Settings as SettingsIcon, Users, MapPin, Building2, 
  ToggleLeft, ToggleRight, Key, Send, Smartphone, Link as LinkIcon, Download,
  ArrowRight, ArrowLeft, Eye, EyeOff, RotateCcw, CheckCircle2, XCircle, Clock,
  History, ChevronDown, ChevronUp, Activity
} from 'lucide-react';
import { appAlert, appConfirm } from '../utils/dialog';
import { useModalBodyLock } from '../utils/modalLock';
import {
  getCurrentMonthKey,
  getWeekIndexFromDateStr,
  formatDurationArabic,
  recordActivityAction
} from '../utils/activityLogger';
import MultiSelectDropdown from './MultiSelectDropdown';

interface Props {
    user: User;
    settings: AppSettings;
    markets: string[];
    theme: string;
    setTheme: (t: any) => void;
}

const Settings: React.FC<Props> = ({ user, settings, markets, theme, setTheme }) => {
    const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
    const [users, setUsers] = useState<User[]>([]);
    const [newUser, setNewUser] = useState<User>({ 
        name: '', 
        username: '', 
        password: '', 
        role: 'user', 
        canViewAllSales: false,
        permissions: {
            showSalesLog: true,
            showInventoryLog: false,
            showInventoryReg: false,
            showCompetitorReports: false,
            showDailySales: true,
            showCompetitorPrices: true,
            showUpdates: true
        }
    });
    
    const [marketList, setMarketList] = useState<{key: string, name: string, createdBy: string}[]>([]);
    const [companyList, setCompanyList] = useState<{key: string, name: string, createdBy: string}[]>([]);
    
    // Modals
    const [passModal, setPassModal] = useState<{key: string, name: string} | null>(null);
    const [permModal, setPermModal] = useState<User | null>(null);
    const [notifModal, setNotifModal] = useState<{username: string, name: string} | null>(null);
    const [employeeActionModal, setEmployeeActionModal] = useState<User | null>(null);
    const [roleModal, setRoleModal] = useState<User | null>(null);
    const [newPass, setNewPass] = useState('');
    const [notifMsg, setNotifMsg] = useState('');
    
    // Company and Market Management
    const [newCompanyName, setNewCompanyName] = useState('');
    const [newMarketName, setNewMarketName] = useState('');
    const [editCompanyModal, setEditCompanyModal] = useState<{key: string, name: string} | null>(null);
    const [editMarketModal, setEditMarketModal] = useState<{key: string, name: string} | null>(null);

    // Device binding requests (Admin only)
    const [deviceRequests, setDeviceRequests] = useState<DeviceRequest[]>([]);
    const [deviceRequestFilter, setDeviceRequestFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
    const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);
    const [expandedAccountKey, setExpandedAccountKey] = useState<string | null>(null);

    // User Activity Logs modal & filters ("السجل") + Connected Accounts ("المتصلين")
    const [showActivityLogModal, setShowActivityLogModal] = useState(false);
    const [showConnectedAccountsModal, setShowConnectedAccountsModal] = useState(false);
    const [activityMonths, setActivityMonths] = useState<string[]>(() => [getCurrentMonthKey()]);
    const [selectedActivityMonth, setSelectedActivityMonth] = useState<string>(() => getCurrentMonthKey());
    const [selectedActivityUserFilter, setSelectedActivityUserFilter] = useState<string[]>([]);
    const [activitySessions, setActivitySessions] = useState<UserActivitySession[]>([]);
    const [loadingActivityLogs, setLoadingActivityLogs] = useState(false);
    const [statusMap, setStatusMap] = useState<Record<string, any>>({});
    const [connectedMonthSessions, setConnectedMonthSessions] = useState<UserActivitySession[]>([]);
    const [nowTick, setNowTick] = useState<number>(() => Date.now());

    useModalBodyLock(Boolean(passModal || permModal || notifModal || employeeActionModal || roleModal || editCompanyModal || editMarketModal || showActivityLogModal || showConnectedAccountsModal));

    useEffect(() => {
        setLocalSettings(settings);
    }, [settings]);

    useEffect(() => {
        if (user.role !== 'admin' && user.role !== 'manager' && !user.permissions?.showSettings) return;

        const unsubUsers = onCachedValue(ref(db, 'users'), 'users', snapshot => {
            if (snapshot.exists()) {
                const u: User[] = [];
                snapshot.forEach(c => { u.push({ key: c.key || '', ...c.val() }); });
                setUsers(u);
            }
        });

        const unsubMarkets = onCachedValue(ref(db, 'settings/markets'), 'settings_markets', snapshot => {
            if(snapshot.exists()){
                const m: any[] = [];
                snapshot.forEach(c => { 
                    const data = c.val();
                    let extractedName = data;
                    if (data && typeof data === 'object') {
                        extractedName = data.name;
                        if (typeof extractedName === 'object' && extractedName !== null) {
                            extractedName = extractedName.name || String(extractedName);
                        }
                    }
                    if (typeof extractedName === 'string' && extractedName !== '[object Object]') {
                        m.push({
                            key: c.key, 
                            name: extractedName,
                            createdBy: typeof data === 'string' ? 'System' : data.createdBy
                        });
                    }
                });
                setMarketList(m);
            }
        });

        const unsubCompanies = onCachedValue(ref(db, 'settings/companies'), 'settings_companies', snapshot => {
            if(snapshot.exists()){
                const cArr: any[] = [];
                snapshot.forEach(k => { 
                    const data = k.val();
                    let extractedName = data;
                    if (data && typeof data === 'object') {
                        extractedName = data.name;
                        if (typeof extractedName === 'object' && extractedName !== null) {
                            extractedName = extractedName.name || String(extractedName);
                        }
                    }
                    if (typeof extractedName === 'string' && extractedName !== '[object Object]') {
                        cArr.push({
                            key: k.key, 
                            name: extractedName,
                            createdBy: typeof data === 'string' ? 'System' : data.createdBy
                        });
                    }
                });
                setCompanyList(cArr);
            }
        });
        return () => { unsubUsers(); unsubMarkets(); unsubCompanies(); };
    }, [user.role]);

    useEffect(() => {
        if (user.role !== 'admin') {
            setDeviceRequests([]);
            return;
        }
        const unsubDeviceReqs = onCachedValue(ref(db, 'device_requests'), 'device_requests', snapshot => {
            if (snapshot.exists()) {
                const raw = snapshot.val() || {};
                const list: DeviceRequest[] = Object.keys(raw).map(k => ({
                    id: k,
                    ...raw[k]
                }));
                list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
                setDeviceRequests(list);
            } else {
                setDeviceRequests([]);
            }
        });
        return () => unsubDeviceReqs();
    }, [user.role]);

    // Subscribe to activity log months & selected month ONLY when the "السجل" modal is open (0 extra Firebase reads otherwise)
    useEffect(() => {
        if (!showActivityLogModal) return;
        const currentMonth = getCurrentMonthKey();
        const monthsRef = ref(db, 'user_activity_months');
        const unsubMonths = onValue(monthsRef, (snap) => {
            const setM = new Set<string>([currentMonth]);
            if (snap.exists()) {
                Object.keys(snap.val() || {}).forEach((m) => {
                    if (/^\d{4}-\d{2}$/.test(m)) setM.add(m);
                });
            }
            const sorted = Array.from(setM).sort((a, b) => b.localeCompare(a));
            setActivityMonths(sorted);
            setSelectedActivityMonth((prev) => (sorted.includes(prev) ? prev : currentMonth));
        });
        return () => unsubMonths();
    }, [showActivityLogModal]);

    useEffect(() => {
        if (!showActivityLogModal || !selectedActivityMonth) return;
        setLoadingActivityLogs(true);
        const logsRef = ref(db, `user_activity_logs/${selectedActivityMonth}`);
        const unsubLogs = onValue(
            logsRef,
            (snap) => {
                if (!snap.exists()) {
                    setActivitySessions([]);
                    setLoadingActivityLogs(false);
                    return;
                }
                const raw = snap.val() || {};
                const list: UserActivitySession[] = Object.keys(raw).map((k) => {
                    const item = raw[k] || {};
                    const weekIdx = item.weekIndex || getWeekIndexFromDateStr(item.dateStr, item.loginAt);
                    const actionsArr = Array.isArray(item.actions)
                        ? item.actions
                        : item.actions && typeof item.actions === 'object'
                            ? Object.values(item.actions)
                            : [];
                    return {
                        id: item.id || k,
                        monthKey: item.monthKey || selectedActivityMonth,
                        weekIndex: weekIdx,
                        userKey: item.userKey || item.username || '',
                        username: item.username || '',
                        employeeName: item.employeeName || item.username || '',
                        role: item.role || 'user',
                        dayName: item.dayName || '',
                        dateStr: item.dateStr || '',
                        loginTimeStr: item.loginTimeStr || '',
                        loginAt: Number(item.loginAt) || 0,
                        lastActiveAt: Number(item.lastActiveAt) || Number(item.loginAt) || 0,
                        logoutAt: item.logoutAt ? Number(item.logoutAt) : undefined,
                        durationSeconds: Number(item.durationSeconds) || 0,
                        status: item.status === 'ended' ? 'ended' : 'active',
                        actions: actionsArr
                    };
                });
                list.sort((a, b) => b.loginAt - a.loginAt);
                setActivitySessions(list);
                setLoadingActivityLogs(false);
            },
            () => {
                setLoadingActivityLogs(false);
            }
        );
        return () => unsubLogs();
    }, [showActivityLogModal, selectedActivityMonth]);

    // Subscribe to live presence (status/) & current month sessions when "المتصلين" modal is open, and tick live duration
    useEffect(() => {
        if (!showConnectedAccountsModal && !showActivityLogModal) return;
        setNowTick(Date.now());
        const intervalId = window.setInterval(() => {
            setNowTick(Date.now());
        }, 15000);
        return () => window.clearInterval(intervalId);
    }, [showConnectedAccountsModal, showActivityLogModal]);

    useEffect(() => {
        if (!showConnectedAccountsModal) return;
        const unsubStatus = onCachedValue(ref(db, 'status'), 'status', (snap) => {
            setStatusMap(snap.exists() ? (snap.val() || {}) : {});
        });
        const currentMonth = getCurrentMonthKey();
        const unsubCurLogs = onValue(ref(db, `user_activity_logs/${currentMonth}`), (snap) => {
            if (!snap.exists()) {
                setConnectedMonthSessions([]);
                return;
            }
            const raw = snap.val() || {};
            const list: UserActivitySession[] = Object.keys(raw).map((k) => {
                const item = raw[k] || {};
                return {
                    id: item.id || k,
                    monthKey: item.monthKey || currentMonth,
                    weekIndex: item.weekIndex || 1,
                    userKey: item.userKey || item.username || '',
                    username: item.username || '',
                    employeeName: item.employeeName || item.username || '',
                    role: item.role || 'user',
                    dayName: item.dayName || '',
                    dateStr: item.dateStr || '',
                    loginTimeStr: item.loginTimeStr || '',
                    loginAt: Number(item.loginAt) || 0,
                    lastActiveAt: Number(item.lastActiveAt) || Number(item.loginAt) || 0,
                    logoutAt: item.logoutAt ? Number(item.logoutAt) : undefined,
                    durationSeconds: Number(item.durationSeconds) || 0,
                    status: item.status === 'ended' ? 'ended' : 'active',
                    actions: []
                };
            });
            setConnectedMonthSessions(list);
        });
        return () => {
            unsubStatus();
            unsubCurLogs();
        };
    }, [showConnectedAccountsModal]);

    const saveAppSettings = async () => {
        try {
            await set(ref(db, 'settings/app'), localSettings);
            recordActivityAction('حفظ إعدادات التطبيق');
            appAlert('تم حفظ إعدادات التطبيق بنجاح');
        } catch (e) { appAlert('خطأ في الحفظ'); }
    };

    const handleAddUser = async () => {
        if (!newUser.username || !newUser.password || !newUser.name) return appAlert("اكمل بيانات المستخدم");
        
        // إضافة المستخدم وحفظ المفتاح
        const userRef = push(ref(db, 'users'));
        const userKey = userRef.key;
        await set(userRef, newUser);

        // تهيئة رصيد الإجازات تلقائياً للمستخدم الجديد
        if (userKey) {
            await set(ref(db, `leave_balances/${userKey}`), {
                userId: userKey,
                employeeName: newUser.name,
                annual: 21,
                casual: 7,
                sick: 0,
                exams: 0,
                unpaid: 0
            });
        }

        recordActivityAction(`إضافة حساب موظف: ${newUser.name}`);
        appAlert("تمت إضافة المستخدم وتهيئة رصيد إجازاته بنجاح");
        setNewUser({ 
            name: '', 
            username: '', 
            password: '', 
            role: 'user', 
            canViewAllSales: false,
            permissions: {
                showSalesLog: true,
                showInventoryLog: false,
                showInventoryReg: false,
                showCompetitorReports: false,
                showDailySales: true,
                showCompetitorPrices: true,
                showUpdates: true
            }
        });
    };

    const handleDeleteUser = async (key: string) => {
        if (await appConfirm("هل أنت متأكد من حذف هذا المستخدم؟ سيتم حذف حسابه وكافة بياناته المرتبطة.")) {
            await remove(ref(db, `users/${key}`));
            await remove(ref(db, `leave_balances/${key}`));
            await remove(ref(db, `notifications/${key}`));
            recordActivityAction('حذف حساب موظف');
        }
    };

    const handleUpdatePassword = async () => {
        if(!passModal || !newPass) return;
        await update(ref(db, `users/${passModal.key}`), { password: newPass });
        recordActivityAction(`تغيير كلمة مرور: ${passModal.name}`);
        appAlert("تم تحديث كلمة المرور");
        setPassModal(null);
        setNewPass('');
    };

    const handleUpdatePermissions = async () => {
        if (!permModal || !permModal.key) return;
        const permissions = permModal.permissions || {
            showDailySales: true,
            showSalesLog: false,
            showInventoryReg: false,
            showInventoryLog: false,
            showCompetitorPrices: true,
            showCompetitorReports: false,
            showProductsRegistry: true,
            showCustomerFeedback: true,
            showLeaveBalance: true,
            showAttendance: true,
            showBranchNumbers: true,
            showEmployees: false,
            showUpdates: true,
            showSettings: false
        };
        if (permModal.key === 'admin_root' || permModal.role === 'admin') {
            await update(ref(db, 'settings/app'), {
                adminBottomBarOrder: permModal.bottomBarOrder || [],
                adminBottomBarHidden: permModal.bottomBarHidden || []
            });
            if (permModal.key !== 'admin_root') {
                await update(ref(db, `users/${permModal.key}`), {
                    permissions,
                    canViewAllSales: true,
                    bottomBarOrder: permModal.bottomBarOrder || [],
                    bottomBarHidden: permModal.bottomBarHidden || []
                });
            }
        } else {
            await update(ref(db, `users/${permModal.key}`), { 
                permissions: permissions,
                canViewAllSales: !!permModal.canViewAllSales,
                bottomBarOrder: permModal.bottomBarOrder || [],
                bottomBarHidden: permModal.bottomBarHidden || []
            });
        }
        recordActivityAction(`تعديل صلاحيات: ${permModal.name}`);
        appAlert("تم تحديث وحفظ الصلاحيات وإعدادات الشريط السفلي بنجاح");
        setPermModal(null);
    };

    const handleUpdateRole = async () => {
        if (!roleModal || !roleModal.key) return;
        await update(ref(db, `users/${roleModal.key}`), { role: roleModal.role });
        recordActivityAction(`تعديل مسمى وظيفي: ${roleModal.name}`);
        appAlert("تم تحديث المسمى الوظيفي بنجاح");
        setRoleModal(null);
    };

    const handleApproveDeviceRequest = async (req: DeviceRequest) => {
        if (user.role !== 'admin' || !req.id || !req.userKey || processingRequestId) return;
        const confirmed = await appConfirm(
            `تأكيد قبول الهاتف الجديد للموظف "${req.employeeName}"؟\nسيتم ربط الحساب بالجهاز الجديد (${req.newDeviceInfo}) وفصل الهاتف القديم تماماً.`
        );
        if (!confirmed) return;

        setProcessingRequestId(req.id);
        const nowTs = Date.now();
        const userPatch = {
            boundDeviceId: req.newDeviceId,
            boundDeviceInfo: req.newDeviceInfo,
            boundDeviceAt: nowTs,
            boundHardwareSignature: req.newHardwareSignature ?? null
        };
        const reqPatch = {
            status: 'approved' as const,
            reviewedAt: nowTs,
            reviewedBy: user.name || user.username || 'Admin'
        };

        try {
            setUsers(prev => prev.map(u => (u.key === req.userKey ? { ...u, ...userPatch } : u)));
            setDeviceRequests(prev => prev.map(r => (r.id === req.id ? { ...r, ...reqPatch } : r)));
            optimisticMergeChild('users', req.userKey, userPatch);
            optimisticMergeChild('device_requests', req.id, reqPatch);

            await Promise.all([
                enqueueOrExecuteWrite({
                    type: 'update',
                    path: `users/${req.userKey}`,
                    payload: userPatch,
                    createdAt: nowTs
                }),
                enqueueOrExecuteWrite({
                    type: 'update',
                    path: `device_requests/${req.id}`,
                    payload: reqPatch,
                    createdAt: nowTs
                })
            ]);
            appAlert(`تم قبول طلب "${req.employeeName}" وتحديث هاتفه المسجل بنجاح.`);
        } catch (err) {
            console.error('Error approving device request:', err);
            appAlert('حدث خطأ أثناء قبول الطلب');
        } finally {
            setProcessingRequestId(null);
        }
    };

    const handleRejectDeviceRequest = async (req: DeviceRequest) => {
        if (user.role !== 'admin' || !req.id || processingRequestId) return;
        const confirmed = await appConfirm(
            `هل تريد رفض طلب إضافة الهاتف الجديد للموظف "${req.employeeName}"؟`
        );
        if (!confirmed) return;

        setProcessingRequestId(req.id);
        const nowTs = Date.now();
        const reqPatch = {
            status: 'rejected' as const,
            reviewedAt: nowTs,
            reviewedBy: user.name || user.username || 'Admin'
        };

        try {
            setDeviceRequests(prev => prev.map(r => (r.id === req.id ? { ...r, ...reqPatch } : r)));
            optimisticMergeChild('device_requests', req.id, reqPatch);
            await enqueueOrExecuteWrite({
                type: 'update',
                path: `device_requests/${req.id}`,
                payload: reqPatch,
                createdAt: nowTs
            });
            appAlert('تم رفض الطلب وحفظه في السجل.');
        } catch (err) {
            console.error('Error rejecting device request:', err);
            appAlert('حدث خطأ أثناء رفض الطلب');
        } finally {
            setProcessingRequestId(null);
        }
    };

    const handleResetUserDevice = async (targetUser: User) => {
        if (user.role !== 'admin' || !targetUser.key || targetUser.key === 'admin_root') return;
        if (!targetUser.boundDeviceId && !targetUser.boundHardwareSignature) {
            appAlert(`الحساب "${targetUser.name || targetUser.username}" غير مرتبط بأي هاتف حالياً.`);
            return;
        }
        const confirmed = await appConfirm(
            `تأكيد إعادة ضبط الهاتف:\nهل أنت متأكد من فك ارتباط الهاتف المسجل لحساب "${targetUser.name || targetUser.username}"؟\nالهاتف الحالي: ${targetUser.boundDeviceInfo || 'مسجل'}`
        );
        if (!confirmed) return;

        const resetPatch = {
            boundDeviceId: null,
            boundDeviceInfo: null,
            boundDeviceAt: null,
            boundHardwareSignature: null
        };
        try {
            setUsers(prev => prev.map(u => (u.key === targetUser.key ? { ...u, ...resetPatch } : u)));
            optimisticMergeChild('users', targetUser.key, resetPatch);
            await enqueueOrExecuteWrite({
                type: 'update',
                path: `users/${targetUser.key}`,
                payload: resetPatch,
                createdAt: Date.now()
            });
            appAlert(`تمت إعادة ضبط الهاتف لحساب "${targetUser.name || targetUser.username}" بنجاح.`);
        } catch (err) {
            console.error('Error resetting user device:', err);
            appAlert('حدث خطأ أثناء إعادة ضبط الهاتف');
        }
    };

    const handleDeleteMarket = async (key: string) => {
        if (await appConfirm("هل أنت متأكد من حذف هذا السوق؟")) {
            await remove(ref(db, `settings/markets/${key}`));
            recordActivityAction('حذف سوق من الإعدادات');
        }
    };

    const handleDeleteCompany = async (key: string) => {
        if (await appConfirm("هل أنت متأكد من حذف هذه الشركة؟")) {
            await remove(ref(db, `settings/companies/${key}`));
            recordActivityAction('حذف شركة من الإعدادات');
        }
    };

    const handleAddCompany = async () => {
        if (!newCompanyName.trim()) return;
        await push(ref(db, 'settings/companies'), {
            name: newCompanyName.trim(),
            createdBy: 'system'
        });
        recordActivityAction(`إضافة شركة: ${newCompanyName.trim()}`);
        setNewCompanyName('');
    };

    const handleAddMarket = async () => {
        if (!newMarketName.trim()) return;
        await push(ref(db, 'settings/markets'), {
            name: newMarketName.trim(),
            createdBy: 'system'
        });
        recordActivityAction(`إضافة سوق: ${newMarketName.trim()}`);
        setNewMarketName('');
    };

    const handleUpdateCompany = async () => {
        if (!editCompanyModal || !editCompanyModal.name.trim()) return;
        await update(ref(db, `settings/companies/${editCompanyModal.key}`), {
            name: editCompanyModal.name.trim(),
            createdBy: 'system'
        });
        recordActivityAction(`تعديل اسم شركة: ${editCompanyModal.name.trim()}`);
        setEditCompanyModal(null);
    };

    const handleUpdateMarket = async () => {
        if (!editMarketModal || !editMarketModal.name.trim()) return;
        await update(ref(db, `settings/markets/${editMarketModal.key}`), {
            name: editMarketModal.name.trim(),
            createdBy: 'system'
        });
        recordActivityAction(`تعديل اسم سوق: ${editMarketModal.name.trim()}`);
        setEditMarketModal(null);
    };

    const handleExportData = async () => {
        try {
            const snapshot = await new Promise<any>((resolve, reject) => {
                onValue(ref(db, '/'), (snap) => resolve(snap), (err) => reject(err), { onlyOnce: true });
            });
            if (snapshot.exists()) {
                const data = snapshot.val();
                const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `soft_rose_backup_${new Date().toISOString().split('T')[0]}.json`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                recordActivityAction('تصدير نسخة احتياطية كاملة');
            } else {
                appAlert('لا توجد بيانات لتصديرها');
            }
        } catch (error) {
            console.error("Export error:", error);
            appAlert('حدث خطأ أثناء تصدير البيانات');
        }
    };

    const handleImportData = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const content = e.target?.result as string;
                const data = JSON.parse(content);
                if (await appConfirm('تحذير: استيراد البيانات سيقوم باستبدال كافة البيانات الحالية. هل أنت متأكد؟')) {
                    await set(ref(db, '/'), data);
                    recordActivityAction('استيراد نسخة احتياطية للبيانات');
                    appAlert('تم استيراد البيانات بنجاح');
                }
            } catch (error) {
                console.error("Import error:", error);
                appAlert('حدث خطأ أثناء استيراد البيانات. تأكد من صحة الملف.');
            }
        };
        reader.readAsText(file);
    };

    const handleSendNotif = async () => {
        if (!notifModal || !notifMsg) return;
        const notification: AppNotification = {
            message: notifMsg,
            sender: user.name,
            timestamp: Date.now(),
            isRead: false
        };
        await push(ref(db, `notifications/${notifModal.username}`), notification);
        recordActivityAction(`إرسال تنبيه إلى: ${notifModal.name}`);
        appAlert(`تم إرسال الرسالة بنجاح إلى ${notifModal.name}`);
        setNotifModal(null);
        setNotifMsg('');
    };

    const ALL_SIDE_TABS: { key: keyof UserPermissions; label: string }[] = [
        { key: 'showDailySales', label: 'المبيعات اليومية' },
        { key: 'showSalesLog', label: 'سجل المبيعات' },
        { key: 'showInventoryReg', label: 'تسجيل المخزون' },
        { key: 'showInventoryLog', label: 'سجل المخزون' },
        { key: 'showCompetitorPrices', label: 'أسعار المنافسين' },
        { key: 'showCompetitorReports', label: 'تقارير المنافسين' },
        { key: 'showProductsRegistry', label: 'سجل المنتجات' },
        { key: 'showCustomerFeedback', label: 'الشكاوي و المقترحات' },
        { key: 'showLeaveBalance', label: 'رصيد الإجازات' },
        { key: 'showAttendance', label: 'الحضور والانصراف' },
        { key: 'showBranchNumbers', label: 'أرقام الفروع' },
        { key: 'showEmployees', label: 'الموظفين' },
        { key: 'showUpdates', label: 'التحديثات' },
        { key: 'showSettings', label: 'الإعدادات' },
    ];

    const toggleUserPerm = async (key: keyof UserPermissions) => {
        if (!permModal || !permModal.key) return;
        const currentPermissions: UserPermissions = {
            showDailySales: true,
            showSalesLog: false,
            showInventoryReg: false,
            showInventoryLog: false,
            showCompetitorPrices: true,
            showCompetitorReports: false,
            showProductsRegistry: true,
            showCustomerFeedback: true,
            showLeaveBalance: true,
            showAttendance: true,
            showBranchNumbers: true,
            showEmployees: false,
            showUpdates: true,
            showSettings: false,
            ...(permModal.permissions || {})
        };
        const nextVal = !currentPermissions[key];
        const updatedPermissions = {
            ...currentPermissions,
            [key]: nextVal
        };
        setPermModal({
            ...permModal,
            permissions: updatedPermissions
        });

        // تحديث فوري ولحظي في قاعدة البيانات للموظف لكي تظهر له الخانة الجانبية فوراً
        try {
            await update(ref(db, `users/${permModal.key}/permissions`), {
                [key]: nextVal
            });
        } catch (e) {
            console.error("Error updating permission in real-time:", e);
        }
    };

    const handleSetAllPerms = async (enable: boolean) => {
        if (!permModal || !permModal.key) return;
        const newPerms: any = {};
        ALL_SIDE_TABS.forEach(t => {
            newPerms[t.key] = enable;
        });
        setPermModal({
            ...permModal,
            permissions: newPerms
        });
        try {
            await update(ref(db, `users/${permModal.key}/permissions`), newPerms);
        } catch (e) {
            console.error("Error setting all permissions:", e);
        }
    };

    // أزرار الشريط السفلي للهاتف (للموظفين والمنسقين وللمدير العام)
    const EMPLOYEE_BOTTOM_BAR_ITEMS = [
        { id: 'sales', label: 'المبيعات (المبيعات اليومية)' },
        { id: 'salesLog', label: 'سجل بيع (سجل المبيعات)' },
        { id: 'competitorPrices', label: 'الاسعار (أسعار المنافسين)' },
        { id: 'leaveBalance', label: 'الاجازات (رصيد الإجازات)' },
        { id: 'customerFeedback', label: 'الشكاوي (الشكاوي والمقترحات)' },
        { id: 'attendance', label: 'تسجيل حضور (الحضور والانصراف)' },
        { id: 'menu', label: 'القائمه (فتح القائمة الجانبية)' }
    ];

    const ADMIN_BOTTOM_BAR_ITEMS = [
        { id: 'admin_salesLog', label: 'سجل المبيعات' },
        { id: 'admin_competitorReports', label: 'اسعار (تقارير المنافسين)' },
        { id: 'admin_leaveBalance', label: 'رصيد الاجازات' },
        { id: 'admin_addLeave', label: 'تسجيل اجازه (فتح نافذة تسجيل إجازة)' },
        { id: 'admin_attendance', label: 'تسجيل حضور' },
        { id: 'admin_priceComparison', label: 'مقارنه سعر (فتح نافذة المقارنة)' }
    ];

    const getModalBottomBarList = (targetUser: User) => {
        const isAdminUser = targetUser.role === 'admin' || targetUser.key === 'admin_root';
        const baseItems = isAdminUser ? ADMIN_BOTTOM_BAR_ITEMS : EMPLOYEE_BOTTOM_BAR_ITEMS;
        const savedOrder = isAdminUser
            ? (targetUser.bottomBarOrder || localSettings.adminBottomBarOrder || [])
            : (targetUser.bottomBarOrder || []);
        const defaultOrder = baseItems.map(i => i.id);
        const mergedOrder = [
            ...savedOrder.filter(id => defaultOrder.includes(id)),
            ...defaultOrder.filter(id => !savedOrder.includes(id))
        ];
        return mergedOrder.map(id => baseItems.find(i => i.id === id)!).filter(Boolean);
    };

    const isBottomBarItemHidden = (targetUser: User, itemId: string) => {
        const isAdminUser = targetUser.role === 'admin' || targetUser.key === 'admin_root';
        if (isAdminUser) {
            const hidden = targetUser.bottomBarHidden || localSettings.adminBottomBarHidden || [];
            return hidden.includes(itemId);
        }
        if (targetUser.bottomBarHidden) {
            return targetUser.bottomBarHidden.includes(itemId);
        }
        // الافتراضي للموظف مقابل المنسق إذا لم يتم تخصيصه بعد
        const isCoordinator = targetUser.role === 'coordinator' || targetUser.role === 'merchandiser';
        if (isCoordinator) {
            return itemId === 'sales' || itemId === 'salesLog';
        } else {
            return itemId === 'competitorPrices';
        }
    };

    const toggleBottomBarItemVisibility = async (itemId: string) => {
        if (!permModal) return;
        const isAdminUser = permModal.role === 'admin' || permModal.key === 'admin_root';
        const baseItems = isAdminUser ? ADMIN_BOTTOM_BAR_ITEMS : EMPLOYEE_BOTTOM_BAR_ITEMS;

        let currentHidden: string[] = [];
        if (isAdminUser) {
            currentHidden = [...(permModal.bottomBarHidden || localSettings.adminBottomBarHidden || [])];
        } else if (permModal.bottomBarHidden) {
            currentHidden = [...permModal.bottomBarHidden];
        } else {
            currentHidden = baseItems.filter(i => isBottomBarItemHidden(permModal, i.id)).map(i => i.id);
        }

        const nextHidden = currentHidden.includes(itemId)
            ? currentHidden.filter(id => id !== itemId)
            : [...currentHidden, itemId];

        const currentOrder = getModalBottomBarList(permModal).map(i => i.id);
        const updatedUser = {
            ...permModal,
            bottomBarHidden: nextHidden,
            bottomBarOrder: currentOrder
        };
        setPermModal(updatedUser);

        try {
            if (isAdminUser) {
                setLocalSettings(prev => ({
                    ...prev,
                    adminBottomBarHidden: nextHidden,
                    adminBottomBarOrder: currentOrder
                }));
                await update(ref(db, 'settings/app'), {
                    adminBottomBarHidden: nextHidden,
                    adminBottomBarOrder: currentOrder
                });
                if (permModal.key && permModal.key !== 'admin_root') {
                    await update(ref(db, `users/${permModal.key}`), {
                        bottomBarHidden: nextHidden,
                        bottomBarOrder: currentOrder
                    });
                }
            } else if (permModal.key) {
                await update(ref(db, `users/${permModal.key}`), {
                    bottomBarHidden: nextHidden,
                    bottomBarOrder: currentOrder
                });
            }
        } catch (err) {
            console.error('Error updating bottom bar visibility:', err);
        }
    };

    const moveBottomBarItemOrder = async (index: number, direction: 'right' | 'left') => {
        if (!permModal) return;
        const list = getModalBottomBarList(permModal);
        // في التخطيط العربي من اليمين إلى اليسار: اليمين يعني فهرس أقل (-1) واليسار يعني فهرس أكبر (+1)
        const targetIndex = direction === 'right' ? index - 1 : index + 1;
        if (targetIndex < 0 || targetIndex >= list.length) return;

        const newOrder = list.map(i => i.id);
        const [moved] = newOrder.splice(index, 1);
        newOrder.splice(targetIndex, 0, moved);

        const isAdminUser = permModal.role === 'admin' || permModal.key === 'admin_root';
        const baseItems = isAdminUser ? ADMIN_BOTTOM_BAR_ITEMS : EMPLOYEE_BOTTOM_BAR_ITEMS;
        const currentHidden = permModal.bottomBarHidden
            ? permModal.bottomBarHidden
            : baseItems.filter(i => isBottomBarItemHidden(permModal, i.id)).map(i => i.id);

        const updatedUser = {
            ...permModal,
            bottomBarOrder: newOrder,
            bottomBarHidden: currentHidden
        };
        setPermModal(updatedUser);

        try {
            if (isAdminUser) {
                setLocalSettings(prev => ({
                    ...prev,
                    adminBottomBarOrder: newOrder,
                    adminBottomBarHidden: currentHidden
                }));
                await update(ref(db, 'settings/app'), {
                    adminBottomBarOrder: newOrder,
                    adminBottomBarHidden: currentHidden
                });
                if (permModal.key && permModal.key !== 'admin_root') {
                    await update(ref(db, `users/${permModal.key}`), {
                        bottomBarOrder: newOrder,
                        bottomBarHidden: currentHidden
                    });
                }
            } else if (permModal.key) {
                await update(ref(db, `users/${permModal.key}`), {
                    bottomBarOrder: newOrder,
                    bottomBarHidden: currentHidden
                });
            }
        } catch (err) {
            console.error('Error reordering bottom bar items:', err);
        }
    };

    const displayedUsersList: User[] = React.useMemo(() => {
        const hasAdminAccount = users.some(u => u.role === 'admin' || u.username === 'admin' || u.name === 'المدير العام');
        if (hasAdminAccount) {
            return users.map(u => {
                if (u.role === 'admin' || u.username === 'admin' || u.name === 'المدير العام') {
                    return {
                        ...u,
                        bottomBarOrder: u.bottomBarOrder || localSettings.adminBottomBarOrder,
                        bottomBarHidden: u.bottomBarHidden || localSettings.adminBottomBarHidden
                    };
                }
                return u;
            });
        }
        const adminEntry: User = {
            key: 'admin_root',
            name: 'المدير العام',
            username: 'admin',
            role: 'admin',
            permissions: {
                showDailySales: true,
                showSalesLog: true,
                showInventoryReg: true,
                showInventoryLog: true,
                showCompetitorPrices: true,
                showCompetitorReports: true,
                showProductsRegistry: true,
                showCustomerFeedback: true,
                showLeaveBalance: true,
                showAttendance: true,
                showBranchNumbers: true,
                showEmployees: true,
                showUpdates: true,
                showSettings: true
            },
            bottomBarOrder: localSettings.adminBottomBarOrder,
            bottomBarHidden: localSettings.adminBottomBarHidden
        };
        return [adminEntry, ...users];
    }, [users, localSettings.adminBottomBarOrder, localSettings.adminBottomBarHidden]);

    const getRoleLabel = (role: string) => {
        switch(role) {
            case 'admin': return 'مسؤول';
            case 'manager': return 'مدير';
            case 'coordinator': return 'منسق';
            case 'supervisor': return 'مشرف';
            case 'usher': return 'أشر';
            case 'user':
            default: return 'موظف';
        }
    };

    if (user.role !== 'admin' && user.role !== 'manager' && !user.permissions?.showSettings) {
        return <div className="p-10 text-center opacity-50">عذراً، هذه الصفحة متاحة للمسؤولين فقط.</div>;
    }

    const inputClass = "w-full p-2.5 rounded-lg border border-gray-300 bg-gray-600 text-white focus:ring-2 focus:ring-blue-500 outline-none font-bold";
    const sectionClass = `p-6 rounded-2xl mb-6 bg-gray-800 border-gray-700 border text-white`;

    const pendingDeviceRequestsCount = deviceRequests.filter(r => r.status === 'pending').length;
    const filteredDeviceRequests = deviceRequests.filter(r =>
        deviceRequestFilter === 'all' ? true : r.status === deviceRequestFilter
    );

    return (
        <div className="max-w-5xl mx-auto space-y-8 pb-20">
            <div className="flex items-center gap-3 mb-2 text-white">
                <SettingsIcon className="text-blue-600" size={32} />
                <h2 className="text-3xl font-bold">لوحة تحكم المسؤول</h2>
            </div>

            {/* طلبات إضافة هاتف جديد (تظهر لحسابات role === 'admin' فقط) */}
            {user.role === 'admin' && (
                <div className={sectionClass}>
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-4 border-b border-gray-700 pb-3">
                        <h3 className="text-sm sm:text-xl font-bold flex flex-nowrap items-center gap-1.5 sm:gap-2 text-amber-400 whitespace-nowrap min-w-0">
                            <Smartphone size={18} className="sm:w-[22px] sm:h-[22px] shrink-0" />
                            <span className="truncate">طلبات إضافة هاتف جديد</span>
                            <span
                                className={`px-2 sm:px-2.5 py-0.5 rounded-full text-[11px] sm:text-xs font-black whitespace-nowrap shrink-0 ${
                                    pendingDeviceRequestsCount > 0
                                        ? 'bg-red-600 text-white shadow-[0_0_12px_rgba(239,68,68,0.65)] animate-pulse'
                                        : 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/30'
                                }`}
                            >
                                {pendingDeviceRequestsCount} معلّق
                            </span>
                        </h3>

                        <div className="grid grid-cols-4 gap-1.5 w-full sm:w-auto">
                            <button
                                type="button"
                                onClick={() => setDeviceRequestFilter('all')}
                                className={`px-2.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                                    deviceRequestFilter === 'all'
                                        ? 'bg-blue-600 text-white shadow'
                                        : 'bg-gray-700/70 text-gray-300 hover:bg-gray-700'
                                }`}
                            >
                                الكل ({deviceRequests.length})
                            </button>
                            <button
                                type="button"
                                onClick={() => setDeviceRequestFilter('pending')}
                                className={`px-2.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                                    deviceRequestFilter === 'pending'
                                        ? 'bg-amber-600 text-white shadow'
                                        : 'bg-gray-700/70 text-gray-300 hover:bg-gray-700'
                                }`}
                            >
                                معلّقة ({pendingDeviceRequestsCount})
                            </button>
                            <button
                                type="button"
                                onClick={() => setDeviceRequestFilter('approved')}
                                className={`px-2.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                                    deviceRequestFilter === 'approved'
                                        ? 'bg-emerald-600 text-white shadow'
                                        : 'bg-gray-700/70 text-gray-300 hover:bg-gray-700'
                                }`}
                            >
                                مقبولة
                            </button>
                            <button
                                type="button"
                                onClick={() => setDeviceRequestFilter('rejected')}
                                className={`px-2.5 py-2 rounded-lg text-[11px] sm:text-xs font-bold transition cursor-pointer ${
                                    deviceRequestFilter === 'rejected'
                                        ? 'bg-red-600 text-white shadow'
                                        : 'bg-gray-700/70 text-gray-300 hover:bg-gray-700'
                                }`}
                            >
                                مرفوضة
                            </button>
                        </div>
                    </div>

                    {filteredDeviceRequests.length === 0 ? (
                        <div className="text-center py-8 text-gray-400 text-sm font-bold bg-gray-900/40 rounded-2xl border border-gray-700/60">
                            لا توجد طلبات إضافة هاتف جديد في هذا التصنيف حالياً.
                        </div>
                    ) : (
                        <div className="space-y-3 max-h-[430px] overflow-y-auto custom-scrollbar pr-1">
                            {filteredDeviceRequests.map((req) => {
                                const isPending = req.status === 'pending';
                                const isApproved = req.status === 'approved';
                                const isBusy = processingRequestId === req.id;

                                return (
                                    <div
                                        key={req.id}
                                        className={`p-3.5 sm:p-4 rounded-2xl border transition flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                                            isPending
                                                ? 'bg-amber-500/10 border-amber-500/40 shadow-[0_0_15px_rgba(245,158,11,0.12)]'
                                                : isApproved
                                                    ? 'bg-emerald-500/5 border-emerald-500/25'
                                                    : 'bg-red-500/5 border-red-500/25'
                                        }`}
                                    >
                                        <div className="space-y-1.5 min-w-0 flex-1 text-right">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="font-black text-sm sm:text-base text-white">
                                                    {req.employeeName}
                                                </span>
                                                <span className="text-xs font-bold text-blue-300 bg-blue-500/15 px-2 py-0.5 rounded-md border border-blue-500/25">
                                                    @{req.username}
                                                </span>
                                                <span
                                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-black ${
                                                        isPending
                                                            ? 'bg-amber-500/25 text-amber-300 border border-amber-400/40'
                                                            : isApproved
                                                                ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/40'
                                                                : 'bg-red-500/25 text-red-300 border border-red-400/40'
                                                    }`}
                                                >
                                                    {isPending && <Clock size={12} />}
                                                    {isApproved && <CheckCircle2 size={12} />}
                                                    {!isPending && !isApproved && <XCircle size={12} />}
                                                    <span>{isPending ? 'معلّق' : isApproved ? 'مقبول' : 'مرفوض'}</span>
                                                </span>
                                            </div>

                                            <div className="text-xs text-gray-200 flex flex-wrap items-center gap-x-4 gap-y-1">
                                                <span>
                                                    <strong className="text-cyan-300">الهاتف الجديد:</strong> {req.newDeviceInfo}
                                                </span>
                                                {req.oldDeviceInfo && (
                                                    <span className="text-gray-400">
                                                        <strong>الهاتف السابق:</strong> {req.oldDeviceInfo}
                                                    </span>
                                                )}
                                            </div>

                                            <div className="text-[11px] text-gray-400 flex flex-wrap items-center gap-x-4 gap-y-1">
                                                <span dir="ltr" className="font-mono text-[10px] text-gray-400/90 truncate max-w-full">
                                                    ID: {req.newDeviceId}
                                                </span>
                                                {req.newHardwareSignature && (
                                                    <span dir="ltr" className="font-mono text-[10px] text-cyan-300/80 truncate max-w-[190px]" title={req.newHardwareSignature}>
                                                        HW: {req.newHardwareSignature.slice(0, 14)}...
                                                    </span>
                                                )}
                                                <span>
                                                    توقيت الطلب: {req.createdAt ? new Date(req.createdAt).toLocaleString('ar-EG') : '-'}
                                                </span>
                                                {req.reviewedAt && (
                                                    <span>
                                                        وقت المراجعة: {new Date(req.reviewedAt).toLocaleString('ar-EG')}
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {isPending && (
                                            <div className="flex items-center gap-2 shrink-0">
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => handleApproveDeviceRequest(req)}
                                                    className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg transition cursor-pointer"
                                                >
                                                    <CheckCircle2 size={16} />
                                                    <span>قبول</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => handleRejectDeviceRequest(req)}
                                                    className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-lg transition cursor-pointer"
                                                >
                                                    <XCircle size={16} />
                                                    <span>رفض</span>
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {/* إعدادات التطبيق العامة */}
            <div className={sectionClass}>
                <h3 className="text-lg sm:text-xl font-bold mb-4 sm:mb-6 flex items-center gap-2 text-blue-500 border-b border-gray-700 pb-3">
                    <Edit2 size={20} /> الإعدادات العامة للمنصة
                </h3>
                {/* في نسخة الهاتف: اسم التطبيق بجانب رقم الواتساب وأسفلهم نص الشريط المتحرك */}
                <div className="grid grid-cols-2 gap-2.5 sm:gap-6">
                    <div className="min-w-0">
                        <label className="block text-xs sm:text-sm font-bold mb-1.5 opacity-80 text-white truncate">اسم التطبيق (AppName)</label>
                        <input className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5`} value={localSettings.appName || ''} onChange={e => setLocalSettings({...localSettings, appName: e.target.value})} />
                    </div>
                    <div className="min-w-0">
                        <label className="block text-xs sm:text-sm font-bold mb-1.5 opacity-80 text-white truncate">رقم واتساب الدعم</label>
                        <input className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5`} placeholder="2010XXXXXXXX" value={localSettings.whatsappNumber || ''} onChange={e => setLocalSettings({...localSettings, whatsappNumber: e.target.value})} />
                    </div>
                    <div className="col-span-2 text-white min-w-0">
                        <label className="block text-xs sm:text-sm font-bold mb-1.5 opacity-80">نص الشريط المتحرك (Ticker Text)</label>
                        <div className="flex gap-2">
                            <input className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5 flex-1 min-w-0`} value={localSettings.tickerText || ''} onChange={e => setLocalSettings({...localSettings, tickerText: e.target.value})} />
                            <button 
                                onClick={() => setLocalSettings({...localSettings, tickerEnabled: !localSettings.tickerEnabled})}
                                className={`px-3 sm:px-4 rounded-lg flex items-center gap-1.5 font-bold text-xs sm:text-sm shrink-0 ${localSettings.tickerEnabled ? 'bg-green-600 text-white' : 'bg-gray-300 text-gray-700'}`}
                            >
                                {localSettings.tickerEnabled ? <ToggleRight size={18} /> : <ToggleLeft size={18} />} {localSettings.tickerEnabled ? 'مفعل' : 'معطل'}
                            </button>
                        </div>
                    </div>
                    <div className="col-span-2 text-white min-w-0">
                        <div className="flex items-center justify-between gap-2 bg-gray-900/50 border border-white/10 rounded-xl p-2.5 sm:p-3">
                            <span className="text-xs sm:text-sm font-bold opacity-90 truncate">زر مساعد الإجازات (مساعد)</span>
                            <button
                                type="button"
                                onClick={async () => {
                                    const nextVal = localSettings.showLeaveAssistant === false ? true : false;
                                    setLocalSettings(prev => ({ ...prev, showLeaveAssistant: nextVal }));
                                    try {
                                        await update(ref(db, 'settings/app'), { showLeaveAssistant: nextVal });
                                        recordActivityAction(nextVal ? 'إظهار زر مساعد الإجازات' : 'إخفاء زر مساعد الإجازات');
                                    } catch {
                                        appAlert('خطأ في حفظ إعداد زر مساعد الإجازات');
                                    }
                                }}
                                className={`px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg flex items-center gap-1.5 font-bold text-xs sm:text-sm shrink-0 transition cursor-pointer ${
                                    localSettings.showLeaveAssistant !== false
                                        ? 'bg-green-600 hover:bg-green-500 text-white'
                                        : 'bg-gray-300 hover:bg-gray-200 text-gray-800'
                                }`}
                            >
                                {localSettings.showLeaveAssistant !== false ? <ToggleRight size={18} /> : <ToggleLeft size={18} />}
                                <span>{localSettings.showLeaveAssistant !== false ? 'ظاهر' : 'مخفي'}</span>
                            </button>
                        </div>
                    </div>
                </div>
                <button onClick={saveAppSettings} className="mt-5 w-full bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-xl font-bold flex items-center justify-center gap-2 shadow-lg transition transform active:scale-95">
                    <Save size={20} /> حفظ الإعدادات العامة
                </button>
            </div>

            {/* إعدادات التطبيق (روابط التحميل والتثبيت) */}
            <div className={sectionClass}>
                <h3 className="text-lg sm:text-xl font-bold mb-4 sm:mb-6 flex items-center gap-2 text-cyan-400 border-b border-gray-700 pb-3">
                    <Smartphone size={22} /> إعدادات التطبيق
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                    <div>
                        <label className="block text-sm font-bold mb-2 opacity-80 text-white flex items-center gap-1.5">
                            <LinkIcon size={15} className="text-cyan-400" />
                            <span>أضف رابط</span>
                        </label>
                        <input
                            type="url"
                            dir="ltr"
                            placeholder="https://example.com/file.apk"
                            className={inputClass}
                            value={localSettings.appDownloadLink || ''}
                            onChange={e => setLocalSettings({ ...localSettings, appDownloadLink: e.target.value })}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-bold mb-2 opacity-80 text-white flex items-center gap-1.5">
                            <Download size={15} className="text-cyan-400" />
                            <span>لنك التطبيق</span>
                        </label>
                        <input
                            type="url"
                            dir="ltr"
                            placeholder="https://example.com/app"
                            className={inputClass}
                            value={localSettings.appStoreLink || ''}
                            onChange={e => setLocalSettings({ ...localSettings, appStoreLink: e.target.value })}
                        />
                    </div>
                </div>
                <button
                    onClick={saveAppSettings}
                    className="mt-6 w-full bg-cyan-600 hover:bg-cyan-500 text-white py-3 rounded-xl font-bold flex items-center justify-center gap-2 shadow-lg transition transform active:scale-95 cursor-pointer"
                >
                    <Save size={20} /> حفظ
                </button>
            </div>

            {/* إدارة البيانات */}
            <div className={sectionClass}>
                <h3 className="text-lg sm:text-xl font-bold mb-4 sm:mb-6 flex items-center gap-2 text-green-500 border-b border-gray-700 pb-3">
                    <Save size={20} /> إدارة البيانات (نسخ احتياطي واستعادة)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                    <button 
                        onClick={handleExportData} 
                        className="w-full bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-xl font-bold shadow-lg transition transform active:scale-95"
                    >
                        تصدير كافة البيانات (Export)
                    </button>
                    <div className="relative">
                        <input 
                            type="file" 
                            accept=".json" 
                            onChange={handleImportData} 
                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        />
                        <button className="w-full bg-orange-600 hover:bg-orange-700 text-white py-3 rounded-xl font-bold shadow-lg transition transform active:scale-95 pointer-events-none">
                            استيراد بيانات (Import)
                        </button>
                    </div>
                </div>
            </div>

            {/* إدارة الشركات والأسواق - في نسخة الهاتف تصغير مساحة الشركات المسجلة وإظهار اسم الماركت بشكل كامل مهما كان كبير */}
            <div className={sectionClass}>
                <h3 className="text-lg sm:text-xl font-bold mb-4 sm:mb-6 flex items-center gap-2 text-yellow-500 border-b border-gray-700 pb-3">
                    <Building2 size={20} /> إدارة الشركات والأسواق
                </h3>
                <div className="grid grid-cols-12 gap-2 sm:gap-6 w-full min-w-0">
                    {/* الشركات المسجلة (مصغرة ومضمومة قليلاً في الهاتف) */}
                    <div className="col-span-5 sm:col-span-5 min-w-0">
                        <h4 className="font-bold mb-2.5 sm:mb-4 text-white flex items-center gap-1 text-[11px] sm:text-base truncate">
                            <Building2 size={13} className="shrink-0 text-yellow-400"/>
                            <span className="truncate">الشركات المسجلة</span>
                        </h4>
                        <div className="flex gap-1 sm:gap-2 mb-3">
                            <input 
                                className={`${inputClass} p-1.5 sm:p-2.5 text-[10px] sm:text-sm min-w-0`} 
                                placeholder="شركة جديدة" 
                                value={newCompanyName} 
                                onChange={e => setNewCompanyName(e.target.value)} 
                            />
                            <button 
                                onClick={handleAddCompany} 
                                className="bg-green-600 hover:bg-green-700 text-white px-2 sm:px-4 rounded-lg font-bold flex items-center justify-center transition shrink-0"
                            >
                                <Plus size={15} />
                            </button>
                        </div>
                        <div className="space-y-1.5 sm:space-y-2 max-h-60 overflow-y-auto custom-scrollbar pr-0.5 sm:pr-2">
                            {companyList.map(c => (
                                <div key={c.key} className="flex justify-between items-center gap-1 bg-gray-700/50 p-1.5 sm:p-3 rounded-xl border border-gray-600 min-w-0">
                                    <span className="font-bold text-white text-[10px] sm:text-sm truncate min-w-0 flex-1" title={c.name}>{c.name}</span>
                                    <div className="flex gap-0.5 sm:gap-1 shrink-0">
                                        <button onClick={() => setEditCompanyModal(c)} className="text-blue-400 hover:bg-blue-400/10 p-1 sm:p-2 rounded-lg transition">
                                            <Edit2 size={12}/>
                                        </button>
                                        <button onClick={() => handleDeleteCompany(c.key)} className="text-red-400 hover:bg-red-400/10 p-1 sm:p-2 rounded-lg transition">
                                            <Trash2 size={12}/>
                                        </button>
                                    </div>
                                </div>
                            ))}
                            {companyList.length === 0 && <div className="text-center opacity-50 text-xs py-4">لا توجد شركات</div>}
                        </div>
                    </div>

                    {/* الأسواق المسجلة (تأخذ مساحة أوسع ويظهر اسم الماركت بشكل كامل مهما كان كبير) */}
                    <div className="col-span-7 sm:col-span-7 min-w-0">
                        <h4 className="font-bold mb-2.5 sm:mb-4 text-white flex items-center gap-1 text-xs sm:text-base truncate">
                            <MapPin size={14} className="shrink-0 text-yellow-400"/>
                            <span className="truncate">الأسواق المسجلة</span>
                        </h4>
                        <div className="flex gap-1 sm:gap-2 mb-3">
                            <input 
                                className={`${inputClass} p-1.5 sm:p-2.5 text-[11px] sm:text-sm min-w-0`} 
                                placeholder="سوق جديد" 
                                value={newMarketName} 
                                onChange={e => setNewMarketName(e.target.value)} 
                            />
                            <button 
                                onClick={handleAddMarket} 
                                className="bg-green-600 hover:bg-green-700 text-white px-2 sm:px-4 rounded-lg font-bold flex items-center justify-center transition shrink-0"
                            >
                                <Plus size={16} />
                            </button>
                        </div>
                        <div className="space-y-1.5 sm:space-y-2 max-h-60 overflow-y-auto custom-scrollbar pr-0.5 sm:pr-2">
                            {marketList.map(m => (
                                <div key={m.key} className="flex justify-between items-center gap-1.5 bg-gray-700/50 p-2 sm:p-3 rounded-xl border border-gray-600 min-w-0">
                                    <span className="font-bold text-white text-[11px] sm:text-sm whitespace-normal break-words leading-snug min-w-0 flex-1">
                                        {m.name}
                                    </span>
                                    <div className="flex gap-0.5 sm:gap-1 shrink-0">
                                        <button onClick={() => setEditMarketModal(m)} className="text-blue-400 hover:bg-blue-400/10 p-1 sm:p-2 rounded-lg transition">
                                            <Edit2 size={13}/>
                                        </button>
                                        <button onClick={() => handleDeleteMarket(m.key)} className="text-red-400 hover:bg-red-400/10 p-1 sm:p-2 rounded-lg transition">
                                            <Trash2 size={13}/>
                                        </button>
                                    </div>
                                </div>
                            ))}
                            {marketList.length === 0 && <div className="text-center opacity-50 text-xs py-4">لا توجد أسواق</div>}
                        </div>
                    </div>
                </div>
            </div>

            {/* إدارة المستخدمين */}
            <div className={sectionClass}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4 sm:mb-6 border-b border-gray-700 pb-3">
                    <h3 className="text-base sm:text-xl font-bold flex items-center gap-2 text-purple-400 min-w-0">
                        <Users size={20} className="shrink-0" />
                        <span className="truncate">إدارة حسابات وصلاحيات الموظفين</span>
                    </h3>
                    <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={() => {
                                setSelectedActivityMonth(getCurrentMonthKey());
                                setShowActivityLogModal(true);
                            }}
                            className="px-2.5 sm:px-3.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/35 border border-blue-400/40 text-blue-300 hover:text-white font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-[0_0_12px_rgba(59,130,246,0.25)] transition cursor-pointer shrink-0 active:scale-95"
                            title="عرض سجل دخول ونشاط جميع الحسابات"
                        >
                            <History size={16} className="shrink-0" />
                            <span>السجل</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowConnectedAccountsModal(true)}
                            className="px-2.5 sm:px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-400/40 text-emerald-300 hover:text-white font-black text-xs sm:text-sm flex items-center gap-1.5 shadow-[0_0_12px_rgba(16,185,129,0.25)] transition cursor-pointer shrink-0 active:scale-95"
                            title="عرض جميع الحسابات المسجلة وآخر دخول والمدة"
                        >
                            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                            <span>المتصلين</span>
                        </button>
                    </div>
                </div>
                
                {/* إضافة مستخدم جديد: في الهاتف الاسم الكامل بجانب اسم المستخدم وأسفلهم كلمة المرور بجانب الوظيفة */}
                <div className="bg-gray-700/50 p-3.5 sm:p-6 rounded-2xl mb-5 border border-gray-600">
                    <h4 className="font-bold mb-3 sm:mb-4 flex items-center gap-2 text-xs sm:text-sm text-white"><UserPlus size={16}/> إضافة موظف جديد</h4>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-4">
                        <input className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5 min-w-0`} placeholder="الاسم الكامل" value={newUser.name} onChange={e => setNewUser({...newUser, name: e.target.value})} />
                        <input className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5 min-w-0`} placeholder="اسم المستخدم" value={newUser.username} onChange={e => setNewUser({...newUser, username: e.target.value})} />
                        <input className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5 min-w-0`} type="password" placeholder="كلمة المرور" value={newUser.password} onChange={e => setNewUser({...newUser, password: e.target.value})} />
                        <select className={`${inputClass} text-xs sm:text-sm p-2 sm:p-2.5 min-w-0`} value={newUser.role} onChange={e => setNewUser({...newUser, role: e.target.value as any})}>
                            <option value="user">موظف (User)</option>
                            <option value="admin">مسؤول (Admin)</option>
                            <option value="manager">مدير (Manager)</option>
                            <option value="coordinator">منسق (Coordinator)</option>
                            <option value="supervisor">مشرف (Supervisor)</option>
                            <option value="usher">أشر (Usher)</option>
                        </select>
                    </div>
                    <button onClick={handleAddUser} className="mt-3.5 w-full bg-green-600 text-white font-bold py-2.5 rounded-lg hover:bg-green-700 transition shadow-lg text-xs sm:text-sm">إضافة الموظف</button>
                </div>

                {/* الحسابات المسجلة: أزرار الإجراءات الأساسية في سطر واحد متناسق، والضغط على اسم الموظف يفتح لوحة بيانات الهاتف وزر إعادة الضبط والمراسلة */}
                <div className="w-full overflow-hidden rounded-2xl border border-gray-700 bg-gray-900/50">
                    {/* ترويسة الجدول */}
                    <div className="grid grid-cols-12 items-center gap-1 bg-gray-700/80 px-2 sm:px-4 py-2.5 text-[11px] sm:text-sm font-black text-white">
                        <div className="hidden sm:block sm:col-span-3 text-right truncate">الاسم (اضغط للتفاصيل)</div>
                        <div className="col-span-5 sm:col-span-3 text-right truncate">المستخدم</div>
                        <div className="col-span-2 sm:col-span-2 text-center truncate">الدور</div>
                        <div className="col-span-5 sm:col-span-4 text-center truncate">الإجراءات</div>
                    </div>

                    <div className="divide-y divide-gray-700/70">
                        {displayedUsersList.map(u => {
                            const isVirtualAdmin = u.key === 'admin_root';
                            const rowKey = u.key || u.username;
                            const isExpanded = expandedAccountKey === rowKey;
                            // في الهاتف يظهر الموظف باللغة العربية في خانة المستخدم
                            const hasArabicInName = /[\u0600-\u06FF]/.test(u.name || '');
                            const hasArabicInUsername = /[\u0600-\u06FF]/.test(u.username || '');
                            const mobileArabicLabel = hasArabicInName ? u.name : (hasArabicInUsername ? u.username : (u.name || u.username));

                            return (
                                <div key={rowKey} className="w-full min-w-0">
                                    <div className="grid grid-cols-12 items-center gap-1 px-2 sm:px-4 py-2 sm:py-3 hover:bg-black/20 transition w-full min-w-0">
                                        {/* الاسم: يظهر في الكمبيوتر فقط ويفتح السطر الفرعي المنسدل أسفل الاسم */}
                                        <div className="hidden sm:block sm:col-span-3 min-w-0 text-right">
                                            <button
                                                type="button"
                                                onClick={() => setExpandedAccountKey(isExpanded ? null : rowKey)}
                                                className="font-black text-sm text-white hover:text-cyan-300 underline decoration-cyan-400/50 underline-offset-2 truncate w-full text-right cursor-pointer flex items-center gap-1"
                                                title="اضغط لعرض بيانات الهاتف وإعادة الضبط والمراسلة"
                                            >
                                                <span className="truncate">{u.name}</span>
                                                {isExpanded ? <ChevronUp size={14} className="text-cyan-400 shrink-0" /> : <ChevronDown size={14} className="text-gray-400 shrink-0" />}
                                            </button>
                                        </div>

                                        {/* المستخدم: في الهاتف يظهر باللغة العربية وعند الضغط عليه يفتح السطر الفرعي المنسدل أسفله */}
                                        <div className="col-span-5 sm:col-span-3 min-w-0 text-right">
                                            <button
                                                type="button"
                                                onClick={() => setExpandedAccountKey(isExpanded ? null : rowKey)}
                                                className="sm:hidden font-black text-xs text-white hover:text-cyan-300 underline decoration-cyan-400/50 underline-offset-2 truncate w-full text-right cursor-pointer flex items-center gap-1"
                                                title="اضغط لعرض بيانات الهاتف وإعادة الضبط والمراسلة"
                                            >
                                                <span className="truncate">{mobileArabicLabel}</span>
                                                {isExpanded ? <ChevronUp size={12} className="text-cyan-400 shrink-0" /> : <ChevronDown size={12} className="text-gray-400 shrink-0" />}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setExpandedAccountKey(isExpanded ? null : rowKey)}
                                                className="hidden sm:block text-sm text-gray-300 hover:text-cyan-300 truncate w-full text-right cursor-pointer"
                                            >
                                                {u.username}
                                            </button>
                                        </div>

                                        {/* الدور */}
                                        <div className="col-span-2 sm:col-span-2 text-center min-w-0">
                                            <span className={`inline-block px-1.5 sm:px-2 py-0.5 rounded text-[10px] sm:text-[11px] font-bold truncate max-w-full ${u.role === 'admin' ? 'bg-red-500/20 text-red-300 border border-red-500/30' : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'}`}>
                                                {getRoleLabel(u.role)}
                                            </span>
                                        </div>

                                        {/* الإجراءات الأساسية في سطر واحد متناسق */}
                                        <div className="col-span-5 sm:col-span-4 flex flex-nowrap items-center justify-center gap-0.5 sm:gap-2 min-w-0">
                                            {!isVirtualAdmin && (
                                                <button onClick={() => setRoleModal(u)} className="p-1 sm:p-2 text-purple-400 hover:bg-purple-400/10 rounded-lg transition shrink-0" title="تعديل المسمى الوظيفي">
                                                    <Edit2 size={14} className="sm:w-4 sm:h-4"/>
                                                </button>
                                            )}
                                            <button onClick={() => setPermModal(u)} className="p-1 sm:p-2 text-blue-400 hover:bg-blue-400/10 rounded-lg permission-btn transition shrink-0" title="تعديل صلاحيات الأقسام والشريط السفلي">
                                                <Shield size={14} className="sm:w-4 sm:h-4"/>
                                            </button>
                                            {!isVirtualAdmin && (
                                                <>
                                                    <button onClick={() => setPassModal({key: u.key!, name: u.name})} className="p-1 sm:p-2 text-orange-400 hover:bg-orange-400/10 rounded-lg transition shrink-0" title="تغيير كلمة المرور">
                                                        <Key size={14} className="sm:w-4 sm:h-4"/>
                                                    </button>
                                                    <button onClick={() => handleDeleteUser(u.key!)} className="p-1 sm:p-2 text-red-400 hover:bg-red-400/10 rounded-lg transition shrink-0" title="حذف الحساب">
                                                        <Trash2 size={14} className="sm:w-4 sm:h-4"/>
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    </div>

                                    {/* السطر الفرعي المنسدل عند الضغط على اسم الموظف */}
                                    {isExpanded && (
                                        <div className="bg-slate-950/75 border-t border-cyan-500/20 px-3 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs animate-in fade-in">
                                            <div className="space-y-1 text-right min-w-0">
                                                <div className="text-gray-300 font-bold flex flex-wrap items-center gap-x-3 gap-y-1">
                                                    <span>الاسم: <strong className="text-white">{u.name}</strong></span>
                                                    <span className="text-blue-300 font-mono" dir="ltr">@{u.username}</span>
                                                </div>
                                                {u.role !== 'admin' && !isVirtualAdmin && (
                                                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                                        <Smartphone size={14} className={u.boundDeviceId ? 'text-cyan-400 shrink-0' : 'text-gray-500 shrink-0'} />
                                                        <span className="text-gray-400">الهاتف المرتبط:</span>
                                                        <strong className={u.boundDeviceId ? 'text-cyan-300' : 'text-gray-400'}>
                                                            {u.boundDeviceId ? (u.boundDeviceInfo || 'هاتف مرتبط') : 'غير مرتبط بهاتف'}
                                                        </strong>
                                                        {u.boundDeviceId && (
                                                            <span dir="ltr" className="font-mono text-[10px] text-gray-400 bg-white/5 px-1.5 py-0.5 rounded">
                                                                {u.boundDeviceId.slice(0, 14)}...
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-2 shrink-0 flex-wrap">
                                                <button
                                                    type="button"
                                                    onClick={() => setNotifModal({ username: u.username, name: u.name })}
                                                    className="px-3 py-2 rounded-xl bg-green-600/20 hover:bg-green-600/35 border border-green-500/40 text-green-300 font-black text-xs flex items-center gap-1.5 transition cursor-pointer"
                                                >
                                                    <Send size={13} />
                                                    <span>إرسال رسالة</span>
                                                </button>
                                                {user.role === 'admin' && u.role !== 'admin' && !isVirtualAdmin && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleResetUserDevice(u)}
                                                        className={`px-3 py-2 rounded-xl font-black text-xs flex items-center gap-1.5 border transition cursor-pointer ${
                                                            u.boundDeviceId || u.boundHardwareSignature
                                                                ? 'bg-amber-500/20 hover:bg-amber-500/35 border-amber-500/40 text-amber-300'
                                                                : 'bg-gray-800 border-gray-700 text-gray-400 hover:bg-gray-700'
                                                        }`}
                                                    >
                                                        <RotateCcw size={13} />
                                                        <span>إعادة ضبط الهاتف</span>
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* نافذة عند الضغط على اسم الموظف تحتوي على زر إرسال رسالة */}
            {employeeActionModal && (
                <div className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-gray-900 p-5 rounded-2xl border border-white/15 w-full max-w-sm shadow-2xl space-y-4 text-right animate-in zoom-in-95">
                        <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
                            <h4 className="font-black text-base text-white">{employeeActionModal.name}</h4>
                            <button onClick={() => setEmployeeActionModal(null)} className="text-white/60 hover:text-white p-1">
                                <X size={18} />
                            </button>
                        </div>
                        <div className="text-xs text-gray-300 space-y-1">
                            <div>اسم المستخدم: <strong className="text-white">{employeeActionModal.username}</strong></div>
                            <div>المسمى الوظيفي: <strong className="text-blue-300">{getRoleLabel(employeeActionModal.role)}</strong></div>
                            {employeeActionModal.role !== 'admin' && employeeActionModal.key !== 'admin_root' && (
                                <div>
                                    الهاتف المرتبط:{' '}
                                    <strong className={employeeActionModal.boundDeviceId ? 'text-cyan-300' : 'text-gray-400'}>
                                        {employeeActionModal.boundDeviceId ? (employeeActionModal.boundDeviceInfo || 'مرتبط') : 'غير مرتبط بهاتف'}
                                    </strong>
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                const target = { username: employeeActionModal.username, name: employeeActionModal.name };
                                setEmployeeActionModal(null);
                                setNotifModal(target);
                            }}
                            className="w-full bg-green-600 hover:bg-green-500 text-white py-3 rounded-xl font-black flex items-center justify-center gap-2 shadow-lg transition cursor-pointer"
                        >
                            <Send size={17} />
                            <span>إرسال رسالة</span>
                        </button>
                        {user.role === 'admin' && employeeActionModal.role !== 'admin' && employeeActionModal.key !== 'admin_root' && (
                            <button
                                type="button"
                                onClick={async () => {
                                    const targetUser = employeeActionModal;
                                    setEmployeeActionModal(null);
                                    await handleResetUserDevice(targetUser);
                                }}
                                className="w-full bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 py-2.5 rounded-xl font-black text-xs flex items-center justify-center gap-2 transition cursor-pointer"
                            >
                                <RotateCcw size={15} />
                                <span>إعادة ضبط الهاتف</span>
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* بقية النوافذ المنبثقة (كلمة السر، التنبيهات، الصلاحيات) */}
            {roleModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-4 overflow-y-auto">
                    <div className="bg-gray-900 p-6 rounded-2xl border border-white/10 w-full max-w-sm my-auto">
                        <h4 className="font-bold mb-4 text-white">تعديل المسمى الوظيفي: {roleModal.name}</h4>
                        <select 
                            className={inputClass} 
                            value={roleModal.role} 
                            onChange={e => setRoleModal({...roleModal, role: e.target.value})}
                        >
                            <option value="user">موظف (User)</option>
                            <option value="admin">مسؤول (Admin)</option>
                            <option value="manager">مدير (Manager)</option>
                            <option value="coordinator">منسق (Coordinator)</option>
                            <option value="supervisor">مشرف (Supervisor)</option>
                            <option value="usher">أشر (Usher)</option>
                        </select>
                        <div className="flex gap-2 mt-4">
                            <button onClick={handleUpdateRole} className="flex-1 bg-purple-600 text-white py-2 rounded-lg font-bold">تحديث</button>
                            <button onClick={() => setRoleModal(null)} className="flex-1 bg-white/5 text-white py-2 rounded-lg">إلغاء</button>
                        </div>
                    </div>
                </div>
            )}

            {passModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-4 overflow-y-auto">
                    <div className="bg-gray-900 p-6 rounded-2xl border border-white/10 w-full max-w-sm my-auto">
                        <h4 className="font-bold mb-4 text-white">تغيير كلمة مرور: {passModal.name}</h4>
                        <input 
                            type="password" 
                            className={inputClass} 
                            placeholder="كلمة المرور الجديدة"
                            value={newPass}
                            onChange={e => setNewPass(e.target.value)}
                        />
                        <div className="flex gap-2 mt-4">
                            <button onClick={handleUpdatePassword} className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-bold">تحديث</button>
                            <button onClick={() => setPassModal(null)} className="flex-1 bg-white/5 text-white py-2 rounded-lg">إلغاء</button>
                        </div>
                    </div>
                </div>
            )}

            {permModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
                    <div className="bg-gray-900 p-4 sm:p-6 rounded-2xl border border-white/10 w-full max-w-xl my-auto shadow-2xl max-h-[94vh] flex flex-col">
                        <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-3 shrink-0">
                            <h4 className="font-bold text-white flex items-center gap-2 text-sm sm:text-lg">
                                <Shield className="text-blue-500" size={20}/> تعديل صلاحيات الأقسام والشريط السفلي: {permModal.name}
                            </h4>
                            <button onClick={() => setPermModal(null)} className="text-white/50 hover:text-white p-1">
                                <X size={20}/>
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto custom-scrollbar space-y-4 pr-1 pl-1">
                            {permModal.role !== 'admin' && permModal.key !== 'admin_root' && (
                                <>
                                    <div className="flex items-center justify-between gap-2 bg-white/5 p-2.5 rounded-xl text-xs">
                                        <span className="text-gray-300 font-bold">صلاحيات القائمة الجانبية:</span>
                                        <div className="flex items-center gap-2">
                                            <button 
                                                onClick={() => handleSetAllPerms(true)}
                                                className="bg-blue-600/30 hover:bg-blue-600 text-blue-300 hover:text-white px-3 py-1.5 rounded-lg font-bold transition text-xs"
                                            >
                                                تحديد الكل
                                            </button>
                                            <button 
                                                onClick={() => handleSetAllPerms(false)}
                                                className="bg-red-600/30 hover:bg-red-600 text-red-300 hover:text-white px-3 py-1.5 rounded-lg font-bold transition text-xs"
                                            >
                                                إلغاء تحديد الكل
                                            </button>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                        {ALL_SIDE_TABS.map(item => {
                                            const isEnabled = item.key === 'showUpdates'
                                                ? (permModal.permissions as any)?.showUpdates !== false
                                                : !!(permModal.permissions as any)?.[item.key];
                                            return (
                                                <button 
                                                    key={item.key} 
                                                    onClick={() => toggleUserPerm(item.key as any)}
                                                    className={`p-2.5 sm:p-3 rounded-xl border text-xs sm:text-sm font-bold flex justify-between items-center transition cursor-pointer select-none active:scale-[0.98] ${ isEnabled ? 'bg-blue-600/20 border-blue-500 text-white shadow-sm' : 'bg-white/5 border-white/5 text-white/40 hover:bg-white/10 hover:text-white/70'}`}
                                                >
                                                    <span className="truncate">{item.label}</span>
                                                    {isEnabled ? <ToggleRight size={22} className="text-blue-400 shrink-0"/> : <ToggleLeft size={22} className="shrink-0 text-white/30"/>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </>
                            )}

                            {/* التحكم في أزرار الشريط السفلي لنسخة الهاتف (إظهار/إخفاء + ترتيب من اليمين إلى اليسار) */}
                            <div className="border-t border-white/10 pt-3 space-y-2.5">
                                <div className="flex items-center justify-between">
                                    <h5 className="font-black text-xs sm:text-sm text-cyan-300 flex items-center gap-1.5">
                                        <Smartphone size={16} className="text-cyan-400" />
                                        <span>أزرار الشريط السفلي في الهاتف (من اليمين إلى اليسار):</span>
                                    </h5>
                                    <span className="text-[10px] text-gray-400 font-bold">إظهار / إخفاء وترتيب</span>
                                </div>

                                <div className="space-y-1.5">
                                    {getModalBottomBarList(permModal).map((btnItem, idx, arr) => {
                                        const hidden = isBottomBarItemHidden(permModal, btnItem.id);
                                        return (
                                            <div
                                                key={btnItem.id}
                                                className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border transition ${
                                                    !hidden
                                                        ? 'bg-cyan-950/30 border-cyan-500/40 text-white'
                                                        : 'bg-white/5 border-white/10 text-gray-400 opacity-60'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span className="w-6 h-6 rounded-lg bg-cyan-500/20 border border-cyan-500/30 text-cyan-300 text-[11px] font-black flex items-center justify-center shrink-0">
                                                        {idx + 1}
                                                    </span>
                                                    <span className="font-bold text-xs sm:text-sm truncate">{btnItem.label}</span>
                                                </div>

                                                <div className="flex items-center gap-1 shrink-0">
                                                    <button
                                                        type="button"
                                                        disabled={idx === 0}
                                                        onClick={() => moveBottomBarItemOrder(idx, 'right')}
                                                        className="px-2 py-1 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-30 text-white text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                                        title="تحريك لليمين (قبل)"
                                                    >
                                                        <ArrowRight size={12} />
                                                        <span>يمين</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={idx === arr.length - 1}
                                                        onClick={() => moveBottomBarItemOrder(idx, 'left')}
                                                        className="px-2 py-1 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-30 text-white text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                                        title="تحريك لليسار (بعد)"
                                                    >
                                                        <span>يسار</span>
                                                        <ArrowLeft size={12} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => toggleBottomBarItemVisibility(btnItem.id)}
                                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-black flex items-center gap-1 cursor-pointer transition ${
                                                            !hidden
                                                                ? 'bg-emerald-600/30 text-emerald-300 border border-emerald-500/40'
                                                                : 'bg-red-600/20 text-red-300 border border-red-500/30'
                                                        }`}
                                                    >
                                                        {!hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                                                        <span>{!hidden ? 'يظهر' : 'مخفي'}</span>
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        <div className="text-[11px] text-blue-300/80 my-3 bg-blue-950/40 border border-blue-500/20 p-2.5 rounded-xl flex items-center gap-2 shrink-0">
                            <span>⚡</span>
                            <span>يتم حفظ وتفعيل الصلاحيات وترتيب الشريط السفلي(من اليمين إلى اليسار) للحساب لحظياً وفورياً.</span>
                        </div>

                        <div className="flex gap-2 shrink-0">
                            <button onClick={handleUpdatePermissions} className="flex-1 bg-blue-600 hover:bg-blue-500 text-white py-2.5 sm:py-3 rounded-xl font-bold shadow-lg active:scale-95 transition cursor-pointer text-sm">
                                حفظ وإغلاق
                            </button>
                            <button onClick={() => setPermModal(null)} className="flex-1 bg-white/5 hover:bg-white/10 text-white py-2.5 sm:py-3 rounded-xl cursor-pointer transition text-sm">
                                إلغاء
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {notifModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-4 overflow-y-auto">
                    <div className="bg-gray-900 p-6 rounded-2xl border border-white/10 w-full max-w-sm my-auto">
                        <h4 className="font-bold mb-4 text-white">إرسال رسالة تنبيه إلى: {notifModal.name}</h4>
                        <textarea 
                            className={`${inputClass} min-h-[100px] mb-4`}
                            placeholder="اكتب رسالتك هنا..."
                            value={notifMsg}
                            onChange={e => setNotifMsg(e.target.value)}
                        />
                        <div className="flex gap-2">
                            <button onClick={handleSendNotif} className="flex-1 bg-green-600 text-white py-2 rounded-lg font-bold flex items-center justify-center gap-2">
                                <Send size={16}/> إرسال الآن
                            </button>
                            <button onClick={() => setNotifModal(null)} className="flex-1 bg-white/5 text-white py-2 rounded-lg">إلغاء</button>
                        </div>
                    </div>
                </div>
            )}

            {editCompanyModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-4 overflow-y-auto">
                    <div className="bg-gray-900 p-6 rounded-2xl border border-white/10 w-full max-w-sm my-auto">
                        <h4 className="font-bold mb-4 text-white">تعديل اسم الشركة</h4>
                        <input 
                            type="text" 
                            className={inputClass} 
                            placeholder="اسم الشركة"
                            value={editCompanyModal.name}
                            onChange={e => setEditCompanyModal({...editCompanyModal, name: e.target.value})}
                        />
                        <div className="flex gap-2 mt-4">
                            <button onClick={handleUpdateCompany} className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-bold">تحديث</button>
                            <button onClick={() => setEditCompanyModal(null)} className="flex-1 bg-white/5 text-white py-2 rounded-lg">إلغاء</button>
                        </div>
                    </div>
                </div>
            )}

            {editMarketModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-4 overflow-y-auto">
                    <div className="bg-gray-900 p-6 rounded-2xl border border-white/10 w-full max-w-sm my-auto">
                        <h4 className="font-bold mb-4 text-white">تعديل اسم السوق</h4>
                        <input 
                            type="text" 
                            className={inputClass} 
                            placeholder="اسم السوق"
                            value={editMarketModal.name}
                            onChange={e => setEditMarketModal({...editMarketModal, name: e.target.value})}
                        />
                        <div className="flex gap-2 mt-4">
                            <button onClick={handleUpdateMarket} className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-bold">تحديث</button>
                            <button onClick={() => setEditMarketModal(null)} className="flex-1 bg-white/5 text-white py-2 rounded-lg">إلغاء</button>
                        </div>
                    </div>
                </div>
            )}

            {/* نافذة سجل دخول ونشاط الحسابات ("السجل") */}
            {showActivityLogModal && (() => {
                const formatMonthLabel = (ym: string) => {
                    const [yr, mo] = ym.split('-').map(Number);
                    const arMonths = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
                    if (!yr || !mo || mo < 1 || mo > 12) return ym;
                    return `${arMonths[mo - 1]} ${yr} (${ym})`;
                };

                const accountFilterMap = new Map<string, string>();
                displayedUsersList.forEach(u => {
                    const uname = typeof u?.username === 'string' ? u.username.trim() : '';
                    if (uname && uname !== 'all' && !accountFilterMap.has(uname)) {
                        accountFilterMap.set(uname, `${u.name || uname} (${uname})`);
                    }
                });
                activitySessions.forEach(s => {
                    const uname = typeof s?.username === 'string' ? s.username.trim() : '';
                    if (uname && uname !== 'all' && !accountFilterMap.has(uname)) {
                        accountFilterMap.set(uname, `${s.employeeName || uname} (${uname})`);
                    }
                });
                const uniqueAccountFilters = Array.from(accountFilterMap.entries());

                const userFilteredSessions = selectedActivityUserFilter.length === 0
                    ? activitySessions
                    : activitySessions.filter(s => selectedActivityUserFilter.includes(s.username));

                const renderSessionCard = (sess: UserActivitySession) => {
                    const actionsList = Array.isArray(sess.actions) ? sess.actions : [];
                    const effectiveDurationSec = (sess.status === 'active' && sess.loginAt > 0)
                        ? Math.max(sess.durationSeconds || 0, Math.round((nowTick - sess.loginAt) / 1000))
                        : (sess.durationSeconds || 0);
                    const cleanUsername = String(sess.username || '').replace(/^@+/, '');
                    const dayAndDate = `${sess.dayName ? `${sess.dayName} ` : ''}${sess.dateStr || ''}`.trim();

                    return (
                        <div
                            key={sess.id}
                            className="bg-slate-900/90 border border-blue-500/25 rounded-2xl p-2.5 sm:p-3.5 space-y-2 text-right shadow-md overflow-x-hidden w-full min-w-0"
                        >
                            {/* سطر واحد كامل بدون تمرير أفقي: اسم المستخدم بدون @ + اليوم والتاريخ + ساعة الدخول + المدة */}
                            <div className="grid grid-cols-[1fr_1.35fr_0.85fr_1fr] items-center gap-1 sm:gap-2 pb-2 border-b border-white/10 w-full min-w-0">
                                <span
                                    dir="ltr"
                                    className="font-mono font-black text-[10px] sm:text-xs text-cyan-300 truncate text-right"
                                    title={cleanUsername}
                                >
                                    {cleanUsername}
                                </span>
                                <span
                                    className="text-[10px] sm:text-xs font-bold text-white truncate text-center"
                                    title={dayAndDate}
                                >
                                    {dayAndDate || '-'}
                                </span>
                                <span
                                    className="text-[10px] sm:text-xs font-bold text-blue-300 truncate text-center"
                                    title={sess.loginTimeStr || '-'}
                                >
                                    {sess.loginTimeStr || '-'}
                                </span>
                                <span
                                    className="text-[10px] sm:text-xs font-black text-amber-300 truncate text-left"
                                    title={formatDurationArabic(effectiveDurationSec)}
                                >
                                    {formatDurationArabic(effectiveDurationSec)}
                                </span>
                            </div>

                            {/* الإجراءات أسفل السطر الرئيسي */}
                            <div className="space-y-1.5 pt-0.5 min-w-0">
                                <div className="text-[11px] font-black text-blue-300 flex items-center gap-1.5">
                                    <Activity size={13} className="shrink-0" />
                                    <span>الإجراءات ({actionsList.length}):</span>
                                </div>
                                {actionsList.length === 0 ? (
                                    <div className="text-[11px] text-gray-400 bg-black/25 px-3 py-1.5 rounded-xl border border-white/5">
                                        تسجيل دخول وتصفح بدون تعديلات مسجلة
                                    </div>
                                ) : (
                                    <div className="flex flex-wrap gap-1.5">
                                        {actionsList.map((act, aIdx) => (
                                            <span
                                                key={`${sess.id}_act_${aIdx}`}
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-600/15 border border-blue-400/30 text-[11px] font-bold text-blue-100 break-words"
                                            >
                                                <span>{act.label}</span>
                                                {act.timeStr && (
                                                    <span className="text-[10px] text-cyan-300/80 font-normal">({act.timeStr})</span>
                                                )}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                };

                return (
                    <div className="fixed inset-0 z-[9999] bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 overflow-y-auto overflow-x-hidden">
                        <div className="bg-gray-900 border border-blue-500/40 shadow-[0_0_30px_rgba(59,130,246,0.3)] w-full max-w-4xl rounded-3xl p-3.5 sm:p-6 text-white flex flex-col max-h-[92vh] my-auto text-right animate-in zoom-in-95">
                            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10 shrink-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    <History className="text-blue-400 shrink-0" size={22} />
                                    <div className="min-w-0">
                                        <h3 className="font-black text-sm sm:text-xl text-white truncate">سجل دخول ونشاط الحسابات</h3>
                                        <p className="text-[10px] sm:text-[11px] text-blue-300/80 font-bold truncate">متابعة جلسات الحسابات والإجراءات المسجلة</p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowActivityLogModal(false);
                                            setShowConnectedAccountsModal(true);
                                        }}
                                        className="px-2.5 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-400/40 text-emerald-300 hover:text-white font-black text-xs flex items-center gap-1.5 transition cursor-pointer"
                                    >
                                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                                        <span>المتصلين</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setShowActivityLogModal(false)}
                                        className="p-2 rounded-full bg-white/5 hover:bg-white/15 text-white/70 hover:text-white transition cursor-pointer shrink-0"
                                    >
                                        <X size={20} />
                                    </button>
                                </div>
                            </div>

                            {/* فلاتر الشهر والحساب (قائمتين منسدلتين بحد أقصى في السطر) */}
                            <div className="grid grid-cols-2 gap-2 mt-3 shrink-0">
                                <div className="min-w-0">
                                    <label className="block text-[11px] font-bold text-gray-400 mb-1 truncate">اختيار الشهر</label>
                                    <select
                                        value={selectedActivityMonth}
                                        onChange={(e) => setSelectedActivityMonth(e.target.value)}
                                        className="w-full min-h-[44px] p-2.5 rounded-xl bg-gray-800 text-white border border-white/15 text-base sm:text-sm font-bold outline-none cursor-pointer"
                                    >
                                        {activityMonths.map((ym) => (
                                            <option key={ym} value={ym}>{formatMonthLabel(ym)}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="min-w-0">
                                    <label className="block text-[11px] font-bold text-gray-400 mb-1 truncate">الحساب / الموظف</label>
                                    <MultiSelectDropdown
                                        options={uniqueAccountFilters.map(([uname, label]) => ({ value: uname, label }))}
                                        selected={selectedActivityUserFilter}
                                        onChange={setSelectedActivityUserFilter}
                                        allLabel={`جميع الحسابات (${userFilteredSessions.length})`}
                                        buttonClassName="w-full min-h-[44px] p-2.5 rounded-xl bg-gray-800 text-white border border-white/15 text-base sm:text-sm font-bold outline-none cursor-pointer flex items-center justify-between gap-2"
                                    />
                                </div>
                            </div>

                            {/* محتوى السجل */}
                            <div className="mt-3 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar space-y-2.5 pr-0.5 pl-0.5">
                                {loadingActivityLogs ? (
                                    <div className="text-center py-12 text-blue-300 font-bold text-sm">
                                        جاري تحميل سجل الشهر...
                                    </div>
                                ) : userFilteredSessions.length === 0 ? (
                                    <div className="text-center py-10 text-gray-400 text-sm font-bold bg-gray-800/40 rounded-2xl border border-white/10">
                                        لا توجد جلسات مسجلة في هذا الشهر
                                    </div>
                                ) : (
                                    userFilteredSessions.map(renderSessionCard)
                                )}
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* نافذة المتصلين: جميع الحسابات المسجلة مع تاريخ آخر دخول والمدة محدثة */}
            {showConnectedAccountsModal && (() => {
                const formatElapsedUpdated = (ts: number, isOnline: boolean): string => {
                    if (!ts || isNaN(ts) || ts <= 0) return 'لم يسجل دخول بعد';
                    const diffMs = Math.max(0, nowTick - ts);
                    const totalMinutes = Math.floor(diffMs / 60000);
                    const totalHours = Math.floor(totalMinutes / 60);
                    const days = Math.floor(totalHours / 24);
                    const remHours = totalHours % 24;
                    const remMinutes = totalMinutes % 60;
                    const prefix = isOnline ? 'متصل منذ ' : 'منذ ';
                    if (days > 0) {
                        const dayWord = days === 1 ? 'يوم' : days === 2 ? 'يومين' : days <= 10 ? 'أيام' : 'يوم';
                        return remHours > 0 ? `${prefix}${days} ${dayWord} و ${remHours} ساعة` : `${prefix}${days} ${dayWord}`;
                    }
                    if (totalHours > 0) {
                        return remMinutes > 0 ? `${prefix}${totalHours} ساعة و ${remMinutes} د` : `${prefix}${totalHours} ساعة`;
                    }
                    if (totalMinutes > 0) {
                        return `${prefix}${totalMinutes} دقيقة`;
                    }
                    return isOnline ? 'متصل الآن' : 'منذ أقل من دقيقة';
                };

                const formatLastLoginDateTime = (ts: number): string => {
                    if (!ts || isNaN(ts) || ts <= 0) return 'غير مسجل';
                    try {
                        return new Date(ts).toLocaleString('ar-EG', {
                            weekday: 'short',
                            year: 'numeric',
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: true
                        });
                    } catch {
                        return '-';
                    }
                };

                const latestSessionByUser = new Map<string, UserActivitySession>();
                connectedMonthSessions.forEach((s) => {
                    const key = String(s.username || '').trim().toLowerCase();
                    if (!key) return;
                    const prev = latestSessionByUser.get(key);
                    if (!prev || s.loginAt > prev.loginAt) {
                        latestSessionByUser.set(key, s);
                    }
                });

                const rows = displayedUsersList
                    .filter((u) => !u.isArchived)
                    .map((u) => {
                        const uname = String(u.username || '').trim();
                        const safeKey = uname.replace(/[.#$/[\]]/g, '_');
                        const statusEntry =
                            statusMap[safeKey] ||
                            statusMap[uname] ||
                            Object.values(statusMap).find(
                                (st: any) => st && String(st.username || '').trim().toLowerCase() === uname.toLowerCase()
                            );
                        const isOnline = Boolean(statusEntry?.online);
                        const latestSess = latestSessionByUser.get(uname.toLowerCase());
                        const statusTs = isOnline
                            ? Number(statusEntry?.connectedAt || statusEntry?.lastSeen) || 0
                            : Number(statusEntry?.lastSeen) || 0;
                        const lastLoginTs = statusTs || (latestSess?.loginAt || 0);

                        return {
                            key: u.key || uname,
                            name: u.name || uname,
                            username: uname.replace(/^@+/, ''),
                            role: u.role,
                            isOnline,
                            lastLoginTs,
                            lastLoginLabel: formatLastLoginDateTime(lastLoginTs),
                            durationLabel: formatElapsedUpdated(lastLoginTs, isOnline)
                        };
                    })
                    .sort((a, b) => {
                        if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
                        return b.lastLoginTs - a.lastLoginTs || a.name.localeCompare(b.name, 'ar');
                    });

                const onlineCount = rows.filter(r => r.isOnline).length;

                return (
                    <div className="fixed inset-0 z-[9999] bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 overflow-y-auto overflow-x-hidden">
                        <div className="bg-gray-900 border border-emerald-500/40 shadow-[0_0_30px_rgba(16,185,129,0.25)] w-full max-w-4xl rounded-3xl p-3.5 sm:p-6 text-white flex flex-col max-h-[92vh] my-auto overflow-hidden text-right animate-in zoom-in-95">
                            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10 shrink-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="w-3 h-3 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.8)] animate-pulse shrink-0" />
                                    <div className="min-w-0">
                                        <h3 className="font-black text-base sm:text-xl text-white truncate">المتصلين والحسابات المسجلة</h3>
                                        <p className="text-[11px] text-emerald-300/80 font-bold truncate">
                                            متصل الآن: {onlineCount} من أصل {rows.length} حساب (تحديث تلقائي مستمر)
                                        </p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowConnectedAccountsModal(false)}
                                    className="p-2 rounded-full bg-white/5 hover:bg-white/15 text-white/70 hover:text-white transition cursor-pointer shrink-0"
                                >
                                    <X size={20} />
                                </button>
                            </div>

                            <div className="mt-3 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar space-y-2 pr-0.5 pl-0.5">
                                {rows.length === 0 ? (
                                    <div className="text-center py-10 text-gray-400 text-sm font-bold bg-gray-800/40 rounded-2xl border border-white/10">
                                        لا توجد حسابات مسجلة حالياً
                                    </div>
                                ) : (
                                    rows.map((acc) => (
                                        <div
                                            key={acc.key}
                                            className={`rounded-2xl p-3 border transition w-full min-w-0 ${
                                                acc.isOnline
                                                    ? 'bg-emerald-950/30 border-emerald-500/40'
                                                    : 'bg-slate-900/80 border-white/10'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-2 min-w-0">
                                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                                    <span
                                                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                                                            acc.isOnline
                                                                ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.85)]'
                                                                : 'bg-gray-500'
                                                        }`}
                                                    />
                                                    <span className="font-black text-xs sm:text-sm text-white truncate">{acc.name}</span>
                                                    <span dir="ltr" className="font-mono text-[10px] sm:text-xs text-cyan-300 truncate shrink-0">
                                                        {acc.username}
                                                    </span>
                                                </div>
                                                <span
                                                    className={`text-[10px] sm:text-xs font-black whitespace-nowrap shrink-0 px-2 py-0.5 rounded-lg border ${
                                                        acc.isOnline
                                                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35'
                                                            : 'bg-white/5 text-amber-300 border-white/10'
                                                    }`}
                                                >
                                                    {acc.durationLabel}
                                                </span>
                                            </div>
                                            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-gray-300 border-t border-white/5 pt-1.5">
                                                <span className="text-gray-400 flex items-center gap-1 shrink-0">
                                                    <Clock size={12} className="text-blue-400 shrink-0" />
                                                    <span>تاريخ آخر دخول:</span>
                                                </span>
                                                <span className="font-bold text-blue-200 truncate">{acc.lastLoginLabel}</span>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </div>
                );
            })()}
        </div>
    );
};

export default React.memo(Settings);
