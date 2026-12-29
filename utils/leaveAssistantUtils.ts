import { ref, push, get, runTransaction } from 'firebase/database';
import { db } from '../firebase';
import {
    enqueueOrExecuteWrite,
    optimisticMergeChild,
    upsertCachedChild
} from '../firebaseCache';
import {
    User,
    LeaveBalance,
    LeaveRequest,
    LeaveRequestType,
    LeaveRequestDateEntry,
    LeaveRequestDeductionBreakdown,
    LeaveChatMessage
} from '../types';
import { recordActivityAction } from './activityLogger';

export const DEFAULT_ANNUAL_BALANCE = 21;
export const DEFAULT_CASUAL_BALANCE = 7;

export const sanitizeFirebaseKey = (raw: string): string =>
    String(raw || '')
        .trim()
        .replace(/[.#$/[\]\s]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'user';

export const getSafeUserChatKey = (user: Partial<User> | null | undefined): string => {
    const raw = user?.key || user?.username || '';
    return sanitizeFirebaseKey(raw);
};

export const normalizeArabicSimple = (val: string): string =>
    String(val || '')
        .trim()
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, '') // remove tashkeel
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ي')
        .replace(/\s+/g, ' ');

export const detectLeaveIntent = (input: string): boolean => {
    const norm = normalizeArabicSimple(input);
    if (!norm) return false;

    const directKeywords = [
        'عايز اجازه',
        'عاوز اجازه',
        'محتاج اجازه',
        'عايز اقدم اجازه',
        'عايز اقدم علي اجازه',
        'عاوز اقدم اجازه',
        'تقديم اجازه',
        'طلب اجازه',
        'هاخد اجازه',
        'عايز اخد اجازه',
        'عاوز اخد اجازه',
        'ممكن اجازه',
        'اقدم اجازه',
        'سجل اجازه',
        'تسجيل اجازه',
        'اجازه',
        'الاجازه',
        'اجازات',
        'الاجازات',
        'اجازه سنوي',
        'اجازه عارضه',
        'اجازه امتحانات',
        'اجازه مرضي',
        'سنوي',
        'عارضه',
        'امتحانات',
        'مرضي',
        'leave'
    ];

    return directKeywords.some((kw) => {
        const normKw = normalizeArabicSimple(kw);
        return norm === normKw || norm.includes(normKw);
    });
};

export const getTodayLocalDateStr = (): string => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
};

export const parseLocalDateNoon = (dateStr: string): Date => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
    if (match) {
        return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
    }
    const parsed = new Date(dateStr);
    if (!isNaN(parsed.getTime())) return parsed;
    return new Date();
};

export const toLocalDateStr = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

export const getArabicDayName = (dateStr: string): string => {
    try {
        return parseLocalDateNoon(dateStr).toLocaleDateString('ar-EG', { weekday: 'long' });
    } catch {
        return '';
    }
};

export const buildLeaveDatesList = (startDateStr: string, days: number): LeaveRequestDateEntry[] => {
    const count = Math.max(1, Math.min(60, Math.round(Number(days) || 1)));
    const base = parseLocalDateNoon(startDateStr);
    const list: LeaveRequestDateEntry[] = [];
    for (let i = 0; i < count; i++) {
        const d = new Date(base.getTime());
        d.setDate(base.getDate() + i);
        const dateStr = toLocalDateStr(d);
        list.push({
            date: dateStr,
            dayName: getArabicDayName(dateStr)
        });
    }
    return list;
};

export const formatLeaveTypeLabel = (type: LeaveRequestType): string => {
    switch (type) {
        case 'annual':
            return 'سنوي';
        case 'casual':
            return 'عارضة';
        case 'exams':
            return 'امتحانات';
        case 'sick':
            return 'مرضي';
        default:
            return String(type);
    }
};

export const formatDayCountArabic = (days: number): string => {
    const n = Math.round(Number(days || 0) * 100) / 100;
    if (n === 1) return 'يوم واحد';
    if (n === 2) return 'يومين';
    if (n >= 3 && n <= 10) return `${n} أيام`;
    return `${n} يوم`;
};

export const formatDatesRangeSummary = (dates: LeaveRequestDateEntry[]): string => {
    if (!Array.isArray(dates) || dates.length === 0) return '';
    if (dates.length === 1) {
        return `${dates[0].dayName} (${dates[0].date})`;
    }
    return dates.map((d) => `${d.dayName} (${d.date})`).join('، ');
};

