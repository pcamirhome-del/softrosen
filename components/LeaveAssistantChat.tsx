import React, { useState, useEffect, useRef, useMemo } from 'react';
import { ref, push } from 'firebase/database';
import { db } from '../firebase';
import {
    onCachedValue,
    enqueueOrExecuteWrite,
    upsertCachedChild
} from '../firebaseCache';
import {
    User,
    LeaveChatMessage,
    LeaveRequest,
    LeaveRequestType,
    LeaveRequestDeductionBreakdown,
    LeaveRequestDateEntry
} from '../types';
import {
    MessageSquare,
    X,
    Send,
    CalendarPlus,
    RotateCcw,
    CheckCircle2,
    AlertTriangle,
    Calendar,
    Clock,
    ShieldCheck
} from 'lucide-react';
import {
    getSafeUserChatKey,
    detectLeaveIntent,
    normalizeArabicSimple,
    getTodayLocalDateStr,
    getArabicDayName,
    buildLeaveDatesList,
    formatLeaveTypeLabel,
    formatDayCountArabic,
    formatDatesRangeSummary,
    resolveEmployeeLeaveProfile,
    calculateLeaveDeductionBreakdown,
    appendLeaveChatMessage
} from '../utils/leaveAssistantUtils';

interface LeaveAssistantChatProps {
    user: User;
}

type FlowStep =
    | 'idle'
    | 'choose_type'
    | 'choose_date'
    | 'choose_days'
    | 'exhausted_warning'
    | 'confirm_final';

interface DraftLeaveRequest {
    employeeId: string;
    employeeName: string;
    username: string;
    annual: number;
    casual: number;
    leaveType?: LeaveRequestType;
    startDate?: string;
    days?: number;
    dates?: LeaveRequestDateEntry[];
    deduction?: LeaveRequestDeductionBreakdown;
}

