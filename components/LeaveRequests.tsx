import React, { useState, useEffect, useMemo } from 'react';
import { ref } from 'firebase/database';
import { db } from '../firebase';
import { onCachedValue } from '../firebaseCache';
import { User, LeaveRequest } from '../types';
import {
    CalendarCheck,
    CheckCircle2,
    XCircle,
    Clock,
    User as UserIcon,
    Calendar,
    AlertTriangle,
    Loader2,
    FileText
} from 'lucide-react';
import {
    approveLeaveRequestTransaction,
    rejectLeaveRequest,
    formatDayCountArabic,
    formatDatesRangeSummary,
    formatRequestStatusArabic
} from '../utils/leaveAssistantUtils';
import { appAlert, appConfirm } from '../utils/dialog';

interface LeaveRequestsProps {
    user: User;
    theme: string;
}

type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected';

const formatDateTimeArabic = (ts?: number): string => {
    if (!ts) return '';
    try {
        return new Date(ts).toLocaleString('ar-EG', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        });
    } catch {
        return '';
    }
};

const getLeaveTypeBadgeClass = (type: LeaveRequest['leaveType']): string => {
    switch (type) {
        case 'annual':
            return 'bg-blue-500/20 text-blue-300 border-blue-400/40';
        case 'casual':
            return 'bg-cyan-500/20 text-cyan-300 border-cyan-400/40';
        case 'exams':
            return 'bg-purple-500/20 text-purple-300 border-purple-400/40';
        case 'sick':
            return 'bg-amber-500/20 text-amber-300 border-amber-400/40';
        default:
            return 'bg-slate-600/30 text-slate-200 border-slate-500/40';
    }
};

const getStatusBadgeClass = (status: LeaveRequest['status']): string => {
    if (status === 'approved') {
        return 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40';
    }
    if (status === 'rejected') {
        return 'bg-red-500/20 text-red-300 border-red-400/40';
    }
    return 'bg-amber-500/20 text-amber-300 border-amber-400/40';
};