export const formatRequestStatusArabic = (status: LeaveRequest['status']): string => {
    if (status === 'approved') return 'مقبولة';
    if (status === 'rejected') return 'مرفوضة';
    return 'قيد المراجعة';
};

export interface ResolvedEmployeeLeaveProfile {
    employeeId: string;
    employeeName: string;
    username: string;
    annual: number;
    casual: number;
    sick: number;
    exams: number;
    unpaid: number;
    rawBalance: LeaveBalance;
}

export const resolveEmployeeLeaveProfile = (
    user: User | null | undefined,
    usersMap: Record<string, any> | null | undefined,
    balancesMap: Record<string, any> | null | undefined
): ResolvedEmployeeLeaveProfile | null => {
    if (!user) return null;
    const uMap = usersMap && typeof usersMap === 'object' ? usersMap : {};
    const bMap = balancesMap && typeof balancesMap === 'object' ? balancesMap : {};

    let matchedKey: string | null = null;
    let matchedUser: any = null;

    if (user.key && uMap[user.key] && typeof uMap[user.key] === 'object') {
        matchedKey = user.key;
        matchedUser = uMap[user.key];
    }

    const normUserUsername = normalizeArabicSimple(user.username || '');
    const normUserName = normalizeArabicSimple(user.name || '');

    if (!matchedKey) {
        for (const [k, candidate] of Object.entries(uMap)) {
            if (!candidate || typeof candidate !== 'object') continue;
            const cUsername = normalizeArabicSimple(candidate.username || '');
            const cName = normalizeArabicSimple(candidate.name || '');
            if (normUserUsername && cUsername && cUsername === normUserUsername) {
                matchedKey = k;
                matchedUser = candidate;
                break;
            }
            if (normUserName && cName && cName === normUserName) {
                matchedKey = k;
                matchedUser = candidate;
                break;
            }
        }
    }

    // Fallback: match directly inside leave_balances by key or normalized employeeName
    if (!matchedKey) {
        if (user.key && bMap[user.key] && typeof bMap[user.key] === 'object') {
            matchedKey = user.key;
        } else {
            for (const [k, bal] of Object.entries(bMap)) {
                if (!bal || typeof bal !== 'object') continue;
                const bName = normalizeArabicSimple(bal.employeeName || '');
                if (normUserName && bName && bName === normUserName) {
                    matchedKey = k;
                    break;
                }
            }
        }
    }

    if (!matchedKey) return null;

    const rawBal = bMap[matchedKey] && typeof bMap[matchedKey] === 'object' ? bMap[matchedKey] : null;
    const employeeName = String(
        rawBal?.employeeName || matchedUser?.name || user.name || user.username || 'موظف'
    ).trim();
    const username = String(matchedUser?.username || user.username || matchedKey).trim();

    const annual = Math.max(
        0,
        Number(rawBal && rawBal.annual != null ? rawBal.annual : DEFAULT_ANNUAL_BALANCE)
    );
    const casual = Math.max(
        0,
        Number(rawBal && rawBal.casual != null ? rawBal.casual : DEFAULT_CASUAL_BALANCE)
    );
    const sick = Math.max(0, Number(rawBal?.sick || 0));
    const exams = Math.max(0, Number(rawBal?.exams || 0));
    const unpaid = Math.max(0, Number(rawBal?.unpaid || 0));

    return {
        employeeId: matchedKey,
        employeeName,
        username,
        annual,
        casual,
        sick,
        exams,
        unpaid,
        rawBalance: {
            userId: matchedKey,
            employeeName,
            annual,
            casual,
            sick,
            exams,
            unpaid,
            weeklyDays: rawBal?.weeklyDays,
            lastUnpaidReset: rawBal?.lastUnpaidReset
        }
    };
};