const formatChatTime = (ts: number): string => {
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

const LeaveAssistantChat: React.FC<LeaveAssistantChatProps> = ({ user }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [messages, setMessages] = useState<LeaveChatMessage[]>([]);
    const [inputText, setInputText] = useState('');
    const [step, setStep] = useState<FlowStep>('idle');
    const [draft, setDraft] = useState<DraftLeaveRequest | null>(null);
    const [selectedDate, setSelectedDate] = useState<string>(() => getTodayLocalDateStr());
    const [customDaysInput, setCustomDaysInput] = useState<string>('1');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [usersMap, setUsersMap] = useState<Record<string, any>>({});
    const [balancesMap, setBalancesMap] = useState<Record<string, any>>({});
    const [dataLoaded, setDataLoaded] = useState({ users: false, balances: false });

    const messagesEndRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const welcomeSentRef = useRef<string | null>(null);
    const floatingBtnRef = useRef<HTMLButtonElement>(null);
    const dragStateRef = useRef<{
        active: boolean;
        moved: boolean;
        pointerId: number;
        startX: number;
        startY: number;
        originX: number;
        originY: number;
    } | null>(null);
    const [btnPos, setBtnPos] = useState<{ x: number; y: number } | null>(() => {
        try {
            const raw = localStorage.getItem('softrose_leave_btn_pos_v1');
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
                return { x: parsed.x, y: parsed.y };
            }
        } catch {}
        return null;
    });

    const clampBtnPos = (x: number, y: number) => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
        const isMobile = vw < 768;
        const rect = floatingBtnRef.current?.getBoundingClientRect();
        const btnW = rect?.width || 56;
        const btnH = rect?.height || 56;
        const minX = 6;
        const maxX = Math.max(minX, vw - btnW - 6);
        const minY = isMobile ? 58 : 12;
        const maxY = Math.max(minY, vh - btnH - (isMobile ? 74 : 16));
        return {
            x: Math.min(Math.max(x, minX), maxX),
            y: Math.min(Math.max(y, minY), maxY)
        };
    };

    useEffect(() => {
        const handleResize = () => {
            setBtnPos((prev) => (prev ? clampBtnPos(prev.x, prev.y) : prev));
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        if (!isOpen && btnPos) {
            setBtnPos((prev) => (prev ? clampBtnPos(prev.x, prev.y) : prev));
        }
    }, [isOpen]);

    const safeUserKey = useMemo(() => getSafeUserChatKey(user), [user.key, user.username]);
    const displayEmployeeName = user.name || user.username || 'موظف';

    // Read ONLY this logged-in employee's private chat session
    useEffect(() => {
        if (!safeUserKey) return;
        const chatPath = `leave_chat_sessions/${safeUserKey}/messages`;
        const chatRef = ref(db, chatPath);
        const unsub = onCachedValue(
            chatRef,
            `leave_chat_sessions_${safeUserKey}_messages`,
            (snapshot) => {
                if (!snapshot.exists()) {
                    setMessages([]);
                    return;
                }
                const raw = snapshot.val() || {};
                const list: LeaveChatMessage[] = Object.entries(raw)
                    .map(([k, v]: [string, any]) => ({
                        id: v?.id || k,
                        sender: v?.sender || 'assistant',
                        text: String(v?.text || ''),
                        timestamp: Number(v?.timestamp) || 0,
                        metaType: v?.metaType,
                        requestId: v?.requestId
                    }))
                    .filter((m) => m.text.trim().length > 0)
                    .sort((a, b) => a.timestamp - b.timestamp);
                setMessages(list);
            }
        );
        return () => unsub();
    }, [safeUserKey]);

    // Subscribe to users & leave_balances for real balance lookup when chat opens
    useEffect(() => {
        if (!isOpen) return;
        const unsubUsers = onCachedValue(ref(db, 'users'), 'users', (snapshot) => {
            setUsersMap(snapshot.exists() ? (snapshot.val() || {}) : {});
            setDataLoaded((prev) => ({ ...prev, users: true }));
        });
        const unsubBalances = onCachedValue(ref(db, 'leave_balances'), 'leave_balances', (snapshot) => {
            setBalancesMap(snapshot.exists() ? (snapshot.val() || {}) : {});
            setDataLoaded((prev) => ({ ...prev, balances: true }));
        });
        return () => {
            unsubUsers();
            unsubBalances();
        };
    }, [isOpen]);

    // Scroll to bottom when messages or interactive cards change
    useEffect(() => {
        if (!isOpen) return;
        const timer = window.setTimeout(() => {
            messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }, 60);
        return () => window.clearTimeout(timer);
    }, [messages.length, step, isOpen]);

    // Send a one-time local welcome bubble when a brand-new employee opens the chat
    useEffect(() => {
        if (!isOpen || !safeUserKey || messages.length > 0) return;
        if (welcomeSentRef.current === safeUserKey) return;
        welcomeSentRef.current = safeUserKey;

        const welcomeText = `أهلاً بك يا ${displayEmployeeName} 👋\nأنا مساعد الإجازات المخصص لتقديم طلبات الإجازات فقط.\nاضغط على زر "تقديم إجازة" بالأسفل أو اكتب مثلاً "عايز إجازة" للبدء.`;
        setMessages([
            {
                id: 'local_welcome',
                sender: 'assistant',
                text: welcomeText,
                timestamp: Date.now(),
                metaType: 'info'
            }
        ]);
    }, [isOpen, safeUserKey, messages.length, displayEmployeeName]);

    const currentProfile = useMemo(
        () => resolveEmployeeLeaveProfile(user, usersMap, balancesMap),
        [user, usersMap, balancesMap]
    );

    const previewDayName = useMemo(() => getArabicDayName(selectedDate), [selectedDate]);
    const previewDaysNum = useMemo(() => {
        const parsed = Math.floor(Number(customDaysInput));
        return isNaN(parsed) || parsed < 1 ? 1 : Math.min(30, parsed);
    }, [customDaysInput]);

    const previewDatesList = useMemo(() => {
        if (!draft?.startDate) return [];
        return buildLeaveDatesList(draft.startDate, previewDaysNum);
    }, [draft?.startDate, previewDaysNum]);

    const addAssistantMsg = async (
        text: string,
        metaType?: LeaveChatMessage['metaType']
    ) => {
        await appendLeaveChatMessage(safeUserKey, {
            sender: 'assistant',
            text,
            metaType
        });
    };

    const addUserMsg = async (text: string) => {
        await appendLeaveChatMessage(safeUserKey, {
            sender: 'user',
            text
        });
    };

    const resetFlow = () => {
        setStep('idle');
        setDraft(null);
        setSelectedDate(getTodayLocalDateStr());
        setCustomDaysInput('1');
    };

    const startLeaveFlow = async (fromUserText?: string) => {
        if (fromUserText) {
            await addUserMsg(fromUserText);
        } else {
            await addUserMsg('تقديم إجازة');
        }

        if (!dataLoaded.users && !dataLoaded.balances && Object.keys(usersMap).length === 0 && Object.keys(balancesMap).length === 0) {
            await addAssistantMsg(
                'جاري تحميل بيانات رصيدك الفعلية... يرجى المحاولة بعد ثوانٍ.',
                'info'
            );
            return;
        }

        const profile = resolveEmployeeLeaveProfile(user, usersMap, balancesMap);
        if (!profile) {
            resetFlow();
            await addAssistantMsg(
                `عذراً يا ${displayEmployeeName}، لم يتم العثور على ملف رصيد إجازات مرتبط بحسابك الحالي.\nيرجى التواصل مع الإدارة (Admin) لربط حسابك بملف الموظفين أولاً.`,
                'warning'
            );
            return;
        }

        setDraft({
            employeeId: profile.employeeId,
            employeeName: profile.employeeName,
            username: profile.username,
            annual: profile.annual,
            casual: profile.casual
        });
        setSelectedDate(getTodayLocalDateStr());
        setCustomDaysInput('1');
        setStep('choose_type');

        await addAssistantMsg(
            [
                `تم العثور على ملفك بنجاح يا ${profile.employeeName} ✅`,
                `رصيدك المتاح حالياً: السنوي (${profile.annual} يوم) | العارضة (${profile.casual} يوم)`,
                'ما هو نوع الإجازة؟'
            ].join('\n'),
            'info'
        );
    };

    const handleSelectType = async (leaveType: LeaveRequestType) => {
        if (!draft) return;
        const label = formatLeaveTypeLabel(leaveType);
        await addUserMsg(label);

        setDraft((prev) => (prev ? { ...prev, leaveType } : prev));
        setSelectedDate(getTodayLocalDateStr());
        setStep('choose_date');

        const noteLine =
            leaveType === 'sick'
                ? '\nملاحظة: الإجازة المرضية تخضع لمراجعة الإدارة ولا يتم خصمها تلقائياً من السنوي أو العارضة.'
                : '';

        await addAssistantMsg(
            `تمام، اخترت إجازة (${label}).${noteLine}\nيوم إيه وتاريخ كام؟`,
            'info'
        );
    };

    const handleConfirmDate = async () => {
        if (!draft || !selectedDate) return;
        const dayName = getArabicDayName(selectedDate);
        await addUserMsg(`${dayName} (${selectedDate})`);

        setDraft((prev) => (prev ? { ...prev, startDate: selectedDate } : prev));
        setCustomDaysInput('1');
        setStep('choose_days');

        await addAssistantMsg(
            `التاريخ المختار: ${dayName} (${selectedDate})\nهتاخد كام يوم؟`,
            'info'
        );
    };

    const handleConfirmDays = async (rawDays: number) => {
        if (!draft || !draft.leaveType || !draft.startDate) return;
        const days = Math.max(1, Math.min(30, Math.round(Number(rawDays) || 1)));
        const dates = buildLeaveDatesList(draft.startDate, days);
        const deduction = calculateLeaveDeductionBreakdown(
            draft.leaveType,
            days,
            draft.annual,
            draft.casual
        );

        await addUserMsg(formatDayCountArabic(days));

        const updatedDraft: DraftLeaveRequest = {
            ...draft,
            days,
            dates,
            deduction
        };
        setDraft(updatedDraft);

        const datesSummary = formatDatesRangeSummary(dates);
        const isInsufficient =
            draft.leaveType !== 'sick' &&
            (draft.annual + draft.casual === 0 || deduction.fromUnpaid > 0);

        if (isInsufficient) {
            setStep('exhausted_warning');
            const detailLine =
                deduction.fromAnnual > 0 || deduction.fromCasual > 0
                    ? `\nسيتم توزيع المدة كالتالي: ${deduction.summaryText}.`
                    : `\nالمدة كاملة (${formatDayCountArabic(deduction.fromUnpaid)}) ستُحتسب خصم من المرتب.`;

            await addAssistantMsg(
                [
                    `⚠️ رصيدك خلص، وأي إجازة إضافية هتتخصم من المرتب${detailLine}`,
                    `الأيام المختارة: ${datesSummary}`,
                    'هل ترغب في المتابعة؟'
                ].join('\n'),
                'warning'
            );
            return;
        }

        setStep('confirm_final');
        await sendFinalConfirmationMessage(updatedDraft);
    };

    const sendFinalConfirmationMessage = async (currentDraft: DraftLeaveRequest) => {
        if (!currentDraft.leaveType || !currentDraft.dates || !currentDraft.deduction || !currentDraft.days) {
            return;
        }
        const label = formatLeaveTypeLabel(currentDraft.leaveType);
        const datesSummary = formatDatesRangeSummary(currentDraft.dates);

        await addAssistantMsg(
            [
                '📋 مراجعة نهائية لطلب الإجازة قبل الإرسال:',
                `• اسم الموظف: ${currentDraft.employeeName}`,
                `• نوع الإجازة: ${label}`,
                `• عدد الأيام: ${formatDayCountArabic(currentDraft.days)}`,
                `• الأيام والتواريخ: ${datesSummary}`,
                `• طريقة الخصم: ${currentDraft.deduction.summaryText}`,
                '',
                'هل تريد تأكيد وإرسال الطلب إلى الإدارة؟'
            ].join('\n'),
            'info'
        );
    };

    const handleWarningChoice = async (proceed: boolean) => {
        if (!draft) return;
        if (!proceed) {
            await addUserMsg('لا');
            resetFlow();
            await addAssistantMsg('تم إلغاء الطلب ولم يتم تسجيل أي بيانات أو خصم أي رصيد.', 'info');
            return;
        }
        await addUserMsg('نعم');
        setStep('confirm_final');
        await sendFinalConfirmationMessage(draft);
    };

    const handleFinalConfirm = async (confirmed: boolean) => {
        if (!draft || isSubmitting) return;
        if (!confirmed) {
            await addUserMsg('لا');
            resetFlow();
            await addAssistantMsg('تم إلغاء الطلب بنجاح ولم يتم إرسال أو حفظ أي بيانات.', 'info');
            return;
        }

        if (!draft.leaveType || !draft.startDate || !draft.dates || !draft.days || !draft.deduction) {
            resetFlow();
            return;
        }

        setIsSubmitting(true);
        try {
            await addUserMsg('نعم');
            const reqRef = push(ref(db, 'leave_requests'));
            const reqId = reqRef.key || `lr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const endDate = draft.dates[draft.dates.length - 1]?.date || draft.startDate;
            const dayName = draft.dates[0]?.dayName || getArabicDayName(draft.startDate);

            const payload: LeaveRequest = {
                id: reqId,
                userKey: safeUserKey,
                employeeId: draft.employeeId,
                username: draft.username,
                employeeName: draft.employeeName,
                leaveType: draft.leaveType,
                leaveTypeLabel: formatLeaveTypeLabel(draft.leaveType),
                startDate: draft.startDate,
                endDate,
                dayName,
                dates: draft.dates,
                days: draft.days,
                deduction: draft.deduction,
                status: 'pending',
                createdAt: Date.now()
            };

            upsertCachedChild('leave_requests', reqId, payload);

            const writeRes = await enqueueOrExecuteWrite({
                type: 'set',
                path: `leave_requests/${reqId}`,
                payload,
                createdAt: Date.now()
            });

            resetFlow();
            await addAssistantMsg(
                [
                    `✅ تم إرسال طلب الإجازة (${payload.leaveTypeLabel}) بنجاح وهو الآن قيد مراجعة الإدارة.`,
                    `التواريخ: ${formatDatesRangeSummary(payload.dates)}`,
                    `طريقة الخصم المتوقعة: ${payload.deduction.summaryText}`,
                    writeRes.queued
                        ? 'ملاحظة: لا يوجد اتصال حالياً، تم حفظ الطلب وسيُرسل تلقائياً فور عودة الإنترنت.'
                        : 'سيصلك تحديث هنا فور قبول أو رفض الطلب.'
                ].join('\n'),
                'success'
            );
        } catch (err) {
            console.error('Failed to submit leave request:', err);
            await addAssistantMsg('حدث خطأ أثناء إرسال الطلب، يرجى المحاولة مرة أخرى.', 'error');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCancelFlow = async () => {
        if (step === 'idle') return;
        resetFlow();
        await addAssistantMsg('تم إلغاء الطلب الحالي. يمكنك بدء طلب جديد في أي وقت.', 'info');
    };

    const handleSendText = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = inputText.trim();
        if (!trimmed) return;
        setInputText('');

        const norm = normalizeArabicSimple(trimmed);
        if (norm === 'الغاء' || norm === 'الغي' || norm === 'cancel') {
            if (step !== 'idle') {
                await addUserMsg(trimmed);
                resetFlow();
                await addAssistantMsg('تم إلغاء الطلب ولم يتم حفظ أي بيانات.', 'info');
                return;
            }
        }

        if (step === 'exhausted_warning') {
            if (norm === 'نعم' || norm === 'اه' || norm === 'موافق' || norm === 'ايوة' || norm === 'ايوه') {
                await handleWarningChoice(true);
                return;
            }
            if (norm === 'لا' || norm === 'لأ' || norm === 'الغاء') {
                await handleWarningChoice(false);
                return;
            }
        }

        if (step === 'confirm_final') {
            if (norm === 'نعم' || norm === 'موافق' || norm === 'تاكيد' || norm === 'ارسال') {
                await handleFinalConfirm(true);
                return;
            }
            if (norm === 'لا' || norm === 'لأ' || norm === 'الغاء') {
                await handleFinalConfirm(false);
                return;
            }
        }

        if (step === 'choose_type') {
            if (norm.includes('سنوي')) {
                await handleSelectType('annual');
                return;
            }
            if (norm.includes('عارضه')) {
                await handleSelectType('casual');
                return;
            }
            if (norm.includes('امتحان')) {
                await handleSelectType('exams');
                return;
            }
            if (norm.includes('مرض')) {
                await handleSelectType('sick');
                return;
            }
        }

        if (step === 'choose_days') {
            const num = Number(trimmed.replace(/[^\d.]/g, ''));
            if (!isNaN(num) && num >= 1 && num <= 30) {
                await handleConfirmDays(num);
                return;
            }
        }

        if (detectLeaveIntent(trimmed)) {
            await startLeaveFlow(trimmed);
            return;
        }

        // Off-topic polite refusal
        await addUserMsg(trimmed);
        await addAssistantMsg(
            'عذراً، هذا المساعد مخصص فقط لتقديم طلبات الإجازات والاستفسار عنها.\nلتقديم طلب إجازة جديد اضغط على زر "تقديم إجازة" بالأسفل أو اكتب "عايز إجازة".',
            'info'
        );
    };

    const handleOpen = () => {
        setIsOpen(true);
        window.setTimeout(() => {
            inputRef.current?.focus();
        }, 120);
    };

    const handleBtnPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const rect = e.currentTarget.getBoundingClientRect();
        dragStateRef.current = {
            active: true,
            moved: false,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            originX: rect.left,
            originY: rect.top
        };
        try {
            e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
    };

    const handleBtnPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
        const st = dragStateRef.current;
        if (!st || !st.active || st.pointerId !== e.pointerId) return;
        const dx = e.clientX - st.startX;
        const dy = e.clientY - st.startY;
        if (!st.moved && Math.hypot(dx, dy) < 6) return;
        st.moved = true;
        const nextPos = clampBtnPos(st.originX + dx, st.originY + dy);
        setBtnPos(nextPos);
    };

    const handleBtnPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
        const st = dragStateRef.current;
        if (!st || !st.active || st.pointerId !== e.pointerId) return;
        try {
            e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {}
        const wasMoved = st.moved;
        dragStateRef.current = null;
        if (wasMoved) {
            const dx = e.clientX - st.startX;
            const dy = e.clientY - st.startY;
            const finalPos = clampBtnPos(st.originX + dx, st.originY + dy);
            setBtnPos(finalPos);
            try {
                localStorage.setItem('softrose_leave_btn_pos_v1', JSON.stringify(finalPos));
            } catch {}
        } else {
            handleOpen();
        }
    };

    const handleBtnPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
        const st = dragStateRef.current;
        if (st && st.pointerId === e.pointerId) {
            dragStateRef.current = null;
        }
    };

    const buttonStyle: React.CSSProperties | undefined = btnPos
        ? { left: `${btnPos.x}px`, top: `${btnPos.y}px`, bottom: 'auto', right: 'auto', touchAction: 'none' }
        : { touchAction: 'none' };

    return (
        <>
            {/* زر عائم أنيق قابل للتحريك بالسحب على الهاتف والكمبيوتر */}
            {!isOpen && (
                <button
                    ref={floatingBtnRef}
                    type="button"
                    onPointerDown={handleBtnPointerDown}
                    onPointerMove={handleBtnPointerMove}
                    onPointerUp={handleBtnPointerUp}
                    onPointerCancel={handleBtnPointerCancel}
                    style={buttonStyle}
                    aria-label="مساعد الإجازات"
                    className={`fixed ${btnPos ? '' : 'bottom-20 left-3 md:bottom-6 md:left-6'} z-[70] w-14 h-14 rounded-full bg-gradient-to-br from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white font-bold flex flex-col items-center justify-center gap-0.5 border border-cyan-300/60 shadow-[0_6px_22px_rgba(6,182,212,0.45)] active:scale-95 transition-transform cursor-grab active:cursor-grabbing select-none touch-none`}
                >
                    <MessageSquare size={18} className="shrink-0" />
                    <span className="text-[10px] font-black leading-none whitespace-nowrap">مساعد</span>
                </button>
            )}

            {/* نافذة شات خاصة بكل موظف (بدون backdrop-blur ثقيل على الهاتف) */}
            {isOpen && (
                <div
                    dir="rtl"
                    className="fixed inset-x-2 bottom-20 md:inset-x-auto md:left-6 md:bottom-6 md:w-[390px] h-[72vh] max-h-[620px] md:h-[580px] z-[88] flex flex-col rounded-2xl bg-slate-950 border border-blue-500/50 shadow-[0_12px_40px_rgba(0,0,0,0.75)] overflow-hidden"
                >
                    {/* رأس النافذة */}
                    <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-3 bg-gradient-to-r from-slate-900 to-blue-950 border-b border-blue-500/30">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-blue-600/30 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shrink-0">
                                <CalendarPlus size={18} />
                            </div>
                            <div className="min-w-0">
                                <div className="text-sm font-black text-white leading-tight truncate">
                                    مساعد الإجازات
                                </div>
                                <div className="flex items-center gap-1 text-[11px] font-bold text-cyan-300 truncate">
                                    <ShieldCheck size={12} className="shrink-0" />
                                    <span className="truncate">{displayEmployeeName}</span>
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            {step !== 'idle' && (
                                <button
                                    type="button"
                                    onClick={handleCancelFlow}
                                    title="إلغاء الطلب الحالي"
                                    className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-amber-300 hover:bg-amber-500/15 transition cursor-pointer"
                                >
                                    <RotateCcw size={17} />
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setIsOpen(false)}
                                aria-label="إغلاق مساعد الإجازات"
                                className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-gray-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
                            >
                                <X size={19} />
                            </button>
                        </div>
                    </div>

                    {/* شريط الرصيد الحالي المصغر للموظف */}
                    {currentProfile && (
                        <div className="shrink-0 grid grid-cols-2 gap-2 px-3 py-2 bg-slate-900/90 border-b border-white/10 text-[11px] font-bold">
                            <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-blue-500/10 border border-blue-400/25 text-blue-200">
                                <span>السنوي المتاح</span>
                                <span className="text-white font-black">{currentProfile.annual} يوم</span>
                            </div>
                            <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-cyan-500/10 border border-cyan-400/25 text-cyan-200">
                                <span>العارضة المتاحة</span>
                                <span className="text-white font-black">{currentProfile.casual} يوم</span>
                            </div>
                        </div>
                    )}

                    {/* منطقة الرسائل */}
                    <div className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-2.5 bg-slate-950">
                        {messages.map((msg) => {
                            const isUser = msg.sender === 'user';
                            const isWarning = msg.metaType === 'warning';
                            const isSuccess = msg.metaType === 'success' || msg.metaType === 'status_update';
                            const isError = msg.metaType === 'error';

                            let bubbleClasses =
                                'bg-slate-800/95 border-blue-500/25 text-slate-100';
                            if (isUser) {
                                bubbleClasses =
                                    'bg-blue-600 border-blue-400/50 text-white';
                            } else if (isWarning) {
                                bubbleClasses =
                                    'bg-amber-950/90 border-amber-500/50 text-amber-100';
                            } else if (isSuccess) {
                                bubbleClasses =
                                    'bg-emerald-950/90 border-emerald-500/50 text-emerald-100';
                            } else if (isError) {
                                bubbleClasses =
                                    'bg-red-950/90 border-red-500/50 text-red-100';
                            }

                            return (
                                <div
                                    key={msg.id}
                                    className={`flex flex-col ${isUser ? 'items-start' : 'items-end'}`}
                                >
                                    <div
                                        className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 border text-[13px] leading-relaxed whitespace-pre-line break-words ${bubbleClasses}`}
                                    >
                                        {msg.text}
                                    </div>
                                    <span className="text-[10px] text-slate-500 mt-1 px-1 flex items-center gap-1">
                                        <Clock size={10} />
                                        {formatChatTime(msg.timestamp)}
                                    </span>
                                </div>
                            );
                        })}

                        {/* أزرار تفاعلية حسب الخطوة الحالية */}
                        {step === 'idle' && (
                            <div className="pt-1 flex justify-end">
                                <button
                                    type="button"
                                    onClick={() => startLeaveFlow()}
                                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white text-sm font-black flex items-center gap-2 border border-cyan-300/40 shadow-md active:scale-95 transition cursor-pointer"
                                >
                                    <CalendarPlus size={16} />
                                    <span>تقديم إجازة</span>
                                </button>
                            </div>
                        )}

                        {step === 'choose_type' && (
                            <div className="pt-1 bg-slate-900 border border-blue-500/30 rounded-2xl p-2.5 space-y-2">
                                <div className="text-xs font-bold text-cyan-300 px-1">
                                    اختر نوع الإجازة:
                                </div>
                                <div className="grid grid-cols-4 gap-1.5">
                                    {(['annual', 'casual', 'exams', 'sick'] as LeaveRequestType[]).map((type) => (
                                        <button
                                            key={type}
                                            type="button"
                                            onClick={() => handleSelectType(type)}
                                            className="min-h-[44px] px-1 py-2 rounded-xl bg-slate-800 hover:bg-blue-600 border border-blue-400/35 text-white text-[11px] sm:text-xs font-bold leading-tight break-words text-center active:scale-95 transition cursor-pointer"
                                        >
                                            {formatLeaveTypeLabel(type)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {step === 'choose_date' && (
                            <div className="pt-1 bg-slate-900 border border-blue-500/30 rounded-2xl p-3 space-y-2.5">
                                <div className="flex items-center gap-1.5 text-xs font-bold text-cyan-300">
                                    <Calendar size={14} />
                                    <span>حدد تاريخ بداية الإجازة:</span>
                                </div>
                                <input
                                    type="date"
                                    value={selectedDate}
                                    onChange={(e) => setSelectedDate(e.target.value)}
                                    className="w-full min-h-[44px] px-3 rounded-xl bg-slate-800 border border-blue-400/40 text-white text-base font-bold outline-none focus:border-cyan-400"
                                />
                                <div className="text-xs font-bold text-slate-300 bg-slate-800/70 rounded-xl px-3 py-2 border border-white/10">
                                    اليوم المختار:{' '}
                                    <span className="text-cyan-300">
                                        {previewDayName} ({selectedDate})
                                    </span>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        onClick={handleConfirmDate}
                                        className="min-h-[44px] px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-black active:scale-95 transition cursor-pointer"
                                    >
                                        تأكيد التاريخ
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleCancelFlow}
                                        className="min-h-[44px] px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-white/10 text-slate-200 text-xs font-bold active:scale-95 transition cursor-pointer"
                                    >
                                        إلغاء
                                    </button>
                                </div>
                            </div>
                        )}

                        {step === 'choose_days' && (
                            <div className="pt-1 bg-slate-900 border border-blue-500/30 rounded-2xl p-3 space-y-2.5">
                                <div className="text-xs font-bold text-cyan-300">
                                    اختر عدد الأيام:
                                </div>
                                <div className="grid grid-cols-4 gap-1.5">
                                    {[1, 2, 3, 4].map((num) => (
                                        <button
                                            key={num}
                                            type="button"
                                            onClick={() => handleConfirmDays(num)}
                                            className="min-h-[44px] px-1 py-2 rounded-xl bg-slate-800 hover:bg-blue-600 border border-blue-400/35 text-white text-xs font-black leading-tight text-center active:scale-95 transition cursor-pointer"
                                        >
                                            {num === 1 ? 'يوم' : num === 2 ? 'يومين' : `${num} أيام`}
                                        </button>
                                    ))}
                                </div>
                                <div className="flex items-center gap-2">
                                    <input
                                        type="number"
                                        min={1}
                                        max={30}
                                        inputMode="numeric"
                                        value={customDaysInput}
                                        onChange={(e) => setCustomDaysInput(e.target.value)}
                                        className="flex-1 min-h-[44px] px-3 rounded-xl bg-slate-800 border border-blue-400/40 text-white text-base font-bold outline-none focus:border-cyan-400"
                                        placeholder="عدد آخر"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => handleConfirmDays(previewDaysNum)}
                                        className="min-h-[44px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-black whitespace-nowrap active:scale-95 transition cursor-pointer"
                                    >
                                        تأكيد
                                    </button>
                                </div>
                                {previewDatesList.length > 0 && (
                                    <div className="text-[11px] font-bold text-slate-300 bg-slate-800/70 rounded-xl px-2.5 py-2 border border-white/10 max-h-24 overflow-y-auto">
                                        الأيام الناتجة: {formatDatesRangeSummary(previewDatesList)}
                                    </div>
                                )}
                            </div>
                        )}

                        {step === 'exhausted_warning' && (
                            <div className="pt-1 bg-amber-950/70 border border-amber-500/45 rounded-2xl p-3 space-y-2">
                                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-200">
                                    <AlertTriangle size={15} className="shrink-0" />
                                    <span>هل تريد المتابعة مع الخصم من المرتب؟</span>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        onClick={() => handleWarningChoice(true)}
                                        className="min-h-[44px] rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-sm font-black active:scale-95 transition cursor-pointer"
                                    >
                                        نعم
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleWarningChoice(false)}
                                        className="min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 border border-white/15 text-slate-100 text-sm font-bold active:scale-95 transition cursor-pointer"
                                    >
                                        لا
                                    </button>
                                </div>
                            </div>
                        )}

                        {step === 'confirm_final' && (
                            <div className="pt-1 bg-slate-900 border border-emerald-500/40 rounded-2xl p-3 space-y-2">
                                <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                                    <CheckCircle2 size={15} className="shrink-0" />
                                    <span>تأكيد إرسال الطلب للإدارة:</span>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        disabled={isSubmitting}
                                        onClick={() => handleFinalConfirm(true)}
                                        className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-black active:scale-95 transition cursor-pointer"
                                    >
                                        {isSubmitting ? 'جاري الإرسال...' : 'نعم'}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isSubmitting}
                                        onClick={() => handleFinalConfirm(false)}
                                        className="min-h-[44px] rounded-xl bg-red-600/80 hover:bg-red-500 disabled:opacity-50 text-white text-sm font-bold active:scale-95 transition cursor-pointer"
                                    >
                                        لا
                                    </button>
                                </div>
                            </div>
                        )}

                        <div ref={messagesEndRef} />
                    </div>

                    {/* شريط الكتابة */}
                    <form
                        onSubmit={handleSendText}
                        className="shrink-0 flex items-center gap-2 p-2.5 bg-slate-900 border-t border-blue-500/30"
                    >
                        <input
                            ref={inputRef}
                            type="text"
                            value={inputText}
                            onChange={(e) => setInputText(e.target.value)}
                            placeholder='اكتب "عايز إجازة"...'
                            className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-slate-800 border border-blue-500/35 text-white placeholder-slate-400 text-base font-medium outline-none focus:border-cyan-400"
                        />
                        <button
                            type="submit"
                            aria-label="إرسال"
                            className="min-w-[44px] min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center active:scale-95 transition cursor-pointer shrink-0"
                        >
                            <Send size={18} />
                        </button>
                    </form>
                </div>
            )}
        </>
    );
};

export default React.memo(LeaveAssistantChat);