const LeaveRequests: React.FC<LeaveRequestsProps> = ({ user }) => {
    const [requests, setRequests] = useState<LeaveRequest[]>([]);
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
    const [processingId, setProcessingId] = useState<string | null>(null);
    const [rejectingId, setRejectingId] = useState<string | null>(null);
    const [rejectionReason, setRejectionReason] = useState<string>('');

    useEffect(() => {
        if (user.role !== 'admin') return;
        const reqsRef = ref(db, 'leave_requests');
        const unsub = onCachedValue(reqsRef, 'leave_requests', (snapshot) => {
            if (!snapshot.exists()) {
                setRequests([]);
                return;
            }
            const raw = snapshot.val() || {};
            const list: LeaveRequest[] = Object.entries(raw)
                .map(([k, v]: [string, any]) => ({
                    ...v,
                    id: v?.id || k
                }))
                .filter((r) => r && r.employeeName && r.startDate)
                .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
            setRequests(list);
        });
        return () => unsub();
    }, [user.role]);

    const counts = useMemo(() => {
        let pending = 0;
        let approved = 0;
        let rejected = 0;
        for (const r of requests) {
            if (r.status === 'approved') approved++;
            else if (r.status === 'rejected') rejected++;
            else pending++;
        }
        return {
            all: requests.length,
            pending,
            approved,
            rejected
        };
    }, [requests]);

    const filteredRequests = useMemo(() => {
        if (statusFilter === 'all') return requests;
        return requests.filter((r) => r.status === statusFilter);
    }, [requests, statusFilter]);

    if (user.role !== 'admin') {
        return (
            <div className="flex flex-col items-center justify-center min-h-[40vh] text-center p-6 gap-3">
                <AlertTriangle size={36} className="text-amber-400" />
                <p className="text-base font-bold text-white">
                    هذه الصفحة مخصصة للإدارة (Admin) فقط.
                </p>
            </div>
        );
    }

    const handleApprove = async (req: LeaveRequest) => {
        if (!req.id || processingId) return;
        const dedSummary = req.deduction?.summaryText || '';
        const ok = await appConfirm(
            `هل تريد قبول طلب إجازة (${req.leaveTypeLabel}) للموظف "${req.employeeName}" لمدة ${formatDayCountArabic(req.days)} بداية من ${req.startDate}؟\nطريقة الخصم المتوقعة: ${dedSummary}`
        );
        if (!ok) return;

        setProcessingId(req.id);
        try {
            const res = await approveLeaveRequestTransaction(req, user);
            if (res.success) {
                appAlert(
                    `تم قبول طلب (${req.employeeName}) وتحديث الرصيد وسجل الإجازات بنجاح.`
                );
            } else {
                appAlert(res.error || 'تعذر قبول الطلب');
            }
        } finally {
            setProcessingId(null);
        }
    };

    const handleConfirmReject = async (req: LeaveRequest) => {
        if (!req.id || processingId) return;
        setProcessingId(req.id);
        try {
            const res = await rejectLeaveRequest(req, user, rejectionReason);
            if (res.success) {
                appAlert(`تم رفض طلب (${req.employeeName}) وإبلاغه في المحادثة.`);
                setRejectingId(null);
                setRejectionReason('');
            } else {
                appAlert(res.error || 'تعذر رفض الطلب');
            }
        } finally {
            setProcessingId(null);
        }
    };

    const filterTabs: { id: StatusFilter; label: string; count: number }[] = [
        { id: 'all', label: 'الكل', count: counts.all },
        { id: 'pending', label: 'معلّقة', count: counts.pending },
        { id: 'approved', label: 'مقبولة', count: counts.approved },
        { id: 'rejected', label: 'مرفوضة', count: counts.rejected }
    ];

    return (
        <div className="space-y-5 overflow-x-hidden" dir="rtl">
            {/* العنوان */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-xl bg-blue-600/25 border border-blue-400/40 flex items-center justify-center text-cyan-300 shrink-0">
                        <CalendarCheck size={22} />
                    </div>
                    <div>
                        <h2 className="text-xl sm:text-2xl font-black text-white">
                            طلبات الإجازات
                        </h2>
                        <p className="text-xs text-slate-400 font-bold">
                            مراجعة طلبات الموظفين المرسلة عبر مساعد الإجازات
                        </p>
                    </div>
                </div>
                {counts.pending > 0 && (
                    <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-200 text-xs font-black self-start sm:self-auto">
                        <Clock size={14} className="shrink-0" />
                        <span>{counts.pending} طلب معلّق بانتظار المراجعة</span>
                    </div>
                )}
            </div>

            {/* أزرار الفلترة (أقصى 4 أزرار في السطر) */}
            <div className="grid grid-cols-4 gap-1.5">
                {filterTabs.map((tab) => {
                    const isActive = statusFilter === tab.id;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => setStatusFilter(tab.id)}
                            className={`min-h-[44px] px-1.5 py-2 rounded-xl border font-bold text-[11px] sm:text-xs leading-tight break-words text-center transition active:scale-95 cursor-pointer flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 ${
                                isActive
                                    ? 'bg-blue-600 text-white border-cyan-300/60 shadow-[0_0_15px_rgba(59,130,246,0.4)]'
                                    : 'bg-slate-800/80 text-slate-300 border-white/10 hover:bg-slate-700/80 hover:text-white'
                            }`}
                        >
                            <span>{tab.label}</span>
                            <span
                                className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                                    isActive
                                        ? 'bg-white/20 text-white'
                                        : tab.id === 'pending' && tab.count > 0
                                        ? 'bg-red-600 text-white'
                                        : 'bg-slate-900/70 text-slate-300'
                                }`}
                            >
                                {tab.count}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* قائمة الطلبات */}
            {filteredRequests.length === 0 ? (
                <div className="rounded-2xl bg-slate-900/60 border border-white/10 p-8 text-center space-y-2">
                    <FileText size={32} className="mx-auto text-slate-500" />
                    <p className="text-sm font-bold text-slate-300">
                        لا توجد طلبات إجازات في هذا التصنيف حالياً.
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                    {filteredRequests.map((req) => {
                        const isBusy = processingId === req.id;
                        const isRejectOpen = rejectingId === req.id;
                        const effectiveDeduction = req.actualDeduction || req.deduction;
                        const datesText = formatDatesRangeSummary(req.dates || []);

                        return (
                            <div
                                key={req.id}
                                className="rounded-2xl bg-slate-900/85 border border-blue-500/30 hover:border-cyan-400/50 transition p-4 flex flex-col gap-3 shadow-lg"
                            >
                                {/* الصف العلوي: الموظف + الحالة */}
                                <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <div className="w-9 h-9 rounded-xl bg-blue-600/20 border border-blue-400/30 flex items-center justify-center text-blue-300 shrink-0">
                                            <UserIcon size={17} />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="text-sm sm:text-base font-black text-white truncate">
                                                {req.employeeName}
                                            </div>
                                            <div className="text-[11px] text-slate-400 font-bold truncate">
                                                @{req.username}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex flex-col items-end gap-1 shrink-0">
                                        <span
                                            className={`px-2.5 py-1 rounded-full text-[11px] font-black border ${getStatusBadgeClass(
                                                req.status
                                            )}`}
                                        >
                                            {formatRequestStatusArabic(req.status)}
                                        </span>
                                        <span
                                            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${getLeaveTypeBadgeClass(
                                                req.leaveType
                                            )}`}
                                        >
                                            {req.leaveTypeLabel}
                                        </span>
                                    </div>
                                </div>

                                {/* تفاصيل الأيام والتواريخ */}
                                <div className="rounded-xl bg-slate-950/70 border border-white/10 p-3 space-y-1.5 text-xs">
                                    <div className="flex items-center gap-1.5 text-cyan-300 font-bold">
                                        <Calendar size={14} className="shrink-0" />
                                        <span>
                                            المدة: {formatDayCountArabic(req.days)}
                                        </span>
                                    </div>
                                    <div className="text-slate-200 font-bold leading-relaxed break-words">
                                        التواريخ: {datesText || `${req.dayName} (${req.startDate})`}
                                    </div>
                                    <div
                                        className={`font-bold leading-relaxed break-words ${
                                            effectiveDeduction?.fromUnpaid > 0
                                                ? 'text-amber-300'
                                                : effectiveDeduction?.isSickReview
                                                ? 'text-amber-200'
                                                : 'text-emerald-300'
                                        }`}
                                    >
                                        طريقة الخصم{' '}
                                        {req.status === 'approved' ? '(المعتمدة)' : '(المتوقعة)'}:{' '}
                                        {effectiveDeduction?.summaryText || 'غير محدد'}
                                    </div>
                                    {req.status === 'rejected' && req.rejectionReason && (
                                        <div className="text-red-300 font-bold pt-1 border-t border-white/10 break-words">
                                            سبب الرفض: {req.rejectionReason}
                                        </div>
                                    )}
                                </div>

                                {/* وقت التقديم والمراجعة */}
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-bold">
                                    <span className="flex items-center gap-1">
                                        <Clock size={12} />
                                        تقديم: {formatDateTimeArabic(req.createdAt)}
                                    </span>
                                    {req.reviewedAt && (
                                        <span>
                                            مراجعة: {req.reviewedBy || 'الإدارة'} ({formatDateTimeArabic(req.reviewedAt)})
                                        </span>
                                    )}
                                </div>

                                {/* أزرار القبول والرفض للطلبات المعلّقة */}
                                {req.status === 'pending' && (
                                    <div className="pt-1 space-y-2">
                                        {!isRejectOpen ? (
                                            <div className="grid grid-cols-2 gap-2">
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => handleApprove(req)}
                                                    className="min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 active:scale-95 transition cursor-pointer"
                                                >
                                                    {isBusy ? (
                                                        <Loader2 size={16} className="animate-spin" />
                                                    ) : (
                                                        <CheckCircle2 size={16} />
                                                    )}
                                                    <span>قبول</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => {
                                                        setRejectingId(req.id!);
                                                        setRejectionReason('');
                                                    }}
                                                    className="min-h-[44px] px-3 rounded-xl bg-red-600/85 hover:bg-red-500 disabled:opacity-50 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-1.5 active:scale-95 transition cursor-pointer"
                                                >
                                                    <XCircle size={16} />
                                                    <span>رفض</span>
                                                </button>
                                            </div>
                                        ) : (
                                            <div className="rounded-xl bg-red-950/50 border border-red-500/40 p-2.5 space-y-2">
                                                <label className="block text-xs font-bold text-red-200">
                                                    سبب الرفض (اختياري):
                                                </label>
                                                <input
                                                    type="text"
                                                    value={rejectionReason}
                                                    onChange={(e) => setRejectionReason(e.target.value)}
                                                    placeholder="مثال: ضغط عمل في هذا اليوم"
                                                    className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-red-400/40 text-white text-base font-medium outline-none focus:border-red-300"
                                                />
                                                <div className="grid grid-cols-2 gap-2">
                                                    <button
                                                        type="button"
                                                        disabled={isBusy}
                                                        onClick={() => handleConfirmReject(req)}
                                                        className="min-h-[44px] px-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                                                    >
                                                        {isBusy ? (
                                                            <Loader2 size={15} className="animate-spin" />
                                                        ) : (
                                                            <XCircle size={15} />
                                                        )}
                                                        <span>تأكيد الرفض</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={isBusy}
                                                        onClick={() => {
                                                            setRejectingId(null);
                                                            setRejectionReason('');
                                                        }}
                                                        className="min-h-[44px] px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                                                    >
                                                        إلغاء
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default React.memo(LeaveRequests);