export const calculateLeaveDeductionBreakdown = (
    leaveType: LeaveRequestType,
    rawDays: number,
    rawAnnual: number,
    rawCasual: number
): LeaveRequestDeductionBreakdown => {
    const days = Math.max(0, Math.round(Number(rawDays || 0) * 100) / 100);
    const annualBefore = Math.max(0, Math.round(Number(rawAnnual || 0) * 100) / 100);
    const casualBefore = Math.max(0, Math.round(Number(rawCasual || 0) * 100) / 100);

    if (leaveType === 'sick') {
        return {
            deductSource: 'none',
            fromAnnual: 0,
            fromCasual: 0,
            fromUnpaid: 0,
            isSickReview: true,
            annualBefore,
            casualBefore,
            annualAfter: annualBefore,
            casualAfter: casualBefore,
            summaryText: 'مرضي — يخضع لمراجعة الإدارة ولا يتم خصمه تلقائياً من السنوي أو العارضة'
        };
    }

    let fromAnnual = 0;
    let fromCasual = 0;
    let fromUnpaid = 0;
    let rem = days;

    if (leaveType === 'casual') {
        // عارضة أولاً -> ثم سنوي -> ثم خصم من المرتب
        fromCasual = Math.min(casualBefore, rem);
        rem = Math.round((rem - fromCasual) * 100) / 100;

        fromAnnual = Math.min(annualBefore, rem);
        rem = Math.round((rem - fromAnnual) * 100) / 100;

        fromUnpaid = rem;
    } else {
        // سنوي أو امتحانات: سنوي أولاً -> ثم عارضة -> ثم خصم من المرتب
        fromAnnual = Math.min(annualBefore, rem);
        rem = Math.round((rem - fromAnnual) * 100) / 100;

        fromCasual = Math.min(casualBefore, rem);
        rem = Math.round((rem - fromCasual) * 100) / 100;

        fromUnpaid = rem;
    }

    const parts: string[] = [];
    if (fromAnnual > 0) parts.push(`${formatDayCountArabic(fromAnnual)} من السنوي`);
    if (fromCasual > 0) parts.push(`${formatDayCountArabic(fromCasual)} من العارضة`);
    if (fromUnpaid > 0) parts.push(`${formatDayCountArabic(fromUnpaid)} خصم من المرتب`);

    return {
        deductSource: leaveType === 'casual' ? 'casual' : 'annual',
        fromAnnual,
        fromCasual,
        fromUnpaid,
        isSickReview: false,
        annualBefore,
        casualBefore,
        annualAfter: Math.max(0, Math.round((annualBefore - fromAnnual) * 100) / 100),
        casualAfter: Math.max(0, Math.round((casualBefore - fromCasual) * 100) / 100),
        summaryText: parts.length > 0 ? parts.join(' + ') : 'بدون خصم'
    };
};

export const appendLeaveChatMessage = async (
    userKey: string,
    payload: Omit<LeaveChatMessage, 'id' | 'timestamp'> & { timestamp?: number; id?: string }
): Promise<LeaveChatMessage> => {
    const safeKey = sanitizeFirebaseKey(userKey);
    const messagesRef = ref(db, `leave_chat_sessions/${safeKey}/messages`);
    const generatedKey = payload.id || push(messagesRef).key || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const message: LeaveChatMessage = {
        id: generatedKey,
        sender: payload.sender,
        text: payload.text,
        timestamp: payload.timestamp || Date.now(),
        ...(payload.metaType ? { metaType: payload.metaType } : {}),
        ...(payload.requestId ? { requestId: payload.requestId } : {})
    };

    upsertCachedChild(`leave_chat_sessions_${safeKey}_messages`, message.id, message);

    await enqueueOrExecuteWrite({
        type: 'set',
        path: `leave_chat_sessions/${safeKey}/messages/${message.id}`,
        payload: message,
        createdAt: Date.now()
    });

    return message;
};

export interface ApproveLeaveResult {
    success: boolean;
    error?: string;
    actualDeduction?: LeaveRequestDeductionBreakdown;
    leaveHistoryId?: string;
}

