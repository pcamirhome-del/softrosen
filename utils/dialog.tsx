import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, Info, X, HelpCircle } from 'lucide-react';

type ToastSeverity = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  severity: ToastSeverity;
}

interface ConfirmRequest {
  id: number;
  message: string;
  resolve: (result: boolean) => void;
}

type Listener = () => void;

let toastCounter = 0;
let confirmCounter = 0;
let activeToasts: ToastItem[] = [];
let confirmQueue: ConfirmRequest[] = [];
const listeners = new Set<Listener>();

const notifyListeners = () => {
  listeners.forEach((fn) => fn());
};

const classifySeverity = (msg: string): ToastSeverity => {
  const lower = msg.toLowerCase();
  if (
    msg.includes('خطأ') ||
    msg.includes('فشل') ||
    msg.includes('تعذر') ||
    msg.includes('غير مسجل') ||
    msg.includes('غير صحيحة') ||
    msg.includes('لا توجد') ||
    msg.includes('لا يوجد') ||
    msg.includes('يرجى') ||
    msg.includes('يجب') ||
    msg.includes('اختر') ||
    msg.includes('مسبقاً') ||
    lower.includes('error')
  ) {
    return msg.includes('خطأ') || msg.includes('فشل') || msg.includes('تعذر') || lower.includes('error')
      ? 'error'
      : 'info';
  }
  if (msg.includes('بنجاح') || msg.includes('تم ')) {
    return 'success';
  }
  return 'info';
};

export const appAlert = (message: unknown): void => {
  const text = String(message ?? '');
  if (!text.trim()) return;
  const id = ++toastCounter;
  const severity = classifySeverity(text);
  activeToasts = [...activeToasts.slice(-3), { id, message: text, severity }];
  notifyListeners();

  window.setTimeout(() => {
    activeToasts = activeToasts.filter((t) => t.id !== id);
    notifyListeners();
  }, 4000);
};

export const dismissToast = (id: number): void => {
  activeToasts = activeToasts.filter((t) => t.id !== id);
  notifyListeners();
};

export const appConfirm = (message: string): Promise<boolean> => {
  return new Promise((resolve) => {
    const id = ++confirmCounter;
    confirmQueue = [...confirmQueue, { id, message, resolve }];
    notifyListeners();
  });
};

const resolveCurrentConfirm = (result: boolean) => {
  if (confirmQueue.length === 0) return;
  const [current, ...rest] = confirmQueue;
  confirmQueue = rest;
  notifyListeners();
  current.resolve(result);
};

export const GlobalDialogHost: React.FC = () => {
  const [, setTick] = useState(0);

  useEffect(() => {
    const update = () => setTick((n) => n + 1);
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, []);

  const currentConfirm = confirmQueue[0] || null;

  useEffect(() => {
    if (!currentConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        resolveCurrentConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentConfirm?.id]);

  return (
    <>
      {activeToasts.length > 0 && (
        <div
          dir="rtl"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[10050] flex flex-col gap-2 w-[92vw] max-w-md pointer-events-none"
        >
          {activeToasts.map((toast) => {
            const styleMap: Record<ToastSeverity, string> = {
              success:
                'bg-slate-900/95 border-emerald-500/50 text-emerald-100 shadow-[0_8px_25px_rgba(16,185,129,0.25)]',
              error:
                'bg-slate-900/95 border-red-500/50 text-red-100 shadow-[0_8px_25px_rgba(239,68,68,0.25)]',
              info:
                'bg-slate-900/95 border-blue-500/50 text-blue-100 shadow-[0_8px_25px_rgba(59,130,246,0.25)]',
            };
            const Icon =
              toast.severity === 'success'
                ? CheckCircle2
                : toast.severity === 'error'
                ? AlertTriangle
                : Info;
            const iconColor =
              toast.severity === 'success'
                ? 'text-emerald-400'
                : toast.severity === 'error'
                ? 'text-red-400'
                : 'text-blue-400';

            return (
              <div
                key={toast.id}
                role="status"
                className={`pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-2xl border backdrop-blur-xl transition-all duration-200 ${styleMap[toast.severity]}`}
              >
                <Icon size={18} className={`${iconColor} shrink-0 mt-0.5`} />
                <span className="flex-1 text-xs sm:text-sm font-bold leading-relaxed break-words">
                  {toast.message}
                </span>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="text-white/50 hover:text-white p-0.5 rounded-lg transition cursor-pointer shrink-0"
                  aria-label="إغلاق التنبيه"
                >
                  <X size={16} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {currentConfirm && (
        <div
          dir="rtl"
          className="fixed inset-0 z-[10060] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => resolveCurrentConfirm(false)}
        >
          <div
            className="w-full max-w-md bg-slate-900 border border-blue-500/40 rounded-3xl p-5 sm:p-6 shadow-[0_0_35px_rgba(37,99,235,0.35)] text-white space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-2xl bg-amber-500/15 border border-amber-400/30 text-amber-400 shrink-0">
                <HelpCircle size={22} />
              </div>
              <div className="flex-1">
                <h3 className="text-base sm:text-lg font-black text-white mb-1.5">تأكيد الإجراء</h3>
                <p className="text-xs sm:text-sm text-gray-200 font-semibold leading-relaxed whitespace-pre-line break-words">
                  {currentConfirm.message}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => resolveCurrentConfirm(true)}
                className="flex-1 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-black text-sm transition cursor-pointer shadow-lg active:scale-95"
              >
                تأكيد
              </button>
              <button
                type="button"
                onClick={() => resolveCurrentConfirm(false)}
                className="flex-1 py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-gray-200 font-bold text-sm transition cursor-pointer border border-white/10 active:scale-95"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
