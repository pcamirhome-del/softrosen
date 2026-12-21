import { onCachedValue, getCompetitorRecentCutoffMs, getSalesRecentCutoffMs, enqueueOrExecuteWrite, upsertCachedChild, removeCachedChild, optimisticMergeChild } from "../firebaseCache";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db } from '../firebase';
import { ref, onValue, remove, update, push, query, orderByChild, startAt, runTransaction } from "firebase/database";
import { User, CompetitorPrice } from '../types';
import { exportToCSV, exportToExcel } from '../utils';
import { COMPANIES, PRODUCTS_KITCHEN, FINE_FACIAL, FINE_KITCHEN, FINE_TOILET, ZEINA_FACIAL, ZEINA_KITCHEN, ZEINA_TOILET, PAPIA_FACIAL, PAPIA_KITCHEN, PAPIA_TOILET, WHITE_FACIAL, WHITE_KITCHEN, WHITE_TOILET } from '../constants';
import {
    exportHtmlReportToPdf,
    setPdfProgress,
} from '../utils/pdfExport';
import { useModalBodyLock } from '../utils/modalLock';
import { appAlert, appConfirm } from '../utils/dialog';
import { Trash2, Edit, Save, X, FileSpreadsheet, User as UserIcon, Calendar, Building, Scale, Search, Filter, Plus, Receipt, Printer, Clock, ChevronDown, ChevronUp, Check, Store, FileText, Loader2 } from 'lucide-react';
import MultiSelectDropdown from './MultiSelectDropdown';

interface Props {
    user: User;
    markets: string[];
    theme: string;
    products?: any[];
    openComparisonTrigger?: number;
}

