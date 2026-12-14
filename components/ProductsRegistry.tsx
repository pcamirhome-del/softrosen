import React, { useState, useEffect, useRef, useMemo } from 'react';
import { db } from '../firebase';
import { ref as dbRef, push, set, remove, update } from 'firebase/database';
import { onCachedValue, upsertCachedChild, removeCachedChild } from '../firebaseCache';
import { compressImageToWebP } from '../utils';
import { User } from '../types';
import { 
    Plus, Search, List, Grid, Image as ImageIcon, Link as LinkIcon, 
    Upload, X, Save, Copy, Check, Download, FileSpreadsheet, File as FilePdf, Trash2, Edit, ChevronRight, ChevronLeft, Loader2
} from 'lucide-react';
import { loadHtml2Canvas, loadJsPDF, loadXLSX, exportHtmlReportToPdf, getCachedImageDataUrl, setPdfProgress } from '../utils/pdfExport';
import { appAlert, appConfirm } from '../utils/dialog';
import { useModalBodyLock } from '../utils/modalLock';

interface Product {
    id: string;
    name: string;
    category: string;
}

interface RegistryItem {
    id: string;
    productId: string;
    productName: string;
    category: string;
    barcode: string;
    baleQuantity: string;
    imageUrl: string;
    images?: string[];
    createdAt: number;
}

interface ProductsRegistryProps {
    user: User | null;
    theme: string;
    products: Product[];
}

const CachedImage: React.FC<{ src: string; alt: string; className?: string }> = ({ src, alt, className }) => {
    const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

    useEffect(() => {
        let isMounted = true;
        let objectUrlToRevoke: string | null = null;
        if (!src) return;

        const fetchImage = async () => {
            try {
                if (src.startsWith('blob:') || src.startsWith('data:') || typeof caches === 'undefined') {
                    if (isMounted) setLoadedSrc(src);
                    return;
                }
                const cache = await caches.open('products-images-v1');
                const cachedResponse = await cache.match(src);
                
                if (cachedResponse) {
                    const blob = await cachedResponse.blob();
                    const objUrl = URL.createObjectURL(blob);
                    if (isMounted) {
                        objectUrlToRevoke = objUrl;
                        setLoadedSrc(objUrl);
                    } else {
                        URL.revokeObjectURL(objUrl);
                    }
                } else {
                    const response = await fetch(src);
                    if (response.ok && response.status === 200 && response.type !== 'opaque') {
                        const cloned = response.clone();
                        const blob = await response.blob();
                        await cache.put(src, cloned).catch(() => {});
                        const objUrl = URL.createObjectURL(blob);
                        if (isMounted) {
                            objectUrlToRevoke = objUrl;
                            setLoadedSrc(objUrl);
                        } else {
                            URL.revokeObjectURL(objUrl);
                        }
                    } else {
                        if (isMounted) setLoadedSrc(src);
                    }
                }
            } catch (error) {
                if (isMounted) setLoadedSrc(src);
            }
        };
        
        fetchImage();
        return () => {
            isMounted = false;
            if (objectUrlToRevoke) {
                URL.revokeObjectURL(objectUrlToRevoke);
            }
        };
    }, [src]);

    return (
        <img
            key={src}
            src={loadedSrc || src}
            alt={alt}
            className={className}
            crossOrigin="anonymous"
            loading="lazy"
            decoding="async"
        />
    );
};

