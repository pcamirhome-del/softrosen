import { onCachedValue } from "../firebaseCache";

import React, { useState, useEffect, useMemo } from 'react';
import { db } from '../firebase';
import { ref, onValue, set } from "firebase/database";
import { User, AppSettings } from '../types';
import { 
    ShoppingCart, FileText, PackagePlus, ClipboardList, 
    TrendingUp, BarChart2, Settings as SettingsIcon, CalendarOff, CalendarCheck,
    Users, Circle, BookOpen, MessageSquareQuote, UserCheck,
    Move, Save, ChevronUp, ChevronDown, GripVertical, PhoneCall, X, Sparkles
} from 'lucide-react';
import { CURRENT_APP_VERSION } from '../data/appUpdates';
import { appAlert } from '../utils/dialog';

interface SidebarProps {
    currentView: string;
    setView: (view: string) => void;
    user: User;
    theme: string;
    containerClass: string;
    settings: AppSettings;
    onClose?: () => void;
    pendingDeviceRequestsCount?: number;
    pendingLeaveRequestsCount?: number;
}

interface UserStatus {
    username: string;
    name: string;
    online: boolean;
    lastSeen: number;
    connectedAt?: number;
}

const normalizePresenceName = (val: string): string =>
    (val || '')
        .trim()
        .toLowerCase()
        .replace(/[أإآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/\s+/g, ' ');

const formatPresenceDuration = (sinceTs: number, nowTs: number, isOnline: boolean): string => {
    if (!sinceTs || isNaN(sinceTs) || sinceTs <= 0) {
        return isOnline ? 'متصل الآن' : '';
    }
    const diffMs = Math.max(0, nowTs - sinceTs);
    const totalMinutes = Math.floor(diffMs / 60000);
    const totalHours = Math.floor(totalMinutes / 60);
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    const remMinutes = totalMinutes % 60;
    const prefix = isOnline ? 'متصل منذ ' : 'منذ ';

    if (days > 0) {
        const dayWord = days === 1 ? 'يوم' : days === 2 ? 'يومين' : days <= 10 ? 'أيام' : 'يوم';
        return remHours > 0 ? `${prefix}${days} ${dayWord} و ${remHours} س` : `${prefix}${days} ${dayWord}`;
    }
    if (totalHours > 0) {
        return remMinutes > 0 ? `${prefix}${totalHours} س و ${remMinutes} د` : `${prefix}${totalHours} ساعة`;
    }
    if (totalMinutes > 0) {
        return `${prefix}${totalMinutes} د`;
    }
    return isOnline ? 'متصل الآن' : 'منذ لحظات';
};

const Sidebar: React.FC<SidebarProps> = ({ currentView, setView, user, theme, containerClass, settings, onClose, pendingDeviceRequestsCount = 0, pendingLeaveRequestsCount = 0 }) => {
    const [statusMap, setStatusMap] = useState<Record<string, any>>({});
    const [registeredUsersMap, setRegisteredUsersMap] = useState<Record<string, User>>({});
    const [usersLoaded, setUsersLoaded] = useState<boolean>(false);
    const [nowTick, setNowTick] = useState<number>(() => Date.now());
    const [itemsOrder, setItemsOrder] = useState<string[]>([]);
    const [isReordering, setIsReordering] = useState<boolean>(false);
    const [hasReorderChanges, setHasReorderChanges] = useState<boolean>(false);
    const [isSavingOrder, setIsSavingOrder] = useState<boolean>(false);
    const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

    const defaultItems = [
        { id: 'sales', label: 'المبيعات اليومية', icon: ShoppingCart, permissionKey: 'showDailySales' },
        { id: 'salesLog', label: 'سجل المبيعات', icon: FileText, permissionKey: 'showSalesLog' },
        { id: 'inventoryReg', label: 'تسجيل المخزون', icon: PackagePlus, permissionKey: 'showInventoryReg' },
        { id: 'inventoryLog', label: 'سجل المخزون', icon: ClipboardList, permissionKey: 'showInventoryLog' },
        { id: 'competitorPrices', label: 'أسعار المنافسين', icon: TrendingUp, permissionKey: 'showCompetitorPrices' },
        { id: 'competitorReports', label: 'تقارير المنافسين', icon: BarChart2, permissionKey: 'showCompetitorReports' },
        { id: 'productsRegistry', label: 'سجل المنتجات', icon: BookOpen, permissionKey: 'showProductsRegistry' },
        { id: 'customerFeedback', label: 'الشكاوي و المقترحات', icon: MessageSquareQuote, permissionKey: 'showCustomerFeedback' },
        { id: 'leaveBalance', label: 'رصيد الإجازات', icon: CalendarOff, permissionKey: 'showLeaveBalance' },
        { id: 'leaveRequests', label: 'طلبات الإجازات', icon: CalendarCheck, permissionKey: 'showLeaveRequests' },
        { id: 'attendance', label: 'الحضور والانصراف', icon: UserCheck, permissionKey: 'showAttendance' },
        { id: 'branchNumbers', label: 'أرقام الفروع', icon: PhoneCall, permissionKey: 'showBranchNumbers' },
        { id: 'employees', label: 'الموظفين', icon: Users, permissionKey: 'showEmployees' },
        { id: 'updates', label: 'التحديثات', icon: Sparkles, permissionKey: 'showUpdates' },
        { id: 'settings', label: 'الإعدادات', icon: SettingsIcon, permissionKey: 'showSettings' },
    ];

    useEffect(() => {
        const orderRef = ref(db, 'settings/sidebarOrder');
        const unsub = onCachedValue(orderRef, 'settings_sidebarOrder', (snapshot) => {
            if (snapshot.exists()) {
                const val = snapshot.val();
                if (Array.isArray(val) && val.length > 0) {
                    setItemsOrder(val);
                    return;
                }
            }
            try {
                const local = localStorage.getItem('softrose_sidebar_order');
                if (local) {
                    const parsed = JSON.parse(local);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        setItemsOrder(parsed);
                        return;
                    }
                }
            } catch {}
            setItemsOrder(defaultItems.map(i => i.id));
        });
        return () => unsub();
    }, []);

    useEffect(() => {
        if (user.role !== 'admin') return;
        const statusRef = ref(db, 'status');
        const usersRef = ref(db, 'users');

        const unsubStatus = onCachedValue(statusRef, 'status', (snapshot) => {
            setStatusMap(snapshot.exists() ? (snapshot.val() || {}) : {});
        });

        const unsubUsers = onCachedValue(usersRef, 'users', (snapshot) => {
            setRegisteredUsersMap(snapshot.exists() ? (snapshot.val() || {}) : {});
            setUsersLoaded(true);
        });

        const intervalId = window.setInterval(() => {
            setNowTick(Date.now());
        }, 60000);

        return () => {
            unsubStatus();
            unsubUsers();
            window.clearInterval(intervalId);
        };
    }, [user.role]);

    const onlineUsers = useMemo<UserStatus[]>(() => {
        if (user.role !== 'admin' || !usersLoaded) return [];

        const bySafeKey = new Map<string, User>();
        const byLowerUsername = new Map<string, User>();

        (Object.values(registeredUsersMap) as User[]).forEach((u) => {
            if (!u || typeof u !== 'object' || u.isArchived) return;
            const uname = String(u.username || '').trim();
            if (!uname) return;
            const safeKey = uname.replace(/[.#$/[\]]/g, '_');
            bySafeKey.set(safeKey, u);
            byLowerUsername.set(uname.toLowerCase(), u);
        });

        const dedupByName = new Map<string, UserStatus>();

        Object.keys(statusMap).forEach((key) => {
            const entry = statusMap[key];
            if (!entry || typeof entry !== 'object') return;

            const rawUsername = String(entry.username || key).trim();
            const safeRawKey = rawUsername.replace(/[.#$/[\]]/g, '_');

            const matchedUser =
                bySafeKey.get(key) ||
                bySafeKey.get(safeRawKey) ||
                byLowerUsername.get(rawUsername.toLowerCase()) ||
                byLowerUsername.get(key.toLowerCase());

            // إظهار من لهم حساب مسجل فعلي فقط (باستثناء حساب المدير الأساسي admin عند الحاجة)
            const isSystemAdmin =
                rawUsername.toLowerCase() === 'admin' || key.toLowerCase() === 'admin';
            if (!matchedUser && !isSystemAdmin) return;

            const displayName = (matchedUser?.name || entry.name || rawUsername).trim();
            const normName = normalizePresenceName(displayName);

            // إخفاء أحمد (احمد) وأي أسماء غير صالحة
            if (!normName || normName === 'احمد' || normName === 'ahmed') return;

            const candidate: UserStatus = {
                username: matchedUser?.username || rawUsername,
                name: displayName,
                online: Boolean(entry.online),
                lastSeen: Number(entry.lastSeen) || 0,
                connectedAt: Number(entry.connectedAt) || undefined
            };

            const existing = dedupByName.get(normName);
            if (!existing) {
                dedupByName.set(normName, candidate);
            } else {
                const candidatePriority = (candidate.online ? 1 : 0) - (existing.online ? 1 : 0);
                if (candidatePriority > 0 || (candidatePriority === 0 && candidate.lastSeen > existing.lastSeen)) {
                    dedupByName.set(normName, candidate);
                }
            }
        });

        return Array.from(dedupByName.values()).sort((a, b) => {
            if (a.online === b.online) {
                return a.name.localeCompare(b.name, 'ar');
            }
            return a.online ? -1 : 1;
        });
    }, [user.role, usersLoaded, statusMap, registeredUsersMap]);

    const effectiveItemsOrder = useMemo(() => {
        if (!itemsOrder || itemsOrder.length === 0) {
            return defaultItems.map(i => i.id);
        }
        const nextOrder = [...itemsOrder];
        if (!nextOrder.includes('leaveRequests')) {
            const leaveIdx = nextOrder.indexOf('leaveBalance');
            if (leaveIdx !== -1) {
                nextOrder.splice(leaveIdx + 1, 0, 'leaveRequests');
            } else {
                nextOrder.push('leaveRequests');
            }
        }
        if (!nextOrder.includes('updates')) {
            const settingsIdx = nextOrder.indexOf('settings');
            if (settingsIdx !== -1) {
                nextOrder.splice(settingsIdx, 0, 'updates');
            } else {
                nextOrder.push('updates');
            }
        }
        return nextOrder;
    }, [itemsOrder]);

    const sortedAllItems = useMemo(() => [...defaultItems].sort((a, b) => {
        const posA = effectiveItemsOrder.indexOf(a.id);
        const posB = effectiveItemsOrder.indexOf(b.id);
        const effectiveA = posA === -1 ? 999 : posA;
        const effectiveB = posB === -1 ? 999 : posB;
        return effectiveA - effectiveB;
    }), [effectiveItemsOrder]);

    const menuItems = useMemo(() => sortedAllItems.filter(item => {
        if (item.id === 'leaveRequests') {
            return user.role === 'admin';
        }
        if (user.role === 'admin') return true;
        const perms = (user.permissions || {}) as any;
        const pKey = item.permissionKey;
        if (pKey && perms[pKey] !== undefined) {
            return perms[pKey] === true;
        }
        if (item.id === 'sales' || item.id === 'salesLog' || item.id === 'competitorPrices') {
            return !!perms[pKey];
        }
        if (item.id === 'employees' || item.id === 'settings') {
            return false;
        }
        return true;
    }), [sortedAllItems, user.role, user.permissions]);

    const moveMenuItem = (fromIdx: number, toIdx: number) => {
        if (toIdx < 0 || toIdx >= menuItems.length) return;
        const newMenuItems = [...menuItems];
        const [moved] = newMenuItems.splice(fromIdx, 1);
        newMenuItems.splice(toIdx, 0, moved);

        const newOrderedIds = newMenuItems.map(m => m.id);
        defaultItems.forEach(item => {
            if (!newOrderedIds.includes(item.id)) {
                newOrderedIds.push(item.id);
            }
        });
        setItemsOrder(newOrderedIds);
        setHasReorderChanges(true);
    };

    const handleDragStart = (e: React.DragEvent, index: number) => {
        if (!isReordering) return;
        setDraggedIndex(index);
        e.dataTransfer.setData('text/plain', String(index));
        e.dataTransfer.effectAllowed = 'move';
    };

    const handleDragOver = (e: React.DragEvent) => {
        if (!isReordering) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
    };

    const handleDrop = (e: React.DragEvent, targetIndex: number) => {
        if (!isReordering) return;
        e.preventDefault();
        if (draggedIndex !== null && draggedIndex !== targetIndex) {
            moveMenuItem(draggedIndex, targetIndex);
        }
        setDraggedIndex(null);
    };

    const handleSaveSidebarOrder = async () => {
        try {
            setIsSavingOrder(true);
            await set(ref(db, 'settings/sidebarOrder'), itemsOrder);
            localStorage.setItem('softrose_sidebar_order', JSON.stringify(itemsOrder));
            setHasReorderChanges(false);
            setIsReordering(false);
            appAlert('تم حفظ ترتيب القائمة الجانبية بنجاح!');
        } catch (err) {
            console.error('Failed to save sidebar order', err);
            appAlert('حدث خطأ أثناء حفظ الترتيب');
        } finally {
            setIsSavingOrder(false);
        }
    };

    const getButtonClass = (isActive: boolean) => {
        const base = "w-full flex items-center gap-3 md:gap-4 px-3 md:px-4 py-2 md:py-3.5 rounded-xl transition-all duration-200 font-bold mb-0.5 md:mb-1 border ";
        if (isActive) {
            return (
                base +
                "bg-blue-600/80 text-white border-blue-400/50 shadow-[0_0_15px_rgba(59,130,246,0.4)] " +
                "group-hover/nav:bg-blue-900/40 group-hover/nav:border-transparent group-hover/nav:text-blue-200/80 group-hover/nav:shadow-none " +
                "hover:!border-white hover:!shadow-[0_0_15px_rgba(255,255,255,0.7)] hover:!bg-blue-600/90 hover:!text-white"
            );
        }
        return (
            base +
            "border-transparent text-gray-300 shadow-none " +
            "hover:border-white hover:shadow-[0_0_15px_rgba(255,255,255,0.7)] hover:bg-white/10 hover:text-white"
        );
    };

    return (
        <aside className={`w-64 md:w-72 p-3.5 md:p-6 flex flex-col ${containerClass} transition-all duration-300`}>
            {/* عنوان القائمة مع زر إغلاق يظهر في نسخة الهاتف عند فتح القائمة */}
            <div className="flex items-center justify-between mb-3 md:mb-8 px-2 md:px-4 pb-2.5 md:pb-4 border-b border-blue-500/20">
                <span className="text-[10px] font-bold uppercase tracking-[0.2em] opacity-70 text-blue-300 drop-shadow-[0_0_8px_rgba(59,130,246,0.4)]">
                    نظام سوفت روز
                </span>
                {onClose && (
                    <button 
                        type="button"
                        onClick={onClose} 
                        className="md:hidden p-1.5 rounded-xl text-gray-300 hover:text-white hover:bg-white/10 transition active:scale-95"
                        title="إغلاق القائمة الجانبية"
                    >
                        <X size={18} />
                    </button>
                )}
            </div>
            
            {/* حذف المسطرة الطولية مع الحفاظ على التمرير السلس */}
            <nav 
                className="group/nav flex-1 flex flex-col gap-0.5 md:gap-1 overflow-y-auto no-scrollbar [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
            >
                {menuItems.map((item, idx) => (
                    <div
                        key={item.id}
                        draggable={isReordering && user.role === 'admin'}
                        onDragStart={(e) => handleDragStart(e, idx)}
                        onDragOver={handleDragOver}
                        onDrop={(e) => handleDrop(e, idx)}
                        className={`relative flex items-center transition-all ${isReordering ? 'cursor-move' : ''}`}
                    >
                        <button
                            type="button"
                            onClick={() => {
                                if (!isReordering) {
                                    setView(item.id);
                                }
                            }}
                            className={`${getButtonClass(currentView === item.id)} ${
                                isReordering ? 'border-2 border-dashed border-amber-500/40 bg-amber-500/5' : ''
                            } flex-1`}
                        >
                            <item.icon size={20} strokeWidth={2.5} className="shrink-0" />
                            <span className="text-sm truncate">{item.label}</span>
                            {item.id === 'leaveRequests' && user.role === 'admin' && pendingLeaveRequestsCount > 0 && (
                                <span
                                    className="mr-auto px-2 py-0.5 text-[11px] font-black rounded-full bg-red-600 text-white shadow-[0_0_10px_rgba(239,68,68,0.85)] animate-pulse shrink-0"
                                    title="طلبات إجازات معلقة"
                                >
                                    {pendingLeaveRequestsCount}
                                </span>
                            )}
                            {item.id === 'settings' && user.role === 'admin' && pendingDeviceRequestsCount > 0 && (
                                <span
                                    className="mr-auto px-2 py-0.5 text-[11px] font-black rounded-full bg-red-600 text-white shadow-[0_0_10px_rgba(239,68,68,0.85)] animate-pulse shrink-0"
                                    title="طلبات إضافة هاتف جديد معلقة"
                                >
                                    {pendingDeviceRequestsCount}
                                </span>
                            )}
                        </button>

                        {/* أدوات التحريك لأعلى وأسفل وسحب أثناء وضع الترتيب */}
                        {isReordering && user.role === 'admin' && (
                            <div className="absolute left-2 flex items-center gap-0.5 bg-gray-900/90 p-1 rounded-lg border border-white/10 shadow-lg z-10">
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); moveMenuItem(idx, idx - 1); }}
                                    disabled={idx === 0}
                                    className="p-1 text-gray-300 hover:text-white disabled:opacity-20 transition active:scale-95 cursor-pointer"
                                    title="تحريك لأعلى"
                                >
                                    <ChevronUp size={14} />
                                </button>
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); moveMenuItem(idx, idx + 1); }}
                                    disabled={idx === menuItems.length - 1}
                                    className="p-1 text-gray-300 hover:text-white disabled:opacity-20 transition active:scale-95 cursor-pointer"
                                    title="تحريك لأسفل"
                                >
                                    <ChevronDown size={14} />
                                </button>
                                <GripVertical size={14} className="text-amber-400 opacity-60 ml-0.5" />
                            </div>
                        )}
                    </div>
                ))}

                {/* زر تحريك وزر حفظ أسفل اختيار الإعدادات */}
                {user.role === 'admin' && (
                    <div className="flex items-center gap-2 mt-2 pt-2 border-t border-white/5 px-1">
                        <button
                            type="button"
                            onClick={() => setIsReordering(prev => !prev)}
                            className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition flex-1 active:scale-95 cursor-pointer ${
                                isReordering 
                                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm' 
                                    : 'bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10'
                            }`}
                            title="تحريك وترتيب عناصر القائمة الجانبية"
                        >
                            <Move size={14} className={isReordering ? "animate-pulse text-amber-400" : ""} />
                            <span>{isReordering ? 'إنهاء التحريك' : 'تحريك'}</span>
                        </button>

                        {/* زر حفظ يظهر عند التحريك بشكل مصغر بجانب زر تحريك */}
                        {(isReordering || hasReorderChanges) && (
                            <button
                                type="button"
                                onClick={handleSaveSidebarOrder}
                                disabled={isSavingOrder}
                                className="bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 shadow-md transition active:scale-95 cursor-pointer disabled:opacity-50 shrink-0 animate-in fade-in"
                                title="حفظ الترتيب الجديد"
                            >
                                <Save size={13} />
                                <span>{isSavingOrder ? 'حفظ...' : 'حفظ'}</span>
                            </button>
                        )}
                    </div>
                )}

                {user.role === 'admin' && (
                    <div className="mt-8 border-t pt-5 border-white/10">
                        <div className="flex items-center justify-between gap-2 mb-3 px-2 text-[10px] font-bold uppercase opacity-60">
                            <div className="flex items-center gap-2">
                                <Users size={14} />
                                <span>المتواجدون حالياً</span>
                            </div>
                            <span className="text-blue-300 font-black">{onlineUsers.length}</span>
                        </div>
                        <div className="space-y-1.5">
                            {onlineUsers.length === 0 ? (
                                <div className="text-[10px] opacity-40 italic px-2">لا يوجد مستخدمون نشطون</div>
                            ) : onlineUsers.map((u) => {
                                const sinceTs = u.online ? (u.connectedAt || u.lastSeen) : u.lastSeen;
                                const durationLabel = formatPresenceDuration(sinceTs, nowTick, u.online);
                                return (
                                    <div key={u.username} className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-slate-900/50 border border-blue-500/20 transition-all duration-300 hover:border-blue-500/40 min-w-0">
                                        <span className="text-xs font-bold truncate min-w-0 flex-1 opacity-95 text-white">
                                            {u.name}
                                        </span>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            {durationLabel && (
                                                <span className={`text-[10px] font-bold whitespace-nowrap ${u.online ? 'text-emerald-300/90' : 'text-gray-400'}`}>
                                                    {durationLabel}
                                                </span>
                                            )}
                                            <div 
                                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${u.online ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.7)]' : 'bg-gray-600'}`} 
                                                title={u.online ? "متصل" : "غير متصل"} 
                                            />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </nav>
            
            <div className="mt-auto pt-4 border-t border-blue-500/20 flex flex-col gap-3">
                <div className="flex items-center gap-3 px-4 py-2.5 bg-slate-900/60 rounded-2xl border border-blue-500/30 shadow-[0_0_15px_rgba(59,130,246,0.2)] transition-all duration-300">
                    <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-white font-bold text-sm shrink-0 shadow-[0_0_10px_rgba(59,130,246,0.5)]">
                        {(user?.name || user?.username || '?').charAt(0)}
                    </div>
                    <div className="flex flex-col overflow-hidden">
                        <span className="text-sm font-bold text-white truncate">{user?.name || user?.username || 'مستخدم'}</span>
                        <span className="text-[10px] text-blue-300/70">
                            {user.role === 'admin' ? 'مسؤول' : 
                             user.role === 'manager' ? 'مدير' :
                             user.role === 'coordinator' ? 'منسق' :
                             user.role === 'supervisor' ? 'مشرف' : 'موظف'}
                        </span>
                    </div>
                </div>
                <div className="text-[9px] px-4 opacity-40 font-bold uppercase tracking-widest flex justify-between items-center text-blue-200">
                    <span>Soft Rose System</span>
                    <span dir="ltr">{CURRENT_APP_VERSION}</span>
                </div>
            </div>
        </aside>
    );
};

export default React.memo(Sidebar);
