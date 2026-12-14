export const exportToCSV = (data: any[], filename: string) => {
    if (!data || !data.length) return;
    
    // Simple Flattening for the specific structures
    const csvRows = [];
    const headers = Object.keys(data[0]);
    csvRows.push(headers.join(','));

    for (const row of data) {
        const values = headers.map(header => {
            const escaped = ('' + row[header]).replace(/"/g, '\\"');
            return `"${escaped}"`;
        });
        csvRows.push(values.join(','));
    }

    const csvContent = "\uFEFF" + csvRows.join('\n'); // BOM for Excel Arabic support
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${filename}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const exportToExcel = (sheets: {name: string, data: any[], isAoa?: boolean}[], filename: string) => {
    import('xlsx').then(XLSX => {
        const wb = XLSX.utils.book_new();
        sheets.forEach(sheet => {
            let ws;
            if (sheet.isAoa) {
                ws = XLSX.utils.aoa_to_sheet(sheet.data);
            } else {
                ws = XLSX.utils.json_to_sheet(sheet.data);
            }
            // Add right-to-left
            if (!ws['!views']) {
                ws['!views'] = [{ rightToLeft: true }];
            }
            XLSX.utils.book_append_sheet(wb, ws, sheet.name);
        });
        XLSX.writeFile(wb, `${filename}.xlsx`);
    });
};

export const formatDate = (timestamp: number) => {
    return new Date(timestamp).toLocaleDateString('ar-EG');
};

/**
 * Compresses an image File client-side using HTML5 Canvas into WebP format
 * targeting a maximum size of maxSizeKB (default 100KB).
 */
export const compressImageToWebP = async (
    file: File,
    maxSizeKB = 100,
    maxDimension = 1280
): Promise<File> => {
    if (!file.type.startsWith('image/')) return file;
    const maxBytes = maxSizeKB * 1024;
    if (file.type === 'image/webp' && file.size <= maxBytes) {
        return file;
    }

    const objectUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = (err) => reject(err);
            image.src = objectUrl;
        });

        let width = img.naturalWidth || img.width || maxDimension;
        let height = img.naturalHeight || img.height || maxDimension;

        if (width > maxDimension || height > maxDimension) {
            const ratio = Math.min(maxDimension / width, maxDimension / height);
            width = Math.max(1, Math.round(width * ratio));
            height = Math.max(1, Math.round(height * ratio));
        }

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return file;

        const renderBlob = (w: number, h: number, quality: number): Promise<Blob | null> => {
            canvas.width = w;
            canvas.height = h;
            ctx.clearRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            return new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
        };

        const qualities = [0.82, 0.7, 0.58, 0.45, 0.34, 0.25];
        let bestBlob: Blob | null = null;
        let curW = width;
        let curH = height;

        for (let pass = 0; pass < 3; pass++) {
            for (const q of qualities) {
                const blob = await renderBlob(curW, curH, q);
                if (!blob) continue;
                bestBlob = blob;
                if (blob.size <= maxBytes) {
                    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
                    return new File([blob], `${baseName}.webp`, { type: 'image/webp' });
                }
            }
            curW = Math.max(320, Math.round(curW * 0.75));
            curH = Math.max(320, Math.round(curH * 0.75));
        }

        if (bestBlob) {
            const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
            return new File([bestBlob], `${baseName}.webp`, { type: 'image/webp' });
        }
        return file;
    } catch (e) {
        console.warn('WebP compression skipped due to error:', e);
        return file;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
};