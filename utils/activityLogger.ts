import { ref, set, update } from 'firebase/database';
import { db } from '../firebase';
import { User, UserActivityActionItem, UserActivitySession } from '../types';

const FIREBASE_DB_URL = 'https://happyhome-bc5e7-default-rtdb.firebaseio.com';
const MAX_SESSION_ACTIONS = 80;

interface ActiveSessionState {
    sessionId: string;
    monthKey: string;
    loginAt: number;
    username: string;
    actions: UserActivityActionItem[];
    lastActionLabel: string;
    lastActionAt: number;
    lastDurationFlushedAt: number;
}

let activeSession: ActiveSessionState | null = null;
let lifecycleListenersAttached = false;

export const getCurrentMonthKey = (date: Date = new Date()): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
};

export const getLocalDateStr = (date: Date = new Date()): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const getWeekIndexFromDateStr = (dateStr?: string, timestamp?: number): 1 | 2 | 3 | 4 => {
    let day = 1;
    if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        day = Number(dateStr.slice(8, 10)) || 1;
    } else if (timestamp) {
        day = new Date(timestamp).getDate();
    } else {
        day = new Date().getDate();
    }
    if (day <= 7) return 1;
    if (day <= 14) return 2;
    if (day <= 21) return 3;
    return 4;
};

export const formatDurationArabic = (totalSeconds: number): string => {
    const sec = Math.max(0, Math.round(totalSeconds || 0));
    if (sec < 60) {
        return sec <= 5 ? 'أقل من دقيقة' : `${sec} ثانية`;
    }
    const hours = Math.floor(sec / 3600);
    const minutes = Math.floor((sec % 3600) / 60);
    const seconds = sec % 60;
    if (hours > 0) {
        return minutes > 0 ? `${hours} ساعة و ${minutes} دقيقة` : `${hours} ساعة`;
    }
    return seconds > 0 && minutes < 5 ? `${minutes} دقيقة و ${seconds} ثانية` : `${minutes} دقيقة`;
};

const formatTimeArabic = (ts: number): string => {
    try {
        return new Date(ts).toLocaleTimeString('ar-EG', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        });
    } catch {
        return '';
    }
};

const patchSessionKeepalive = (monthKey: string, sessionId: string, payload: Record<string, any>) => {
    if (typeof fetch === 'undefined') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
        void fetch(`${FIREBASE_DB_URL}/user_activity_logs/${encodeURIComponent(monthKey)}/${encodeURIComponent(sessionId)}.json`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true
        }).catch(() => {});
    } catch {
        // Ignore network/unload error
    }
};

export const flushActivityDuration = (markEnded = false, useKeepalive = false) => {
    if (!activeSession) return;
    const now = Date.now();
    // Avoid redundant writes within 3s unless ending session or unloading
    if (!markEnded && !useKeepalive && now - activeSession.lastDurationFlushedAt < 3000) {
        return;
    }
    activeSession.lastDurationFlushedAt = now;
    const durationSeconds = Math.max(0, Math.round((now - activeSession.loginAt) / 1000));
    const patch: Record<string, any> = {
        lastActiveAt: now,
        durationSeconds
    };
    if (markEnded) {
        patch.status = 'ended';
        patch.logoutAt = now;
    }

    const { monthKey, sessionId } = activeSession;
    if (useKeepalive) {
        patchSessionKeepalive(monthKey, sessionId, patch);
        return;
    }

    try {
        void update(ref(db, `user_activity_logs/${monthKey}/${sessionId}`), patch).catch(() => {});
    } catch {
        // Ignore
    }
};

const ensureLifecycleListeners = () => {
    if (lifecycleListenersAttached || typeof window === 'undefined') return;
    lifecycleListenersAttached = true;

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushActivityDuration(false, true);
        }
    });

    window.addEventListener('pagehide', () => {
        flushActivityDuration(false, true);
    });
};

