import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface MultiSelectOption {
  value: string;
  label: string;
}

interface MultiSelectDropdownProps {
  options: (string | MultiSelectOption)[];
  selected: string[];
  onChange: (next: string[]) => void;
  allLabel?: string;
  selectAllLabel?: string;
  className?: string;
  buttonClassName?: string;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
}

/**
 * قائمة منسدلة متعددة الاختيارات بمربع اختيار (Checkbox) بجانب كل خيار على اليمين
 * مع خيار "تحديد الكل" في الأعلى.
 * الدلالة: selected = [] تعني تحديد الكل (بدون تقييد).
 */
const MultiSelectDropdown: React.FC<MultiSelectDropdownProps> = ({
  options,
  selected,
  onChange,
  allLabel = 'الكل',
  selectAllLabel = 'تحديد الكل',
  className = '',
  buttonClassName = '',
  disabled = false,
  searchable,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const normalizedOptions = useMemo<MultiSelectOption[]>(() => {
    const seen = new Set<string>();
    const list: MultiSelectOption[] = [];
    for (const opt of options) {
      const normalized = typeof opt === 'string' ? { value: opt, label: opt } : opt;
      if (!normalized || normalized.value === '' || seen.has(normalized.value)) continue;
      seen.add(normalized.value);
      list.push(normalized);
    }
    return list;
  }, [options]);

  const showSearch = searchable ?? normalizedOptions.length > 7;

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return normalizedOptions;
    return normalizedOptions.filter((opt) => opt.label.toLowerCase().includes(q));
  }, [normalizedOptions, search]);

  useEffect(() => {
    if (!isOpen) {
      setSearch('');
      return;
    }
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen]);

  const isAllSelected =
    selected.length === 0 ||
    (normalizedOptions.length > 0 && selected.length >= normalizedOptions.length &&
      normalizedOptions.every((opt) => selected.includes(opt.value)));

  const handleToggleAll = () => {
    if (isAllSelected) {
      // already all selected -> keep as empty array meaning all (or let user click items)
      onChange([]);
    } else {
      onChange([]);
    }
  };

  const handleToggleOption = (value: string) => {
    if (selected.length === 0) {
      // switching from "All" to single selected item immediately
      onChange([value]);
      return;
    }
    if (selected.includes(value)) {
      const next = selected.filter((v) => v !== value);
      onChange(next);
    } else {
      const next = [...selected, value];
      // if user manually selected all options, collapse to [] (All)
      if (normalizedOptions.length > 0 && normalizedOptions.every((o) => next.includes(o.value))) {
        onChange([]);
      } else {
        onChange(next);
      }
    }
  };

  const summaryText = useMemo(() => {
    if (isAllSelected) return allLabel;
    if (selected.length === 1) {
      const found = normalizedOptions.find((o) => o.value === selected[0]);
      return found ? found.label : selected[0];
    }
    return `تم تحديد (${selected.length})`;
  }, [isAllSelected, allLabel, selected, normalizedOptions]);

  return (
    <div ref={containerRef} dir="rtl" className={`relative w-full min-w-0 ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen((prev) => !prev)}
        className={
          buttonClassName ||
          'w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-gray-800 text-white border border-white/15 font-bold text-base sm:text-sm flex items-center justify-between gap-2 text-right transition hover:border-blue-400/50 focus:border-blue-400 outline-none cursor-pointer disabled:opacity-50'
        }
      >
        <span className="truncate flex-1 text-right">{summaryText}</span>
        <div className="flex items-center gap-1 shrink-0">
          {!isAllSelected && !disabled && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onChange([]);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation();
                  onChange([]);
                }
              }}
              className="p-0.5 rounded-full hover:bg-white/20 text-white/70 hover:text-white transition"
              title="تحديد الكل"
            >
              <X size={14} />
            </span>
          )}
          <ChevronDown
            size={16}
            className={`text-white/70 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
          />
        </div>
      </button>

      {isOpen && (
        <div
          dir="rtl"
          className="absolute right-0 left-0 top-full mt-1.5 z-[120] rounded-2xl bg-slate-900 border border-blue-400/40 shadow-[0_12px_32px_rgba(0,0,0,0.65)] overflow-hidden text-right"
        >
          {showSearch && (
            <div className="p-2 border-b border-white/10 bg-slate-950/60">
              <div className="relative">
                <Search size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="بحث..."
                  className="w-full min-h-[36px] pr-8 pl-2.5 py-1.5 rounded-xl bg-slate-800 text-white border border-white/10 text-base sm:text-xs font-bold outline-none focus:border-blue-400"
                />
              </div>
            </div>
          )}

          {/* خيار تحديد الكل أعلى القائمة مع مربع الاختيار على اليمين */}
          <button
            type="button"
            onClick={handleToggleAll}
            className={`w-full min-h-[42px] px-3 py-2 flex items-center gap-2.5 text-right border-b border-white/10 transition cursor-pointer ${
              isAllSelected
                ? 'bg-blue-600/25 text-blue-100 hover:bg-blue-600/35'
                : 'bg-slate-900/90 text-gray-200 hover:bg-white/10'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                isAllSelected
                  ? 'bg-blue-500 border-blue-400 text-white'
                  : 'bg-slate-800 border-gray-500 text-transparent'
              }`}
            >
              <Check size={13} strokeWidth={3} />
            </span>
            <span className="text-xs sm:text-sm font-black truncate flex-1">
              {selectAllLabel} ({allLabel})
            </span>
          </button>

          <div className="max-h-60 overflow-y-auto custom-scrollbar divide-y divide-white/5">
            {filteredOptions.length === 0 ? (
              <div className="py-5 text-center text-xs font-bold text-gray-400">
                لا توجد نتائج مطابقة
              </div>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = isAllSelected ? true : selected.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleToggleOption(opt.value)}
                    className={`w-full min-h-[42px] px-3 py-2 flex items-center gap-2.5 text-right transition cursor-pointer ${
                      !isAllSelected && isChecked
                        ? 'bg-blue-600/20 text-white hover:bg-blue-600/30'
                        : 'text-gray-200 hover:bg-white/10'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                        !isAllSelected && isChecked
                          ? 'bg-blue-500 border-blue-400 text-white'
                          : isAllSelected
                          ? 'bg-blue-500/40 border-blue-400/60 text-white'
                          : 'bg-slate-800 border-gray-500 text-transparent'
                      }`}
                    >
                      <Check size={13} strokeWidth={3} />
                    </span>
                    <span className="text-xs sm:text-sm font-bold break-words leading-snug flex-1 text-right">
                      {opt.label}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {!isAllSelected && (
            <div className="px-3 py-1.5 bg-slate-950/70 border-t border-white/10 flex items-center justify-between text-[11px] font-bold text-blue-300">
              <span>المحدد: {selected.length} من {normalizedOptions.length}</span>
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-cyan-300 hover:text-white underline cursor-pointer"
              >
                تحديد الكل
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default React.memo(MultiSelectDropdown);
