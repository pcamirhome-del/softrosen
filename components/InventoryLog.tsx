import { onCachedValue, optimisticMergeChild, removeCachedChild } from "../firebaseCache";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db } from '../firebase';
import { ref, remove, update } from "firebase/database";
import { User, InventoryRecord } from '../types';
import { exportToCSV } from '../utils';
import { FileSpreadsheet, Trash2, Edit, Save, X, Calendar, User as UserIcon } from 'lucide-react';
import { appAlert, appConfirm } from '../utils/dialog';
import { useModalBodyLock } from '../utils/modalLock';
import MultiSelectDropdown from './MultiSelectDropdown';

interface Props {
    user: User;
    markets: string[];
    theme: string;
}

const InventoryLog: React.FC<Props> = ({ user, markets, theme }) => {
    const [logs, setLogs] = useState<InventoryRecord[]>([]);
    const [selectedMarket, setSelectedMarket] = useState<string[]>([]);
    const [editingLog, setEditingLog] = useState<InventoryRecord | null>(null);
    const [visibleCount, setVisibleCount] = useState(30);
    const loadMoreRef = useRef<HTMLDivElement>(null);

    useModalBodyLock(Boolean(editingLog));

    useEffect(() => {
        const invRef = ref(db, 'inventory');
        const unsub = onCachedValue(invRef, 'inventory', (snapshot) => {
            const data = snapshot.val();
            if (data) {
                let arr = Object.keys(data).map(key => ({ id: key, ...data[key] })) as InventoryRecord[];
                if (user.role !== 'admin' && !user.canViewAllSales) {
                    arr = arr.filter(l => l.employeeName === user.name);
                }
                setLogs(arr.sort((a,b) => b.timestamp - a.timestamp));
            } else { setLogs([]); }
        });
        return () => unsub();
    }, [user]);

    const filteredLogs = useMemo(() => (selectedMarket.length > 0 ? logs.filter(l => selectedMarket.includes(l.market)) : logs), [logs, selectedMarket]);

    useEffect(() => {
        setVisibleCount(30);
    }, [selectedMarket]);

    const visibleLogs = useMemo(() => filteredLogs.slice(0, visibleCount), [filteredLogs, visibleCount]);
    const hasMore = filteredLogs.length > visibleCount;

    useEffect(() => {
        if (!hasMore) return;
        const el = loadMoreRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const obs = new IntersectionObserver(entries => {
            if (entries[0]?.isIntersecting) {
                setVisibleCount(prev => prev + 30);
            }
        }, { rootMargin: '250px' });
        obs.observe(el);
        return () => obs.disconnect();
    }, [hasMore]);

    const handleDelete = async (id: string) => {
        if(await appConfirm("هل أنت متأكد من حذف هذا السجل؟")) {
            setLogs(prev => prev.filter(l => l.id !== id));
            removeCachedChild('inventory', id);
            remove(ref(db, `inventory/${id}`)).catch(e => console.error(e));
        }
    };

    const saveEdit = async () => {
        if(!editingLog || !editingLog.id) return;
        const logId = editingLog.id;
        const nextItems = editingLog.items;
        setLogs(prev => prev.map(l => l.id === logId ? { ...l, items: nextItems } : l));
        optimisticMergeChild('inventory', logId, { items: nextItems });
        setEditingLog(null);
        update(ref(db, `inventory/${logId}`), { items: nextItems }).catch(e => console.error(e));
        appAlert("تم تحديث المخزون");
    };

    return (
        <div className="space-y-6">
            <h2 className="text-2xl font-bold">سجل المخزون</h2>
            <div className="flex flex-col md:flex-row gap-4 bg-gray-800 p-5 rounded-3xl border border-white/10">
                <MultiSelectDropdown
                    options={markets}
                    selected={selectedMarket}
                    onChange={setSelectedMarket}
                    allLabel="كل الماركتات"
                    className="flex-1"
                    buttonClassName="w-full min-h-[44px] p-3 rounded-xl bg-gray-700 text-white border border-white/10 font-bold text-base sm:text-sm flex items-center justify-between gap-2 cursor-pointer"
                />
                <button onClick={() => exportToCSV(filteredLogs.flatMap(l => (l.items || []).map(i => ({ تاريخ: l.date, ماركت: l.market, صنف: i.name, كمية: i.qty }))), 'Inventory_Log')} className="bg-green-600 text-white px-8 py-3 rounded-xl font-bold flex items-center justify-center gap-2 shadow-lg">
                    <FileSpreadsheet size={18} /> تصدير التقرير
                </button>
            </div>

            <div className="space-y-4">
                {visibleLogs.map((log) => (
                    <div key={log.id} className="p-5 rounded-3xl border bg-gray-800 border-white/10 text-white shadow-xl">
                        <div className="flex justify-between items-start mb-4 border-b border-white/5 pb-3">
                            <div>
                                <div className="font-bold text-xl text-blue-400">{log.market}</div>
                                <div className="flex items-center gap-3 text-[10px] opacity-60 font-bold mt-1">
                                    <span className="flex items-center gap-1"><Calendar size={12}/> {log.date}</span>
                                    <span>بواسطة: {log.employeeName}</span>
                                </div>
                            </div>
                            <div className="flex gap-2">
                                <button onClick={() => setEditingLog(log)} className="p-2 text-indigo-400 hover:bg-white/5 rounded-xl transition"><Edit size={18} /></button>
                                {(user.role === 'admin' || user.name === log.employeeName) && (
                                    <button onClick={() => handleDelete(log.id!)} className="p-2 text-red-500 hover:bg-red-500/10 rounded-xl transition"><Trash2 size={18} /></button>
                                )}
                            </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                            {(log.items || []).map((item, i) => (
                                <div key={i} className="flex justify-between bg-black/30 p-3 rounded-2xl border border-white/5 text-[11px]">
                                    <span className="opacity-70 font-bold">{item.name}</span>
                                    <span className="font-black text-blue-400">{item.qty}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
                {hasMore && (
                    <div ref={loadMoreRef} className="py-3 flex justify-center">
                        <button
                            type="button"
                            onClick={() => setVisibleCount(prev => prev + 30)}
                            className="px-6 py-2.5 rounded-2xl bg-blue-600/25 hover:bg-blue-600/40 text-blue-300 border border-blue-500/30 font-bold text-xs sm:text-sm transition cursor-pointer"
                        >
                            عرض المزيد ({filteredLogs.length - visibleCount} متبقي)
                        </button>
                    </div>
                )}
            </div>

            {editingLog && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/90 flex items-center justify-center p-4 backdrop-blur-xl overflow-y-auto my-auto">
                    <div className="w-full max-w-xl bg-gray-900 border border-white/10 rounded-3xl p-6 flex flex-col max-h-[85vh] my-auto">
                        <div className="flex justify-between items-center mb-6 border-b border-white/10 pb-4">
                            <h3 className="font-bold text-xl text-blue-400">تعديل المخزون</h3>
                            <button onClick={() => setEditingLog(null)} className="p-2 hover:bg-white/10 rounded-full text-white"><X/></button>
                        </div>
                        <div className="flex-1 overflow-y-auto space-y-2 pr-2 custom-scrollbar">
                            {editingLog.items.map((item, idx) => (
                                <div key={idx} className="flex justify-between items-center p-3 bg-white/5 rounded-2xl border border-white/5">
                                    <span className="text-xs font-bold text-white truncate max-w-[200px]">{item.name}</span>
                                    <input type="number" value={item.qty || ''} onChange={e => {
                                        const n = [...editingLog.items];
                                        n[idx].qty = Number(e.target.value);
                                        setEditingLog({...editingLog, items: n});
                                    }} className="w-24 p-2 rounded-lg bg-gray-800 text-white text-center text-xs font-black border border-white/10"/>
                                </div>
                            ))}
                        </div>
                        <button onClick={saveEdit} className="mt-6 w-full bg-blue-600 text-white py-4 rounded-2xl font-black shadow-2xl flex justify-center items-center gap-2 active:scale-95 transition">
                            <Save size={20}/> تحديث بيانات المخزون
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default React.memo(InventoryLog);
