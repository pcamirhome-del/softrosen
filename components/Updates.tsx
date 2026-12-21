import React from 'react';
import { User } from '../types';
import { APP_UPDATES, CURRENT_APP_VERSION } from '../data/appUpdates';
import { Sparkles, ShieldCheck, CheckCircle2, RefreshCw } from 'lucide-react';

interface UpdatesProps {
  user: User;
  hasPendingUpdate?: boolean;
  onApplyUpdate?: () => void;
}

const Updates: React.FC<UpdatesProps> = ({ user, hasPendingUpdate = false, onApplyUpdate }) => {
  const isAdmin = user?.role === 'admin';

  // تصفية التحديثات: أي تحديث خاص بـ admin (مثل أزرار PDF أو Excel أو أدوات الإدارة) يظهر فقط لـ admin، والباقي يظهر للجميع
  const visibleReleases = APP_UPDATES.map((release) => {
    const filteredItems = release.items.filter((item) => isAdmin || item.audience !== 'admin');
    return {
      ...release,
      items: filteredItems,
      hasAdminItems: filteredItems.some((item) => item.audience === 'admin')
    };
  }).filter((release) => release.items.length > 0);

  return (
    <div className="space-y-5 sm:space-y-6 pb-8 overflow-x-hidden max-w-4xl mx-auto" dir="rtl">
      {/* ترويسة الصفحة */}
      <div className="backdrop-blur-xl bg-slate-900/65 border border-blue-500/35 rounded-3xl p-4 sm:p-6 shadow-[0_0_25px_rgba(59,130,246,0.2)]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-3 rounded-2xl bg-blue-600/20 border border-blue-400/35 text-blue-300 shadow-[0_0_15px_rgba(59,130,246,0.25)] shrink-0">
              <Sparkles size={24} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-2xl font-black text-white truncate">
                  التحديثات وسجل الإصدارات
                </h2>
                {isAdmin && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-300 text-[11px] font-black shrink-0">
                    <ShieldCheck size={13} />
                    <span>صلاحيات admin</span>
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-blue-200/75 font-bold mt-1">
                الإصدار الحالي المثبت: <span dir="ltr" className="text-cyan-300 font-black">{CURRENT_APP_VERSION}</span>
              </p>
            </div>
          </div>

          {hasPendingUpdate && onApplyUpdate && (
            <button
              type="button"
              onClick={onApplyUpdate}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(37,99,235,0.45)] transition active:scale-95 cursor-pointer shrink-0"
            >
              <RefreshCw size={16} />
              <span>حدث الآن</span>
            </button>
          )}
        </div>
      </div>

      {/* قائمة التحديثات: كل تحديث منفصل في بطاقة مستقلة بدءاً من v 10.1.1 */}
      <div className="space-y-4">
        {visibleReleases.map((release, idx) => {
          const isLatest = idx === 0;
          return (
            <section
              key={release.version}
              className={`backdrop-blur-xl rounded-3xl p-4 sm:p-5 border transition-all duration-300 shadow-lg ${
                isLatest
                  ? 'bg-slate-900/75 border-cyan-400/45 shadow-[0_0_24px_rgba(34,211,238,0.16)]'
                  : 'bg-slate-900/60 border-blue-500/25 hover:border-blue-400/45'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-white/10">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span
                    dir="ltr"
                    className={`px-3 py-1 rounded-xl font-mono font-black text-xs sm:text-sm border shrink-0 ${
                      isLatest
                        ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                        : 'bg-blue-600/20 border-blue-400/35 text-blue-200'
                    }`}
                  >
                    {release.version}
                  </span>
                  <h3 className="text-sm sm:text-base font-black text-white break-words">
                    {release.title}
                  </h3>
                  {isLatest && (
                    <span className="px-2 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] sm:text-[11px] font-black shrink-0">
                      الأحدث
                    </span>
                  )}
                </div>

                <span className="text-[11px] font-bold text-blue-300/70 shrink-0">
                  {release.date}
                </span>
              </div>

              <ul className="space-y-2.5">
                {release.items.map((item) => {
                  const isAdminOnlyItem = item.audience === 'admin';
                  return (
                    <li
                      key={item.id}
                      className={`flex items-start justify-between gap-2.5 p-3 rounded-2xl border text-xs sm:text-sm leading-relaxed ${
                        isAdminOnlyItem
                          ? 'bg-amber-950/20 border-amber-500/30 text-amber-50'
                          : 'bg-slate-950/45 border-white/10 text-gray-100'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <CheckCircle2
                          size={16}
                          className={`mt-0.5 shrink-0 ${
                            isAdminOnlyItem ? 'text-amber-400' : 'text-cyan-400'
                          }`}
                        />
                        <span className="font-bold break-words">{item.text}</span>
                      </div>

                      {isAdmin && isAdminOnlyItem && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-300 text-[10px] sm:text-[11px] font-black whitespace-nowrap shrink-0">
                          <ShieldCheck size={12} />
                          <span>صلاحيات admin</span>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
};

export default React.memo(Updates);