export const approveLeaveRequestTransaction = async (
    request: LeaveRequest,
    adminUser: User
): Promise<ApproveLeaveResult> => {
    if (!request.id) {
        return { success: false, error: 'معرّف الطلب غير صالح' };
    }
    if (request.status !== 'pending') {
        return { success: false, error: 'تمت مراجعة هذا الطلب مسبقاً' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { success: false, error: 'يتطلب قبول الطلب وتحديث الرصيد اتصالاً بالإنترنت.' };
    }

    const employeeId = request.employeeId;
    if (!employeeId) {
        return { success: false, error: 'لم يتم العثور على معرّف ملف الموظف لهذا الطلب' };
    }

    try {
        // 1. Check duplicate leave date in leave_history matching LeaveBalance.tsx rule
        const historySnap = await get(ref(db, 'leave_history'));
        if (historySnap.exists()) {
            const histObj = historySnap.val() || {};
            const hasDuplicate = Object.values(histObj).some((r: any) =>
                r &&
                r.userId === employeeId &&
                r.date === request.startDate &&
                r.type !== 'penalty'
            );
            if (hasDuplicate) {
                return {
                    success: false,
                    error: `يوجد إجازة مسجلة بالفعل للموظف (${request.employeeName}) بتاريخ ${request.startDate}`
                };
            }
        }

        // 2. Atomic runTransaction on leave_balances/{employeeId}
        let computedDeduction: LeaveRequestDeductionBreakdown | null = null;
        let updatedBalanceObj: any = null;
        const balanceRef = ref(db, `leave_balances/${employeeId}`);

        const txResult = await runTransaction(balanceRef, (current) => {
            const base: any = current && typeof current === 'object'
                ? { ...current }
                : {
                    userId: employeeId,
                    employeeName: request.employeeName,
                    annual: DEFAULT_ANNUAL_BALANCE,
                    casual: DEFAULT_CASUAL_BALANCE,
                    sick: 0,
                    exams: 0,
                    unpaid: 0
                };

            const availAnnual = Math.max(0, Number(base.annual != null ? base.annual : DEFAULT_ANNUAL_BALANCE));
            const availCasual = Math.max(0, Number(base.casual != null ? base.casual : DEFAULT_CASUAL_BALANCE));
            const breakdown = calculateLeaveDeductionBreakdown(
                request.leaveType,
                request.days,
                availAnnual,
                availCasual
            );
            computedDeduction = breakdown;

            if (request.leaveType === 'sick') {
                // المرضي لا يخصم تلقائياً من السنوي أو العارضة — يخضع لمراجعة الإدارة
                base.sick = Math.max(0, Math.round((Number(base.sick || 0) + Number(request.days || 0)) * 100) / 100);
            } else {
                base.annual = breakdown.annualAfter;
                base.casual = breakdown.casualAfter;
                if (breakdown.fromUnpaid > 0) {
                    base.unpaid = Math.max(0, Math.round((Number(base.unpaid || 0) + breakdown.fromUnpaid) * 100) / 100);
                }
                if (request.leaveType === 'exams') {
                    base.exams = Math.max(0, Math.round((Number(base.exams || 0) + Number(request.days || 0)) * 100) / 100);
                }
            }

            base.userId = employeeId;
            base.employeeName = base.employeeName || request.employeeName;
            updatedBalanceObj = base;
            return base;
        });

        if (!txResult.committed || !computedDeduction) {
            return { success: false, error: 'تعذر تحديث رصيد الموظف، حاول مرة أخرى.' };
        }

        const finalDeduction: LeaveRequestDeductionBreakdown = computedDeduction;

        // 3. Write to leave_history using LeaveBalance.tsx's exact schema
        const leaveHistoryRef = push(ref(db, 'leave_history'));
        const leaveHistoryId = leaveHistoryRef.key!;
        const newLeaveRecord: any = {
            userId: employeeId,
            employeeName: request.employeeName,
            date: request.startDate,
            days: Number(request.days),
            type: request.leaveType,
            deductedFromAnnual: finalDeduction.fromAnnual,
            deductedFromCasual: finalDeduction.fromCasual,
            deductedFromUnpaid: finalDeduction.fromUnpaid,
            timestamp: parseLocalDateNoon(request.startDate).getTime(),
            notes: `طلب معتمد عبر مساعد الإجازات${request.days > 1 ? ` (حتى ${request.endDate})` : ''}`
        };
        if (request.leaveType !== 'sick') {
            newLeaveRecord.deductSource = finalDeduction.deductSource;
        }

        const reviewedAt = Date.now();
        const reviewedBy = adminUser.name || adminUser.username || 'الإدارة';
        const requestPatch = {
            status: 'approved' as const,
            reviewedAt,
            reviewedBy,
            appliedLeaveHistoryId: leaveHistoryId,
            actualDeduction: finalDeduction
        };

        // Update local caches immediately for 0ms UI update in LeaveBalance, Attendance, and LeaveRequests
        if (updatedBalanceObj) {
            optimisticMergeChild('leave_balances', employeeId, updatedBalanceObj);
        }
        upsertCachedChild('leave_history', leaveHistoryId, newLeaveRecord);
        optimisticMergeChild('leave_requests', request.id, requestPatch);

        await Promise.all([
            enqueueOrExecuteWrite({
                type: 'set',
                path: `leave_history/${leaveHistoryId}`,
                payload: newLeaveRecord,
                createdAt: reviewedAt
            }),
            enqueueOrExecuteWrite({
                type: 'update',
                path: `leave_requests/${request.id}`,
                payload: requestPatch,
                createdAt: reviewedAt
            })
        ]);

        const statusMsg = [
            `✅ تمت الموافقة على طلب إجازتك (${request.leaveTypeLabel})`,
            `المدة: ${formatDayCountArabic(request.days)}`,
            `التواريخ: ${formatDatesRangeSummary(request.dates)}`,
            `طريقة الخصم: ${finalDeduction.summaryText}`,
            `تمت المراجعة بواسطة: ${reviewedBy}`
        ].join('\n');

        await appendLeaveChatMessage(request.userKey, {
            sender: 'system',
            text: statusMsg,
            metaType: 'status_update',
            requestId: request.id,
            timestamp: reviewedAt
        });

        // Send in-app notification to the employee
        try {
            const notifRef = push(ref(db, `notifications/${employeeId}`));
            await enqueueOrExecuteWrite({
                type: 'set',
                path: `notifications/${employeeId}/${notifRef.key!}`,
                payload: {
                    id: notifRef.key,
                    message: `تمت الموافقة على طلب إجازتك (${request.leaveTypeLabel}) لمدة ${formatDayCountArabic(request.days)} بداية من ${request.startDate}. الخصم: ${finalDeduction.summaryText}`,
                    sender: reviewedBy,
                    timestamp: reviewedAt,
                    isRead: false,
                    actionType: 'leave',
                    dateString: new Date(reviewedAt).toLocaleDateString('ar-EG'),
                    timeString: new Date(reviewedAt).toLocaleTimeString('ar-EG')
                },
                createdAt: reviewedAt
            });
        } catch {
            // Non-fatal notification failure
        }

        recordActivityAction(`قبول طلب إجازة (${request.employeeName})`);

        return {
            success: true,
            actualDeduction: finalDeduction,
            leaveHistoryId
        };
    } catch (err: any) {
        console.error('Failed to approve leave request:', err);
        return {
            success: false,
            error: err?.message || 'حدث خطأ أثناء الموافقة على الطلب'
        };
    }
};

export const rejectLeaveRequest = async (
    request: LeaveRequest,
    adminUser: User,
    reason?: string
): Promise<{ success: boolean; error?: string }> => {
    if (!request.id) {
        return { success: false, error: 'معرّف الطلب غير صالح' };
    }
    if (request.status !== 'pending') {
        return { success: false, error: 'تمت مراجعة هذا الطلب مسبقاً' };
    }

    const reviewedAt = Date.now();
    const reviewedBy = adminUser.name || adminUser.username || 'الإدارة';
    const cleanReason = String(reason || '').trim();
    const requestPatch: Partial<LeaveRequest> = {
        status: 'rejected',
        reviewedAt,
        reviewedBy,
        ...(cleanReason ? { rejectionReason: cleanReason } : {})
    };

    try {
        optimisticMergeChild('leave_requests', request.id, requestPatch);

        await enqueueOrExecuteWrite({
            type: 'update',
            path: `leave_requests/${request.id}`,
            payload: requestPatch,
            createdAt: reviewedAt
        });

        const statusLines = [
            `❌ تم رفض طلب إجازتك (${request.leaveTypeLabel})`,
            `المدة: ${formatDayCountArabic(request.days)}`,
            `التواريخ: ${formatDatesRangeSummary(request.dates)}`,
            'لم يتم خصم أي أيام من رصيدك.',
            ...(cleanReason ? [`السبب: ${cleanReason}`] : []),
            `تمت المراجعة بواسطة: ${reviewedBy}`
        ];

        await appendLeaveChatMessage(request.userKey, {
            sender: 'system',
            text: statusLines.join('\n'),
            metaType: 'error',
            requestId: request.id,
            timestamp: reviewedAt
        });

        if (request.employeeId) {
            try {
                const notifRef = push(ref(db, `notifications/${request.employeeId}`));
                await enqueueOrExecuteWrite({
                    type: 'set',
                    path: `notifications/${request.employeeId}/${notifRef.key!}`,
                    payload: {
                        id: notifRef.key,
                        message: `تم رفض طلب إجازتك (${request.leaveTypeLabel}) بتاريخ ${request.startDate}.${cleanReason ? ` السبب: ${cleanReason}` : ''}`,
                        sender: reviewedBy,
                        timestamp: reviewedAt,
                        isRead: false,
                        actionType: 'leave',
                        dateString: new Date(reviewedAt).toLocaleDateString('ar-EG'),
                        timeString: new Date(reviewedAt).toLocaleTimeString('ar-EG')
                    },
                    createdAt: reviewedAt
                });
            } catch {
                // Non-fatal
            }
        }

        recordActivityAction(`رفض طلب إجازة (${request.employeeName})`);

        return { success: true };
    } catch (err: any) {
        console.error('Failed to reject leave request:', err);
        return { success: false, error: err?.message || 'حدث خطأ أثناء رفض الطلب' };
    }
};