const CompetitorReports: React.FC<Props> = ({ user, markets, theme, products = [], openComparisonTrigger }) => {
    const [data, setData] = useState<CompetitorPrice[]>([]);
    const [competitorProductsDB, setCompetitorProductsDB] = useState<any>({});
    const [selectedMarket, setSelectedMarket] = useState<string[]>([]);
    const [selectedCompany, setSelectedCompany] = useState<string[]>([]);
    const [editingReport, setEditingReport] = useState<CompetitorPrice | null>(null);
    const [customCompanies, setCustomCompanies] = useState<string[]>([]);
    const [usersList, setUsersList] = useState<User[]>([]);
    const [loadOlderReports, setLoadOlderReports] = useState<boolean>(false);
    const syncedReportHashRef = useRef<Set<string>>(new Set());
    const saturdayLockInFlightRef = useRef<Set<string>>(new Set());
    
    // Price Comparison State
    const [showComparisonModal, setShowComparisonModal] = useState(false);

    useEffect(() => {
        if (openComparisonTrigger && openComparisonTrigger > 0) {
            setShowComparisonModal(true);
        } else {
            setShowComparisonModal(false);
        }
    }, [openComparisonTrigger]);
    const [showComparisonDataModal, setShowComparisonDataModal] = useState(false);
    const [compMarket, setCompMarket] = useState<string[]>([]);
    const [compCompany, setCompCompany] = useState(COMPANIES[0]);
    const [compSelectedProducts, setCompSelectedProducts] = useState<string[] | 'all'>('all');
    const [showCompProductDropdown, setShowCompProductDropdown] = useState(false);

    // أسعار من المبيعات
    const [salesList, setSalesList] = useState<any[]>([]);
    const [showSalesPricesModal, setShowSalesPricesModal] = useState(false);
    const [salesPriceBranch, setSalesPriceBranch] = useState<string[]>([]);
    const [salesPricePeriod, setSalesPricePeriod] = useState('week');
    const [salesPriceSelectedItems, setSalesPriceSelectedItems] = useState<string[] | 'all'>('all');
    const [showSalesItemsDropdown, setShowSalesItemsDropdown] = useState(false);

    // التحكم في عرض التواريخ (آخر 7 تواريخ + زر المزيد) والقوائم المنسدلة لكل تاريخ وتعديل الصنف/السعر
    const [expandedDates, setExpandedDates] = useState<Record<string, boolean>>({});
    const [visibleDatesCount, setVisibleDatesCount] = useState<number>(7);
    const [editingSingleItem, setEditingSingleItem] = useState<{
        recordId: string;
        itemIdx: number;
        name: string;
        price: string;
    } | null>(null);

    // PDF Export States & Refs (التصدير التفصيلي وتصدير كل تسجيل موظف)
    const detailedPdfPrintRef = useRef<HTMLDivElement>(null);
    const singleRecordPdfPrintRef = useRef<HTMLDivElement>(null);
    const [isExportingDetailedPDF, setIsExportingDetailedPDF] = useState(false);
    const [showDetailedPdfMenu, setShowDetailedPdfMenu] = useState(false);
    const [detailedPdfPayload, setDetailedPdfPayload] = useState<{
        marketLabel: string;
        exportDateStr: string;
        exportTimeStr: string;
        includeUnavailable: boolean;
        companies: string[];
        categories: {
            key: string;
            label: string;
            maxRows: number;
            companyRows: Record<string, { name: string; price: number | string }[]>;
        }[];
    } | null>(null);
    const [singleRecordPdfTarget, setSingleRecordPdfTarget] = useState<CompetitorPrice | null>(null);
    const [isExportingSinglePDF, setIsExportingSinglePDF] = useState<string | null>(null);

    // Sales Prices PDF States (شاشة أسعار من المبيعات)
    const salesPricesPdfPrintRef = useRef<HTMLDivElement>(null);
    const [showSalesPricesPdfMenu, setShowSalesPricesPdfMenu] = useState(false);
    const [isExportingSalesPricesPdf, setIsExportingSalesPricesPdf] = useState(false);
    const [salesPricesPdfPayload, setSalesPricesPdfPayload] = useState<{
        branch: string;
        periodLabel: string;
        includeDate: boolean;
        exportDateStr: string;
        exportTimeStr: string;
        grouped: { key: string; label: string; items: { name: string; price: number; date: string }[] }[];
    } | null>(null);

    // Comparison PDF States (شاشة مقارنة أحدث الأسعار المسجلة)
    const comparisonPdfPrintRef = useRef<HTMLDivElement>(null);
    const [showComparisonPdfMenu, setShowComparisonPdfMenu] = useState(false);
    const [isExportingComparisonPdf, setIsExportingComparisonPdf] = useState(false);
    const [comparisonPdfPayload, setComparisonPdfPayload] = useState<{
        marketLabel: string;
        companyLabel: string;
        productLabel: string;
        includeDate: boolean;
        exportDateStr: string;
        exportTimeStr: string;
        rows: { market: string; product: string; price: number; date: string }[];
    } | null>(null);

    useModalBodyLock(Boolean(editingReport) || showComparisonModal || showComparisonDataModal || showSalesPricesModal);

    useEffect(() => {
        const unsubProducts = onCachedValue(ref(db, 'settings/competitor_products'), 'settings_competitor_products', snap => {
            if (snap.exists()) setCompetitorProductsDB(snap.val());
            else setCompetitorProductsDB({});
        });
        const unsub = onCachedValue(ref(db, 'settings/companies'), 'settings_companies', snapshot => {
            if (snapshot.exists()) {
                const companies = Object.values(snapshot.val()).map((c: any) => {
                    if (typeof c === 'string') return c;
                    if (c && typeof c === 'object') {
                        let extractedName = c.name;
                        if (typeof extractedName === 'object' && extractedName !== null) {
                            extractedName = extractedName.name || String(extractedName);
                        }
                        return extractedName;
                    }
                    return String(c);
                }).filter(n => typeof n === 'string' && n !== '[object Object]');
                setCustomCompanies(companies);
            } else {
                setCustomCompanies([]);
            }
        });
        const unsubUsers = onCachedValue(ref(db, 'users'), 'users', snap => {
            if (snap.exists()) {
                const val = snap.val();
                const list = Object.keys(val).map(k => ({ key: k, ...val[k] })) as User[];
                setUsersList(list);
            } else {
                setUsersList([]);
            }
        });
        return () => { unsub(); unsubProducts(); unsubUsers(); };
    }, []);

    // مجموعة معرّفات حسابات الأدمن للتمييز بين تسجيلات الأدمن وتسجيلات الحسابات المسجلة
    const adminIdentifiersSet = useMemo(() => {
        const set = new Set<string>(['admin', 'الادمن', 'الأدمن', 'administrator']);
        usersList.forEach(u => {
            if (u.role === 'admin') {
                if (u.name && u.name.trim()) set.add(u.name.trim().toLowerCase());
                if (u.username && u.username.trim()) set.add(u.username.trim().toLowerCase());
            }
        });
        return set;
    }, [usersList]);

    const isAdminName = (rawName?: string): boolean => {
        const n = (rawName || '').trim().toLowerCase();
        if (!n) return false;
        return adminIdentifiersSet.has(n);
    };

    // استخراج التوقيت الزمني للتسجيل بدقة (مللي ثانية)
    const getRecordTimestamp = (rec: CompetitorPrice): number => {
        if (rec.timestamp && !isNaN(Number(rec.timestamp)) && Number(rec.timestamp) > 0) {
            return Number(rec.timestamp);
        }
        const raw = (rec.date || '').replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).trim();
        if (!raw) return 0;
        const isoMatch = raw.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
        if (isoMatch) {
            return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])).getTime();
        }
        const dmyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
        if (dmyMatch) {
            return new Date(Number(dmyMatch[3]), Number(dmyMatch[2]) - 1, Number(dmyMatch[1])).getTime();
        }
        const parsed = Date.parse(raw);
        return isNaN(parsed) ? 0 : parsed;
    };

    const allCompanies = useMemo(() => Array.from(new Set([...COMPANIES, ...customCompanies])), [customCompanies]);

    const marketsRef = useRef(markets);
    marketsRef.current = markets;
    const marketsKey = useMemo(() => markets.join('|'), [markets]);

    useEffect(() => {
        const compSource = loadOlderReports
            ? ref(db, 'competitor_prices')
            : query(ref(db, 'competitor_prices'), orderByChild('timestamp'), startAt(getCompetitorRecentCutoffMs()));
        const compKey = loadOlderReports ? 'competitor_prices' : 'competitor_prices_recent';

        const unsub = onCachedValue(compSource, compKey, s => {
            if(s.exists()) {
                let arr = Object.keys(s.val()).map(key => ({
                    id: key,
                    ...s.val()[key]
                })) as CompetitorPrice[];
                
                if (user.role !== 'admin') {
                    const allowedMarkets = marketsRef.current;
                    arr = arr.filter(d => allowedMarkets.includes(d.market));
                }
                
                setData([...arr].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)));
            } else {
                setData([]);
            }
        });
        return () => unsub();
    }, [user.role, marketsKey, loadOlderReports]);

    // الاستماع إلى مبيعات سجل المبيعات (النطاق الحديث افتراضياً مع إمكانية تحميل الأقدم عند الطلب)
    useEffect(() => {
        const salesSource = loadOlderReports
            ? ref(db, 'sales')
            : query(ref(db, 'sales'), orderByChild('timestamp'), startAt(getSalesRecentCutoffMs()));
        const salesKey = loadOlderReports ? 'sales' : 'sales_recent';

        const unsubSales = onCachedValue(salesSource, salesKey, s => {
            if (s.exists()) {
                const val = s.val();
                const arr = Object.keys(val).map(key => ({
                    id: key,
                    ...val[key]
                }));
                setSalesList(arr);
            } else {
                setSalesList([]);
            }
        });
        return () => { unsubSales(); };
    }, [loadOlderReports]);

    // خريطة أحدث أسعار مبيعات منتجات سوفت روز لكل ماركت من سجل المبيعات (ضمن آخر شهرين فقط مع أولوية تسجيلات الحسابات المسجلة على الأدمن)
    const latestSoftRoseSalesByMarket = useMemo(() => {
        const twoMonthsAgo = new Date();
        twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);
        const twoMonthsCutoff = twoMonthsAgo.getTime();

        const map: Record<string, Record<string, { price: number; date: string; timestamp: number }>> = {};
        const recentSales = [...salesList]
            .filter(s => {
                const ts = Number(s.timestamp) || (s.date ? Date.parse(s.date) : 0);
                return ts >= twoMonthsCutoff;
            })
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

        const applySale = (s: any) => {
            if (!s.market || typeof s.market !== 'string') return;
            const m = s.market.trim();
            if (!map[m]) map[m] = {};
            (s.items || []).forEach((item: any) => {
                const name = (item.name || '').trim();
                if (!name || /[a-zA-Z]/.test(name)) return;
                if (!map[m][name] && Number(item.price) > 0) {
                    map[m][name] = {
                        price: Number(item.price),
                        date: s.date || (s.timestamp ? new Date(s.timestamp).toLocaleDateString('ar-EG') : ''),
                        timestamp: s.timestamp || 0
                    };
                }
            });
        };

        // أولاً: أحدث أسعار مسجلة من الحسابات العادية (غير الأدمن)
        recentSales.filter(s => !isAdminName(s.employeeName) && !isAdminName(s.username)).forEach(applySale);
        // ثانياً: استكمال أي صنف لم يُسجّل إلا عبر الأدمن (ضمن آخر شهرين فقط)
        recentSales.filter(s => isAdminName(s.employeeName) || isAdminName(s.username)).forEach(applySale);

        return map;
    }, [salesList, adminIdentifiersSet]);

    // في تقارير أسعار المنافسين: في حالة تسجيل موظف سعر غير متوافق مع المسجل في سجل المبيعات يتم تغييره أوتوماتيكياً
    // وفي حالة عدم وجود منتج في شركة سوفت روز في تقارير أسعار المنافسين يتم تحديثه لحظياً وإضافته (مقيد للأدمن + Transaction)
    useEffect(() => {
        if (data.length === 0 || Object.keys(latestSoftRoseSalesByMarket).length === 0) return;
        if (user.role !== 'admin') return;

        data.forEach(report => {
            if (report.company === 'Soft Rose' && report.market && latestSoftRoseSalesByMarket[report.market.trim()]) {
                const marketSales = latestSoftRoseSalesByMarket[report.market.trim()];
                let needsUpdate = false;
                const updatedItems = (report.items || []).map(item => {
                    const salesInfo = marketSales[item.name.trim()];
                    if (salesInfo && salesInfo.price > 0 && item.price !== salesInfo.price) {
                        needsUpdate = true;
                        return { ...item, price: salesInfo.price };
                    }
                    return item;
                });

                // إضافة أي منتج مسجل في المبيعات وغير مسجل في تقرير سوفت روز لهذا الماركت
                (Object.entries(marketSales) as [string, { price: number; date: string; timestamp: number }][]).forEach(([prodName, prodInfo]) => {
                    if (!updatedItems.some(i => i.name.trim() === prodName)) {
                        needsUpdate = true;
                        updatedItems.push({
                            name: prodName,
                            price: prodInfo.price,
                            category: 'Facial'
                        } as any);
                    }
                });

                if (needsUpdate && report.id) {
                    const sigHash = `${report.id}__${updatedItems.map(i => `${i.name}:${i.price}`).join('|')}`;
                    if (syncedReportHashRef.current.has(sigHash)) return;
                    syncedReportHashRef.current.add(sigHash);
                    runTransaction(ref(db, `competitor_prices/${report.id}/items`), () => updatedItems).catch(() => {
                        syncedReportHashRef.current.delete(sigHash);
                    });
                }
            }
        });
    }, [data, latestSoftRoseSalesByMarket, user.role]);

    // في كل أسبوع يوم السبت: يظهر لحظياً في تقارير أسعار المنافسين تسجيل من حساب admin مع قفل ذري لمنع التكرار بين الجلسات
    useEffect(() => {
        if (user.role !== 'admin' || Object.keys(latestSoftRoseSalesByMarket).length === 0) return;
        const today = new Date();
        const isSaturday = today.getDay() === 6;
        if (!isSaturday) return;

        const isoToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const todayStr = today.toLocaleDateString('ar-EG');

        Object.entries(latestSoftRoseSalesByMarket).forEach(([marketName, productsMap]) => {
            const existing = data.find(d => 
                d.company === 'Soft Rose' && 
                d.market === marketName && 
                d.date === todayStr &&
                (d.employeeName === 'Admin' || d.employeeName === user.name)
            );
            if (!existing) {
                const safeMarketKey = marketName.replace(/[.#$/[\]\s]+/g, '_');
                const lockId = `${isoToday}_${safeMarketKey}`;
                if (saturdayLockInFlightRef.current.has(lockId)) return;

                const items = Object.entries(productsMap).map(([pName, pInfo]) => ({
                    name: pName,
                    price: pInfo.price,
                    category: 'General'
                }));
                if (items.length === 0) return;

                saturdayLockInFlightRef.current.add(lockId);
                const lockRef = ref(db, `settings/saturday_report_locks/${isoToday}/${safeMarketKey}`);
                runTransaction(lockRef, (current) => {
                    if (current) return;
                    return { lockedAt: Date.now(), by: user.username || 'admin' };
                }).then((res) => {
                    if (res.committed) {
                        const newRef = push(ref(db, 'competitor_prices'));
                        const newKey = newRef.key;
                        if (newKey) {
                            const newPayload = {
                                market: marketName,
                                company: 'Soft Rose',
                                date: todayStr,
                                timestamp: Date.now(),
                                employeeName: 'Admin',
                                items: items
                            };
                            upsertCachedChild('competitor_prices_recent', newKey, newPayload);
                            return enqueueOrExecuteWrite({
                                type: 'set',
                                path: `competitor_prices/${newKey}`,
                                payload: newPayload,
                                createdAt: Date.now()
                            });
                        }
                    }
                }).catch(() => {
                    saturdayLockInFlightRef.current.delete(lockId);
                });
            }
        });
    }, [latestSoftRoseSalesByMarket, data, user.role, user.name, user.username]);

    const filtered = useMemo(() => {
        return data.filter(d => 
            (selectedMarket.length === 0 || selectedMarket.includes(d.market)) &&
            (selectedCompany.length === 0 || selectedCompany.includes(d.company))
        ).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }, [data, selectedMarket, selectedCompany]);

    // تجميع التقارير حسب التاريخ (من الأحدث للأقدم) مع استخراج السلاسل وأسماء الحسابات لكل يوم
    const groupedByDate = useMemo(() => {
        const toLatinDigits = (str: string) =>
            str.replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

        const getDayKeyAndDisplay = (rec: CompetitorPrice) => {
            if (rec.timestamp && !isNaN(Number(rec.timestamp)) && Number(rec.timestamp) > 0) {
                const dt = new Date(Number(rec.timestamp));
                const y = dt.getFullYear();
                const m = String(dt.getMonth() + 1).padStart(2, '0');
                const day = String(dt.getDate()).padStart(2, '0');
                const key = `${y}-${m}-${day}`;
                const display = rec.date && rec.date.trim() ? rec.date.trim() : `${Number(day)}/${Number(m)}/${y}`;
                const dayName = dt.toLocaleDateString('ar-EG', { weekday: 'long' });
                return { key, display, dayName, ts: Number(rec.timestamp) };
            }
            const rawDate = (rec.date || '').trim();
            const normalized = toLatinDigits(rawDate).replace(/[^\d/\-]/g, '');
            return {
                key: normalized || rawDate || 'unknown',
                display: rawDate || 'بدون تاريخ',
                dayName: '',
                ts: 0
            };
        };

        const groupsMap = new Map<string, {
            dateKey: string;
            displayDate: string;
            dayName: string;
            maxTimestamp: number;
            marketsSet: Set<string>;
            accountsSet: Set<string>;
            records: CompetitorPrice[];
        }>();

        filtered.forEach(rec => {
            const { key, display, dayName, ts } = getDayKeyAndDisplay(rec);
            if (!groupsMap.has(key)) {
                groupsMap.set(key, {
                    dateKey: key,
                    displayDate: display,
                    dayName,
                    maxTimestamp: ts,
                    marketsSet: new Set<string>(),
                    accountsSet: new Set<string>(),
                    records: []
                });
            }
            const grp = groupsMap.get(key)!;
            if (ts > grp.maxTimestamp) grp.maxTimestamp = ts;
            if (!grp.dayName && dayName) grp.dayName = dayName;
            if (rec.market && rec.market.trim()) grp.marketsSet.add(rec.market.trim());
            if (rec.employeeName && rec.employeeName.trim()) {
                grp.accountsSet.add(rec.employeeName.trim());
            } else {
                grp.accountsSet.add('غير معروف');
            }
            grp.records.push(rec);
        });

        return Array.from(groupsMap.values())
            .sort((a, b) => (b.maxTimestamp || 0) - (a.maxTimestamp || 0))
            .map(g => ({
                dateKey: g.dateKey,
                displayDate: g.displayDate,
                dayName: g.dayName,
                maxTimestamp: g.maxTimestamp,
                markets: Array.from(g.marketsSet),
                accounts: Array.from(g.accountsSet),
                records: g.records
            }));
    }, [filtered]);

    const visibleDateGroups = useMemo(() => {
        return groupedByDate.slice(0, visibleDatesCount);
    }, [groupedByDate, visibleDatesCount]);

    const toggleDateDropdown = (dateKey: string) => {
        setExpandedDates(prev => ({
            ...prev,
            [dateKey]: !prev[dateKey]
        }));
    };

    // دالة توحيد اسم الصنف لمنع التكرار وإتاحة المطابقة الدقيقة
    const canonicalProductKey = (name: string) =>
        (name || '')
            .trim()
            .replace(/\s+/g, ' ')
            .replace(/[أإآ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .toLowerCase();

    // تحديد هل الصنف من الأوزان (L / XL / XXL)
    const detectWeightCategory = (name: string): 'Weights_XXL' | 'Weights_XL' | 'Weights_L' | null => {
        const s = (name || '').trim();
        if (/\bxxl\b|xx\s*large|دبل\s*اكس/i.test(s)) return 'Weights_XXL';
        if (/\bxl\b|\bxi\b|x\s*large|اكس\s*لارج/i.test(s)) return 'Weights_XL';
        if (/(?:^|[\s(])l(?:$|[\s)])|لارج|\blarge\b/i.test(s)) return 'Weights_L';
        return null;
    };

    // منطق مقارنة الأسعار: استخراج أحدث سعر لكل منتج في كل ماركت (ضمن آخر شهرين مع أولوية الحسابات المسجلة على الأدمن)
    const comparisonResults = useMemo(() => {
        const results: { market: string; product: string; price: number; date: string; timestamp: number }[] = [];
        const seenMarketProduct = new Set<string>();
        const targetNormsSet = compSelectedProducts === 'all'
            ? null
            : new Set(compSelectedProducts.map(canonicalProductKey));

        if (targetNormsSet !== null && targetNormsSet.size === 0) {
            return results;
        }

        const twoMonthsAgo = new Date();
        twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);
        const twoMonthsCutoff = twoMonthsAgo.getTime();
        
        // ترتيب البيانات من الأحدث للأقدم ضمن آخر شهرين فقط
        const sortedData = [...data]
            .filter(r => getRecordTimestamp(r) >= twoMonthsCutoff)
            .sort((a, b) => getRecordTimestamp(b) - getRecordTimestamp(a));

        const processRecord = (record: CompetitorPrice) => {
            if (record.company !== compCompany) return;
            if (compMarket.length > 0 && !compMarket.includes(record.market)) return;
            (record.items || []).forEach(item => {
                if (!item || !item.name) return;
                if (item.price === undefined || item.price === null || String(item.price).trim() === '') return;
                const itemNorm = canonicalProductKey(item.name);
                const isWeightItem = detectWeightCategory(item.name) !== null;
                // إخفاء منتجات Soft Rose الإنجليزية غير الخاصة بالأوزان
                if (compCompany === 'Soft Rose' && !isWeightItem && /[a-zA-Z]/.test(item.name) && !/[\u0600-\u06FF]/.test(item.name)) return;
                if (targetNormsSet === null || targetNormsSet.has(itemNorm)) {
                    const dedupKey = `${(record.market || '').trim()}__${itemNorm}`;
                    if (!seenMarketProduct.has(dedupKey)) {
                        seenMarketProduct.add(dedupKey);
                        results.push({
                            market: record.market,
                            product: item.name.trim(),
                            price: item.price,
                            date: record.date,
                            timestamp: getRecordTimestamp(record)
                        });
                    }
                }
            });
        };

        // أولوية أولى: أحدث أسعار مسجلة من الحسابات المسجلة (غير الأدمن)
        sortedData.filter(r => !isAdminName(r.employeeName)).forEach(processRecord);
        // أولوية ثانية: أي صنف لم يُسجّل إلا عبر الأدمن ضمن آخر شهرين
        sortedData.filter(r => isAdminName(r.employeeName)).forEach(processRecord);

        // Sort the final results by timestamp (newest first)
        return results.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }, [data, compCompany, compMarket, compSelectedProducts, adminIdentifiersSet]);

    // قائمة المنتجات المتاحة للشركة المختارة في المقارنة (مع دمج الكتالوج + المسجل ومنع أي تكرار)
    const availableProducts = useMemo(() => {
        const seenMap = new Map<string, string>();
        const tryAdd = (rawName?: string) => {
            const cleaned = (rawName || '').trim().replace(/\s+/g, ' ');
            if (!cleaned) return;
            const isWeight = detectWeightCategory(cleaned) !== null;
            if (compCompany === 'Soft Rose' && !isWeight && /[a-zA-Z]/.test(cleaned) && !/[\u0600-\u06FF]/.test(cleaned)) return;
            const norm = canonicalProductKey(cleaned);
            if (!seenMap.has(norm)) {
                seenMap.set(norm, cleaned);
            }
        };

        // من منتجات الكتالوج (بما في ذلك L / XL / XXL والأصناف العربية لسوفت روز)
        const baseCat = (() => {
            if (compCompany === 'Soft Rose') {
                return [
                    ...(products || []).map(p => p.name),
                    ...PRODUCTS_KITCHEN.filter(n => detectWeightCategory(n) !== null)
                ];
            }
            if (competitorProductsDB[compCompany]) {
                return Object.values(competitorProductsDB[compCompany]).map((p: any) => p.name);
            }
            switch (compCompany) {
                case 'Fine': return [...FINE_FACIAL, ...FINE_KITCHEN, ...FINE_TOILET];
                case 'Zeina': return [...ZEINA_FACIAL, ...ZEINA_KITCHEN, ...ZEINA_TOILET];
                case 'Papia Familia': return [...PAPIA_FACIAL, ...PAPIA_KITCHEN, ...PAPIA_TOILET];
                case 'White': return [...WHITE_FACIAL, ...WHITE_KITCHEN, ...WHITE_TOILET];
                default: return [];
            }
        })();
        baseCat.forEach(tryAdd);

        // من السجلات الفعلية المسجلة
        data.filter(d => d.company === compCompany).forEach(d => (d.items || []).forEach(i => tryAdd(i.name)));

        return Array.from(seenMap.values()).sort((a, b) => a.localeCompare(b, 'ar'));
    }, [data, compCompany, products, competitorProductsDB]);

    const groupedAvailableProducts = useMemo(() => {
        const groups: Record<string, string[]> = {
            'Facial': [],
            'Kitchen': [],
            'Toilet': [],
            'Weights_L': [],
            'Weights_XL': [],
            'Weights_XXL': [],
            'Dolphin': [],
            'Uncategorized': []
        };
        const seenInGroups = new Set<string>();

        const classifyForComparison = (itemName: string): string => {
            // أولاً: تصنيف الأوزان L / XL / XXL بدقة
            const weightCat = detectWeightCategory(itemName);
            if (weightCat) return weightCat;

            let rawCat = '';
            if (compCompany === 'Soft Rose' && products) {
                const normTarget = canonicalProductKey(itemName);
                const prod = products.find(p => canonicalProductKey(p.name) === normTarget);
                if (prod && prod.category) rawCat = prod.category;
            }
            if (!rawCat) {
                if (compCompany === 'Fine') {
                    if (FINE_FACIAL.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Facial';
                    else if (FINE_KITCHEN.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Kitchen';
                    else if (FINE_TOILET.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Toilet';
                } else if (compCompany === 'Zeina') {
                    if (ZEINA_FACIAL.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Facial';
                    else if (ZEINA_KITCHEN.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Kitchen';
                    else if (ZEINA_TOILET.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Toilet';
                } else if (compCompany === 'Papia Familia') {
                    if (PAPIA_FACIAL.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Facial';
                    else if (PAPIA_KITCHEN.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Kitchen';
                    else if (PAPIA_TOILET.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Toilet';
                } else if (compCompany === 'White') {
                    if (WHITE_FACIAL.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Facial';
                    else if (WHITE_KITCHEN.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Kitchen';
                    else if (WHITE_TOILET.some(n => canonicalProductKey(n) === canonicalProductKey(itemName))) rawCat = 'Toilet';
                }
            }
            if (!rawCat) {
                for (const d of data) {
                    if (d.company === compCompany) {
                        const found = (d.items || []).find(i => canonicalProductKey(i.name) === canonicalProductKey(itemName));
                        if (found && found.category) {
                            rawCat = found.category;
                            break;
                        }
                    }
                }
            }

            const low = (rawCat || '').trim().toLowerCase();
            if (low.includes('facial') || low.includes('سحب')) return 'Facial';
            if (low.includes('kitchen') || low.includes('مطبخ')) return 'Kitchen';
            if (low.includes('toilet') || low.includes('تواليت')) return 'Toilet';
            if (low.includes('dolphin') || low.includes('دولفن')) return compCompany === 'Soft Rose' ? 'Dolphin' : 'Toilet';

            // استنتاج ذكي من اسم الصنف إذا لم يتوفر تصنيف صريح
            const s = itemName.toLowerCase();
            if (s.includes('دولفن') || s.includes('dolphin')) return compCompany === 'Soft Rose' ? 'Dolphin' : 'Toilet';
            if (s.includes('تواليت') || s.includes('toilet') || s.includes('فنادق') || s.includes('لافندر') || s.includes('بكر')) return 'Toilet';
            if (s.includes('مطبخ') || s.includes('kitchen') || s.includes('roll') || s.includes('رول') || s.includes('towel') || s.includes('shef') || s.includes('شيف')) return 'Kitchen';
            if (s.includes('سحب') || s.includes('facial') || s.includes('400') || s.includes('500') || s.includes('550') || s.includes('600') || s.includes('700') || s.includes('777') || s.includes('220') || s.includes('250') || s.includes('210') || s.includes('single') || s.includes('singel')) return 'Facial';
            return 'Uncategorized';
        };

        availableProducts.forEach(itemName => {
            const norm = canonicalProductKey(itemName);
            if (seenInGroups.has(norm)) return;
            seenInGroups.add(norm);
            const targetCat = classifyForComparison(itemName);
            if (groups[targetCat]) {
                groups[targetCat].push(itemName);
            } else {
                groups['Uncategorized'].push(itemName);
            }
        });

        return groups;
    }, [availableProducts, data, compCompany, products]);

    const categoryLabels: Record<string, string> = {
        'Facial': 'مناديل السحب (Facial)',
        'Kitchen': 'مناديل المطبخ (Kitchen)',
        'Toilet': 'مناديل التواليت (Toilet)',
        'Weights_L': 'أوزان لارج ( L )',
        'Weights_XL': 'أوزان إكس لارج XL',
        'Weights_XXL': 'أوزان دبل إكس XXL',
        'Dolphin': 'دولفن (Dolphin)',
        'Uncategorized': 'أصناف أخرى'
    };


    const normalizeItemName = (name: string) =>
        (name || '').trim().replace(/\s+/g, ' ');

    const getCompanyProducts = (company: string) => {
        if (company === 'Soft Rose') {
            return (products || []).filter(p => !/[a-zA-Z]/.test(p.name));
        }
        if (competitorProductsDB[company]) {
            return Object.values(competitorProductsDB[company]).map((p: any) => ({ name: p.name, category: p.category }));
        }
        const gen = (facial: string[], kitchen: string[], toilet: string[]) => [
            ...facial.map(n => ({ category: 'Facial', name: n })),
            ...kitchen.map(n => ({ category: 'Kitchen', name: n })),
            ...toilet.map(n => ({ category: 'Toilet', name: n }))
        ];
        switch (company) {
            case 'Fine': return gen(FINE_FACIAL, FINE_KITCHEN, FINE_TOILET);
            case 'Zeina': return gen(ZEINA_FACIAL, ZEINA_KITCHEN, ZEINA_TOILET);
            case 'Papia Familia': return gen(PAPIA_FACIAL, PAPIA_KITCHEN, PAPIA_TOILET);
            case 'White': return gen(WHITE_FACIAL, WHITE_KITCHEN, WHITE_TOILET);
            default: return [];
        }
    };

    // تحديد الفئة الصحيحة للصنف (Facial / Kitchen / Toilet / Dolphin / Uncategorized)
    const resolveProductCategoryKey = (rawCategory?: string, itemName?: string, company?: string): string => {
        if (company && itemName) {
            const normTarget = normalizeItemName(itemName);
            const catalogMatch = getCompanyProducts(company).find(
                (p: any) => normalizeItemName(p?.name || '') === normTarget
            );
            if (catalogMatch?.category) {
                const c = String(catalogMatch.category).trim().toLowerCase();
                if (c === 'facial' || c.includes('facial') || c.includes('سحب')) return 'Facial';
                if (c === 'kitchen' || c.includes('kitchen') || c.includes('مطبخ')) return 'Kitchen';
                if (c === 'toilet' || c.includes('toilet') || c.includes('تواليت')) return 'Toilet';
                if (c === 'dolphin' || c.includes('dolphin') || c.includes('دولفن')) return 'Dolphin';
            }
        }
        const raw = String(rawCategory || '').trim().toLowerCase();
        if (raw === 'facial' || raw.includes('facial') || raw.includes('سحب')) return 'Facial';
        if (raw === 'kitchen' || raw.includes('kitchen') || raw.includes('مطبخ')) return 'Kitchen';
        if (raw === 'toilet' || raw.includes('toilet') || raw.includes('تواليت')) return 'Toilet';
        if (raw === 'dolphin' || raw.includes('dolphin') || raw.includes('دولفن')) return 'Dolphin';
        return 'Uncategorized';
    };

    const groupRecordItemsByCategory = (record: CompetitorPrice) => {
        const categoriesOrder = [
            { key: 'Facial', label: 'مناديل السحب (Facial)' },
            { key: 'Kitchen', label: 'مناديل المطبخ (Kitchen)' },
            { key: 'Toilet', label: 'تواليت (Toilet)' },
            { key: 'Dolphin', label: 'دولفن (Dolphin)' }
        ];
        const buckets: Record<string, { name: string; price: number | string; categoryLabel: string }[]> = {
            Facial: [],
            Kitchen: [],
            Toilet: [],
            Dolphin: []
        };
        (record.items || []).forEach(item => {
            if (!item || !item.name) return;
            const key = resolveProductCategoryKey(item.category, item.name, record.company);
            if (!buckets[key]) return;
            const catLabel = categoriesOrder.find(c => c.key === key)?.label || key;
            buckets[key].push({
                name: item.name,
                price: item.price !== undefined && item.price !== null && String(item.price).trim() !== '' ? item.price : 'غير متوفر',
                categoryLabel: catLabel
            });
        });
        return categoriesOrder
            .map(c => ({ key: c.key, label: c.label, items: buckets[c.key] }))
            .filter(c => c.items.length > 0);
    };

    // بناء بيانات التقرير التفصيلي الموحدة (تستخدم في الإكسيل و PDF مع قاعدة آخر شهرين فقط للأسعار وأولوية الحسابات المسجلة على الأدمن)
    const buildDetailedReportMatrix = (includeUnavailable: boolean = true) => {
        const now = new Date();
        const fourMonthsAgo = new Date(now.getTime());
        fourMonthsAgo.setMonth(fourMonthsAgo.getMonth() - 4);
        const fourMonthsCutoff = fourMonthsAgo.getTime();

        const twoMonthsAgo = new Date(now.getTime());
        twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);
        const twoMonthsCutoff = twoMonthsAgo.getTime();

        const sortedFiltered = [...filtered]
            .map(rec => ({ rec, ts: getRecordTimestamp(rec) }))
            .sort((a, b) => b.ts - a.ts);

        const baseOrder = ['Soft Rose', 'Fine', 'Zeina', 'Papia Familia', 'White', 'Classy'];
        const customAdded = (allCompanies || []).filter(c => !baseOrder.includes(c));
        const fullCompaniesOrder = [...baseOrder, ...customAdded];

        const candidateCompanies = selectedCompany.length > 0
            ? fullCompaniesOrder.filter(c => selectedCompany.includes(c))
            : fullCompaniesOrder;

        // استبعاد أي شركة لم يتم تسجيل أسعار لها خلال آخر 4 أشهر
        const activeCompanies = candidateCompanies.filter(comp =>
            sortedFiltered.some(({ rec, ts }) =>
                rec.company === comp &&
                ts >= fourMonthsCutoff &&
                Array.isArray(rec.items) &&
                rec.items.some(i => i && i.name && i.price !== undefined && i.price !== null && String(i.price).trim() !== '')
            )
        );

        const latestPricesMap = new Map<string, { price: any; date: string; ts: number }>();
        const oldPricesMap = new Map<string, { price: any; date: string; ts: number }>();

        const collectPricesFromEntry = ({ rec, ts }: { rec: CompetitorPrice; ts: number }) => {
            if (!rec.company || ts < twoMonthsCutoff) return;
            const hasValidItem = Array.isArray(rec.items) && rec.items.some(i => i && i.name && i.price !== undefined && i.price !== null && String(i.price).trim() !== '');
            if (!hasValidItem) return;

            (rec.items || []).forEach(item => {
                if (!item || !item.name) return;
                if (rec.company === 'Soft Rose' && /[a-zA-Z]/.test(item.name)) return;
                if (item.price === undefined || item.price === null || String(item.price).trim() === '') return;

                const normKey = `${rec.company}_${normalizeItemName(item.name)}`;
                if (!latestPricesMap.has(normKey)) {
                    // يُقبل أحدث سعر مسجل للصنف فقط ضمن آخر شهرين (وليس أقدم)
                    latestPricesMap.set(normKey, { price: item.price, date: rec.date, ts });
                } else if (!oldPricesMap.has(normKey)) {
                    oldPricesMap.set(normKey, { price: item.price, date: rec.date, ts });
                }
            });
        };

        // أولوية أولى: أحدث الأسعار المسجلة من حسابات الموظفين المسجلين (غير الأدمن) خلال آخر شهرين فقط
        sortedFiltered.filter(({ rec, ts }) => ts >= twoMonthsCutoff && !isAdminName(rec.employeeName)).forEach(collectPricesFromEntry);
        // أولوية ثانية: استكمال أي صنف لم يُسجّل إلا عبر حساب الأدمن خلال آخر شهرين فقط
        sortedFiltered.filter(({ rec, ts }) => ts >= twoMonthsCutoff && isAdminName(rec.employeeName)).forEach(collectPricesFromEntry);

        const getEffectiveCompanyProducts = (comp: string) => {
            const baseList = getCompanyProducts(comp).map(p => ({
                name: p.name,
                category: p.category || 'Uncategorized'
            }));
            const seenNames = new Set(baseList.map(p => normalizeItemName(p.name)));

            sortedFiltered.forEach(({ rec, ts }) => {
                if (rec.company !== comp || ts < fourMonthsCutoff) return;
                (rec.items || []).forEach(item => {
                    if (!item || !item.name) return;
                    if (comp === 'Soft Rose' && /[a-zA-Z]/.test(item.name)) return;
                    const norm = normalizeItemName(item.name);
                    if (norm && !seenNames.has(norm)) {
                        seenNames.add(norm);
                        const cat = item.category && ['Facial', 'Kitchen', 'Toilet', 'Dolphin'].includes(item.category)
                            ? item.category
                            : 'Uncategorized';
                        baseList.push({ name: item.name, category: cat });
                    }
                });
            });

            return baseList;
        };

        const categoriesConfig = [
            { key: 'Facial', label: 'Facial' },
            { key: 'Kitchen', label: 'مناديل مطبخ (Kitchen)' },
            { key: 'Toilet', label: 'تواليت (Toilet)' },
            { key: 'Dolphin', label: 'دولفن (Dolphin)' }
        ];

        const categoriesData = categoriesConfig.map(cat => {
            const companyRows: Record<string, { name: string; price: number | string }[]> = {};
            let maxRows = 0;

            activeCompanies.forEach(comp => {
                // قسم تواليت دولفن يظهر فقط تحت أسعار سوفت روز، وفي باقي الشركات خانات فارغة بدون عنوان
                if (cat.key === 'Dolphin' && comp !== 'Soft Rose') {
                    companyRows[comp] = [];
                    return;
                }
                const items = getEffectiveCompanyProducts(comp).filter(p => (p.category || 'Uncategorized') === cat.key);
                const resolvedRows = items
                    .map(item => {
                        const normKey = `${comp}_${normalizeItemName(item.name)}`;
                        const priceInfo = latestPricesMap.get(normKey);
                        const hasPrice = priceInfo && priceInfo.price !== undefined && priceInfo.price !== null && String(priceInfo.price).trim() !== '';
                        return {
                            name: item.name,
                            price: hasPrice ? priceInfo.price : 'غير متوفر'
                        };
                    })
                    .filter(row => includeUnavailable || row.price !== 'غير متوفر');
                companyRows[comp] = resolvedRows;
                if (resolvedRows.length > maxRows) maxRows = resolvedRows.length;
            });

            return {
                key: cat.key,
                label: cat.label,
                maxRows,
                companyRows
            };
        }).filter(c => c.maxRows > 0);

        return {
            activeCompanies,
            latestPricesMap,
            oldPricesMap,
            categoriesData,
            getEffectiveCompanyProducts,
            categoriesConfig,
            sortedFiltered,
            fourMonthsCutoff
        };
    };

    const handleExport = () => {
        const {
            activeCompanies,
            latestPricesMap,
            oldPricesMap,
            getEffectiveCompanyProducts,
            categoriesConfig,
            sortedFiltered,
            fourMonthsCutoff
        } = buildDetailedReportMatrix();

        if (activeCompanies.length === 0) {
            appAlert('لا توجد شركات مسجل لها أسعار خلال آخر 4 أشهر للتصدير');
            return;
        }

        // 1. All Historical Prices (Sheet 3) - فقط للشركات النشطة خلال آخر 4 أشهر
        const activeCompaniesSet = new Set(activeCompanies);
        const allPricesData = sortedFiltered
            .filter(({ rec, ts }) => activeCompaniesSet.has(rec.company) && ts >= fourMonthsCutoff)
            .flatMap(({ rec: d }) => (d.items || []).map(i => ({
                "التاريخ": d.date,
                "اليوم": d.timestamp ? new Date(d.timestamp).toLocaleDateString('ar-EG', { weekday: 'long' }) : '',
                "اسم الفرع": d.market,
                "الموظف": d.employeeName || "غير معروف",
                "الشركة": d.company,
                "الصنف": i.name,
                "الفئة": i.category,
                "السعر": i.price
            })));

        const generateSheetAOA = (pricesMap: Map<string, any>, title: string, fillMissingWithUnavailable: boolean) => {
            const aoa: any[][] = [];
            aoa.push([title]);

            const compNameRow: any[] = [];
            activeCompanies.forEach(c => {
                compNameRow.push(c, "");
            });
            aoa.push(compNameRow);

            const headersRow: any[] = [];
            activeCompanies.forEach(() => {
                headersRow.push("الصنف", "السعر");
            });
            aoa.push(headersRow);

                categoriesConfig.forEach(cat => {
                const compItems: Record<string, any[]> = {};
                let maxItems = 0;
                activeCompanies.forEach(comp => {
                    if (cat.key === 'Dolphin' && comp !== 'Soft Rose') {
                        compItems[comp] = [];
                        return;
                    }
                    const allItems = getEffectiveCompanyProducts(comp).filter(p => (p.category || 'Uncategorized') === cat.key);
                    compItems[comp] = allItems;
                    if (allItems.length > maxItems) maxItems = allItems.length;
                });

                if (maxItems === 0) return;

                const catHeaderRow: any[] = [];
                activeCompanies.forEach(comp => {
                    if (cat.key === 'Dolphin' && comp !== 'Soft Rose') {
                        catHeaderRow.push("", "");
                    } else {
                        catHeaderRow.push(`--- ${cat.label} ---`, "");
                    }
                });
                aoa.push(catHeaderRow);

                for (let i = 0; i < maxItems; i++) {
                    const row: any[] = [];
                    activeCompanies.forEach(comp => {
                        const item = compItems[comp][i];
                        if (item) {
                            const normKey = `${comp}_${normalizeItemName(item.name)}`;
                            let priceInfo = pricesMap.get(normKey);
                            if (!priceInfo && fillMissingWithUnavailable) {
                                priceInfo = latestPricesMap.get(normKey);
                            }
                            const val = priceInfo && priceInfo.price !== undefined && priceInfo.price !== null && String(priceInfo.price).trim() !== ''
                                ? priceInfo.price
                                : 'غير متوفر';
                            row.push(item.name, val);
                        } else {
                            row.push("", "");
                        }
                    });
                    aoa.push(row);
                }
            });
            return aoa;
        };

        const todayStr = new Date().toLocaleDateString('ar-EG');
        const marketLabel = selectedMarket.length === 0 ? 'كل الماركتات' : selectedMarket.join('، ');
        const companiesLabel = activeCompanies.join(' - ');

        const sheet1Aoa = generateSheetAOA(
            latestPricesMap,
            `أحدث الأسعار | الماركت: ${marketLabel} | الشركات: ${companiesLabel} | تاريخ التصدير: ${todayStr}`,
            true
        );
        const sheet2Aoa = generateSheetAOA(
            oldPricesMap,
            `أسعار قديمة (ضمن آخر شهرين) | الماركت: ${marketLabel}`,
            false
        );

        const marketSlug = selectedMarket.length === 0 ? '' : `_${selectedMarket.length === 1 ? selectedMarket[0].replace(/\s+/g, '_') : `${selectedMarket.length}_ماركتات`}`;
        const companySlug = selectedCompany.length === 0 ? '' : `_${selectedCompany.length === 1 ? selectedCompany[0].replace(/\s+/g, '_') : `${selectedCompany.length}_شركات`}`;

        exportToExcel([
            { name: "أحدث الأسعار", data: sheet1Aoa, isAoa: true },
            { name: "أسعار قديمة", data: sheet2Aoa, isAoa: true },
            { name: "كل الأسعار (سجل)", data: allPricesData, isAoa: false }
        ], `تقرير_المنافسين_التفصيلي${marketSlug}${companySlug}`);
    };

    const handleExportDetailedPDF = async (
        mode: 'availableOnly' | 'includeUnavailable' | 'unavailableOnly' | 'singlePage'
    ) => {
        setShowDetailedPdfMenu(false);
        const includeUnavailable = mode === 'includeUnavailable' || mode === 'unavailableOnly';
        const rawMatrix = buildDetailedReportMatrix(includeUnavailable);

        let categoriesData = rawMatrix.categoriesData;
        if (mode === 'unavailableOnly') {
            categoriesData = rawMatrix.categoriesData
                .map(cat => {
                    const filteredRows: Record<string, { name: string; price: number | string }[]> = {};
                    let maxRows = 0;
                    rawMatrix.activeCompanies.forEach(comp => {
                        const onlyMissing = (cat.companyRows[comp] || []).filter(r => r.price === 'غير متوفر');
                        filteredRows[comp] = onlyMissing;
                        if (onlyMissing.length > maxRows) maxRows = onlyMissing.length;
                    });
                    return { ...cat, companyRows: filteredRows, maxRows };
                })
                .filter(cat => cat.maxRows > 0);
        }

        // الاحتفاظ فقط بالشركات التي لديها صفوف فعلية في هذا التقرير
        const activeCompanies = rawMatrix.activeCompanies.filter(comp =>
            categoriesData.some(cat => (cat.companyRows[comp] || []).length > 0)
        );

        if (activeCompanies.length === 0 || categoriesData.length === 0) {
            appAlert(
                mode === 'unavailableOnly'
                    ? 'لا توجد بيانات غير متوفرة حالياً للتصدير'
                    : mode === 'includeUnavailable'
                    ? 'لا توجد شركات مسجل لها أسعار خلال آخر 4 أشهر للتصدير'
                    : 'لا توجد منتجات مسجل لها أسعار خلال آخر شهرين للتصدير'
            );
            return;
        }

        const now = new Date();
        const exportDateStr = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
        const exportTimeStr = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

        setIsExportingDetailedPDF(true);
        setPdfProgress(true, 'جاري تجهيز التقرير التفصيلي للمنافسين...', 25);

        try {
            const orientation = activeCompanies.length > 2 ? 'l' : 'p';

            const headRow1 = activeCompanies.map((comp) => ({
                text: comp,
                colSpan: 2,
                bg: mode === 'unavailableOnly' ? '#991b1b' : '#1e3a8a',
                color: '#ffffff',
                bold: true,
                fontSize: activeCompanies.length > 4 ? '10px' : '11.5px',
            }));
            const headRow2 = activeCompanies.flatMap(() => [
                { text: 'الصنف', bg: '#334155', color: '#ffffff', bold: true },
                { text: 'السعر', bg: '#334155', color: '#ffffff', bold: true },
            ]);

            const buildBodyRowsForCategories = (cats: typeof categoriesData) => {
                const rows: Array<{ cells: any[]; bg?: string }> = [];
                cats.forEach((cat) => {
                    const catCells = activeCompanies.map((comp) => {
                        const hideDolphinHeader = cat.key === 'Dolphin' && comp !== 'Soft Rose';
                        return {
                            text: hideDolphinHeader ? '' : `--- ${cat.label} ---`,
                            colSpan: 2,
                            bg: hideDolphinHeader ? '#ffffff' : (mode === 'unavailableOnly' ? '#fee2e2' : '#dbeafe'),
                            color: mode === 'unavailableOnly' ? '#991b1b' : '#1e3a8a',
                            bold: true,
                            fontSize: activeCompanies.length > 4 ? '10px' : '11px',
                        };
                    });
                    rows.push({ cells: catCells, bg: mode === 'unavailableOnly' ? '#fee2e2' : '#dbeafe' });

                    for (let rIdx = 0; rIdx < cat.maxRows; rIdx++) {
                        const cells: any[] = [];
                        activeCompanies.forEach((comp) => {
                            const cellItem = cat.companyRows[comp]?.[rIdx];
                            const isUnavailable = Boolean(cellItem && cellItem.price === 'غير متوفر');
                            const isBlankDolphin = cat.key === 'Dolphin' && comp !== 'Soft Rose';

                            cells.push({
                                text: cellItem ? cellItem.name : '',
                                bold: true,
                                align: 'right' as const,
                                bg: isBlankDolphin ? '#ffffff' : undefined,
                            });
                            cells.push({
                                text: cellItem ? (isUnavailable ? 'غير متوفر' : `${cellItem.price} ج.م`) : '',
                                bold: true,
                                color: isUnavailable ? '#dc2626' : '#047857',
                                bg: isBlankDolphin ? '#ffffff' : isUnavailable ? '#fef2f2' : undefined,
                            });
                        });
                        rows.push({ cells });
                    }
                });
                return rows;
            };

            const pairPct = 100 / activeCompanies.length;
            const colWidths = activeCompanies.flatMap(() => [
                `${(pairPct * 0.68).toFixed(2)}%`,
                `${(pairPct * 0.32).toFixed(2)}%`,
            ]);

            const marketSlug = selectedMarket.length === 0 ? '_كل_الماركتات' : `_${selectedMarket.length === 1 ? selectedMarket[0].replace(/\s+/g, '_') : `${selectedMarket.length}_ماركتات`}`;
            const companySlug = selectedCompany.length === 0 ? '' : `_${selectedCompany.length === 1 ? selectedCompany[0].replace(/\s+/g, '_') : `${selectedCompany.length}_شركات`}`;
            const filterSlug =
                mode === 'availableOnly'
                    ? '_المتوفر_فقط'
                    : mode === 'unavailableOnly'
                    ? '_غير_المتوفرة'
                    : mode === 'singlePage'
                    ? '_ورقة_واحدة'
                    : '';
            const marketSubtitle = `الماركت: ${selectedMarket.length === 0 ? 'كل الماركتات' : selectedMarket.join('، ')}`;
            const baseMetaRight = [`الشركات: ${activeCompanies.join(' • ')}`];
            const baseMetaLeft = [
                `تاريخ التصدير: ${exportDateStr}`,
                `الساعة: ${exportTimeStr}`,
            ];

            if (mode === 'availableOnly') {
                // الورقة الأولى: Facial + Kitchen، الورقة الثانية: Toilet (+ Dolphin) بنفس الأبعاد والخط دون مدّ الجدول لآخر الورقة الثانية
                const page1Cats = categoriesData.filter(c => c.key === 'Facial' || c.key === 'Kitchen');
                const page2Cats = categoriesData.filter(c => c.key === 'Toilet' || c.key === 'Dolphin');
                const sharedFontSize = activeCompanies.length > 4 ? '9.5px' : '11px';
                const sharedCellPad = activeCompanies.length > 4 ? '4px 4px' : '5px 6px';
                const sections: any[] = [];

                if (page1Cats.length > 0) {
                    sections.push({
                        title: 'التقرير التفصيلي لأسعار المنافسين (Facial & Kitchen) - المتوفر فقط',
                        subtitle: marketSubtitle,
                        metaRight: baseMetaRight,
                        metaLeft: baseMetaLeft,
                        compactHeader: true,
                        accentColor: '#1e3a8a',
                        tableFontSize: sharedFontSize,
                        cellPadding: sharedCellPad,
                        columnWidths: colWidths,
                        headRows: [headRow1, headRow2],
                        bodyRows: buildBodyRowsForCategories(page1Cats),
                        fillPage: true,
                        forceSinglePage: true,
                    });
                }

                if (page2Cats.length > 0) {
                    sections.push({
                        title: 'التقرير التفصيلي لأسعار المنافسين (Toilet) - المتوفر فقط',
                        subtitle: marketSubtitle,
                        metaRight: baseMetaRight,
                        metaLeft: baseMetaLeft,
                        compactHeader: true,
                        accentColor: '#1e3a8a',
                        tableFontSize: sharedFontSize,
                        cellPadding: sharedCellPad,
                        columnWidths: colWidths,
                        headRows: [headRow1, headRow2],
                        bodyRows: buildBodyRowsForCategories(page2Cats),
                        fillPage: false,
                        forceSinglePage: true,
                    });
                }

                await exportHtmlReportToPdf({
                    filename: `تقرير_اسعار_المنافسين${marketSlug}${companySlug}${filterSlug}.pdf`,
                    orientation,
                    reportLabel: 'تقرير أسعار المنافسين (المتوفر فقط)',
                    compactMargins: true,
                    sections,
                });
            } else if (mode === 'singlePage') {
                await exportHtmlReportToPdf({
                    filename: `تقرير_اسعار_المنافسين${marketSlug}${companySlug}${filterSlug}.pdf`,
                    orientation,
                    reportLabel: 'تقرير أسعار المنافسين (ورقة واحدة)',
                    compactMargins: true,
                    sections: [
                        {
                            title: 'التقرير التفصيلي لأسعار المنافسين (ورقة واحدة - أحدث الأسعار)',
                            subtitle: marketSubtitle,
                            metaRight: baseMetaRight,
                            metaLeft: baseMetaLeft,
                            compactHeader: true,
                            accentColor: '#1e3a8a',
                            tableFontSize: activeCompanies.length > 4 ? '9.5px' : '10.5px',
                            cellPadding: activeCompanies.length > 4 ? '4px 4px' : '4px 5px',
                            columnWidths: colWidths,
                            headRows: [headRow1, headRow2],
                            bodyRows: buildBodyRowsForCategories(categoriesData),
                            fillPage: true,
                            forceSinglePage: true,
                        },
                    ],
                });
            } else {
                const titleText =
                    mode === 'unavailableOnly'
                        ? 'تقرير البيانات غير المتوفرة لأسعار المنافسين'
                        : 'التقرير التفصيلي لأسعار المنافسين (شامل غير المتوفر)';
                await exportHtmlReportToPdf({
                    filename: `تقرير_اسعار_المنافسين${marketSlug}${companySlug}${filterSlug}.pdf`,
                    orientation,
                    reportLabel: mode === 'unavailableOnly' ? 'البيانات غير المتوفرة' : 'تقرير أسعار المنافسين',
                    compactMargins: true,
                    sections: [
                        {
                            title: titleText,
                            subtitle: marketSubtitle,
                            metaRight: baseMetaRight,
                            metaLeft: baseMetaLeft,
                            compactHeader: true,
                            accentColor: mode === 'unavailableOnly' ? '#991b1b' : '#1e3a8a',
                            tableFontSize: activeCompanies.length > 4 ? '9.5px' : '11px',
                            cellPadding: activeCompanies.length > 4 ? '4px 4px' : '5px 6px',
                            columnWidths: colWidths,
                            headRows: [headRow1, headRow2],
                            bodyRows: buildBodyRowsForCategories(categoriesData),
                        },
                    ],
                });
            }
        } catch (err) {
            console.error('Error generating detailed PDF:', err);
            appAlert('حدث خطأ أثناء تصدير ملف PDF');
        } finally {
            setPdfProgress(false);
            setIsExportingDetailedPDF(false);
        }
    };

    const handleExportSingleRecordExcel = (record: CompetitorPrice) => {
        const items = record.items || [];
        if (items.length === 0) {
            appAlert('لا توجد أصناف مسجلة في هذا التقرير للتصدير');
            return;
        }
        const safeMarket = (record.market || 'فرع').replace(/\s+/g, '_');
        const safeCompany = (record.company || 'شركة').replace(/\s+/g, '_');
        const safeEmp = (record.employeeName || 'موظف').replace(/\s+/g, '_');
        const safeDate = (record.date || '').replace(/[\/\\:]/g, '-');
        const rows = items.map((item, idx) => ({
            "م": idx + 1,
            "الماركت / الفرع": record.market || '',
            "الشركة": record.company || '',
            "الموظف": record.employeeName || 'غير معروف',
            "التاريخ": record.date || '',
            "الصنف": item.name || '',
            "الفئة": item.category || '',
            "السعر (ج.م)": item.price !== undefined && item.price !== null && String(item.price).trim() !== '' ? item.price : 'غير متوفر'
        }));
        exportToExcel([{ name: 'الأسعار المسجلة', data: rows }], `اسعار_${safeCompany}_${safeMarket}_${safeEmp}_${safeDate}`);
    };

    const handleExportSingleRecordPDF = async (record: CompetitorPrice) => {
        const items = record.items || [];
        if (items.length === 0) {
            appAlert('لا توجد أصناف مسجلة في هذا التقرير للتصدير');
            return;
        }
        const recKey = record.id || `${record.market}_${record.company}_${record.date}`;
        setIsExportingSinglePDF(recKey);
        setPdfProgress(true, 'جاري تجهيز تقرير الموظف...', 25);

        try {
            const now = new Date();
            const exportDate = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
            const exportTime = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

            const groupedCats = groupRecordItemsByCategory(record);
            const bodyRows: Array<{ cells: any[]; bg?: string; isGroupHeader?: boolean }> = [];
            let runningIndex = 0;

            groupedCats.forEach((cat) => {
                bodyRows.push({
                    isGroupHeader: true,
                    bg: '#dbeafe',
                    cells: [
                        {
                            text: `--- ${cat.label} ---`,
                            colSpan: 4,
                            bg: '#dbeafe',
                            color: '#1e3a8a',
                            bold: true,
                        },
                    ],
                });

                cat.items.forEach((item) => {
                    runningIndex += 1;
                    const isUnavailable = item.price === 'غير متوفر';
                    bodyRows.push({
                        cells: [
                            { text: runningIndex, bold: true },
                            { text: item.name, bold: true, align: 'right' as const },
                            { text: cat.key === 'Uncategorized' ? 'أخرى' : cat.key, color: '#475569' },
                            {
                                text: isUnavailable ? 'غير متوفر' : `${item.price} ج.م`,
                                bold: true,
                                color: isUnavailable ? '#dc2626' : '#047857',
                                bg: isUnavailable ? '#fef2f2' : undefined,
                            },
                        ],
                    });
                });
            });

            const safeMarket = (record.market || 'فرع').replace(/\s+/g, '_');
            const safeCompany = (record.company || 'شركة').replace(/\s+/g, '_');
            const safeEmp = (record.employeeName || 'موظف').replace(/\s+/g, '_');
            const safeDate = (record.date || '').replace(/[\/\\:]/g, '-');

            await exportHtmlReportToPdf({
                filename: `اسعار_${safeCompany}_${safeMarket}_${safeEmp}_${safeDate}.pdf`,
                orientation: 'p',
                reportLabel: 'تقرير أسعار الموظف',
                sections: [
                    {
                        title: 'تقرير الأسعار المسجلة (مصنف حسب الفئة)',
                        subtitle: `الماركت: ${record.market || '-'}  |  الشركة: ${record.company || '-'}`,
                        metaRight: [`الموظف: ${record.employeeName || 'غير معروف'}  |  تاريخ التسجيل: ${record.date || '-'}`],
                        metaLeft: [
                            `تاريخ التصدير: ${exportDate}`,
                            `الساعة: ${exportTime}`,
                        ],
                        accentColor: '#1e3a8a',
                        headerBg: '#1e293b',
                        columnWidths: ['9%', '51%', '20%', '20%'],
                        headRows: [['م', 'اسم الصنف', 'الفئة', 'السعر']],
                        bodyRows,
                    },
                ],
            });
        } catch (err) {
            console.error('Error generating single record PDF:', err);
            appAlert('حدث خطأ أثناء تصدير ملف PDF');
        } finally {
            setPdfProgress(false);
            setIsExportingSinglePDF(null);
        }
    };

    const handleExportComparison = () => {
        const exportData = comparisonResults.map(r => ({
            "الماركت / الفرع": r.market,
            "المنتج": r.product,
            "أحدث سعر مسجل": r.price,
            "تاريخ التسجيل": r.date
        }));
        exportToCSV(exportData, `Price_Comparison_${compCompany}`);
    };

    const handleUpdate = async () => {
        if(!editingReport || !editingReport.id) return;
        const updatedReport = editingReport;
        setData(prev => prev.map(d => d.id === updatedReport.id ? updatedReport : d));
        setEditingReport(null);
        optimisticMergeChild('competitor_prices_recent', updatedReport.id, { items: updatedReport.items });
        await enqueueOrExecuteWrite({
            type: 'update',
            path: `competitor_prices/${updatedReport.id}`,
            payload: { items: updatedReport.items },
            createdAt: Date.now()
        });
        appAlert("تم التعديل بنجاح");
    };

    const updateEditingItem = (index: number, field: 'name' | 'price', value: any) => {
        if (!editingReport) return;
        const newItems = [...editingReport.items];
        newItems[index] = { ...newItems[index], [field]: value };
        setEditingReport({ ...editingReport, items: newItems });
    };

    const handleInlineEdit = (record: CompetitorPrice, itemIdx: number) => {
        if (!record.id) return;
        const targetItem = record.items[itemIdx];
        if (!targetItem) return;
        setEditingSingleItem({
            recordId: record.id,
            itemIdx,
            name: targetItem.name || '',
            price: String(targetItem.price ?? '')
        });
    };

    const handleSaveSingleItemEdit = async (record: CompetitorPrice, itemIdx: number) => {
        if (!editingSingleItem || !record.id) return;
        const trimmedName = editingSingleItem.name.trim();
        const parsedPrice = Number(editingSingleItem.price);
        if (!trimmedName) {
            appAlert("يرجى إدخال مسمى الصنف");
            return;
        }
        if (isNaN(parsedPrice) || parsedPrice < 0) {
            appAlert("يرجى إدخال سعر صحيح");
            return;
        }
        const newItems = [...(record.items || [])];
        newItems[itemIdx] = {
            ...newItems[itemIdx],
            name: trimmedName,
            price: parsedPrice
        };
        setData(prev => prev.map(d => d.id === record.id ? { ...d, items: newItems } : d));
        setEditingSingleItem(null);
        optimisticMergeChild('competitor_prices_recent', record.id, { items: newItems });
        await enqueueOrExecuteWrite({
            type: 'update',
            path: `competitor_prices/${record.id}`,
            payload: { items: newItems },
            createdAt: Date.now()
        });
    };

    const handleInlineDelete = async (record: CompetitorPrice, itemIdx: number) => {
        if (!record.id) return;
        if (await appConfirm("هل أنت متأكد من حذف هذا الصنف؟")) {
            const newItems = record.items.filter((_, i) => i !== itemIdx);
            if (newItems.length === 0) {
                setData(prev => prev.filter(d => d.id !== record.id));
                removeCachedChild('competitor_prices_recent', record.id);
                await enqueueOrExecuteWrite({
                    type: 'remove',
                    path: `competitor_prices/${record.id}`,
                    createdAt: Date.now()
                });
            } else {
                setData(prev => prev.map(d => d.id === record.id ? { ...d, items: newItems } : d));
                optimisticMergeChild('competitor_prices_recent', record.id, { items: newItems });
                await enqueueOrExecuteWrite({
                    type: 'update',
                    path: `competitor_prices/${record.id}`,
                    payload: { items: newItems },
                    createdAt: Date.now()
                });
            }
        }
    };

    const handleAddMarket = async () => {
        const newMarket = prompt("أدخل اسم الماركت الجديد:");
        if (newMarket && newMarket.trim()) {
            await push(ref(db, 'settings/markets'), { name: newMarket.trim(), createdBy: 'system' });
            appAlert("تم إضافة الماركت بنجاح");
        }
    };

    const handleAddCompany = async () => {
        const newCompany = prompt("أدخل اسم الشركة الجديدة:");
        if (newCompany && newCompany.trim()) {
            await push(ref(db, 'settings/companies'), { name: newCompany.trim(), createdBy: 'system' });
            appAlert("تم إضافة الشركة بنجاح");
        }
    };

    // فروع مسجل لها مبيعات فقط
    const salesBranches = useMemo(() => {
        const branches = new Set<string>();
        salesList.forEach(s => {
            if (s.market && typeof s.market === 'string' && s.market.trim()) {
                branches.add(s.market.trim());
            }
        });
        return Array.from(branches).sort();
    }, [salesList]);

    const periodDaysMap: Record<string, number> = {
        'week': 7,
        'month': 30,
        '2months': 60,
        '3months': 90,
        '4months': 120,
        '5months': 150,
        '6months': 180,
    };

    const periodLabelsMap: Record<string, string> = {
        'week': 'أسبوع',
        'month': 'شهر',
        '2months': 'شهرين',
        '3months': '3 أشهر',
        '4months': '4 أشهر',
        '5months': '5 أشهر',
        '6months': '6 أشهر',
    };

    // استخراج أحدث أسعار من المبيعات قبل تصفية الأصناف (يُستخدم أيضاً لبناء قائمة "اختر الصنف" المسجل لها أسعار فقط)
    const rawSalesPricesEntries = useMemo(() => {
        const days = periodDaysMap[salesPricePeriod] || 7;
        const cutoff = Date.now() - (days * 24 * 60 * 60 * 1000);
        const isAllBranches = salesPriceBranch.length === 0;
        const branchSet = new Set(salesPriceBranch.map(b => b.trim()));

        const relevantSales = salesList.filter(s => {
            if (!s.market || typeof s.market !== 'string' || !s.market.trim()) return false;
            if (!isAllBranches && !branchSet.has(s.market.trim())) return false;
            const ts = s.timestamp || (s.date ? new Date(s.date).getTime() : 0);
            return ts >= cutoff;
        }).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

        const seen = new Set<string>();
        const results: { branch: string; name: string; price: number; date: string; timestamp: number }[] = [];

        relevantSales.forEach(s => {
            const branchName = String(s.market || '').trim();
            (s.items || []).forEach((item: any) => {
                const name = (item.name || '').trim();
                const priceNum = Number(item.price);
                if (!name || /[a-zA-Z]/.test(name) || isNaN(priceNum) || priceNum <= 0) return;
                const dedupKey = isAllBranches ? `${branchName}__${name}` : name;
                if (!seen.has(dedupKey)) {
                    seen.add(dedupKey);
                    let displayDate = s.date || '';
                    if (!displayDate && s.timestamp) {
                        displayDate = new Date(s.timestamp).toLocaleDateString('ar-EG');
                    }
                    results.push({
                        branch: branchName,
                        name,
                        price: priceNum,
                        date: displayDate || '-',
                        timestamp: s.timestamp || 0
                    });
                }
            });
        });

        return results.sort((a, b) => {
            const byName = a.name.localeCompare(b.name, 'ar');
            if (byName !== 0) return byName;
            return a.branch.localeCompare(b.branch, 'ar');
        });
    }, [salesPriceBranch, salesPricePeriod, salesList]);

    // قائمة الأصناف التي لها سعر مسجل بالفعل في قوائم المبيعات للفرع والفترة المختارة
    const salesAvailableItems = useMemo(() => {
        const set = new Set<string>();
        rawSalesPricesEntries.forEach(entry => set.add(entry.name));
        return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
    }, [rawSalesPricesEntries]);

    // نتائج أسعار من المبيعات مفلترة حسب الأصناف المختارة
    const salesPricesResults = useMemo(() => {
        if (salesPriceSelectedItems === 'all') return rawSalesPricesEntries;
        if (salesPriceSelectedItems.length === 0) return [];
        const selectedSet = new Set(salesPriceSelectedItems);
        return rawSalesPricesEntries.filter(r => selectedSet.has(r.name));
    }, [rawSalesPricesEntries, salesPriceSelectedItems]);

    const handleExportSalesPricesExcel = () => {
        if (salesPricesResults.length === 0) return appAlert("لا توجد أصناف مسجلة للتصدير");
        const isAllBranches = salesPriceBranch.length === 0;
        const rows = salesPricesResults.map(r => ({
            ...(isAllBranches ? { "الفرع / الماركت": r.branch } : {}),
            "اسم الصنف": r.name,
            "السعر (ج.م)": r.price,
            "التاريخ المسجل به": r.date,
            ...(!isAllBranches ? { "الفرع / الماركت": r.branch } : {}),
            "الفترة": periodLabelsMap[salesPricePeriod] || salesPricePeriod
        }));
        const branchSlug = isAllBranches ? 'جميع_الفروع' : (salesPriceBranch.length === 1 ? salesPriceBranch[0].replace(/\s+/g, '_') : `${salesPriceBranch.length}_فروع`);
        exportToExcel([{ name: "أسعار من المبيعات", data: rows }], `اسعار_من_المبيعات_${branchSlug}_${salesPricePeriod}`);
    };

    const resolveSalesItemCategoryKey = (name: string): string => {
        const norm = canonicalProductKey(name);
        const catalogMatch = (products || []).find(p => canonicalProductKey(p.name) === norm);
        if (catalogMatch?.category) {
            const c = String(catalogMatch.category).trim().toLowerCase();
            if (c.includes('facial') || c.includes('سحب')) return 'Facial';
            if (c.includes('kitchen') || c.includes('مطبخ')) return 'Kitchen';
            if (c.includes('toilet') || c.includes('تواليت')) return 'Toilet';
            if (c.includes('dolphin') || c.includes('دولفن')) return 'Dolphin';
        }
        const s = (name || '').toLowerCase();
        if (s.includes('دولفن') || s.includes('dolphin')) return 'Dolphin';
        if (s.includes('تواليت') || s.includes('فنادق') || s.includes('بكر') || s.includes('توال')) return 'Toilet';
        if (s.includes('مطبخ') || s.includes('رول') || s.includes('xl') || s.includes('ميجا')) return 'Kitchen';
        if (s.includes('سحب') || s.includes('منديل') || s.includes('سوفت') || s.includes('مزيكا') || s.includes('ايزي') || s.includes('500') || s.includes('400') || s.includes('600') || s.includes('250') || s.includes('220')) return 'Facial';
        return 'Uncategorized';
    };

    const handleExportSalesPricesPDF = async (includeDate: boolean) => {
        setShowSalesPricesPdfMenu(false);
        if (salesPricesResults.length === 0) {
            appAlert('لا توجد أصناف مسجلة للتصدير');
            return;
        }

        const isAllBranches = salesPriceBranch.length === 0;
        const catOrder = [
            { key: 'Facial', label: 'مناديل السحب (Facial)' },
            { key: 'Kitchen', label: 'مناديل المطبخ (Kitchen)' },
            { key: 'Toilet', label: 'مناديل التواليت (Toilet)' },
            { key: 'Dolphin', label: 'دولفن (Dolphin)' }
        ];
        const buckets: Record<string, { branch: string; name: string; price: number; date: string }[]> = {
            Facial: [],
            Kitchen: [],
            Toilet: [],
            Dolphin: []
        };
        salesPricesResults.forEach(item => {
            const key = resolveSalesItemCategoryKey(item.name);
            if (!buckets[key]) return;
            buckets[key].push({ branch: item.branch, name: item.name, price: item.price, date: item.date });
        });
        const grouped = catOrder
            .map(c => ({ key: c.key, label: c.label, items: buckets[c.key] }))
            .filter(g => g.items.length > 0);

        const now = new Date();
        const exportDateStr = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
        const exportTimeStr = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        setIsExportingSalesPricesPdf(true);
        setPdfProgress(true, 'جاري تجهيز أسعار من المبيعات...', 25);

        try {
            const colSpanCount = (isAllBranches ? 1 : 0) + (includeDate ? 4 : 3);
            const bodyRows: Array<{ cells: any[]; bg?: string; isGroupHeader?: boolean }> = [];
            let runningCounter = 0;

            grouped.forEach((cat) => {
                bodyRows.push({
                    isGroupHeader: true,
                    bg: '#dbeafe',
                    cells: [
                        {
                            text: `--- ${cat.label} ---`,
                            colSpan: colSpanCount,
                            bg: '#dbeafe',
                            color: '#1e3a8a',
                            bold: true,
                        },
                    ],
                });

                cat.items.forEach((item) => {
                    runningCounter += 1;
                    const cells: any[] = [{ text: runningCounter, bold: true }];
                    if (isAllBranches) {
                        cells.push({ text: item.branch, bold: true, color: '#1d4ed8', align: 'right' as const });
                    }
                    cells.push(
                        { text: item.name, bold: true, align: 'right' as const },
                        { text: `${item.price.toLocaleString()} ج.م`, bold: true, color: '#047857' }
                    );
                    if (includeDate) {
                        cells.push({ text: item.date, color: '#334155', dir: 'ltr' as const });
                    }
                    bodyRows.push({ cells });
                });
            });

            const head = isAllBranches
                ? (includeDate
                    ? [['م', 'الفرع / الماركت', 'اسم الصنف', 'السعر', 'تاريخ التسجيل']]
                    : [['م', 'الفرع / الماركت', 'اسم الصنف', 'السعر']])
                : (includeDate
                    ? [['م', 'اسم الصنف', 'السعر', 'تاريخ التسجيل']]
                    : [['م', 'اسم الصنف', 'السعر']]);

            const colWidths = isAllBranches
                ? (includeDate ? ['7%', '23%', '36%', '16%', '18%'] : ['8%', '28%', '44%', '20%'])
                : (includeDate ? ['9%', '51%', '20%', '20%'] : ['10%', '66%', '24%']);
            const dateSlug = includeDate ? 'بتاريخ_التسجيل' : 'بدون_تاريخ';
            const branchSlug = isAllBranches ? 'جميع_الفروع' : (salesPriceBranch.length === 1 ? salesPriceBranch[0].replace(/\s+/g, '_') : `${salesPriceBranch.length}_فروع`);

            await exportHtmlReportToPdf({
                filename: `اسعار_من_المبيعات_${branchSlug}_${dateSlug}.pdf`,
                orientation: 'p',
                reportLabel: 'أسعار من المبيعات',
                sections: [
                    {
                        title: 'تقرير أسعار الأصناف من سجل المبيعات',
                        subtitle: `الفرع / الماركت: ${isAllBranches ? 'جميع الفروع' : salesPriceBranch.join('، ')}  |  الفترة: ${periodLabelsMap[salesPricePeriod] || salesPricePeriod}`,
                        metaLeft: [
                            `تاريخ الطباعة: ${exportDateStr}`,
                            `الساعة: ${exportTimeStr}`,
                        ],
                        accentColor: '#1e3a8a',
                        headerBg: '#1e293b',
                        columnWidths: colWidths,
                        headRows: head,
                        bodyRows,
                    },
                ],
            });
        } catch (err) {
            console.error('Error generating sales prices PDF:', err);
            appAlert('حدث خطأ أثناء تصدير ملف PDF');
        } finally {
            setPdfProgress(false);
            setIsExportingSalesPricesPdf(false);
        }
    };

    const handleExportComparisonPDF = async (includeDate: boolean) => {
        setShowComparisonPdfMenu(false);
        if (comparisonResults.length === 0) {
            appAlert('لا توجد بيانات مطابقة للتصدير');
            return;
        }

        const now = new Date();
        const exportDateStr = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
        const exportTimeStr = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        setIsExportingComparisonPdf(true);
        setPdfProgress(true, 'جاري تجهيز مقارنة الأسعار...', 25);

        try {
            const orientation = comparisonResults.length > 26 ? 'l' : 'p';

            const head = includeDate
                ? [['م', 'الماركت', 'المنتج', 'السعر', 'التاريخ']]
                : [['م', 'الماركت', 'المنتج', 'السعر']];

            const bodyRows = comparisonResults.map((r, idx) => {
                const cells: any[] = [
                    { text: idx + 1, bold: true },
                    { text: r.market, bold: true, color: '#1d4ed8', align: 'right' as const },
                    { text: r.product, bold: true, align: 'right' as const },
                    { text: `${Number(r.price) || 0} ج.م`, bold: true, color: '#047857' },
                ];
                if (includeDate) {
                    cells.push({ text: r.date || '-', color: '#475569', dir: 'ltr' as const });
                }
                return { cells };
            });

            const colWidths = includeDate
                ? ['7%', '24%', '39%', '14%', '16%']
                : ['8%', '28%', '46%', '18%'];

            const dateSlug = includeDate ? 'بالتاريخ' : 'بدون_تاريخ';
            const productSummary = compSelectedProducts === 'all'
                ? 'كل المنتجات'
                : (compSelectedProducts.length <= 3 ? compSelectedProducts.join('، ') : `${compSelectedProducts.length} منتجات محددة`);

            await exportHtmlReportToPdf({
                filename: `مقارنة_الاسعار_${compCompany.replace(/\s+/g, '_')}_${dateSlug}.pdf`,
                orientation,
                reportLabel: 'مقارنة الأسعار',
                sections: [
                    {
                        title: 'مقارنة أحدث الأسعار المسجلة',
                        subtitle: `الشركة: ${compCompany}  |  الماركت: ${compMarket.length === 0 ? 'كل الماركتات' : compMarket.join('، ')}  |  المنتج: ${productSummary}`,
                        metaLeft: [
                            `تاريخ التصدير: ${exportDateStr}`,
                            `الساعة: ${exportTimeStr}`,
                        ],
                        compactHeader: true,
                        accentColor: '#1e3a8a',
                        headerBg: '#1e293b',
                        columnWidths: colWidths,
                        headRows: head,
                        bodyRows,
                    },
                ],
            });
        } catch (err) {
            console.error('Error exporting comparison PDF:', err);
            appAlert('حدث خطأ أثناء تصدير ملف PDF');
        } finally {
            setPdfProgress(false);
            setIsExportingComparisonPdf(false);
        }
    };

    const inputClass = "w-full p-2.5 rounded-xl bg-gray-700 text-white border border-white/10 text-base font-bold";

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <h2 className="text-2xl font-bold flex items-center gap-2 text-white">
                    <Building className="text-blue-500" /> تقارير أسعار المنافسين
                </h2>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                    {user.role === 'admin' && (
                        <button 
                            onClick={() => {
                                setSalesPriceBranch([]);
                                setSalesPriceSelectedItems('all');
                                setShowSalesItemsDropdown(false);
                                setShowSalesPricesModal(true);
                            }} 
                            className="flex-1 sm:flex-none bg-emerald-600 hover:bg-emerald-700 text-white px-3 sm:px-4 py-2 rounded-xl flex items-center justify-center gap-1.5 font-bold shadow-lg transition active:scale-95 text-xs sm:text-sm cursor-pointer"
                        >
                            <Receipt size={17}/> أسعار من المبيعات
                        </button>
                    )}
                    <button 
                        onClick={() => setShowComparisonModal(true)} 
                        className="flex-1 sm:flex-none bg-indigo-600 hover:bg-indigo-700 text-white px-3 sm:px-4 py-2 rounded-xl flex items-center justify-center gap-1.5 font-bold shadow-lg transition active:scale-95 text-xs sm:text-sm cursor-pointer"
                    >
                        <Scale size={17}/> مقارنة الأسعار
                    </button>
                </div>
            </div>
            
            <div className="bg-gray-800 p-3.5 sm:p-5 rounded-2xl space-y-4 border border-white/10 shadow-xl">
                <div className="grid grid-cols-2 gap-2 sm:gap-4">
                    <div>
                        <div className="flex justify-between items-center mb-1">
                            <label className="block text-[10px] sm:text-xs font-bold opacity-60 text-white truncate">الماركت / الفرع</label>
                            {user.role === 'admin' && (
                                <button onClick={handleAddMarket} className="text-[9px] sm:text-[10px] text-blue-400 hover:text-blue-300 flex items-center gap-0.5 shrink-0">
                                    <Plus size={11}/> إضافة
                                </button>
                            )}
                        </div>
                        <MultiSelectDropdown
                            options={markets}
                            selected={selectedMarket}
                            onChange={setSelectedMarket}
                            allLabel="كل الماركتات"
                            buttonClassName={`${inputClass} min-h-[44px] flex items-center justify-between gap-2 cursor-pointer`}
                        />
                    </div>
                    <div>
                        <div className="flex justify-between items-center mb-1">
                            <label className="block text-[10px] sm:text-xs font-bold opacity-60 text-white truncate">الشركة المنافسة</label>
                            {user.role === 'admin' && (
                                <button onClick={handleAddCompany} className="text-[9px] sm:text-[10px] text-blue-400 hover:text-blue-300 flex items-center gap-0.5 shrink-0">
                                    <Plus size={11}/> إضافة
                                </button>
                            )}
                        </div>
                        <MultiSelectDropdown
                            options={allCompanies}
                            selected={selectedCompany}
                            onChange={setSelectedCompany}
                            allLabel="كل الشركات"
                            buttonClassName={`${inputClass} min-h-[44px] flex items-center justify-between gap-2 cursor-pointer`}
                        />
                    </div>
                </div>
                <div className="grid grid-cols-2 gap-2 relative">
                    <button
                        type="button"
                        onClick={handleExport}
                        className="w-full min-h-[44px] bg-green-600 hover:bg-green-700 text-white py-2.5 px-2 sm:px-4 rounded-xl flex items-center justify-center gap-1.5 font-bold shadow-lg transition active:scale-95 text-[11px] sm:text-sm leading-tight text-center cursor-pointer"
                    >
                        <FileSpreadsheet size={18} className="shrink-0" />
                        <span className="break-words">تصدير التقرير التفصيلي (إكسيل)</span>
                    </button>
                    <div className="relative w-full">
                        <button
                            type="button"
                            onClick={() => !isExportingDetailedPDF && setShowDetailedPdfMenu(prev => !prev)}
                            disabled={isExportingDetailedPDF}
                            className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white py-2.5 px-2 sm:px-4 rounded-xl flex items-center justify-center gap-1.5 font-bold shadow-lg transition active:scale-95 text-[11px] sm:text-sm leading-tight text-center cursor-pointer"
                        >
                            {isExportingDetailedPDF ? <Loader2 size={18} className="animate-spin shrink-0" /> : <FileText size={18} className="shrink-0" />}
                            <span className="break-words">{isExportingDetailedPDF ? 'جاري التصدير...' : 'تصدير PDF'}</span>
                            <ChevronDown size={15} className={`shrink-0 transition-transform ${showDetailedPdfMenu ? 'rotate-180' : ''}`} />
                        </button>
                        {showDetailedPdfMenu && (
                            <>
                                <div
                                    className="fixed inset-0 z-40"
                                    onClick={() => setShowDetailedPdfMenu(false)}
                                />
                                <div className="absolute left-0 min-w-[235px] sm:min-w-[270px] top-full mt-2 z-50 bg-gray-900 border border-blue-500/40 rounded-xl shadow-2xl overflow-hidden flex flex-col divide-y divide-white/10">
                                    <button
                                        type="button"
                                        onClick={() => handleExportDetailedPDF('availableOnly')}
                                        className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                    >
                                        <span className="text-xs sm:text-sm font-black text-emerald-300">تصدير بدون المنتجات غير المتوفرة</span>
                                        <span className="text-[10px] sm:text-[11px] text-white/60">الورقة 1: Facial و Kitchen • الورقة 2: Toilet</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleExportDetailedPDF('singlePage')}
                                        className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                    >
                                        <span className="text-xs sm:text-sm font-black text-amber-300">تصدير الأسعار في ورقة واحدة</span>
                                        <span className="text-[10px] sm:text-[11px] text-white/60">ملف PDF من ورقة واحدة فقط</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleExportDetailedPDF('includeUnavailable')}
                                        className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                    >
                                        <span className="text-xs sm:text-sm font-black text-blue-300">تصدير بالمنتجات غير المتوفرة</span>
                                        <span className="text-[10px] sm:text-[11px] text-white/60">إظهار جميع الأصناف مع عبارة غير متوفر</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleExportDetailedPDF('unavailableOnly')}
                                        className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-red-600/25 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                    >
                                        <span className="text-xs sm:text-sm font-black text-red-300">تصدير البيانات الغير متوفرة</span>
                                        <span className="text-[10px] sm:text-[11px] text-white/60">الأصناف التي لا يوجد لها سعر خلال آخر شهرين فقط</span>
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
                {!loadOlderReports && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                        <span className="text-[11px] text-blue-200/80 font-semibold">
                            يتم عرض تقارير آخر 3 أشهر فقط لتقليل استهلاك البيانات وتسريع التصفح
                        </span>
                        <button
                            type="button"
                            onClick={() => setLoadOlderReports(true)}
                            className="px-3 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/40 text-blue-300 border border-blue-500/30 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                        >
                            <Clock size={14} />
                            <span>تحميل تقارير أقدم</span>
                        </button>
                    </div>
                )}
            </div>

            {/* قائمة التواريخ أسفل بعض بعرض الشاشة (آخر 7 تواريخ + زر المزيد) */}
            <div className="space-y-3 w-full">
                {visibleDateGroups.length === 0 ? (
                    <div className="p-8 rounded-2xl border bg-gray-800/80 border-white/10 text-center text-white/60 font-bold">
                        لا توجد تقارير أسعار مسجلة مطابقة للبحث
                    </div>
                ) : (
                    visibleDateGroups.map((group) => {
                        const isExpanded = Boolean(expandedDates[group.dateKey]);
                        return (
                            <div
                                key={group.dateKey}
                                className="w-full rounded-2xl border bg-gray-800 border-white/10 text-white shadow-lg overflow-hidden transition-all"
                            >
                                {/* شريط التاريخ بعرض الشاشة وبجانبه السلاسل وأسماء الحسابات */}
                                <button
                                    type="button"
                                    onClick={() => toggleDateDropdown(group.dateKey)}
                                    className="w-full p-4 sm:p-5 text-right flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-white/5 transition cursor-pointer"
                                >
                                    <div className="flex flex-col sm:flex-row sm:flex-wrap items-start sm:items-center gap-2 sm:gap-4 w-full min-w-0">
                                        {/* التاريخ */}
                                        <div className="flex items-center gap-2 bg-blue-600/20 border border-blue-500/30 px-3.5 py-2 rounded-xl shrink-0">
                                            <Calendar size={18} className="text-blue-400 shrink-0" />
                                            <div className="flex items-center gap-1.5 font-black text-sm sm:text-base text-white">
                                                {group.dayName && <span className="text-blue-300">{group.dayName}</span>}
                                                <span className="font-mono">{group.displayDate}</span>
                                            </div>
                                        </div>

                                        {/* السلاسل التي تم تسجيل أسعار بها في ذلك اليوم */}
                                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                            <span className="text-[11px] sm:text-xs font-black text-emerald-400 flex items-center gap-1 shrink-0">
                                                <Store size={14} className="shrink-0" />
                                                السلاسل:
                                            </span>
                                            {group.markets.map((m, idx) => (
                                                <span
                                                    key={idx}
                                                    className="text-[11px] sm:text-xs font-bold bg-emerald-500/15 text-emerald-200 border border-emerald-500/30 px-2.5 py-1 rounded-lg"
                                                >
                                                    {m}
                                                </span>
                                            ))}
                                        </div>

                                        {/* أسماء الحسابات التي قامت بتسجيل أسعار في ذلك اليوم */}
                                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                            <span className="text-[11px] sm:text-xs font-black text-purple-400 flex items-center gap-1 shrink-0">
                                                <UserIcon size={14} className="shrink-0" />
                                                الحسابات:
                                            </span>
                                            {group.accounts.map((accName, idx) => (
                                                <span
                                                    key={idx}
                                                    className="text-[11px] sm:text-xs font-bold bg-purple-500/15 text-purple-200 border border-purple-500/30 px-2.5 py-1 rounded-lg"
                                                >
                                                    {accName}
                                                </span>
                                            ))}
                                        </div>
                                    </div>

                                    {/* مؤشر القائمة المنسدلة */}
                                    <div className="flex items-center justify-end gap-2 shrink-0 self-end lg:self-center">
                                        <span className="text-[11px] font-bold text-gray-300 bg-white/10 px-2.5 py-1 rounded-lg whitespace-nowrap">
                                            {group.records.length} {group.records.length === 1 ? 'تقرير' : 'تقارير'}
                                        </span>
                                        <div className={`p-2 rounded-xl transition ${isExpanded ? 'bg-blue-600 text-white' : 'bg-white/10 text-gray-300'}`}>
                                            {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                                        </div>
                                    </div>
                                </button>

                                {/* القائمة المنسدلة عند الضغط على التاريخ وبها كل التفاصيل */}
                                {isExpanded && (
                                    <div className="border-t border-white/10 bg-gray-900/70 p-3 sm:p-5 space-y-4">
                                        {group.records.map((record) => (
                                            <div
                                                key={record.id}
                                                className="p-4 sm:p-5 rounded-2xl border bg-gray-800/90 border-white/10 text-white shadow-md space-y-3"
                                            >
                                                <div className="flex flex-wrap justify-between items-start gap-2 border-b border-white/10 pb-3">
                                                    <div className="space-y-1.5">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className="text-xs font-bold text-gray-400">اسم الفرع:</span>
                                                            <h3 className="text-base sm:text-lg font-black text-blue-400">{record.market}</h3>
                                                        </div>
                                                        <div className="flex flex-wrap items-center gap-3 text-xs font-bold text-white">
                                                            <span className="flex items-center gap-1 bg-purple-500/15 border border-purple-500/30 text-purple-200 px-2.5 py-1 rounded-lg">
                                                                <UserIcon size={13} className="text-purple-400" />
                                                                <span>اسم الحساب: {record.employeeName || 'غير معروف'}</span>
                                                            </span>
                                                            <span className="flex items-center gap-1 bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 px-2.5 py-1 rounded-lg font-black">
                                                                <Building size={13} className="text-emerald-400" />
                                                                <span>الشركة: {record.company}</span>
                                                            </span>
                                                            <span className="flex items-center gap-1 text-gray-300 bg-white/5 px-2.5 py-1 rounded-lg">
                                                                <Calendar size={12} />
                                                                <span>{record.date || group.displayDate}</span>
                                                            </span>
                                                        </div>
                                                    </div>

                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <button
                                                            type="button"
                                                            onClick={() => handleExportSingleRecordExcel(record)}
                                                            className="px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-emerald-300 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 rounded-xl transition flex items-center gap-1 cursor-pointer"
                                                            title="تصدير هذه الأسعار إلى إكسيل"
                                                        >
                                                            <FileSpreadsheet size={14} />
                                                            <span>إكسيل</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleExportSingleRecordPDF(record)}
                                                            disabled={isExportingSinglePDF === (record.id || `${record.market}_${record.company}_${record.date}`)}
                                                            className="px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-blue-300 bg-blue-500/20 hover:bg-blue-500/30 border border-blue-500/30 rounded-xl transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                                            title="تصدير هذه الأسعار إلى PDF"
                                                        >
                                                            {isExportingSinglePDF === (record.id || `${record.market}_${record.company}_${record.date}`)
                                                                ? <Loader2 size={14} className="animate-spin" />
                                                                : <FileText size={14} />}
                                                            <span>PDF</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setEditingReport(record)}
                                                            className="px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-indigo-300 bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/30 rounded-xl transition flex items-center gap-1 cursor-pointer"
                                                            title="تعديل جميع أصناف التقرير"
                                                        >
                                                            <Edit size={14} />
                                                            <span>تعديل الكل</span>
                                                        </button>
                                                        {user.role === 'admin' && (
                                                            <button
                                                                type="button"
                                                                onClick={async () => {
                                                                    if (await appConfirm('هل أنت متأكد من حذف هذا التقرير؟')) {
                                                                        const recId = record.id!;
                                                                        setData(prev => prev.filter(d => d.id !== recId));
                                                                        removeCachedChild('competitor_prices_recent', recId);
                                                                        enqueueOrExecuteWrite({
                                                                            type: 'remove',
                                                                            path: `competitor_prices/${recId}`,
                                                                            createdAt: Date.now()
                                                                        }).catch(() => {});
                                                                    }
                                                                }}
                                                                className="p-2 text-red-400 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 rounded-xl transition cursor-pointer"
                                                                title="حذف التقرير"
                                                            >
                                                                <Trash2 size={15} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>

                                                {/* قائمة الأصناف والأسعار مع زر تعديل في كل زر أسعار لتعديل مسمى الصنف أو السعر */}
                                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                                    {(record.items || []).map((item, idx) => {
                                                        const isEditingThisItem =
                                                            editingSingleItem?.recordId === record.id &&
                                                            editingSingleItem?.itemIdx === idx;

                                                        return (
                                                            <div
                                                                key={idx}
                                                                className="p-2.5 px-3 bg-black/40 rounded-xl text-xs border border-white/10 flex flex-col gap-2"
                                                            >
                                                                {isEditingThisItem ? (
                                                                    <div className="space-y-2">
                                                                        <div>
                                                                            <label className="block text-[10px] text-gray-400 font-bold mb-0.5">مسمى الصنف</label>
                                                                            <input
                                                                                type="text"
                                                                                value={editingSingleItem.name}
                                                                                onChange={e => setEditingSingleItem(prev => prev ? { ...prev, name: e.target.value } : null)}
                                                                                className="w-full p-2 rounded-lg bg-gray-800 text-white border border-blue-500/40 text-xs font-bold outline-none"
                                                                                placeholder="مسمى الصنف"
                                                                            />
                                                                        </div>
                                                                        <div>
                                                                            <label className="block text-[10px] text-gray-400 font-bold mb-0.5">السعر (ج.م)</label>
                                                                            <input
                                                                                type="number"
                                                                                value={editingSingleItem.price}
                                                                                onChange={e => setEditingSingleItem(prev => prev ? { ...prev, price: e.target.value } : null)}
                                                                                className="w-full p-2 rounded-lg bg-gray-800 text-white border border-blue-500/40 text-xs font-black text-center outline-none"
                                                                                placeholder="السعر"
                                                                            />
                                                                        </div>
                                                                        <div className="flex items-center gap-1.5 pt-1">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => handleSaveSingleItemEdit(record, idx)}
                                                                                className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white py-1.5 px-2.5 rounded-lg font-bold flex items-center justify-center gap-1 transition cursor-pointer"
                                                                            >
                                                                                <Check size={13} /> حفظ
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => setEditingSingleItem(null)}
                                                                                className="bg-gray-700 hover:bg-gray-600 text-white py-1.5 px-2.5 rounded-lg font-bold flex items-center justify-center gap-1 transition cursor-pointer"
                                                                            >
                                                                                <X size={13} /> إلغاء
                                                                            </button>
                                                                        </div>
                                                                    </div>
                                                                ) : (
                                                                    <div className="flex justify-between items-center gap-2">
                                                                        <span className="font-bold text-white break-words flex-1">{item.name}</span>
                                                                        <div className="flex items-center gap-1.5 shrink-0">
                                                                            <span className="font-black text-green-400 bg-green-500/10 border border-green-500/20 px-2 py-1 rounded-lg whitespace-nowrap">
                                                                                {item.price} ج.م
                                                                            </span>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => handleInlineEdit(record, idx)}
                                                                                className="px-2 py-1 text-[11px] font-bold text-blue-300 bg-blue-500/20 hover:bg-blue-500/30 border border-blue-500/30 rounded-lg transition flex items-center gap-1 cursor-pointer"
                                                                                title="تعديل مسمى الصنف أو السعر"
                                                                            >
                                                                                <Edit size={12} />
                                                                                <span>تعديل</span>
                                                                            </button>
                                                                            {user.role === 'admin' && (
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() => handleInlineDelete(record, idx)}
                                                                                    className="p-1 text-red-400 hover:bg-red-500/20 rounded-lg transition cursor-pointer"
                                                                                    title="حذف الصنف"
                                                                                >
                                                                                    <Trash2 size={13} />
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
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}

                {/* زر المزيد لإظهار التواريخ السابقة بعد آخر 7 تواريخ */}
                {groupedByDate.length > visibleDatesCount && (
                    <button
                        type="button"
                        onClick={() => setVisibleDatesCount(prev => prev + 7)}
                        className="w-full py-3.5 px-6 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-sm sm:text-base shadow-xl transition active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer"
                    >
                        <ChevronDown size={20} />
                        <span>المزيد ({groupedByDate.length - visibleDatesCount} تاريخ سابق)</span>
                    </button>
                )}
            </div>

            {/* مودال مقارنة الأسعار */}
            {showComparisonModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/90 flex items-center justify-center p-4 backdrop-blur-md overflow-y-auto my-auto">
                    <div className="w-full max-w-4xl bg-gray-900 border border-white/20 rounded-3xl p-6 flex flex-col max-h-[95vh] shadow-2xl animate-in zoom-in-95 my-auto">
                        <div className="flex justify-between items-center mb-6">
                            <h3 className="font-bold text-xl text-white flex items-center gap-2"><Scale className="text-indigo-400"/> مقارنة أحدث الأسعار المسجلة</h3>
                            <button onClick={() => setShowComparisonModal(false)} className="text-white/50 hover:text-white"><X size={20}/></button>
                        </div>
                        
                        <div className="grid grid-cols-2 gap-3 sm:gap-4 mb-6">
                            <div>
                                <label className="block text-xs font-black opacity-70 mb-1 text-white">الماركت</label>
                                <MultiSelectDropdown
                                    options={markets}
                                    selected={compMarket}
                                    onChange={setCompMarket}
                                    allLabel="كل الماركتات"
                                    buttonClassName="w-full min-h-[44px] p-2.5 sm:p-3 rounded-xl bg-[#808080] text-white border border-white/10 text-base font-bold outline-none flex items-center justify-between gap-2 cursor-pointer"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-black opacity-70 mb-1 text-white">الشركة</label>
                                <select className="w-full min-h-[44px] p-2.5 sm:p-3 rounded-xl bg-[#808080] text-white border border-white/10 text-base font-bold outline-none" value={compCompany} onChange={e => { setCompCompany(e.target.value); setCompSelectedProducts('all'); }}>
                                    {allCompanies.map(c => <option key={c} value={c}>{c}</option>)}
                                </select>
                            </div>
                            <div className="col-span-2 w-full relative">
                                <label className="block text-xs font-black opacity-70 mb-1 text-white">المنتج (اختيار الكل أو تحديد أصناف)</label>
                                <button
                                    type="button"
                                    onClick={() => setShowCompProductDropdown(prev => !prev)}
                                    className="w-full min-h-[44px] p-2.5 sm:p-3 rounded-xl bg-[#808080] text-white border border-white/15 text-base font-bold outline-none flex items-center justify-between gap-2 cursor-pointer text-right"
                                >
                                    <span className="truncate">
                                        {compSelectedProducts === 'all'
                                            ? `كل المنتجات (${availableProducts.length})`
                                            : compSelectedProducts.length === 0
                                                ? '-- لم يتم اختيار منتجات --'
                                                : compSelectedProducts.length === 1
                                                    ? compSelectedProducts[0]
                                                    : `تم تحديد ${compSelectedProducts.length} منتج`}
                                    </span>
                                    <ChevronDown size={18} className={`shrink-0 transition-transform ${showCompProductDropdown ? 'rotate-180' : ''}`} />
                                </button>
                                {showCompProductDropdown && (
                                    <>
                                        <div className="fixed inset-0 z-40" onClick={() => setShowCompProductDropdown(false)} />
                                        <div className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-gray-900 border border-indigo-400/40 rounded-2xl shadow-2xl max-h-64 overflow-y-auto custom-scrollbar p-2 space-y-1">
                                            <label className="flex items-center gap-2.5 p-2 rounded-xl bg-indigo-600/20 border border-indigo-500/35 hover:bg-indigo-600/30 cursor-pointer font-black text-xs sm:text-sm text-indigo-200">
                                                <input
                                                    type="checkbox"
                                                    className="w-4 h-4 accent-indigo-500 rounded cursor-pointer shrink-0"
                                                    checked={compSelectedProducts === 'all' || (availableProducts.length > 0 && compSelectedProducts.length === availableProducts.length)}
                                                    onChange={() => {
                                                        if (compSelectedProducts === 'all' || compSelectedProducts.length === availableProducts.length) {
                                                            setCompSelectedProducts([]);
                                                        } else {
                                                            setCompSelectedProducts('all');
                                                        }
                                                    }}
                                                />
                                                <span>كل المنتجات (اختيار الكل)</span>
                                            </label>
                                            {['Facial', 'Kitchen', 'Toilet', 'Weights_L', 'Weights_XL', 'Weights_XXL', 'Dolphin', 'Uncategorized'].map(cat => {
                                                const items = groupedAvailableProducts[cat] || [];
                                                if (items.length === 0) return null;
                                                if (compCompany !== 'Soft Rose' && cat === 'Dolphin') return null;
                                                const label = categoryLabels[cat] || cat;
                                                return (
                                                    <div key={cat} className="pt-1.5">
                                                        <div className="px-2 py-1 text-[11px] font-black text-cyan-300 bg-white/5 rounded-lg mb-1">
                                                            {label}
                                                        </div>
                                                        <div className="space-y-0.5">
                                                            {items.map(name => {
                                                                const normName = canonicalProductKey(name);
                                                                const isChecked = compSelectedProducts === 'all'
                                                                    || compSelectedProducts.some(p => canonicalProductKey(p) === normName);
                                                                return (
                                                                    <label
                                                                        key={`${cat}_${name}`}
                                                                        className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-white/10 cursor-pointer text-xs sm:text-sm font-bold text-white"
                                                                    >
                                                                        <input
                                                                            type="checkbox"
                                                                            className="w-4 h-4 accent-indigo-500 rounded cursor-pointer shrink-0"
                                                                            checked={isChecked}
                                                                            onChange={() => {
                                                                                const base = compSelectedProducts === 'all' ? [...availableProducts] : [...compSelectedProducts];
                                                                                const exists = base.some(p => canonicalProductKey(p) === normName);
                                                                                const next = exists
                                                                                    ? base.filter(p => canonicalProductKey(p) !== normName)
                                                                                    : [...base, name];
                                                                                setCompSelectedProducts(next.length === availableProducts.length ? 'all' : next);
                                                                            }}
                                                                        />
                                                                        <span className="truncate">{name}</span>
                                                                    </label>
                                                                );
                                                            })}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                        <button onClick={() => { setShowCompProductDropdown(false); setShowComparisonDataModal(true); }} className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 rounded-xl transition shadow-lg mt-4">اظهر البيانات</button>
                    </div>
                </div>
            )}
            
            {showComparisonDataModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/90 flex items-center justify-center p-2 sm:p-4 backdrop-blur-md overflow-y-auto my-auto">
                    <div className="w-full max-w-4xl bg-gray-900 border border-white/20 rounded-3xl p-3 sm:p-6 flex flex-col max-h-[95vh] shadow-2xl animate-in zoom-in-95 my-auto overflow-hidden">
                        <div className="flex justify-between items-center mb-3 sm:mb-6 shrink-0">
                            <h3 className="font-bold text-base sm:text-xl text-white flex items-center gap-2"><Scale className="text-indigo-400 shrink-0"/> بيانات أحدث الأسعار</h3>
                            <button onClick={() => setShowComparisonDataModal(false)} className="text-white/50 hover:text-white p-1 rounded-lg"><X size={20}/></button>
                        </div>
                        
                        <div className="flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar border border-white/5 rounded-2xl bg-black/20 p-1 sm:p-2 w-full min-w-0">
                             <table className="w-full table-fixed text-[11px] sm:text-xs text-center border-collapse">
                                <thead className="bg-gray-900/95 sticky top-0 z-10">
                                    <tr className="text-white opacity-80">
                                        <th className="py-2.5 px-1 sm:px-1.5 text-right w-[28%] sm:w-[25%] font-bold">الفرع</th>
                                        <th className="py-2.5 px-1 sm:px-1.5 text-right w-[34%] sm:w-[35%] font-bold">المنتج</th>
                                        <th className="py-2.5 px-0.5 sm:px-1 text-center w-[18%] sm:w-[20%] font-bold">السعر</th>
                                        <th className="py-2.5 px-0.5 sm:px-1 text-center w-[20%] sm:w-[20%] font-bold">التاريخ</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {comparisonResults.length === 0 ? (
                                        <tr><td colSpan={4} className="py-10 opacity-30 italic text-white">لا توجد بيانات مطابقة للبحث</td></tr>
                                    ) : comparisonResults.map((r, i) => (
                                        <tr key={i} className="border-t border-white/5 hover:bg-white/5 transition-colors text-white">
                                            <td className="py-2.5 px-1 sm:px-1.5 text-right font-bold text-indigo-300 break-words leading-tight">{r.market}</td>
                                            <td className="py-2.5 px-1 sm:px-1.5 text-right font-semibold break-words leading-tight">{r.product}</td>
                                            <td className="py-2.5 px-0.5 sm:px-1 text-center font-black text-green-400 whitespace-nowrap">{(Number(r.price) || 0).toLocaleString()}</td>
                                            <td className="py-2.5 px-0.5 sm:px-1 text-center opacity-70 text-[10px] sm:text-xs whitespace-nowrap font-mono">{r.date}</td>
                                        </tr>
                                    ))}
                                </tbody>
                             </table>
                        </div>
                        {comparisonResults.length > 0 && (
                            <div className="grid grid-cols-2 gap-2 mt-3 sm:mt-4 shrink-0 relative">
                                <button 
                                    type="button"
                                    onClick={handleExportComparison}
                                    className="w-full min-h-[44px] bg-green-600 hover:bg-green-700 text-white font-bold py-2.5 px-2 sm:px-4 rounded-2xl shadow-xl transition active:scale-95 flex items-center justify-center gap-1.5 text-[11px] sm:text-sm leading-tight text-center cursor-pointer"
                                >
                                    <FileSpreadsheet size={17} className="shrink-0"/>
                                    <span className="break-words">تصدير إكسيل</span>
                                </button>
                                <div className="relative w-full">
                                    <button
                                        type="button"
                                        onClick={() => !isExportingComparisonPdf && setShowComparisonPdfMenu(prev => !prev)}
                                        disabled={isExportingComparisonPdf}
                                        className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-bold py-2.5 px-2 sm:px-4 rounded-2xl shadow-xl transition active:scale-95 flex items-center justify-center gap-1.5 text-[11px] sm:text-sm leading-tight text-center cursor-pointer"
                                    >
                                        {isExportingComparisonPdf ? <Loader2 size={17} className="animate-spin shrink-0"/> : <FileText size={17} className="shrink-0"/>}
                                        <span className="break-words">{isExportingComparisonPdf ? 'جاري التصدير...' : 'تصدير PDF'}</span>
                                        <ChevronDown size={15} className={`shrink-0 transition-transform ${showComparisonPdfMenu ? 'rotate-180' : ''}`} />
                                    </button>
                                    {showComparisonPdfMenu && (
                                        <>
                                            <div className="fixed inset-0 z-40" onClick={() => setShowComparisonPdfMenu(false)} />
                                            <div className="absolute left-0 right-0 bottom-full mb-2 z-50 bg-gray-900 border border-blue-500/40 rounded-xl shadow-2xl overflow-hidden flex flex-col divide-y divide-white/10">
                                                <button
                                                    type="button"
                                                    onClick={() => handleExportComparisonPDF(true)}
                                                    className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                                >
                                                    <span className="text-xs sm:text-sm font-black text-blue-300">تصدير بتاريخ التسجيل</span>
                                                    <span className="text-[10px] sm:text-[11px] text-white/60">الفرع والمنتج والسعر والتاريخ</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleExportComparisonPDF(false)}
                                                    className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                                >
                                                    <span className="text-xs sm:text-sm font-black text-emerald-300">تصدير بدون تاريخ التسجيل</span>
                                                    <span className="text-[10px] sm:text-[11px] text-white/60">الفرع والمنتج والسعر فقط</span>
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
    
                    </div>
                </div>
            )}

            {editingReport && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 flex items-center justify-center p-4 backdrop-blur-md overflow-y-auto my-auto">
                    <div className="w-full max-w-2xl bg-gray-900 border border-white/10 rounded-3xl p-6 flex flex-col max-h-[85vh] my-auto">
                        <div className="flex justify-between items-center mb-6 border-b border-white/10 pb-4">
                            <h3 className="font-bold text-xl text-blue-400 flex items-center gap-2"><Edit size={20}/> تعديل تقرير المنافس</h3>
                            <button onClick={() => setEditingReport(null)} className="p-2 hover:bg-white/10 rounded-full text-white"><X/></button>
                        </div>
                        <div className="flex-1 overflow-y-auto space-y-4 pr-2 custom-scrollbar">
                            {editingReport.items.map((item, idx) => (
                                <div key={idx} className="bg-black/20 p-4 rounded-xl space-y-3 border border-white/5">
                                    <input 
                                        type="text" 
                                        className="w-full bg-gray-800 text-white p-2.5 rounded-lg border border-white/10 text-xs font-bold"
                                        value={item.name || ''}
                                        onChange={e => updateEditingItem(idx, 'name', e.target.value)}
                                        placeholder="اسم الصنف"
                                    />
                                    <div className="flex items-center gap-3">
                                        <label className="text-[10px] font-black opacity-40 uppercase text-white">السعر</label>
                                        <input 
                                            type="number" 
                                            value={item.price || ''} 
                                            onChange={e => updateEditingItem(idx, 'price', Number(e.target.value))} 
                                            className="flex-1 p-2.5 rounded-lg bg-gray-700 text-white text-center border border-white/10 text-xs font-black"
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                        <button onClick={handleUpdate} className="mt-6 w-full bg-blue-600 text-white py-4 rounded-2xl font-bold flex items-center justify-center gap-2 active:scale-95 transition">
                            <Save size={20}/> حفظ بيانات التعديل
                        </button>
                    </div>
                </div>
            )}

            {showSalesPricesModal && (
                <div className="fixed top-0 left-0 w-full h-full z-[9999] bg-black/80 backdrop-blur-md flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto overflow-x-hidden">
                    <div className="bg-gray-900 border border-white/20 w-full max-w-3xl rounded-3xl p-4 sm:p-6 shadow-2xl animate-in zoom-in-95 flex flex-col max-h-[92vh] my-auto overflow-hidden">
                        {/* رأس المودال: العنوان يمين، وخانة "الفترة من" بجانبه يساراً مع زر الإغلاق */}
                        <div className="flex items-center justify-between gap-2 mb-4 border-b border-white/10 pb-3 shrink-0">
                            <h3 className="font-bold text-sm sm:text-xl text-white flex items-center gap-1.5 sm:gap-2 min-w-0 truncate">
                                <Receipt className="text-emerald-400 shrink-0" size={20}/>
                                <span className="truncate">أسعار من المبيعات</span>
                            </h3>
                            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                                <div className="flex items-center gap-1.5">
                                    <label className="hidden sm:inline text-xs font-bold text-white/70 whitespace-nowrap">الفترة من:</label>
                                    <select 
                                        className="min-h-[40px] px-2.5 py-1.5 rounded-xl bg-gray-800 text-white border border-white/15 text-base sm:text-xs font-bold outline-none cursor-pointer" 
                                        value={salesPricePeriod} 
                                        onChange={e => {
                                            setSalesPricePeriod(e.target.value);
                                            setSalesPriceSelectedItems('all');
                                        }}
                                        aria-label="الفترة من"
                                    >
                                        <option value="week">أسبوع</option>
                                        <option value="month">شهر</option>
                                        <option value="2months">شهرين</option>
                                        <option value="3months">3 أشهر</option>
                                        <option value="4months">4 أشهر</option>
                                        <option value="5months">5 أشهر</option>
                                        <option value="6months">6 أشهر</option>
                                    </select>
                                </div>
                                <button onClick={() => { setShowSalesItemsDropdown(false); setShowSalesPricesModal(false); }} className="text-white/50 hover:text-white p-1.5 rounded-full shrink-0"><X size={20}/></button>
                            </div>
                        </div>

                        {/* قائمتين منسدلتين بجانب بعضهما: الفرع/الماركت (مع اختيار الكل) + اختر الصنف (الأصناف المسجلة فقط مع checkboxes) */}
                        <div className="grid grid-cols-2 gap-2 sm:gap-4 mb-4 shrink-0">
                            <div className="min-w-0">
                                <label className="block text-[11px] sm:text-xs font-bold opacity-70 text-white mb-1 truncate">الفرع / الماركت (الفروع المسجل لها مبيعات)</label>
                                <MultiSelectDropdown
                                    options={salesBranches}
                                    selected={salesPriceBranch}
                                    onChange={(next) => {
                                        setSalesPriceBranch(next);
                                        setSalesPriceSelectedItems('all');
                                    }}
                                    allLabel={salesBranches.length === 0 ? 'لا توجد فروع مسجل لها مبيعات' : `اختيار الكل (${salesBranches.length})`}
                                    disabled={salesBranches.length === 0}
                                    buttonClassName="w-full min-h-[44px] p-2 sm:p-2.5 rounded-xl bg-gray-800 text-white border border-white/15 text-base sm:text-sm font-bold outline-none cursor-pointer flex items-center justify-between gap-2"
                                />
                            </div>

                            <div className="min-w-0 relative">
                                <label className="block text-[11px] sm:text-xs font-bold opacity-70 text-white mb-1 truncate">اختر الصنف (المسجل لها سعر)</label>
                                <button
                                    type="button"
                                    onClick={() => setShowSalesItemsDropdown(prev => !prev)}
                                    disabled={salesAvailableItems.length === 0}
                                    className="w-full min-h-[44px] p-2 sm:p-2.5 rounded-xl bg-gray-800 disabled:opacity-50 text-white border border-white/15 text-base sm:text-sm font-bold outline-none flex items-center justify-between gap-1.5 cursor-pointer text-right"
                                >
                                    <span className="truncate">
                                        {salesAvailableItems.length === 0
                                            ? 'لا توجد أصناف مسجلة'
                                            : salesPriceSelectedItems === 'all'
                                                ? `اختيار الكل (${salesAvailableItems.length})`
                                                : salesPriceSelectedItems.length === 0
                                                    ? '-- اختر الصنف --'
                                                    : salesPriceSelectedItems.length === 1
                                                        ? salesPriceSelectedItems[0]
                                                        : `${salesPriceSelectedItems.length} صنف محدد`}
                                    </span>
                                    <ChevronDown size={16} className={`shrink-0 transition-transform ${showSalesItemsDropdown ? 'rotate-180' : ''}`} />
                                </button>
                                {showSalesItemsDropdown && salesAvailableItems.length > 0 && (
                                    <>
                                        <div className="fixed inset-0 z-40" onClick={() => setShowSalesItemsDropdown(false)} />
                                        <div className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-gray-900 border border-emerald-400/40 rounded-2xl shadow-2xl max-h-64 overflow-y-auto custom-scrollbar p-2 space-y-1">
                                            <label className="flex items-center gap-2 p-2 rounded-xl bg-emerald-600/20 border border-emerald-500/35 hover:bg-emerald-600/30 cursor-pointer font-black text-xs sm:text-sm text-emerald-200">
                                                <input
                                                    type="checkbox"
                                                    className="w-4 h-4 accent-emerald-500 rounded cursor-pointer shrink-0"
                                                    checked={salesPriceSelectedItems === 'all' || salesPriceSelectedItems.length === salesAvailableItems.length}
                                                    onChange={() => {
                                                        if (salesPriceSelectedItems === 'all' || salesPriceSelectedItems.length === salesAvailableItems.length) {
                                                            setSalesPriceSelectedItems([]);
                                                        } else {
                                                            setSalesPriceSelectedItems('all');
                                                        }
                                                    }}
                                                />
                                                <span>اختيار الكل ({salesAvailableItems.length})</span>
                                            </label>
                                            {salesAvailableItems.map(itemName => {
                                                const isChecked = salesPriceSelectedItems === 'all' || salesPriceSelectedItems.includes(itemName);
                                                return (
                                                    <label
                                                        key={itemName}
                                                        className="flex items-center gap-2 px-2.5 py-2 rounded-xl hover:bg-white/10 cursor-pointer text-xs sm:text-sm font-bold text-white"
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            className="w-4 h-4 accent-emerald-500 rounded cursor-pointer shrink-0"
                                                            checked={isChecked}
                                                            onChange={() => {
                                                                const base = salesPriceSelectedItems === 'all' ? [...salesAvailableItems] : [...salesPriceSelectedItems];
                                                                const next = base.includes(itemName)
                                                                    ? base.filter(n => n !== itemName)
                                                                    : [...base, itemName];
                                                                setSalesPriceSelectedItems(next.length === salesAvailableItems.length ? 'all' : next);
                                                            }}
                                                        />
                                                        <span className="truncate">{itemName}</span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>

                        {/* قائمة المنتجات والأسعار والتاريخ مع عدم تكرار الصنف */}
                        <div className="flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar border border-white/10 rounded-2xl bg-black/30 p-2 sm:p-3 min-h-[200px]" id="sales-prices-print-table">
                            {salesPricesResults.length === 0 ? (
                                <div className="flex flex-col items-center justify-center py-12 text-center text-white/50">
                                    <Clock size={36} className="mb-2 opacity-40"/>
                                    <p className="text-sm font-bold">لا توجد أسعار مبيعات مطابقة للاختيار الحالي.</p>
                                    <p className="text-xs text-white/40 mt-1">تأكد من اختيار صنف واحد على الأقل أو فترة زمنية أطول.</p>
                                </div>
                            ) : (
                                <table className="w-full table-fixed text-[11px] sm:text-sm text-center">
                                    <thead className="bg-gray-900/95 text-white/80 sticky top-0">
                                        <tr>
                                            {(salesPriceBranch.length === 0 || salesPriceBranch.length > 1) && <th className="py-2.5 px-1.5 sm:px-3 text-right w-[26%]">الفرع</th>}
                                            <th className={`py-2.5 px-1.5 sm:px-3 text-right ${(salesPriceBranch.length === 0 || salesPriceBranch.length > 1) ? 'w-[34%]' : 'w-[50%]'}`}>اسم الصنف</th>
                                            <th className={`py-2.5 px-1 sm:px-3 ${(salesPriceBranch.length === 0 || salesPriceBranch.length > 1) ? 'w-[20%]' : 'w-[25%]'}`}>السعر المسجل</th>
                                            <th className={`py-2.5 px-1 sm:px-3 ${(salesPriceBranch.length === 0 || salesPriceBranch.length > 1) ? 'w-[20%]' : 'w-[25%]'}`}>تاريخ التسجيل</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-white/5">
                                        {salesPricesResults.map((item, idx) => (
                                            <tr key={`${item.branch}_${item.name}_${idx}`} className="hover:bg-white/5 transition">
                                                {(salesPriceBranch.length === 0 || salesPriceBranch.length > 1) && (
                                                    <td className="py-2.5 px-1.5 sm:px-3 text-right font-bold text-indigo-300 break-words leading-tight">{item.branch}</td>
                                                )}
                                                <td className="py-2.5 px-1.5 sm:px-3 text-right font-bold text-white break-words leading-tight">{item.name}</td>
                                                <td className="py-2.5 px-1 sm:px-3 font-black text-emerald-400 whitespace-nowrap">{item.price.toLocaleString()} ج.م</td>
                                                <td className="py-2.5 px-1 sm:px-3 text-white/70 font-medium whitespace-nowrap text-[10px] sm:text-xs">{item.date}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>

                        {/* أزرار التصدير: إكسيل أو PDF (بقائمة خيارات بتاريخ / بدون تاريخ) */}
                        <div className="grid grid-cols-2 gap-2 sm:gap-3 mt-4 pt-3 border-t border-white/10 relative shrink-0">
                            <button 
                                onClick={handleExportSalesPricesExcel}
                                disabled={salesPricesResults.length === 0}
                                className="w-full min-h-[44px] bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white font-bold py-2.5 px-2 sm:px-4 rounded-xl shadow-lg transition active:scale-95 flex items-center justify-center gap-1.5 text-[11px] sm:text-sm cursor-pointer"
                            >
                                <FileSpreadsheet size={18} className="shrink-0"/>
                                <span>تصدير إكسيل</span>
                            </button>
                            <div className="relative w-full">
                                <button 
                                    type="button"
                                    onClick={() => !isExportingSalesPricesPdf && setShowSalesPricesPdfMenu(prev => !prev)}
                                    disabled={salesPricesResults.length === 0 || isExportingSalesPricesPdf}
                                    className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-bold py-2.5 px-2 sm:px-4 rounded-xl shadow-lg transition active:scale-95 flex items-center justify-center gap-1.5 text-[11px] sm:text-sm cursor-pointer"
                                >
                                    {isExportingSalesPricesPdf ? <Loader2 size={18} className="animate-spin shrink-0"/> : <FileText size={18} className="shrink-0"/>}
                                    <span>{isExportingSalesPricesPdf ? 'جاري التصدير...' : 'تصدير PDF'}</span>
                                    <ChevronDown size={15} className={`shrink-0 transition-transform ${showSalesPricesPdfMenu ? 'rotate-180' : ''}`} />
                                </button>
                                {showSalesPricesPdfMenu && (
                                    <>
                                        <div className="fixed inset-0 z-40" onClick={() => setShowSalesPricesPdfMenu(false)} />
                                        <div className="absolute left-0 right-0 bottom-full mb-2 z-50 bg-gray-900 border border-blue-500/40 rounded-xl shadow-2xl overflow-hidden flex flex-col divide-y divide-white/10">
                                            <button
                                                type="button"
                                                onClick={() => handleExportSalesPricesPDF(true)}
                                                className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                            >
                                                <span className="text-xs sm:text-sm font-black text-blue-300">تصدير بتاريخ التسجيل</span>
                                                <span className="text-[10px] sm:text-[11px] text-white/60">اسم الصنف والسعر وتاريخ التسجيل</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleExportSalesPricesPDF(false)}
                                                className="w-full min-h-[44px] px-3 py-2.5 text-right hover:bg-blue-600/30 text-white transition flex flex-col gap-0.5 cursor-pointer"
                                            >
                                                <span className="text-xs sm:text-sm font-black text-emerald-300">تصدير بدون تاريخ التسجيل</span>
                                                <span className="text-[10px] sm:text-[11px] text-white/60">اسم الصنف والسعر فقط</span>
                                            </button>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* حاوية طباعة PDF للتقرير التفصيلي المجمع (تقسيم صفحات كامل بدون شطر أي فئة على ورقتين) */}
            {detailedPdfPayload && (
                <div style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
                    <div ref={detailedPdfPrintRef} style={{ display: 'none' }}>
                        {(() => {
                            const isLandscape = detailedPdfPayload.companies.length > 2;
                            const pageWidthPx = isLandscape ? 1380 : 1020;
                            const fullPagePxHeight = isLandscape
                                ? Math.round(1380 * (210 / 297))
                                : Math.round(1020 * (297 / 210));
                            const firstPageBudget = fullPagePxHeight - 310;
                            const nextPageBudget = fullPagePxHeight - 210;

                            type CategoryChunk = typeof detailedPdfPayload.categories[number];
                            const pages: CategoryChunk[][] = [];
                            let currentPage: CategoryChunk[] = [];
                            let currentHeight = 0;

                            detailedPdfPayload.categories.forEach(cat => {
                                const estimatedCatHeight = 38 + cat.maxRows * 35;
                                const budget = pages.length === 0 ? firstPageBudget : nextPageBudget;
                                if (currentPage.length > 0 && currentHeight + estimatedCatHeight > budget) {
                                    pages.push(currentPage);
                                    currentPage = [cat];
                                    currentHeight = estimatedCatHeight;
                                } else {
                                    currentPage.push(cat);
                                    currentHeight += estimatedCatHeight;
                                }
                            });
                            if (currentPage.length > 0) {
                                pages.push(currentPage);
                            }

                            const totalPages = pages.length;

                            return pages.map((pageCats, pageIdx) => (
                                <div
                                    key={`det-page-${pageIdx}`}
                                    className="competitor-pdf-page"
                                    style={{
                                        width: `${pageWidthPx}px`,
                                        minHeight: `${fullPagePxHeight}px`,
                                        backgroundColor: '#ffffff',
                                        color: '#0f172a',
                                        padding: '26px 30px',
                                        direction: 'rtl',
                                        fontFamily: 'Cairo, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                                        boxSizing: 'border-box',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        justifyContent: 'space-between',
                                        marginBottom: '20px'
                                    }}
                                >
                                    <div>
                                        {pageIdx === 0 ? (
                                            <div style={{
                                                borderBottom: '3px solid #1e3a8a',
                                                paddingBottom: '12px',
                                                marginBottom: '14px',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                gap: '16px'
                                            }}>
                                                <div style={{ textAlign: 'right' }}>
                                                    <div style={{ fontSize: '22px', fontWeight: 900, color: '#1e3a8a', lineHeight: '1.3' }}>
                                                        شركة سوفت روز انترناشيونال
                                                    </div>
                                                    <div style={{ fontSize: '16px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                                                        التقرير التفصيلي لأسعار المنافسين ({detailedPdfPayload.includeUnavailable ? 'شامل غير المتوفر' : 'المنتجات المتوفرة فقط'})
                                                    </div>
                                                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#1d4ed8', marginTop: '5px' }}>
                                                        الماركت: {detailedPdfPayload.marketLabel}
                                                    </div>
                                                    <div style={{ fontSize: '13px', fontWeight: 700, color: '#047857', marginTop: '3px' }}>
                                                        الشركات المصدر لها بيانات: {detailedPdfPayload.companies.join('  •  ')}
                                                    </div>
                                                </div>
                                                <div style={{
                                                    textAlign: 'left',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    color: '#334155',
                                                    backgroundColor: '#f8fafc',
                                                    border: '1.5px solid #cbd5e1',
                                                    borderRadius: '10px',
                                                    padding: '8px 14px',
                                                    lineHeight: '1.7',
                                                    flexShrink: 0
                                                }}>
                                                    <div>تاريخ تصدير الملف: {detailedPdfPayload.exportDateStr}</div>
                                                    <div>الساعة: {detailedPdfPayload.exportTimeStr}</div>
                                                </div>
                                            </div>
                                        ) : (
                                            <div style={{
                                                borderBottom: '2px solid #1e3a8a',
                                                paddingBottom: '8px',
                                                marginBottom: '12px',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center'
                                            }}>
                                                <div style={{ fontSize: '16px', fontWeight: 900, color: '#1e3a8a' }}>
                                                    تابع: التقرير التفصيلي لأسعار المنافسين — الماركت: {detailedPdfPayload.marketLabel}
                                                </div>
                                                <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569' }}>
                                                    {detailedPdfPayload.exportDateStr} | {detailedPdfPayload.exportTimeStr}
                                                </div>
                                            </div>
                                        )}

                                        <table style={{
                                            width: '100%',
                                            borderCollapse: 'collapse',
                                            tableLayout: 'fixed',
                                            fontSize: detailedPdfPayload.companies.length > 4 ? '11px' : '12.5px',
                                            color: '#0f172a'
                                        }}>
                                            <thead>
                                                <tr style={{ backgroundColor: '#1e3a8a', color: '#ffffff' }}>
                                                    {detailedPdfPayload.companies.map(comp => (
                                                        <th
                                                            key={comp}
                                                            colSpan={2}
                                                            style={{
                                                                border: '1.5px solid #1e293b',
                                                                padding: '8px 6px',
                                                                textAlign: 'center',
                                                                verticalAlign: 'middle',
                                                                fontWeight: 900,
                                                                fontSize: detailedPdfPayload.companies.length > 4 ? '12px' : '14px'
                                                            }}
                                                        >
                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>
                                                                {comp}
                                                            </div>
                                                        </th>
                                                    ))}
                                                </tr>
                                                <tr style={{ backgroundColor: '#334155', color: '#ffffff' }}>
                                                    {detailedPdfPayload.companies.map(comp => (
                                                        <React.Fragment key={`${comp}-sub`}>
                                                            <th style={{ border: '1.5px solid #1e293b', padding: '6px 5px', textAlign: 'center', fontWeight: 800, width: `${70 / detailedPdfPayload.companies.length}%` }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '20px' }}>الصنف</div>
                                                            </th>
                                                            <th style={{ border: '1.5px solid #1e293b', padding: '6px 5px', textAlign: 'center', fontWeight: 800, width: `${30 / detailedPdfPayload.companies.length}%` }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '20px' }}>السعر</div>
                                                            </th>
                                                        </React.Fragment>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {pageCats.map(cat => (
                                                    <React.Fragment key={cat.key}>
                                                        <tr style={{ backgroundColor: '#dbeafe' }}>
                                                            {detailedPdfPayload.companies.map(comp => {
                                                                const hideDolphinHeader = cat.key === 'Dolphin' && comp !== 'Soft Rose';
                                                                return (
                                                                    <td
                                                                        key={`${cat.key}-${comp}-hdr`}
                                                                        colSpan={2}
                                                                        style={{
                                                                            border: '1.5px solid #1e293b',
                                                                            padding: '5px 6px',
                                                                            textAlign: 'center',
                                                                            fontWeight: 900,
                                                                            color: '#1e3a8a',
                                                                            backgroundColor: hideDolphinHeader ? '#ffffff' : '#dbeafe'
                                                                        }}
                                                                    >
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '20px' }}>
                                                                            {hideDolphinHeader ? '' : `--- ${cat.label} ---`}
                                                                        </div>
                                                                    </td>
                                                                );
                                                            })}
                                                        </tr>
                                                        {Array.from({ length: cat.maxRows }).map((_, rIdx) => (
                                                            <tr key={`${cat.key}-row-${rIdx}`} style={{ backgroundColor: rIdx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                                                                {detailedPdfPayload.companies.map(comp => {
                                                                    const cellItem = cat.companyRows[comp]?.[rIdx];
                                                                    const isUnavailable = cellItem && cellItem.price === 'غير متوفر';
                                                                    const isBlankNonSoftRoseDolphin = cat.key === 'Dolphin' && comp !== 'Soft Rose';
                                                                    return (
                                                                        <React.Fragment key={`${cat.key}-${comp}-${rIdx}`}>
                                                                            <td style={{
                                                                                border: '1.5px solid #1e293b',
                                                                                padding: '5px 6px',
                                                                                textAlign: 'center',
                                                                                verticalAlign: 'middle',
                                                                                fontWeight: 700,
                                                                                wordBreak: 'break-word',
                                                                                backgroundColor: isBlankNonSoftRoseDolphin ? '#ffffff' : undefined
                                                                            }}>
                                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px', lineHeight: '1.3' }}>
                                                                                    {cellItem ? cellItem.name : ''}
                                                                                </div>
                                                                            </td>
                                                                            <td style={{
                                                                                border: '1.5px solid #1e293b',
                                                                                padding: '5px 6px',
                                                                                textAlign: 'center',
                                                                                verticalAlign: 'middle',
                                                                                fontWeight: 900,
                                                                                color: isUnavailable ? '#dc2626' : '#047857',
                                                                                backgroundColor: isBlankNonSoftRoseDolphin ? '#ffffff' : (isUnavailable ? '#fef2f2' : 'transparent')
                                                                            }}>
                                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px', lineHeight: '1.3' }}>
                                                                                    {cellItem ? (isUnavailable ? 'غير متوفر' : `${cellItem.price} ج.م`) : ''}
                                                                                </div>
                                                                            </td>
                                                                        </React.Fragment>
                                                                    );
                                                                })}
                                                            </tr>
                                                        ))}
                                                    </React.Fragment>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>

                                    <div style={{
                                        marginTop: '14px',
                                        paddingTop: '8px',
                                        borderTop: '1px solid #cbd5e1',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        color: '#64748b'
                                    }}>
                                        <span>شركة سوفت روز انترناشيونال — تقرير أسعار المنافسين</span>
                                        <span>صفحة {pageIdx + 1} من {totalPages}</span>
                                    </div>
                                </div>
                            ));
                        })()}
                    </div>
                </div>
            )}

            {/* حاوية طباعة PDF لتسجيل موظف منفرد (مجمعة حسب الفئة: Facial ثم Kitchen ثم Toilet بدون شطر فئة على ورقتين) */}
            {singleRecordPdfTarget && (
                <div style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
                    <div ref={singleRecordPdfPrintRef} style={{ display: 'none' }}>
                        {(() => {
                            const now = new Date();
                            const exportDate = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
                            const exportTime = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
                            const groupedCats = groupRecordItemsByCategory(singleRecordPdfTarget);

                            const pageWidthPx = 960;
                            const fullPagePxHeight = Math.round(960 * (297 / 210));
                            const firstPageBudget = fullPagePxHeight - 300;
                            const nextPageBudget = fullPagePxHeight - 200;

                            type SingleCatGroup = typeof groupedCats[number];
                            const pages: SingleCatGroup[][] = [];
                            let currentPage: SingleCatGroup[] = [];
                            let currentHeight = 0;

                            groupedCats.forEach(cat => {
                                const estimatedCatHeight = 40 + cat.items.length * 36;
                                const budget = pages.length === 0 ? firstPageBudget : nextPageBudget;
                                if (currentPage.length > 0 && currentHeight + estimatedCatHeight > budget) {
                                    pages.push(currentPage);
                                    currentPage = [cat];
                                    currentHeight = estimatedCatHeight;
                                } else {
                                    currentPage.push(cat);
                                    currentHeight += estimatedCatHeight;
                                }
                            });
                            if (currentPage.length > 0) {
                                pages.push(currentPage);
                            }

                            const totalPages = pages.length;
                            let runningIndex = 0;

                            return pages.map((pageCats, pageIdx) => (
                                <div
                                    key={`single-page-${pageIdx}`}
                                    className="single-pdf-page"
                                    style={{
                                        width: `${pageWidthPx}px`,
                                        minHeight: `${fullPagePxHeight}px`,
                                        backgroundColor: '#ffffff',
                                        color: '#0f172a',
                                        padding: '28px 34px',
                                        direction: 'rtl',
                                        fontFamily: 'Cairo, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                                        boxSizing: 'border-box',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        justifyContent: 'space-between',
                                        marginBottom: '20px'
                                    }}
                                >
                                    <div>
                                        {pageIdx === 0 ? (
                                            <div style={{
                                                borderBottom: '3px solid #1e3a8a',
                                                paddingBottom: '12px',
                                                marginBottom: '16px',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                gap: '16px'
                                            }}>
                                                <div style={{ textAlign: 'right' }}>
                                                    <div style={{ fontSize: '22px', fontWeight: 900, color: '#1e3a8a' }}>
                                                        شركة سوفت روز انترناشيونال
                                                    </div>
                                                    <div style={{ fontSize: '16px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                                                        تقرير الأسعار المسجلة (مصنف حسب الفئة)
                                                    </div>
                                                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#1d4ed8', marginTop: '4px' }}>
                                                        الماركت: {singleRecordPdfTarget.market}  |  الشركة: {singleRecordPdfTarget.company}
                                                    </div>
                                                    <div style={{ fontSize: '13.5px', fontWeight: 700, color: '#334155', marginTop: '3px' }}>
                                                        الموظف: {singleRecordPdfTarget.employeeName || 'غير معروف'}  |  تاريخ التسجيل: {singleRecordPdfTarget.date}
                                                    </div>
                                                </div>
                                                <div style={{
                                                    textAlign: 'left',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    color: '#334155',
                                                    backgroundColor: '#f8fafc',
                                                    border: '1.5px solid #cbd5e1',
                                                    borderRadius: '10px',
                                                    padding: '8px 14px',
                                                    lineHeight: '1.7',
                                                    flexShrink: 0
                                                }}>
                                                    <div>تاريخ التصدير: {exportDate}</div>
                                                    <div>الساعة: {exportTime}</div>
                                                </div>
                                            </div>
                                        ) : (
                                            <div style={{
                                                borderBottom: '2px solid #1e3a8a',
                                                paddingBottom: '8px',
                                                marginBottom: '12px',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center'
                                            }}>
                                                <div style={{ fontSize: '15px', fontWeight: 900, color: '#1e3a8a' }}>
                                                    تابع: تقرير الأسعار — {singleRecordPdfTarget.company} ({singleRecordPdfTarget.market})
                                                </div>
                                                <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569' }}>
                                                    {singleRecordPdfTarget.employeeName || 'غير معروف'} | {singleRecordPdfTarget.date}
                                                </div>
                                            </div>
                                        )}

                                        <table style={{
                                            width: '100%',
                                            borderCollapse: 'collapse',
                                            tableLayout: 'fixed',
                                            fontSize: '13.5px',
                                            color: '#0f172a'
                                        }}>
                                            <thead>
                                                <tr style={{ backgroundColor: '#1e293b', color: '#ffffff' }}>
                                                    <th style={{ width: '10%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>م</div>
                                                    </th>
                                                    <th style={{ width: '50%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>اسم الصنف</div>
                                                    </th>
                                                    <th style={{ width: '20%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>الفئة</div>
                                                    </th>
                                                    <th style={{ width: '20%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>السعر</div>
                                                    </th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {pageCats.map(cat => (
                                                    <React.Fragment key={cat.key}>
                                                        <tr style={{ backgroundColor: '#dbeafe' }}>
                                                            <td
                                                                colSpan={4}
                                                                style={{
                                                                    border: '1.5px solid #1e293b',
                                                                    padding: '7px 10px',
                                                                    textAlign: 'center',
                                                                    fontWeight: 900,
                                                                    fontSize: '14px',
                                                                    color: '#1e3a8a'
                                                                }}
                                                            >
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>
                                                                    --- {cat.label} ---
                                                                </div>
                                                            </td>
                                                        </tr>
                                                        {cat.items.map((item, idx) => {
                                                            runningIndex += 1;
                                                            const isUnavailable = item.price === 'غير متوفر';
                                                            return (
                                                                <tr key={`${cat.key}-${idx}`} style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                                                                    <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>{runningIndex}</div>
                                                                    </td>
                                                                    <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 700, wordBreak: 'break-word' }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>{item.name}</div>
                                                                    </td>
                                                                    <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 700, color: '#475569' }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>{cat.key === 'Uncategorized' ? 'أخرى' : cat.key}</div>
                                                                    </td>
                                                                    <td style={{
                                                                        border: '1.5px solid #1e293b',
                                                                        padding: '7px 8px',
                                                                        textAlign: 'center',
                                                                        fontWeight: 900,
                                                                        color: isUnavailable ? '#dc2626' : '#047857',
                                                                        backgroundColor: isUnavailable ? '#fef2f2' : 'transparent'
                                                                    }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>
                                                                            {isUnavailable ? 'غير متوفر' : `${item.price} ج.م`}
                                                                        </div>
                                                                    </td>
                                                                </tr>
                                                            );
                                                        })}
                                                    </React.Fragment>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>

                                    <div style={{
                                        marginTop: '14px',
                                        paddingTop: '8px',
                                        borderTop: '1px solid #cbd5e1',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        color: '#64748b'
                                    }}>
                                        <span>شركة سوفت روز انترناشيونال — تقرير أسعار الموظف</span>
                                        <span>صفحة {pageIdx + 1} من {totalPages}</span>
                                    </div>
                                </div>
                            ));
                        })()}
                    </div>
                </div>
            )}

            {/* حاوية طباعة PDF لشاشة أسعار من المبيعات (مرتبة السحب ثم المطبخ ثم التواليت مع إظهار أو إخفاء التاريخ) */}
            {salesPricesPdfPayload && (
                <div style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
                    <div ref={salesPricesPdfPrintRef} style={{ display: 'none' }}>
                        {(() => {
                            const pageWidthPx = 960;
                            const fullPagePxHeight = Math.round(960 * (297 / 210));
                            const firstPageBudget = fullPagePxHeight - 310;
                            const nextPageBudget = fullPagePxHeight - 210;

                            type SPGroup = typeof salesPricesPdfPayload.grouped[number];
                            const pages: SPGroup[][] = [];
                            let currentPage: SPGroup[] = [];
                            let currentHeight = 0;

                            salesPricesPdfPayload.grouped.forEach(group => {
                                // إذا كانت فئة واحدة أكبر من صفحة كاملة يتم تقسيمها بانتظام
                                const rowHeight = 36;
                                const catHeaderH = 42;
                                const totalCatH = catHeaderH + group.items.length * rowHeight;
                                const budget = pages.length === 0 ? firstPageBudget : nextPageBudget;

                                if (totalCatH > nextPageBudget) {
                                    if (currentPage.length > 0) {
                                        pages.push(currentPage);
                                        currentPage = [];
                                        currentHeight = 0;
                                    }
                                    const maxRowsPerChunk = Math.max(10, Math.floor((nextPageBudget - catHeaderH) / rowHeight));
                                    for (let start = 0; start < group.items.length; start += maxRowsPerChunk) {
                                        const slice = group.items.slice(start, start + maxRowsPerChunk);
                                        pages.push([{
                                            key: `${group.key}_${start}`,
                                            label: start === 0 ? group.label : `تابع: ${group.label}`,
                                            items: slice
                                        }]);
                                    }
                                    return;
                                }

                                if (currentPage.length > 0 && currentHeight + totalCatH > budget) {
                                    pages.push(currentPage);
                                    currentPage = [group];
                                    currentHeight = totalCatH;
                                } else {
                                    currentPage.push(group);
                                    currentHeight += totalCatH;
                                }
                            });
                            if (currentPage.length > 0) pages.push(currentPage);

                            const totalPages = pages.length;
                            let runningCounter = 0;

                            return pages.map((pageGroups, pageIdx) => (
                                <div
                                    key={`sp-pdf-page-${pageIdx}`}
                                    className="sales-prices-pdf-page"
                                    style={{
                                        width: `${pageWidthPx}px`,
                                        minHeight: `${fullPagePxHeight}px`,
                                        backgroundColor: '#ffffff',
                                        color: '#0f172a',
                                        padding: '32px 38px',
                                        direction: 'rtl',
                                        fontFamily: 'Cairo, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                                        boxSizing: 'border-box',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        justifyContent: 'space-between',
                                        marginBottom: '20px'
                                    }}
                                >
                                    <div>
                                        {pageIdx === 0 ? (
                                            <div style={{
                                                borderBottom: '3px solid #1e3a8a',
                                                paddingBottom: '12px',
                                                marginBottom: '18px',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                gap: '16px'
                                            }}>
                                                <div style={{ textAlign: 'right' }}>
                                                    <div style={{ fontSize: '22px', fontWeight: 900, color: '#1e3a8a' }}>
                                                        شركة سوفت روز انترناشيونال
                                                    </div>
                                                    <div style={{ fontSize: '16px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                                                        تقرير أسعار الأصناف من سجل المبيعات
                                                    </div>
                                                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#1d4ed8', marginTop: '4px' }}>
                                                        الفرع / الماركت: {salesPricesPdfPayload.branch}  |  الفترة: {salesPricesPdfPayload.periodLabel}
                                                    </div>
                                                </div>
                                                <div style={{
                                                    textAlign: 'left',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    color: '#334155',
                                                    backgroundColor: '#f8fafc',
                                                    border: '1.5px solid #cbd5e1',
                                                    borderRadius: '10px',
                                                    padding: '8px 14px',
                                                    lineHeight: '1.7',
                                                    flexShrink: 0
                                                }}>
                                                    <div>تاريخ الطباعة: {salesPricesPdfPayload.exportDateStr}</div>
                                                    <div>الساعة: {salesPricesPdfPayload.exportTimeStr}</div>
                                                </div>
                                            </div>
                                        ) : (
                                            <div style={{
                                                borderBottom: '2px solid #1e3a8a',
                                                paddingBottom: '8px',
                                                marginBottom: '14px',
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center'
                                            }}>
                                                <div style={{ fontSize: '15px', fontWeight: 900, color: '#1e3a8a' }}>
                                                    تابع: أسعار من المبيعات — {salesPricesPdfPayload.branch}
                                                </div>
                                                <div style={{ fontSize: '12px', fontWeight: 700, color: '#475569' }}>
                                                    الفترة: {salesPricesPdfPayload.periodLabel}
                                                </div>
                                            </div>
                                        )}

                                        <table style={{
                                            width: '100%',
                                            borderCollapse: 'collapse',
                                            tableLayout: 'fixed',
                                            fontSize: '13.5px',
                                            color: '#0f172a'
                                        }}>
                                            <thead>
                                                <tr style={{ backgroundColor: '#1e293b', color: '#ffffff' }}>
                                                    <th style={{ width: '10%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>م</div>
                                                    </th>
                                                    <th style={{ width: salesPricesPdfPayload.includeDate ? '48%' : '64%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>اسم الصنف</div>
                                                    </th>
                                                    <th style={{ width: salesPricesPdfPayload.includeDate ? '21%' : '26%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>السعر</div>
                                                    </th>
                                                    {salesPricesPdfPayload.includeDate && (
                                                        <th style={{ width: '21%', border: '1.5px solid #1e293b', padding: '9px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '24px' }}>تاريخ التسجيل</div>
                                                        </th>
                                                    )}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {pageGroups.map(cat => (
                                                    <React.Fragment key={cat.key}>
                                                        <tr style={{ backgroundColor: '#dbeafe' }}>
                                                            <td
                                                                colSpan={salesPricesPdfPayload.includeDate ? 4 : 3}
                                                                style={{
                                                                    border: '1.5px solid #1e293b',
                                                                    padding: '7px 10px',
                                                                    textAlign: 'center',
                                                                    fontWeight: 900,
                                                                    fontSize: '14px',
                                                                    color: '#1e3a8a'
                                                                }}
                                                            >
                                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>
                                                                    --- {cat.label} ---
                                                                </div>
                                                            </td>
                                                        </tr>
                                                        {cat.items.map((item, idx) => {
                                                            runningCounter += 1;
                                                            return (
                                                                <tr key={`${cat.key}-${idx}`} style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                                                                    <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 800 }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>{runningCounter}</div>
                                                                    </td>
                                                                    <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 700, wordBreak: 'break-word' }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>{item.name}</div>
                                                                    </td>
                                                                    <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 900, color: '#047857' }}>
                                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>{item.price.toLocaleString()} ج.م</div>
                                                                    </td>
                                                                    {salesPricesPdfPayload.includeDate && (
                                                                        <td style={{ border: '1.5px solid #1e293b', padding: '7px 8px', textAlign: 'center', fontWeight: 700, color: '#334155' }}>
                                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '22px' }}>{item.date}</div>
                                                                        </td>
                                                                    )}
                                                                </tr>
                                                            );
                                                        })}
                                                    </React.Fragment>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>

                                    <div style={{
                                        marginTop: '14px',
                                        paddingTop: '8px',
                                        borderTop: '1px solid #cbd5e1',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        color: '#64748b'
                                    }}>
                                        <span>شركة سوفت روز انترناشيونال — أسعار من المبيعات</span>
                                        <span>صفحة {pageIdx + 1} من {totalPages}</span>
                                    </div>
                                </div>
                            ));
                        })()}
                    </div>
                </div>
            )}

            {/* حاوية طباعة PDF لمقارنة أحدث الأسعار المسجلة (ورقة واحدة بحواف واضحة، وتُقسم بالعرض إلى جدولين بفاصل ملون إذا تجاوزت 26 صفاً) */}
            {comparisonPdfPayload && (
                <div style={{ position: 'absolute', left: '-9999px', top: '-9999px' }}>
                    <div ref={comparisonPdfPrintRef} style={{ display: 'none' }}>
                        {(() => {
                            const rows = comparisonPdfPayload.rows;
                            const isLandscapeSplit = rows.length > 26;
                            const pageWidthPx = isLandscapeSplit ? 1360 : 960;
                            const pageMinHeightPx = isLandscapeSplit ? 960 : Math.round(960 * (297 / 210));
                            const halfIdx = Math.ceil(rows.length / 2);
                            const leftColumnRows = isLandscapeSplit ? rows.slice(0, halfIdx) : rows;
                            const rightColumnRows = isLandscapeSplit ? rows.slice(halfIdx) : [];
                            const includeDate = comparisonPdfPayload.includeDate;

                            const renderTable = (tableRows: typeof rows, offsetIndex: number) => {
                                const compactFontSize = isLandscapeSplit && rows.length > 48 ? '11px' : (isLandscapeSplit ? '12px' : '13px');
                                const compactCellPadding = isLandscapeSplit && rows.length > 48 ? '4px 5px' : (isLandscapeSplit ? '5px 6px' : '7px 8px');
                                const minCellH = isLandscapeSplit && rows.length > 48 ? '18px' : '22px';

                                return (
                                    <table style={{
                                        width: '100%',
                                        borderCollapse: 'collapse',
                                        tableLayout: 'fixed',
                                        fontSize: compactFontSize,
                                        color: '#0f172a'
                                    }}>
                                        <thead>
                                            <tr style={{ backgroundColor: '#1e293b', color: '#ffffff' }}>
                                                <th style={{ width: '9%', border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>م</div>
                                                </th>
                                                <th style={{ width: includeDate ? '25%' : '30%', border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>الماركت</div>
                                                </th>
                                                <th style={{ width: includeDate ? '34%' : '43%', border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>المنتج</div>
                                                </th>
                                                <th style={{ width: includeDate ? '14%' : '18%', border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>السعر</div>
                                                </th>
                                                {includeDate && (
                                                    <th style={{ width: '18%', border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>التاريخ</div>
                                                    </th>
                                                )}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {tableRows.map((row, idx) => (
                                                <tr key={`${offsetIndex}-${idx}`} style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                                                    <td style={{ border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>{offsetIndex + idx + 1}</div>
                                                    </td>
                                                    <td style={{ border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 800, color: '#1d4ed8', wordBreak: 'break-word' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>{row.market}</div>
                                                    </td>
                                                    <td style={{ border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 700, wordBreak: 'break-word' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>{row.product}</div>
                                                    </td>
                                                    <td style={{ border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 900, color: '#047857' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>{row.price} ج.م</div>
                                                    </td>
                                                    {includeDate && (
                                                        <td style={{ border: '1.5px solid #1e293b', padding: compactCellPadding, textAlign: 'center', fontWeight: 700, color: '#475569' }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minCellH }}>{row.date}</div>
                                                        </td>
                                                    )}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                );
                            };

                            return (
                                <div
                                    className="comparison-pdf-page"
                                    style={{
                                        width: `${pageWidthPx}px`,
                                        minHeight: `${pageMinHeightPx}px`,
                                        backgroundColor: '#ffffff',
                                        color: '#0f172a',
                                        padding: isLandscapeSplit ? '24px 32px' : '32px 38px',
                                        direction: 'rtl',
                                        fontFamily: 'Cairo, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                                        boxSizing: 'border-box',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        justifyContent: 'space-between'
                                    }}
                                >
                                    <div>
                                        <div style={{
                                            borderBottom: '3px solid #1e3a8a',
                                            paddingBottom: '10px',
                                            marginBottom: '16px',
                                            display: 'flex',
                                            justifyContent: 'space-between',
                                            alignItems: 'center',
                                            gap: '16px'
                                        }}>
                                            <div style={{ textAlign: 'right' }}>
                                                <div style={{ fontSize: '21px', fontWeight: 900, color: '#1e3a8a' }}>
                                                    شركة سوفت روز انترناشيونال
                                                </div>
                                                <div style={{ fontSize: '15.5px', fontWeight: 800, color: '#0f172a', marginTop: '3px' }}>
                                                    مقارنة أحدث الأسعار المسجلة — {comparisonPdfPayload.companyLabel}
                                                </div>
                                                <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#1d4ed8', marginTop: '3px' }}>
                                                    الماركت: {comparisonPdfPayload.marketLabel}  |  المنتج: {comparisonPdfPayload.productLabel}
                                                </div>
                                            </div>
                                            <div style={{
                                                textAlign: 'left',
                                                fontSize: '12px',
                                                fontWeight: 700,
                                                color: '#334155',
                                                backgroundColor: '#f8fafc',
                                                border: '1.5px solid #cbd5e1',
                                                borderRadius: '10px',
                                                padding: '8px 14px',
                                                lineHeight: '1.65',
                                                flexShrink: 0
                                            }}>
                                                <div>تاريخ الطباعة: {comparisonPdfPayload.exportDateStr}</div>
                                                <div>الساعة: {comparisonPdfPayload.exportTimeStr}</div>
                                            </div>
                                        </div>

                                        {isLandscapeSplit ? (
                                            <div style={{
                                                display: 'flex',
                                                alignItems: 'stretch',
                                                gap: '14px',
                                                width: '100%'
                                            }}>
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    {renderTable(leftColumnRows, 0)}
                                                </div>
                                                <div style={{
                                                    width: '5px',
                                                    background: 'linear-gradient(180deg, #1d4ed8 0%, #3b82f6 50%, #1d4ed8 100%)',
                                                    borderRadius: '999px',
                                                    flexShrink: 0
                                                }} />
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    {renderTable(rightColumnRows, halfIdx)}
                                                </div>
                                            </div>
                                        ) : (
                                            renderTable(rows, 0)
                                        )}
                                    </div>

                                    <div style={{
                                        marginTop: '14px',
                                        paddingTop: '8px',
                                        borderTop: '1px solid #cbd5e1',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        color: '#64748b'
                                    }}>
                                        <span>شركة سوفت روز انترناشيونال — مقارنة أحدث الأسعار المسجلة</span>
                                        <span>إجمالي السجلات: {rows.length} | صفحة 1 من 1</span>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>
            )}
        </div>
    );
};

export default React.memo(CompetitorReports);