export const startActivitySession = async (user: User): Promise<void> => {
    if (!user || !user.username) return;
    ensureLifecycleListeners();

    const now = Date.now();
    // Guard against React StrictMode double invocation on initial mount
    if (
        activeSession &&
        activeSession.username === user.username &&
        now - activeSession.loginAt < 5000
    ) {
        return;
    }

    const dateObj = new Date(now);
    const monthKey = getCurrentMonthKey(dateObj);
    const dateStr = getLocalDateStr(dateObj);
    const weekIndex = getWeekIndexFromDateStr(dateStr, now);
    const dayName = (() => {
        try {
            return dateObj.toLocaleDateString('ar-EG', { weekday: 'long' });
        } catch {
            return '';
        }
    })();
    const loginTimeStr = formatTimeArabic(now);
    const safeUserPart = String(user.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
    const randSuffix = Math.random().toString(36).slice(2, 7);
    const sessionId = `sess_${now}_${safeUserPart}_${randSuffix}`;

    activeSession = {
        sessionId,
        monthKey,
        loginAt: now,
        username: user.username,
        actions: [],
        lastActionLabel: '',
        lastActionAt: 0,
        lastDurationFlushedAt: now
    };

    const record: UserActivitySession = {
        id: sessionId,
        monthKey,
        weekIndex,
        userKey: user.key || user.username,
        username: user.username,
        employeeName: user.name || user.username,
        role: user.role || 'user',
        dayName,
        dateStr,
        loginTimeStr,
        loginAt: now,
        lastActiveAt: now,
        durationSeconds: 0,
        status: 'active',
        actions: []
    };

    try {
        await Promise.allSettled([
            set(ref(db, `user_activity_logs/${monthKey}/${sessionId}`), record),
            set(ref(db, `user_activity_months/${monthKey}`), true)
        ]);
    } catch {
        // Non-fatal
    }
};

export const endActivitySession = async (): Promise<void> => {
    if (!activeSession) return;
    const { monthKey, sessionId, loginAt } = activeSession;
    const now = Date.now();
    const durationSeconds = Math.max(0, Math.round((now - loginAt) / 1000));
    activeSession = null;

    try {
        await update(ref(db, `user_activity_logs/${monthKey}/${sessionId}`), {
            lastActiveAt: now,
            logoutAt: now,
            durationSeconds,
            status: 'ended'
        });
    } catch {
        patchSessionKeepalive(monthKey, sessionId, {
            lastActiveAt: now,
            logoutAt: now,
            durationSeconds,
            status: 'ended'
        });
    }
};

export const recordActivityAction = (label: string): void => {
    if (!activeSession || !label || !label.trim()) return;
    const cleanLabel = label.trim();
    const now = Date.now();

    // Deduplicate burst identical actions within 8 seconds
    if (
        activeSession.lastActionLabel === cleanLabel &&
        now - activeSession.lastActionAt < 8000
    ) {
        return;
    }

    activeSession.lastActionLabel = cleanLabel;
    activeSession.lastActionAt = now;
    activeSession.lastDurationFlushedAt = now;

    const item: UserActivityActionItem = {
        label: cleanLabel,
        timeStr: formatTimeArabic(now),
        timestamp: now
    };

    const nextActions = [...activeSession.actions, item];
    if (nextActions.length > MAX_SESSION_ACTIONS) {
        nextActions.splice(0, nextActions.length - MAX_SESSION_ACTIONS);
    }
    activeSession.actions = nextActions;

    const durationSeconds = Math.max(0, Math.round((now - activeSession.loginAt) / 1000));

    try {
        void update(ref(db, `user_activity_logs/${activeSession.monthKey}/${activeSession.sessionId}`), {
            actions: nextActions,
            lastActiveAt: now,
            durationSeconds
        }).catch(() => {});
    } catch {
        // Non-fatal
    }
};

export const mapFirebaseWriteToActivityLabel = (path: string, opType: string): string | null => {
    const clean = (path || '').replace(/^\/+/, '');
    if (!clean) return null;

    // Ignore background system/logging/presence paths
    if (
        clean.startsWith('status/') ||
        clean.startsWith('user_activity_logs/') ||
        clean.startsWith('user_activity_months/') ||
        clean.startsWith('trusted_admin_devices/') ||
        clean.startsWith('leave_chat_sessions/')
    ) {
        return null;
    }

    if (clean.startsWith('sales/')) {
        if (opType === 'transaction_sale_comment_add') return 'إضافة تعليق على مبيعات';
        if (opType === 'transaction_sale_comment_edit') return 'تعديل تعليق على مبيعات';
        if (opType === 'transaction_sale_comment_delete') return 'حذف تعليق على مبيعات';
        if (opType === 'transaction_sale_comment_like' || opType === 'transaction_sale_reaction') return 'تفاعل مع سجل مبيعات';
        if (opType === 'remove') return 'حذف سجل مبيعات';
        if (opType === 'update') return 'تعديل سجل مبيعات';
        return 'تسجيل مبيعات';
    }
    if (clean.startsWith('competitor_prices/')) {
        return opType === 'remove' ? 'حذف تسعيرة منافس' : 'تسجيل / تعديل أسعار المنافسين';
    }
    if (clean.startsWith('attendance/')) {
        if (opType === 'transaction_attendance_break') return 'تسجيل بريك حضور وانصراف';
        return 'تسجيل حضور وانصراف';
    }
    if (clean.startsWith('leave_history/') || clean.startsWith('leave_balances/')) {
        return opType === 'remove' ? 'حذف إجازة' : 'تسجيل / تعديل إجازة';
    }
    if (clean.startsWith('targets/')) {
        if (opType === 'transaction_inc') return null; // Already captured alongside 'تسجيل مبيعات'
        return 'تحديث بيانات التارجت';
    }
    if (clean.startsWith('leave_requests/')) {
        return opType === 'update' ? 'مراجعة طلب إجازة' : 'تقديم طلب إجازة';
    }
    if (clean.startsWith('device_requests/')) {
        return 'مراجعة طلب إضافة هاتف';
    }
    if (clean.startsWith('settings/')) {
        return 'تعديل إعدادات النظام';
    }
    if (clean.startsWith('users/')) {
        return 'تحديث بيانات حساب موظف';
    }
    if (clean.startsWith('inventory/')) {
        return opType === 'remove' ? 'حذف سجل مخزون' : 'تسجيل / تعديل مخزون';
    }
    if (clean.startsWith('customer_feedback/')) {
        return 'تسجيل رأي أو شكوى عميل';
    }
    if (clean.startsWith('products/')) {
        return 'تعديل سجل المنتجات';
    }
    if (clean.startsWith('branch_contacts/')) {
        return 'تحديث أرقام الفروع';
    }
    if (clean.startsWith('employee_profiles/')) {
        return 'تحديث بيانات الموظفين';
    }
    return null;
};