const ProductsRegistry: React.FC<ProductsRegistryProps> = ({ user, theme, products }) => {
    const [items, setItems] = useState<RegistryItem[]>([]);
    const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
    const [searchTerm, setSearchTerm] = useState('');
    const [showAddModal, setShowAddModal] = useState(false);
    const [editingItemId, setEditingItemId] = useState<string | null>(null);
    
    // Add Form State
    const [selectedProductId, setSelectedProductId] = useState('');
    const [barcode, setBarcode] = useState('');
    const [baleQuantity, setBaleQuantity] = useState('');
    
    type ImageEntry = {
        id: string;
        isExisting: boolean;
        url: string;
        file: File | null;
        preview: string;
    };
    const [imageEntries, setImageEntries] = useState<ImageEntry[]>([]);
    const [primaryImageId, setPrimaryImageId] = useState<string>('');
    const [imageType, setImageType] = useState<'url' | 'upload'>('upload');
    const [tempUrl, setTempUrl] = useState('');
    
    const [isSaving, setIsSaving] = useState(false);
    const [isExportingPdf, setIsExportingPdf] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // Lightbox State
    const [lightboxImages, setLightboxImages] = useState<string[]>([]);
    const [lightboxIndex, setLightboxIndex] = useState<number>(0);

    // Toast State
    const [toastMessage, setToastMessage] = useState<string | null>(null);

    // Pagination State
    const [visibleCount, setVisibleCount] = useState(30);
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useModalBodyLock(showAddModal || lightboxImages.length > 0);

    useEffect(() => {
        return () => {
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        };
    }, []);

    useEffect(() => {
        const itemsRef = dbRef(db, 'products_registry');
        const unsubscribe = onCachedValue(itemsRef, 'products_registry', (snapshot) => {
            if (snapshot.exists()) {
                const data = snapshot.val();
                const loadedItems = Object.keys(data).map(key => ({
                    id: key,
                    ...data[key]
                })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
                setItems(loadedItems);
            } else {
                setItems([]);
            }
        });
        return () => unsubscribe();
    }, []);

    const showToast = (msg: string) => {
        setToastMessage(msg);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToastMessage(null), 2500);
    };

    const handleCopy = (text: string, label: string) => {
        navigator.clipboard.writeText(text);
        showToast(`تم نسخ ${label} بنجاح`);
    };

    const fileToBase64 = (file: File): Promise<string> => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = error => reject(error);
        });
    };

    const handleSave = async () => {
        if (!selectedProductId) return appAlert("الرجاء اختيار الصنف");
        if (!barcode.trim()) return appAlert("الرجاء إدخال كود الصنف");
        
        setIsSaving(true);
        try {
            let finalUrls: string[] = [];
            
            for (const entry of imageEntries) {
                if (entry.isExisting || (entry.url && !entry.file)) {
                    finalUrls.push(entry.url);
                } else if (entry.file) {
                    const compressedFile = await compressImageToWebP(entry.file, 100, 1280);
                    const formData = new FormData();
                    formData.append('image', compressedFile);
                    const k = atob('ODUyYWQ4MWQ4NmMxNWU2Y2QxODI0NTAyMWZmOTQ0OTM=');
                    
                    try {
                        const response = await fetch(`https://api.imgbb.com/1/upload?key=${k}`, {
                            method: 'POST',
                            body: formData
                        });
                        
                        const data = await response.json();
                        if (data && data.success) {
                            finalUrls.push(data.data.url);
                        } else {
                            throw new Error(data.error?.message || "فشل رفع الصورة");
                        }
                    } catch (uploadError) {
                        console.error("Upload error:", uploadError);
                        appAlert(`حدث خطأ أثناء رفع إحدى الصور. قد يكون السبب مشكلة في الاتصال أو استخدام مانع إعلانات (AdBlocker) يمنع الرفع.`);
                        setIsSaving(false);
                        return;
                    }
                }
            }

            let finalPrimaryUrl = finalUrls.length > 0 ? finalUrls[0] : '';
            const primaryIndex = imageEntries.findIndex(e => e.id === primaryImageId);
            if (primaryIndex !== -1 && finalUrls[primaryIndex]) {
                finalPrimaryUrl = finalUrls[primaryIndex];
            }

            const selectedProduct = products.find(p => p.id === selectedProductId);

            const itemData = {
                productId: selectedProductId,
                productName: selectedProduct?.name || 'غير معروف',
                category: selectedProduct?.category || 'Uncategorized',
                barcode: barcode.trim(),
                baleQuantity: baleQuantity.trim(),
                imageUrl: finalPrimaryUrl,
                images: finalUrls,
            };

            if (editingItemId) {
                const existingItem = items.find(it => it.id === editingItemId);
                const updatedPayload = {
                    ...existingItem,
                    ...itemData,
                    updatedAt: Date.now()
                };
                // Optimistic UI & Cache Update (0ms)
                upsertCachedChild('products_registry', editingItemId, updatedPayload);
                setItems(prev => prev.map(it => it.id === editingItemId ? { ...it, ...updatedPayload } : it));
                update(dbRef(db, `products_registry/${editingItemId}`), {
                    ...itemData,
                    updatedAt: Date.now()
                }).catch(err => console.error("Error updating product:", err));
                showToast("تم تعديل الصنف بنجاح");
            } else {
                const itemsRef = dbRef(db, 'products_registry');
                const newRef = push(itemsRef);
                const newId = newRef.key || `preg_${Date.now()}`;
                const createdPayload = {
                    ...itemData,
                    createdAt: Date.now()
                };
                // Optimistic UI & Cache Update (0ms)
                upsertCachedChild('products_registry', newId, createdPayload);
                setItems(prev => [...prev, { id: newId, ...createdPayload }]);
                set(newRef, createdPayload).catch(err => console.error("Error creating product:", err));
                showToast("تمت إضافة الصنف بنجاح");
            }

            setShowAddModal(false);
            setEditingItemId(null);
            setSelectedProductId('');
            setBarcode('');
            setBaleQuantity('');
            setImageEntries([]);
            setPrimaryImageId('');
            setTempUrl('');
        } catch (error) {
            console.error("Error saving product:", error);
            appAlert("حدث خطأ أثناء الحفظ. يرجى المحاولة مرة أخرى.");
        } finally {
            setIsSaving(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (await appConfirm("هل أنت متأكد من حذف هذا الصنف من السجل؟")) {
            // Optimistic UI & Cache Removal (0ms)
            setItems(prev => prev.filter(it => it.id !== id));
            removeCachedChild('products_registry', id);
            remove(dbRef(db, `products_registry/${id}`)).catch(err => console.error("Error deleting product:", err));
            showToast("تم الحذف بنجاح");
        }
    };

    // Filter items
    const filteredItems = useMemo(() => {
        const q = searchTerm.toLowerCase();
        if (!q) return items;
        return items.filter(item => 
            item.productName.toLowerCase().includes(q) || 
            item.barcode.toLowerCase().includes(q)
        );
    }, [items, searchTerm]);

    useEffect(() => {
        setVisibleCount(30);
    }, [searchTerm]);

    useEffect(() => {
        if (filteredItems.length <= visibleCount) return;
        const el = loadMoreRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0]?.isIntersecting) {
                    setVisibleCount(prev => prev + 30);
                }
            },
            { rootMargin: '250px' }
        );
        observer.observe(el);
        return () => observer.disconnect();
    }, [filteredItems.length, visibleCount]);

    const visibleItems = useMemo(() => filteredItems.slice(0, visibleCount), [filteredItems, visibleCount]);

    // Base64 image encoding helper for PDF (with memory cache, CacheStorage, fetch timeout, and canvas CORS fallback)
    const getBase64ImageFromUrl = async (imageUrl: string): Promise<string> => {
        if (!imageUrl) return '';
        if (imageUrl.startsWith('data:image/')) return imageUrl;

        return getCachedImageDataUrl(imageUrl, async (targetUrl) => {
            const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve((reader.result as string) || '');
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });

            try {
                if (typeof caches !== 'undefined') {
                    const cache = await caches.open('products-images-v1');
                    const cached = await cache.match(targetUrl);
                    if (cached) {
                        const blob = await cached.blob();
                        if (blob.type.startsWith('image/')) {
                            return await blobToDataUrl(blob);
                        }
                    }
                }
            } catch {
                // ignore cache error and fall through
            }

            try {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 4500);
                const res = await fetch(targetUrl, { signal: controller.signal, mode: 'cors' });
                clearTimeout(timer);
                if (res.ok) {
                    const blob = await res.blob();
                    if (blob.type.startsWith('image/')) {
                        return await blobToDataUrl(blob);
                    }
                }
            } catch {
                // fall through to Image canvas fallback
            }

            return new Promise<string>((resolve) => {
                try {
                    const img = new Image();
                    img.crossOrigin = 'anonymous';
                    const timer = setTimeout(() => resolve(''), 4000);
                    img.onload = () => {
                        clearTimeout(timer);
                        try {
                            const canvas = document.createElement('canvas');
                            canvas.width = img.naturalWidth || img.width || 120;
                            canvas.height = img.naturalHeight || img.height || 120;
                            const ctx = canvas.getContext('2d');
                            if (!ctx) return resolve('');
                            ctx.drawImage(img, 0, 0);
                            resolve(canvas.toDataURL('image/jpeg', 0.85));
                        } catch {
                            resolve('');
                        }
                    };
                    img.onerror = () => {
                        clearTimeout(timer);
                        resolve('');
                    };
                    img.src = targetUrl;
                } catch {
                    resolve('');
                }
            });
        });
    };

    // Exports
    const exportExcel = async () => {
        const XLSX = await loadXLSX();
        const dataToExport = filteredItems.map(item => ({
            "اسم الصنف": item.productName,
            "الباركود": item.barcode
        }));
        const worksheet = XLSX.utils.json_to_sheet(dataToExport);
        
        // Add styling/formatting for printing
        worksheet['!cols'] = [
            { wch: 40 }, // اسم الصنف
            { wch: 30 }  // الباركود
        ];

        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "المنتجات");
        XLSX.writeFile(workbook, "سجل_المنتجات.xlsx");
    };

    const exportPDF = async () => {
        if (filteredItems.length === 0) {
            showToast("لا توجد منتجات للتصدير");
            return;
        }
        showToast("جاري تجهيز ملف PDF...");
        setPdfProgress(true, 'جاري إنشاء سجل المنتجات...', 25);
        try {
            const bodyRows = filteredItems.map((item, idx) => ({
                cells: [
                    { text: idx + 1, bold: true },
                    { text: item.productName || '-', align: 'right' as const, bold: true },
                    { text: item.barcode || '-', dir: 'ltr' as const },
                    { text: item.baleQuantity || '-', bold: true, color: '#1d4ed8' },
                ],
            }));

            await exportHtmlReportToPdf({
                filename: 'سجل_المنتجات.pdf',
                orientation: 'p',
                reportLabel: 'سجل المنتجات',
                sections: [
                    {
                        title: 'سجل المنتجات',
                        subtitle: `إجمالي الأصناف: ${filteredItems.length}`,
                        metaLeft: [`تاريخ التصدير: ${new Date().toLocaleDateString('ar-EG')}`],
                        compactHeader: true,
                        accentColor: '#1e3a8a',
                        headerBg: '#1e3a8a',
                        columnWidths: ['8%', '46%', '26%', '20%'],
                        headRows: [['م', 'الصنف', 'الباركود', 'العدد في البالة']],
                        bodyRows,
                    },
                ],
            });
            showToast("تم تصدير ملف PDF بنجاح");
        } catch (error) {
            console.error("PDF Export error:", error);
            appAlert("حدث خطأ أثناء تصدير ملف PDF.");
        } finally {
            setPdfProgress(false);
        }
    };

    // Advanced PDF Export with Images (paginated A4 sheets with cached images & optimized capture)
    const exportPDFWithImages = async () => {
        if (isExportingPdf) return;
        if (filteredItems.length === 0) {
            showToast("لا توجد منتجات للتصدير");
            return;
        }
        setIsExportingPdf(true);
        setPdfProgress(true, 'جاري تحميل صور المنتجات...', 8);
        showToast("جاري تحميل الصور وتجهيز ملف PDF...");

        const escapeHtml = (val: string) =>
            String(val ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');

        const host = document.createElement("div");
        host.style.position = "absolute";
        host.style.top = "-9999px";
        host.style.left = "-9999px";
        host.style.zIndex = "-1";
        host.style.backgroundColor = "#ffffff";

        try {
            // Load images in parallel batches with in-memory cache so repeated exports are near-instant
            const resolvedImages: string[] = new Array(filteredItems.length).fill('');
            const batchSize = 8;
            for (let i = 0; i < filteredItems.length; i += batchSize) {
                const slice = filteredItems.slice(i, i + batchSize);
                const results = await Promise.all(
                    slice.map(async (item) => {
                        const primarySrc = item.imageUrl || (item.images && item.images[0]) || '';
                        if (!primarySrc) return '';
                        try {
                            return await getBase64ImageFromUrl(primarySrc);
                        } catch {
                            return '';
                        }
                    })
                );
                results.forEach((b64, offset) => {
                    resolvedImages[i + offset] = b64;
                });
                const fetchPct = 10 + Math.round(((Math.min(i + batchSize, filteredItems.length)) / filteredItems.length) * 45);
                setPdfProgress(true, `جاري تجهيز الصور (${Math.min(i + batchSize, filteredItems.length)} / ${filteredItems.length})...`, fetchPct);
            }

            const now = new Date();
            const exportDateStr = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit' });
            const exportTimeStr = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

            const firstPageLimit = 10;
            const nextPageLimit = 12;
            const pageChunks: Array<{ item: RegistryItem; imgSrc: string; index: number }[]> = [];
            const mapped = filteredItems.map((item, index) => ({
                item,
                imgSrc: resolvedImages[index] || '',
                index
            }));

            if (mapped.length <= firstPageLimit) {
                pageChunks.push(mapped);
            } else {
                pageChunks.push(mapped.slice(0, firstPageLimit));
                for (let idx = firstPageLimit; idx < mapped.length; idx += nextPageLimit) {
                    pageChunks.push(mapped.slice(idx, idx + nextPageLimit));
                }
            }

            const pageWidthPx = 920;
            const pageMinHeightPx = Math.round(920 * (297 / 210));
            const totalPages = pageChunks.length;

            const pagesHtml = pageChunks.map((chunk, pIdx) => {
                const headerHtml = pIdx === 0
                    ? `
                        <div style="border-bottom: 3px solid #1e3a8a; padding-bottom: 12px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; gap: 16px;">
                            <div style="text-align: right;">
                                <div style="font-size: 22px; font-weight: 900; color: #1e3a8a;">شركة سوفت روز للتجارة الحديثة</div>
                                <div style="font-size: 16px; font-weight: 800; color: #0f172a; margin-top: 4px;">سجل المنتجات بالصور</div>
                                <div style="font-size: 13px; font-weight: 700; color: #1d4ed8; margin-top: 3px;">إجمالي الأصناف: ${filteredItems.length}</div>
                            </div>
                            <div style="text-align: left; font-size: 12px; font-weight: 700; color: #334155; background-color: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 10px; padding: 8px 14px; line-height: 1.7; flex-shrink: 0;">
                                <div>تاريخ التصدير: ${escapeHtml(exportDateStr)}</div>
                                <div>الساعة: ${escapeHtml(exportTimeStr)}</div>
                            </div>
                        </div>
                    `
                    : `
                        <div style="border-bottom: 2px solid #1e3a8a; padding-bottom: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center;">
                            <div style="font-size: 15px; font-weight: 900; color: #1e3a8a;">تابع: سجل المنتجات بالصور</div>
                            <div style="font-size: 12px; font-weight: 700; color: #475569;">صفحة ${pIdx + 1} من ${totalPages}</div>
                        </div>
                    `;

                const rowsHtml = chunk.map(({ item, imgSrc, index }, rIdx) => {
                    const bg = rIdx % 2 === 0 ? '#ffffff' : '#f8fafc';
                    const imgCell = imgSrc
                        ? `<img src="${imgSrc}" style="width: 68px; height: 68px; object-fit: cover; border-radius: 8px; border: 1px solid #cbd5e1; display: block; margin: 0 auto;" />`
                        : `<div style="width: 68px; height: 68px; border-radius: 8px; border: 1px dashed #94a3b8; background-color: #f1f5f9; color: #64748b; font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center; margin: 0 auto;">بدون صورة</div>`;

                    return `
                        <tr style="background-color: ${bg};">
                            <td style="border: 1.5px solid #1e293b; padding: 8px 6px; text-align: center; vertical-align: middle; font-weight: 800;">${index + 1}</td>
                            <td style="border: 1.5px solid #1e293b; padding: 8px; text-align: center; vertical-align: middle;">${imgCell}</td>
                            <td style="border: 1.5px solid #1e293b; padding: 8px 10px; text-align: center; vertical-align: middle; font-weight: 800; color: #0f172a; word-break: break-word;">${escapeHtml(item.productName || '-')}</td>
                            <td style="border: 1.5px solid #1e293b; padding: 8px 6px; text-align: center; vertical-align: middle; font-weight: 800; color: #1d4ed8;">${escapeHtml(item.baleQuantity || '-')}</td>
                            <td style="border: 1.5px solid #1e293b; padding: 8px 8px; text-align: center; vertical-align: middle; font-weight: 700; font-family: monospace; font-size: 13px; color: #334155; direction: ltr;">${escapeHtml(item.barcode || '-')}</td>
                        </tr>
                    `;
                }).join('');

                return `
                    <div class="prod-pdf-page" style="width: ${pageWidthPx}px; min-height: ${pageMinHeightPx}px; background-color: #ffffff; color: #0f172a; padding: 30px 36px; direction: rtl; font-family: Cairo, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; margin-bottom: 16px;">
                        <div>
                            ${headerHtml}
                            <table style="width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 13.5px; color: #0f172a;">
                                <thead>
                                    <tr style="background-color: #1e293b; color: #ffffff;">
                                        <th style="width: 7%; border: 1.5px solid #1e293b; padding: 10px 6px; text-align: center; font-weight: 800;">م</th>
                                        <th style="width: 15%; border: 1.5px solid #1e293b; padding: 10px 6px; text-align: center; font-weight: 800;">صورة المنتج</th>
                                        <th style="width: 40%; border: 1.5px solid #1e293b; padding: 10px 8px; text-align: center; font-weight: 800;">اسم الصنف</th>
                                        <th style="width: 15%; border: 1.5px solid #1e293b; padding: 10px 6px; text-align: center; font-weight: 800;">العدد في البالة</th>
                                        <th style="width: 23%; border: 1.5px solid #1e293b; padding: 10px 6px; text-align: center; font-weight: 800;">الباركود</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${rowsHtml}
                                </tbody>
                            </table>
                        </div>
                        <div style="margin-top: 14px; padding-top: 8px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 700; color: #64748b;">
                            <span>شركة سوفت روز للتجارة الحديثة — سجل المنتجات بالصور</span>
                            <span>Developed by Amir Lamay</span>
                            <span>صفحة ${pIdx + 1} من ${totalPages}</span>
                        </div>
                    </div>
                `;
            }).join('');

            host.innerHTML = pagesHtml;
            document.body.appendChild(host);
            await new Promise(resolve => setTimeout(resolve, 90));

            const [jsPDF, html2canvas] = await Promise.all([loadJsPDF(), loadHtml2Canvas()]);
            const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
            const pdfWidth = pdf.internal.pageSize.getWidth();
            const pdfPageHeight = pdf.internal.pageSize.getHeight();
            const pageElements = Array.from(host.querySelectorAll('.prod-pdf-page')) as HTMLElement[];

            for (let pIdx = 0; pIdx < pageElements.length; pIdx++) {
                const pagePct = 58 + Math.round(((pIdx + 1) / pageElements.length) * 38);
                setPdfProgress(true, `جاري إنشاء صفحة ${pIdx + 1} من ${pageElements.length}...`, pagePct);
                const pageEl = pageElements[pIdx];
                const canvas = await html2canvas(pageEl, {
                    scale: 1.75,
                    useCORS: true,
                    allowTaint: true,
                    backgroundColor: '#ffffff',
                    logging: false,
                    width: pageEl.offsetWidth,
                    height: pageEl.offsetHeight
                });
                if (pIdx > 0) pdf.addPage();
                const imgData = canvas.toDataURL('image/jpeg', 0.90);
                const ratio = Math.min(pdfWidth / canvas.width, pdfPageHeight / canvas.height);
                const drawW = canvas.width * ratio;
                const drawH = canvas.height * ratio;
                const offsetX = Math.max(0, (pdfWidth - drawW) / 2);
                pdf.addImage(imgData, 'JPEG', offsetX, 0, drawW, drawH);
            }

            setPdfProgress(true, 'جاري حفظ الملف...', 98);
            pdf.save("سجل_المنتجات_بالصور.pdf");
            showToast("تم تصدير ملف PDF بالصور بنجاح");
        } catch (error) {
            console.error("PDF Export error:", error);
            appAlert("حدث خطأ أثناء تصدير ملف PDF بالصور.");
        } finally {
            if (host.parentNode) {
                host.parentNode.removeChild(host);
            }
            setPdfProgress(false);
            setIsExportingPdf(false);
        }
    };

    const downloadOriginalImage = async (url: string, filename: string) => {
        try {
            // Because of strict CORS on imgbb and similar CDNs, a direct fetch often fails.
            // A more robust client-side approach is to load the image into a hidden canvas
            // and then export it as a data URL. This requires the image to be loaded with crossOrigin = "anonymous".
            
            const image = new Image();
            image.crossOrigin = "anonymous";
            image.src = url;
            
            image.onload = () => {
                try {
                    const canvas = document.createElement('canvas');
                    canvas.width = image.width;
                    canvas.height = image.height;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) throw new Error("Could not get canvas context");
                    
                    ctx.drawImage(image, 0, 0);
                    
                    // We'll default to jpeg since we are drawing to canvas
                    const dataUrl = canvas.toDataURL('image/jpeg', 1.0);
                    
                    const a = document.createElement('a');
                    a.style.display = 'none';
                    a.href = dataUrl;
                    a.download = `${filename}_${Date.now()}.jpg`;
                    document.body.appendChild(a);
                    a.click();
                    
                    setTimeout(() => {
                        document.body.removeChild(a);
                    }, 100);
                } catch (canvasError) {
                    console.error("Canvas export failed (likely tainted by CORS):", canvasError);
                    window.open(url, '_blank');
                }
            };
            
            image.onerror = () => {
                console.error("Image failed to load for downloading");
                window.open(url, '_blank');
            };

        } catch (error) {
            console.error("Download error:", error);
            window.open(url, '_blank');
        }
    };

    // Group products for dropdown
    const categories = Array.from(new Set(products.map(p => p.category)));

    return (
        <div className="flex flex-col h-full animate-in fade-in zoom-in-95 duration-300 w-full relative">
            {/* Header section */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
                <div>
                    <h1 className="text-3xl font-black text-white flex items-center gap-3">
                        <List size={32} className="text-blue-500" />
                        سجل المنتجات
                    </h1>
                    <p className="text-white/50 text-sm mt-1">عرض وتسجيل المنتجات مع الباركود وتفاصيل التعبئة</p>
                </div>
                
                <div className="flex flex-wrap items-center gap-2">
                    {user?.role === 'admin' && (
                        <>
                            <button onClick={exportExcel} className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl font-bold flex items-center gap-2 transition text-sm">
                                <FileSpreadsheet size={16} /> Excel
                            </button>
                            <button
                                onClick={exportPDFWithImages}
                                disabled={isExportingPdf}
                                className="bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white px-4 py-2 rounded-xl font-bold flex items-center gap-2 transition text-sm cursor-pointer"
                            >
                                {isExportingPdf ? <Loader2 size={16} className="animate-spin" /> : <FilePdf size={16} />}
                                <span>{isExportingPdf ? 'جاري التصدير...' : 'PDF'}</span>
                            </button>
                            <button onClick={() => {
                                setEditingItemId(null);
                                setSelectedProductId('');
                                setBarcode('');
                                setBaleQuantity('');
                                setImageEntries([]);
                                setPrimaryImageId('');
                                setTempUrl('');
                                setImageType('upload');
                                setShowAddModal(true);
                            }} className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-xl font-bold flex items-center gap-2 transition text-sm shadow-lg shadow-blue-500/20 ml-2">
                                <Plus size={18} /> أضف صنف
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* Controls section */}
            <div className="flex flex-col md:flex-row justify-between items-center gap-4 mb-6 bg-white/5 p-4 rounded-2xl border border-white/10">
                <div className="relative w-full md:w-96">
                    <input 
                        type="text" 
                        placeholder="ابحث عن صنف أو باركود..." 
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full bg-black/40 border border-white/10 text-white px-10 py-3 rounded-xl focus:outline-none focus:border-blue-500 transition placeholder:text-white/30"
                    />
                    <Search className="absolute right-3 top-3.5 text-white/40" size={18} />
                </div>

                <div className="flex bg-black/40 rounded-xl border border-white/10 overflow-hidden shrink-0">
                    <button 
                        onClick={() => setViewMode('grid')}
                        className={`px-4 py-2 flex items-center gap-2 transition ${viewMode === 'grid' ? 'bg-blue-600 text-white font-bold' : 'text-white/60 hover:bg-white/5'}`}
                    >
                        <Grid size={18} /> شبكي
                    </button>
                    <button 
                        onClick={() => setViewMode('list')}
                        className={`px-4 py-2 flex items-center gap-2 transition ${viewMode === 'list' ? 'bg-blue-600 text-white font-bold' : 'text-white/60 hover:bg-white/5'}`}
                    >
                        <List size={18} /> طولي
                    </button>
                </div>
            </div>

            {/* Products List */}
            {filteredItems.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center opacity-40 py-20">
                    <List size={64} className="mb-4" />
                    <p className="text-xl font-bold">لا يوجد منتجات في السجل حالياً</p>
                </div>
            ) : (
                <div className={`overflow-y-auto custom-scrollbar flex-1 pb-20 ${viewMode === 'grid' ? 'grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-6' : 'grid grid-cols-2 sm:flex sm:flex-col gap-2 sm:gap-4'}`}>
                    {visibleItems.map(item => (
                        <div key={item.id} className={`bg-gray-800/80 border border-white/10 rounded-2xl overflow-hidden shadow-xl hover:border-white/20 transition group flex flex-col ${viewMode === 'list' ? 'sm:flex-row' : ''}`}>
                            
                            {/* Image Section */}
                            <div 
                                className={`relative bg-black/40 flex items-center justify-center overflow-hidden cursor-pointer ${viewMode === 'list' ? 'w-full sm:w-48 h-28 sm:h-48 shrink-0' : 'w-full h-28 sm:h-52'}`}
                                onClick={() => {
                                    const imgs = item.images && item.images.length > 0 ? item.images : (item.imageUrl ? [item.imageUrl] : []);
                                    if (imgs.length > 0) {
                                        setLightboxImages(imgs);
                                        setLightboxIndex(0);
                                    }
                                }}
                            >
                                {item.imageUrl ? (
                                    <CachedImage key={item.id || item.imageUrl} src={item.imageUrl} alt={item.productName} className="w-full h-full object-cover group-hover:scale-105 transition duration-500" />
                                ) : (
                                    <ImageIcon size={32} className="text-white/20" />
                                )}
                                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition duration-300 flex items-center justify-center">
                                    <Search size={24} className="text-white opacity-0 group-hover:opacity-100 transition duration-300 scale-75 group-hover:scale-100 drop-shadow-lg" />
                                </div>
                            </div>

                            {/* Details Section */}
                            <div className="p-2 sm:p-4 flex-1 flex flex-col justify-between min-w-0">
                                <div>
                                    <div className="flex justify-between items-start gap-1 mb-1">
                                        <div 
                                            className="text-xs sm:text-base font-black text-white cursor-pointer hover:text-blue-400 transition leading-snug line-clamp-2 break-words" 
                                            onClick={() => handleCopy(item.productName, "اسم الصنف")}
                                            title={item.productName}
                                        >
                                            {item.productName}
                                        </div>
                                        {user?.role === 'admin' && (
                                            <div className="flex items-center gap-0.5 shrink-0">
                                                <button 
                                                    onClick={() => {
                                                        setEditingItemId(item.id);
                                                        setSelectedProductId(item.productId);
                                                        setBarcode(item.barcode || '');
                                                        setBaleQuantity(item.baleQuantity || '');
                                                        const imgs = item.images && item.images.length > 0 ? item.images : (item.imageUrl ? [item.imageUrl] : []);
                                                        const entries = imgs.map((url, i) => ({
                                                            id: `img_${i}`,
                                                            isExisting: true,
                                                            url: url,
                                                            file: null,
                                                            preview: url
                                                        }));
                                                        setImageEntries(entries);
                                                        setPrimaryImageId(entries.find(e => e.url === item.imageUrl)?.id || (entries.length > 0 ? entries[0].id : ''));
                                                        setShowAddModal(true);
                                                    }} 
                                                    className="text-blue-400 hover:bg-blue-500/20 p-1 sm:p-2 rounded-lg transition"
                                                    title="تعديل"
                                                >
                                                    <Edit size={13} />
                                                </button>
                                                <button 
                                                    onClick={() => handleDelete(item.id)} 
                                                    className="text-red-400 hover:bg-red-500/20 p-1 sm:p-2 rounded-lg transition"
                                                    title="حذف"
                                                >
                                                    <Trash2 size={13} />
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                    <div className="text-[10px] sm:text-xs text-white/50 mb-1.5 sm:mb-3 truncate">{item.category}</div>
                                </div>

                                <div className="space-y-1.5 sm:space-y-2.5">
                                    <div 
                                        className="bg-black/40 border border-white/10 p-1.5 sm:p-2.5 rounded-xl flex items-center justify-between cursor-pointer hover:border-blue-500/50 transition group/code min-w-0"
                                        onClick={() => handleCopy(item.barcode, "الباركود")}
                                        title="انقر للنسخ"
                                    >
                                        <div className="flex flex-col min-w-0">
                                            <span className="text-[9px] sm:text-[10px] text-white/60 mb-0.5 font-bold">الكود</span>
                                            <span className="font-mono font-bold text-white text-[10px] sm:text-xs tracking-wider truncate">{item.barcode || '-'}</span>
                                        </div>
                                        <Copy size={12} className="text-white/30 group-hover/code:text-blue-400 transition shrink-0 ml-1" />
                                    </div>

                                    <div className="bg-blue-500/10 border border-blue-500/20 p-1.5 sm:p-2.5 rounded-xl flex items-center justify-between min-w-0">
                                        <div className="flex flex-col min-w-0">
                                            <span className="text-[9px] sm:text-[10px] text-blue-300/80 mb-0.5 font-bold">العدد بالبالة</span>
                                            <span className="font-bold text-blue-200 text-[10px] sm:text-xs truncate">{item.baleQuantity || 'غير محدد'}</span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    ))}
                    {filteredItems.length > visibleCount && (
                        <div ref={loadMoreRef} className="col-span-full py-3 flex justify-center">
                            <button
                                type="button"
                                onClick={() => setVisibleCount(prev => prev + 30)}
                                className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-bold text-xs transition active:scale-95 cursor-pointer"
                            >
                                عرض المزيد ({filteredItems.length - visibleCount} صنف متبقي)
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Lightbox */}
            {lightboxImages.length > 0 && (
                <div className="fixed inset-0 z-[99999] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4">
                    <button 
                        onClick={() => { setLightboxImages([]); setLightboxIndex(0); }}
                        className="absolute top-6 right-6 text-white/50 hover:text-white bg-white/10 p-2 rounded-full transition"
                    >
                        <X size={24} />
                    </button>
                    
                    <button 
                        onClick={() => downloadOriginalImage(lightboxImages[lightboxIndex], "product_image")}
                        className="absolute top-6 left-6 bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-xl font-bold flex items-center gap-2 transition shadow-lg"
                    >
                        <Download size={18} /> تحميل بجودة أصلية
                    </button>

                    {lightboxImages.length > 1 && (
                        <button 
                            onClick={() => setLightboxIndex(i => (i - 1 + lightboxImages.length) % lightboxImages.length)}
                            className="absolute left-6 top-1/2 -translate-y-1/2 text-white hover:text-blue-400 bg-white/10 hover:bg-white/20 p-4 rounded-full transition"
                        >
                            <ChevronLeft size={32} />
                        </button>
                    )}

                    <CachedImage 
                        key={lightboxImages[lightboxIndex]}
                        src={lightboxImages[lightboxIndex]} 
                        alt="صورة مكبرة" 
                        className="max-w-full max-h-[80vh] object-contain rounded-lg shadow-2xl animate-in zoom-in-95 duration-300"
                    />

                    {lightboxImages.length > 1 && (
                        <button 
                            onClick={() => setLightboxIndex(i => (i + 1) % lightboxImages.length)}
                            className="absolute right-6 top-1/2 -translate-y-1/2 text-white hover:text-blue-400 bg-white/10 hover:bg-white/20 p-4 rounded-full transition"
                        >
                            <ChevronRight size={32} />
                        </button>
                    )}

                    {lightboxImages.length > 1 && (
                        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex gap-2">
                            {lightboxImages.map((_, idx) => (
                                <div key={idx} className={`w-3 h-3 rounded-full ${idx === lightboxIndex ? 'bg-blue-500' : 'bg-white/30'}`} />
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Add Modal */}
            {showAddModal && user?.role === 'admin' && (
                <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md overflow-y-auto">
                    <div className="w-full max-w-lg bg-gray-900 border border-white/20 rounded-3xl p-6 shadow-2xl animate-in zoom-in-95 my-auto">
                        <div className="flex justify-between items-center mb-6">
                            <h2 className="text-xl font-black text-white flex items-center gap-2">
                                <Plus className="text-blue-500" />
                                {editingItemId ? 'تعديل بيانات الصنف' : 'إضافة صنف جديد للسجل'}
                            </h2>
                            <button onClick={() => setShowAddModal(false)} className="text-white/50 hover:text-white transition"><X size={24}/></button>
                        </div>

                        <div className="space-y-5">
                            <div>
                                <label className="block text-xs font-bold text-white/60 mb-2">الصنف (سوفت روز)</label>
                                <select 
                                    className="w-full bg-black/40 border border-white/10 rounded-xl p-4 text-white font-bold outline-none focus:border-blue-500"
                                    value={selectedProductId}
                                    onChange={(e) => setSelectedProductId(e.target.value)}
                                >
                                    <option value="">-- اختر الصنف --</option>
                                    {categories.map(cat => (
                                        <optgroup key={cat} label={cat}>
                                            {products.filter(p => p.category === cat).map(p => (
                                                <option key={p.id} value={p.id}>{p.name}</option>
                                            ))}
                                        </optgroup>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-white/60 mb-2">كود الصنف (الباركود)</label>
                                <input 
                                    type="text" 
                                    placeholder="أدخل كود الصنف هنا..."
                                    className="w-full bg-black/40 border border-white/10 rounded-xl p-4 text-white font-mono tracking-wider outline-none focus:border-blue-500"
                                    value={barcode}
                                    onChange={(e) => setBarcode(e.target.value)}
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-white/60 mb-2">العدد في البالة</label>
                                <input 
                                    type="text" 
                                    placeholder="مثال: 12 * 6 ، 48 حبة..."
                                    className="w-full bg-black/40 border border-white/10 rounded-xl p-4 text-white font-bold outline-none focus:border-blue-500"
                                    value={baleQuantity}
                                    onChange={(e) => setBaleQuantity(e.target.value)}
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-white/60 mb-2">صور الصنف (الحد الأقصى 4 صور)</label>
                                {imageEntries.length > 0 && (
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                                        {imageEntries.map(entry => (
                                            <div key={entry.id} className={`relative border-2 rounded-xl p-2 flex flex-col items-center justify-center ${primaryImageId === entry.id ? 'border-blue-500 bg-blue-500/10' : 'border-white/20 bg-black/20'}`}>
                                                <CachedImage key={entry.url || entry.id} src={entry.preview} alt="preview" className="w-full h-20 object-cover rounded-lg mb-2" />
                                                <div className="flex w-full justify-between items-center px-1">
                                                    <button 
                                                        type="button" 
                                                        onClick={() => setPrimaryImageId(entry.id)} 
                                                        className={`text-[10px] p-1 rounded ${primaryImageId === entry.id ? 'text-blue-400 font-bold' : 'text-white/50 hover:text-white'}`}
                                                    >
                                                        {primaryImageId === entry.id ? 'الرئيسية ✓' : 'تعيين كرئيسية'}
                                                    </button>
                                                    <button 
                                                        type="button" 
                                                        onClick={() => {
                                                            const newEntries = imageEntries.filter(e => e.id !== entry.id);
                                                            setImageEntries(newEntries);
                                                            if (primaryImageId === entry.id) {
                                                                setPrimaryImageId(newEntries.length > 0 ? newEntries[0].id : '');
                                                            }
                                                        }} 
                                                        className="text-red-400 hover:text-red-300 p-1"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                {imageEntries.length < 4 && (
                                    <div className="bg-black/40 rounded-xl border border-white/10 p-4">
                                        <div className="flex bg-black/40 rounded-xl border border-white/10 p-1 mb-3">
                                            <button 
                                                className={`flex-1 py-2 text-sm font-bold rounded-lg flex items-center justify-center gap-2 transition ${imageType === 'upload' ? 'bg-white/10 text-white' : 'text-white/40 hover:text-white/80'}`}
                                                onClick={() => setImageType('upload')}
                                            >
                                                <Upload size={16} /> رفع من الجهاز
                                            </button>
                                            <button 
                                                className={`flex-1 py-2 text-sm font-bold rounded-lg flex items-center justify-center gap-2 transition ${imageType === 'url' ? 'bg-white/10 text-white' : 'text-white/40 hover:text-white/80'}`}
                                                onClick={() => setImageType('url')}
                                            >
                                                <LinkIcon size={16} /> رابط
                                            </button>
                                        </div>

                                        {imageType === 'url' ? (
                                            <div className="flex gap-2">
                                                <input 
                                                    type="url" 
                                                    placeholder="https://example.com/image.jpg"
                                                    className="flex-1 bg-black/40 border border-white/10 rounded-xl p-3 text-white outline-none focus:border-blue-500"
                                                    value={tempUrl}
                                                    onChange={(e) => setTempUrl(e.target.value)}
                                                    dir="ltr"
                                                />
                                                <button 
                                                    type="button"
                                                    onClick={() => {
                                                        if (!tempUrl.trim()) return;
                                                        const newId = `img_${Date.now()}`;
                                                        const newEntry: ImageEntry = { id: newId, isExisting: false, url: tempUrl, file: null, preview: tempUrl };
                                                        const newEntries = [...imageEntries, newEntry];
                                                        setImageEntries(newEntries);
                                                        if (!primaryImageId) setPrimaryImageId(newId);
                                                        setTempUrl('');
                                                    }}
                                                    className="bg-blue-600 hover:bg-blue-500 text-white px-4 rounded-xl font-bold transition"
                                                >
                                                    إضافة
                                                </button>
                                            </div>
                                        ) : (
                                            <div 
                                                className="w-full border-2 border-dashed border-white/20 rounded-xl p-4 flex flex-col items-center justify-center text-center cursor-pointer hover:border-blue-500/50 hover:bg-blue-500/5 transition bg-black/20"
                                                onClick={() => fileInputRef.current?.click()}
                                            >
                                                <input 
                                                    type="file" 
                                                    ref={fileInputRef} 
                                                    className="hidden" 
                                                    accept="image/*"
                                                    onChange={async (e) => {
                                                        if (e.target.files && e.target.files[0]) {
                                                            const rawFile = e.target.files[0];
                                                            const compressedFile = await compressImageToWebP(rawFile, 100, 1280);
                                                            const newId = `img_${Date.now()}`;
                                                            const newEntry: ImageEntry = {
                                                                id: newId,
                                                                isExisting: false,
                                                                url: '',
                                                                file: compressedFile,
                                                                preview: URL.createObjectURL(compressedFile)
                                                            };
                                                            setImageEntries(prev => [...prev, newEntry]);
                                                            if (!primaryImageId) setPrimaryImageId(newId);
                                                        }
                                                        // Reset file input so same file can be selected again
                                                        if (fileInputRef.current) fileInputRef.current.value = '';
                                                    }}
                                                />
                                                <Upload size={24} className="text-white/40 mb-2" />
                                                <p className="text-sm font-bold text-white mb-1">انقر لاختيار صورة</p>
                                                <p className="text-[10px] text-white/40">يمكنك إضافة {4 - imageEntries.length} صور أخرى</p>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>

                            <button 
                                onClick={handleSave} 
                                disabled={isSaving}
                                className="w-full mt-4 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold py-4 rounded-xl shadow-xl transition flex items-center justify-center gap-2"
                            >
                                {isSaving ? 'جاري الحفظ والرفع...' : <><Save size={20} /> {editingItemId ? 'حفظ التعديلات' : 'حفظ البيانات'}</>}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Toast Notification */}
            {toastMessage && (
                <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-gray-900 border border-white/20 text-white px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3 z-[99999] animate-in slide-in-from-bottom-5">
                    <div className="w-8 h-8 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
                        <Check size={16} />
                    </div>
                    <span className="font-bold text-sm">{toastMessage}</span>
                </div>
            )}
        </div>
    );
};

export default React.memo(ProductsRegistry);
