import type { jsPDF as JsPDFClass } from 'jspdf';

export interface PdfExportProgress {
  active: boolean;
  label: string;
  percent: number;
}

type ProgressListener = (state: PdfExportProgress) => void;
const progressListeners = new Set<ProgressListener>();
let currentProgress: PdfExportProgress = { active: false, label: '', percent: 0 };

export const subscribePdfProgress = (listener: ProgressListener) => {
  progressListeners.add(listener);
  listener(currentProgress);
  return () => {
    progressListeners.delete(listener);
  };
};

export const setPdfProgress = (active: boolean, label = '', percent = 0) => {
  currentProgress = {
    active,
    label,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
  };
  progressListeners.forEach((fn) => fn(currentProgress));
};

// Module-level caches for dynamic imports (loaded only when user triggers an export)
let cachedJsPdfCtor: typeof JsPDFClass | null = null;
let cachedHtml2CanvasFn: any = null;

export const loadJsPDF = async () => {
  if (cachedJsPdfCtor) return cachedJsPdfCtor;
  const mod = await import('jspdf');
  cachedJsPdfCtor = mod.jsPDF || mod.default;
  return cachedJsPdfCtor;
};

export const loadHtml2Canvas = async () => {
  if (cachedHtml2CanvasFn) return cachedHtml2CanvasFn;
  const mod = await import('html2canvas');
  cachedHtml2CanvasFn = mod.default;
  return cachedHtml2CanvasFn;
};

export const loadXLSX = async () => {
  return await import('xlsx');
};

export const escapeHtml = (val: unknown): string =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// In-memory image cache + in-flight deduplication for catalog PDF exports
const imageDataUrlCache = new Map<string, string>();
const imageInflightCache = new Map<string, Promise<string>>();

export const getCachedImageDataUrl = async (
  url: string,
  fetcher: (u: string) => Promise<string>
): Promise<string> => {
  if (!url) return '';
  const hit = imageDataUrlCache.get(url);
  if (hit !== undefined) return hit;

  const inflight = imageInflightCache.get(url);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      const result = await fetcher(url);
      if (result) {
        imageDataUrlCache.set(url, result);
      }
      return result;
    } finally {
      imageInflightCache.delete(url);
    }
  })();

  imageInflightCache.set(url, promise);
  return promise;
};

export interface PdfSummaryCard {
  label: string;
  value: string;
  bg?: string;
  border?: string;
  textColor?: string;
}

export interface PdfHtmlCell {
  text?: string | number;
  lines?: string[];
  colSpan?: number;
  rowSpan?: number;
  align?: 'right' | 'center' | 'left';
  bold?: boolean;
  color?: string;
  bg?: string;
  dir?: 'rtl' | 'ltr';
  fontSize?: string;
  nowrap?: boolean;
}

export interface PdfHtmlRow {
  cells: Array<string | number | PdfHtmlCell>;
  bg?: string;
  isGroupHeader?: boolean;
}

export interface PdfHtmlSection {
  title?: string;
  subtitle?: string;
  metaRight?: string[];
  metaLeft?: string[];
  compactHeader?: boolean;
  summaryCards?: PdfSummaryCard[];
  headRows: Array<Array<string | PdfHtmlCell>>;
  bodyRows: PdfHtmlRow[];
  footRows?: Array<Array<string | number | PdfHtmlCell>>;
  columnWidths?: string[];
  tableFontSize?: string;
  headFontSize?: string;
  cellPadding?: string;
  headerBg?: string;
  accentColor?: string;
  signatureLabels?: string[];
  emptyMessage?: string;
  fillPage?: boolean;
  forceSinglePage?: boolean;
}

export interface ExportHtmlPdfOptions {
  filename: string;
  orientation?: 'p' | 'l';
  reportLabel?: string;
  sections: PdfHtmlSection[];
  scale?: number;
  jpegQuality?: number;
  compactMargins?: boolean;
}

const FONT_STACK =
  "Cairo, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif";

const renderCellContentHtml = (cell: PdfHtmlCell): string => {
  if (Array.isArray(cell.lines) && cell.lines.length > 0) {
    return cell.lines
      .map((line, i) => {
        const clean = escapeHtml(line);
        if (i === 0) return `<div>${clean}</div>`;
        return `<div style="font-size: 0.88em; color: inherit; opacity: 0.85; margin-top: 2px;">${clean}</div>`;
      })
      .join('');
  }
  const raw = cell.text ?? '';
  const parts = String(raw).split('\n');
  if (parts.length > 1) {
    return parts
      .map((p, i) =>
        i === 0
          ? `<div>${escapeHtml(p)}</div>`
          : `<div style="font-size: 0.88em; opacity: 0.88; margin-top: 2px;">${escapeHtml(p)}</div>`
      )
      .join('');
  }
  return escapeHtml(raw);
};

const buildCellHtml = (
  rawCell: string | number | PdfHtmlCell,
  tag: 'th' | 'td',
  defaultPadding: string,
  defaultHeaderBg?: string
): string => {
  const cell: PdfHtmlCell =
    typeof rawCell === 'object' && rawCell !== null
      ? rawCell
      : { text: String(rawCell ?? '') };

  const colSpanAttr = cell.colSpan && cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : '';
  const rowSpanAttr = cell.rowSpan && cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : '';
  const align = cell.align || 'center';
  const weight = tag === 'th' ? '800' : cell.bold ? '800' : '600';
  const color = cell.color || (tag === 'th' ? '#ffffff' : '#0f172a');
  const bg = cell.bg || (tag === 'th' ? defaultHeaderBg || '#1e293b' : '');
  const borderColor = tag === 'th' ? '#334155' : '#cbd5e1';
  const dirStyle = cell.dir === 'ltr' ? 'direction: ltr; unicode-bidi: isolate;' : '';
  const fontSizeStyle = cell.fontSize ? `font-size: ${cell.fontSize};` : '';
  const whiteSpaceStyle = cell.nowrap ? 'white-space: nowrap;' : 'word-break: break-word; overflow-wrap: break-word;';
  const bgStyle = bg ? `background-color: ${bg};` : '';

  return `<${tag}${colSpanAttr}${rowSpanAttr} style="border: 1px solid ${borderColor}; padding: ${defaultPadding}; text-align: ${align}; vertical-align: middle; font-weight: ${weight}; color: ${color}; ${bgStyle} ${fontSizeStyle} ${whiteSpaceStyle} ${dirStyle} line-height: 1.65; overflow: visible;">${renderCellContentHtml(cell)}</${tag}>`;
};

const buildSectionHeaderHtml = (section: PdfHtmlSection, isContinuation: boolean, pageInSection?: string): string => {
  const accent = section.accentColor || '#1e3a8a';
  if (isContinuation) {
    return `
      <div style="border-bottom: 2px solid ${accent}; padding-bottom: 7px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center;">
        <div style="font-size: 14px; font-weight: 800; color: ${accent};">${escapeHtml(section.title ? `تابع: ${section.title}` : 'شركة سوفت روز انترناشيونال')}</div>
        ${pageInSection ? `<div style="font-size: 11px; font-weight: 700; color: #475569;">${escapeHtml(pageInSection)}</div>` : ''}
      </div>
    `;
  }

  const hasRight = section.metaRight && section.metaRight.length > 0;
  const hasLeft = section.metaLeft && section.metaLeft.length > 0;

  return `
    <div style="border-bottom: 3px solid ${accent}; padding-bottom: ${section.compactHeader ? '8px' : '11px'}; margin-bottom: ${section.compactHeader ? '10px' : '13px'}; display: flex; justify-content: space-between; align-items: flex-start; gap: 14px;">
      <div style="text-align: right; flex: 1; min-width: 0;">
        <div style="font-size: ${section.compactHeader ? '16px' : '19px'}; font-weight: 900; color: ${accent}; line-height: 1.35;">شركة سوفت روز انترناشيونال</div>
        ${section.title ? `<div style="font-size: ${section.compactHeader ? '14px' : '16px'}; font-weight: 800; color: #0f172a; margin-top: 3px; line-height: 1.4;">${escapeHtml(section.title)}</div>` : ''}
        ${section.subtitle ? `<div style="font-size: 12px; font-weight: 700; color: #1d4ed8; margin-top: 3px; line-height: 1.45;">${escapeHtml(section.subtitle)}</div>` : ''}
        ${
          hasRight
            ? `<div style="margin-top: 4px; display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 11.5px; font-weight: 700; color: #334155;">${section.metaRight!
                .map((line) => `<span>${escapeHtml(line)}</span>`)
                .join('')}</div>`
            : ''
        }
      </div>
      ${
        hasLeft
          ? `<div style="text-align: right; font-size: 11.5px; font-weight: 700; color: #334155; background-color: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 9px; padding: 7px 12px; line-height: 1.65; flex-shrink: 0;">
              ${section.metaLeft!.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}
            </div>`
          : ''
      }
    </div>
  `;
};

const buildSummaryCardsHtml = (cards?: PdfSummaryCard[]): string => {
  if (!cards || cards.length === 0) return '';
  return `
    <div style="display: grid; grid-template-columns: repeat(${cards.length}, minmax(0, 1fr)); gap: 8px; margin-bottom: 11px;">
      ${cards
        .map((c) => {
          const bg = c.bg || '#f8fafc';
          const border = c.border || '#cbd5e1';
          const tc = c.textColor || '#0f172a';
          return `
            <div style="background-color: ${bg}; border: 1.5px solid ${border}; border-radius: 9px; padding: 7px 8px; text-align: center;">
              <div style="font-size: 10.5px; font-weight: 700; color: #475569; margin-bottom: 2px;">${escapeHtml(c.label)}</div>
              <div style="font-size: 13.5px; font-weight: 900; color: ${tc};">${escapeHtml(c.value)}</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
};

const buildSignatureHtml = (labels?: string[]): string => {
  if (!labels || labels.length === 0) return '';
  return `
    <div style="margin-top: 16px; padding-top: 10px; display: flex; justify-content: space-between; align-items: center; gap: 16px; font-size: 12px; font-weight: 800; color: #334155;">
      ${labels.map((lbl) => `<span>${escapeHtml(lbl)}</span>`).join('')}
    </div>
  `;
};

/**
 * Renders one or more Arabic RTL sections into cleanly paginated A4 PDF sheets
 * using native browser text layout (html2canvas + jsPDF, JPEG 0.90, scale 1.75)
 * with dynamic imports and XSS-safe HTML escaping.
 */
export const exportHtmlReportToPdf = async (options: ExportHtmlPdfOptions): Promise<void> => {
  const orientation = options.orientation || 'p';
  const scale = options.scale ?? 1.75;
  const jpegQuality = options.jpegQuality ?? 0.90;

  const pageWidthPx = orientation === 'l' ? 1260 : 920;
  const pageHeightPx =
    orientation === 'l'
      ? Math.round(pageWidthPx * (210 / 297))
      : Math.round(pageWidthPx * (297 / 210));
  const padY = options.compactMargins ? 10 : (orientation === 'l' ? 20 : 26);
  const padX = options.compactMargins ? 10 : (orientation === 'l' ? 26 : 30);
  const contentWidthPx = pageWidthPx - padX * 2;
  // Reserve padding + footer + slight safety margin
  const maxBodyHeightPx = pageHeightPx - padY * 2 - (options.compactMargins ? 28 : 42);

  const measureHost = document.createElement('div');
  measureHost.style.position = 'fixed';
  measureHost.style.top = '0';
  measureHost.style.left = '-99999px';
  measureHost.style.width = `${contentWidthPx}px`;
  measureHost.style.backgroundColor = '#ffffff';
  measureHost.style.color = '#0f172a';
  measureHost.style.direction = 'rtl';
  measureHost.style.fontFamily = FONT_STACK;
  measureHost.style.pointerEvents = 'none';
  measureHost.style.visibility = 'hidden';

  const renderHost = document.createElement('div');
  renderHost.style.position = 'fixed';
  renderHost.style.top = '0';
  renderHost.style.left = '-99999px';
  renderHost.style.width = `${pageWidthPx}px`;
  renderHost.style.backgroundColor = '#ffffff';
  renderHost.style.zIndex = '-1';
  renderHost.style.pointerEvents = 'none';

  try {
    if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
      await Promise.race([
        (document as any).fonts.ready,
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }

    document.body.appendChild(measureHost);

    interface PreparedPage {
      sectionIndex: number;
      isContinuation: boolean;
      headerHtml: string;
      cardsHtml: string;
      colgroupHtml: string;
      theadHtml: string;
      rowsHtml: string[];
      tfootHtml: string;
      afterHtml: string;
      tableFontSize: string;
      fillPage?: boolean;
      forceSinglePage?: boolean;
      targetRowHeightPx?: number;
      clampPageHeight?: boolean;
    }

    const preparedPages: PreparedPage[] = [];

    for (let sIdx = 0; sIdx < options.sections.length; sIdx++) {
      const sec = options.sections[sIdx];
      const cellPad = sec.cellPadding || (orientation === 'l' ? '5px 5px' : '6px 7px');
      const tableFontSize = sec.tableFontSize || (orientation === 'l' ? '11.5px' : '12px');
      const headFontSize = sec.headFontSize || tableFontSize;
      const defaultHeadBg = sec.headerBg || '#1e293b';

      const colgroupHtml =
        sec.columnWidths && sec.columnWidths.length > 0
          ? `<colgroup>${sec.columnWidths
              .map((w) => `<col style="width: ${escapeHtml(w)};" />`)
              .join('')}</colgroup>`
          : '';

      const theadHtml = `<thead>${sec.headRows
        .map(
          (row) =>
            `<tr style="font-size: ${headFontSize};">${row
              .map((cell) => buildCellHtml(cell, 'th', cellPad, defaultHeadBg))
              .join('')}</tr>`
        )
        .join('')}</thead>`;

      const rowHtmls =
        sec.bodyRows.length > 0
          ? sec.bodyRows.map((r, rIdx) => {
              const rowBg = r.bg || (r.isGroupHeader ? '#dbeafe' : rIdx % 2 === 0 ? '#ffffff' : '#f8fafc');
              return `<tr style="background-color: ${rowBg};">${r.cells
                .map((c) => buildCellHtml(c, 'td', cellPad))
                .join('')}</tr>`;
            })
          : [
              `<tr><td colspan="${Math.max(
                1,
                sec.headRows[sec.headRows.length - 1]?.length || 1
              )}" style="border: 1px solid #cbd5e1; padding: 14px; text-align: center; color: #64748b; font-weight: 700;">${escapeHtml(
                sec.emptyMessage || 'لا توجد بيانات مسجلة'
              )}</td></tr>`,
            ];

      const tfootHtml =
        sec.footRows && sec.footRows.length > 0
          ? `<tfoot>${sec.footRows
              .map(
                (row) =>
                  `<tr style="background-color: #f1f5f9;">${row
                    .map((cell) => buildCellHtml(cell, 'td', cellPad))
                    .join('')}</tr>`
              )
              .join('')}</tfoot>`
          : '';

      const firstHeaderHtml = buildSectionHeaderHtml(sec, false);
      const contHeaderHtml = buildSectionHeaderHtml(sec, true);
      const cardsHtml = buildSummaryCardsHtml(sec.summaryCards);
      const afterHtml = buildSignatureHtml(sec.signatureLabels);

      // Measure actual DOM heights for crisp pagination without splitting rows
      measureHost.innerHTML = `
        <div id="m-first-hdr">${firstHeaderHtml}</div>
        <div id="m-cont-hdr">${contHeaderHtml}</div>
        <div id="m-cards">${cardsHtml}</div>
        <table style="width: 100%; border-collapse: collapse; table-layout: fixed; font-size: ${tableFontSize};">
          ${colgroupHtml}
          ${theadHtml}
          <tbody id="m-tbody">${rowHtmls.join('')}</tbody>
          ${tfootHtml}
        </table>
        <div id="m-after">${afterHtml}</div>
      `;

      const firstHdrH = (measureHost.querySelector('#m-first-hdr') as HTMLElement)?.offsetHeight || 75;
      const contHdrH = (measureHost.querySelector('#m-cont-hdr') as HTMLElement)?.offsetHeight || 38;
      const cardsH = (measureHost.querySelector('#m-cards') as HTMLElement)?.offsetHeight || 0;
      const theadH = (measureHost.querySelector('thead') as HTMLElement)?.offsetHeight || 34;
      const tfootH = (measureHost.querySelector('tfoot') as HTMLElement)?.offsetHeight || 0;
      const afterH = (measureHost.querySelector('#m-after') as HTMLElement)?.offsetHeight || 0;
      const rowEls = Array.from(measureHost.querySelectorAll('#m-tbody > tr')) as HTMLElement[];

      let currentRows: string[] = [];
      let isFirstInSection = true;
      let usedH = firstHdrH + cardsH + theadH + 14;

      if (sec.forceSinglePage) {
        currentRows = [...rowHtmls];
        const totalNaturalH =
          firstHdrH +
          cardsH +
          theadH +
          tfootH +
          afterH +
          rowEls.reduce((sum, el) => sum + (el?.offsetHeight || 28), 0) +
          8;

        const fitsOnePage = totalNaturalH <= maxBodyHeightPx;
        let singleRowHeightPx: number | undefined;
        if (sec.fillPage && fitsOnePage && currentRows.length > 0) {
          const overheadH = firstHdrH + cardsH + theadH + tfootH + afterH + 8;
          const availH = Math.max(0, maxBodyHeightPx - overheadH);
          const candH = Math.floor(availH / currentRows.length);
          if (candH > 0) singleRowHeightPx = candH;
        }

        preparedPages.push({
          sectionIndex: sIdx,
          isContinuation: false,
          headerHtml: firstHeaderHtml,
          cardsHtml,
          colgroupHtml,
          theadHtml,
          rowsHtml: currentRows,
          tfootHtml,
          afterHtml,
          tableFontSize,
          fillPage: sec.fillPage,
          forceSinglePage: true,
          targetRowHeightPx: singleRowHeightPx,
          clampPageHeight: sec.fillPage && fitsOnePage,
        });
        continue;
      }

      for (let i = 0; i < rowHtmls.length; i++) {
        const rH = rowEls[i]?.offsetHeight || 30;
        const isLastRow = i === rowHtmls.length - 1;
        const extraTail = isLastRow ? tfootH + afterH : 0;

        if (currentRows.length > 0 && usedH + rH > maxBodyHeightPx) {
          let splitRowHeightPx: number | undefined;
          if (sec.fillPage && currentRows.length > 0) {
            const splitOverheadH = (isFirstInSection ? firstHdrH + cardsH : contHdrH) + theadH + 8;
            const availSplitH = Math.max(0, maxBodyHeightPx - splitOverheadH);
            const candSplitH = Math.floor(availSplitH / currentRows.length);
            if (candSplitH > 0) splitRowHeightPx = candSplitH;
          }
          preparedPages.push({
            sectionIndex: sIdx,
            isContinuation: !isFirstInSection,
            headerHtml: isFirstInSection ? firstHeaderHtml : contHeaderHtml,
            cardsHtml: isFirstInSection ? cardsHtml : '',
            colgroupHtml,
            theadHtml,
            rowsHtml: currentRows,
            tfootHtml: '',
            afterHtml: '',
            tableFontSize,
            fillPage: sec.fillPage,
            targetRowHeightPx: splitRowHeightPx,
            clampPageHeight: sec.fillPage,
          });
          isFirstInSection = false;
          currentRows = [rowHtmls[i]];
          usedH = contHdrH + theadH + rH + 14;
        } else {
          currentRows.push(rowHtmls[i]);
          usedH += rH;
        }

        // If on last row and tail (tfoot + signature) overflows remaining space, split cleanly
        if (isLastRow && extraTail > 0 && usedH + extraTail > maxBodyHeightPx && currentRows.length > 1) {
          const poppedLast = currentRows.pop()!;
          preparedPages.push({
            sectionIndex: sIdx,
            isContinuation: !isFirstInSection,
            headerHtml: isFirstInSection ? firstHeaderHtml : contHeaderHtml,
            cardsHtml: isFirstInSection ? cardsHtml : '',
            colgroupHtml,
            theadHtml,
            rowsHtml: currentRows,
            tfootHtml: '',
            afterHtml: '',
            tableFontSize,
            fillPage: sec.fillPage,
            clampPageHeight: sec.fillPage,
          });
          isFirstInSection = false;
          currentRows = [poppedLast];
        }
      }

      let finalRowHeightPx: number | undefined;
      if (sec.fillPage && currentRows.length > 0) {
        const finalOverheadH = (isFirstInSection ? firstHdrH + cardsH : contHdrH) + theadH + tfootH + afterH + 8;
        const availFinalH = Math.max(0, maxBodyHeightPx - finalOverheadH);
        const candFinalH = Math.floor(availFinalH / currentRows.length);
        if (candFinalH > 0) finalRowHeightPx = candFinalH;
      }

      preparedPages.push({
        sectionIndex: sIdx,
        isContinuation: !isFirstInSection,
        headerHtml: isFirstInSection ? firstHeaderHtml : contHeaderHtml,
        cardsHtml: isFirstInSection ? cardsHtml : '',
        colgroupHtml,
        theadHtml,
        rowsHtml: currentRows,
        tfootHtml,
        afterHtml,
        tableFontSize,
        fillPage: sec.fillPage,
        targetRowHeightPx: finalRowHeightPx,
        clampPageHeight: sec.fillPage,
      });
    }

    if (measureHost.parentNode) {
      measureHost.parentNode.removeChild(measureHost);
    }

    const totalPages = preparedPages.length;
    const footerRightText = options.reportLabel
      ? `شركة سوفت روز انترناشيونال — ${options.reportLabel}`
      : 'شركة سوفت روز انترناشيونال';

    renderHost.innerHTML = preparedPages
      .map(
        (p, pageIdx) => {
          const stretchedRows =
            p.fillPage && p.targetRowHeightPx
              ? p.rowsHtml.map((rHtml) =>
                  rHtml.replace('<tr style="', `<tr style="height: ${p.targetRowHeightPx}px; `)
                )
              : p.rowsHtml;
          const footerTopMargin = options.compactMargins ? '6px' : '12px';
          const footerPadTop = options.compactMargins ? '5px' : '7px';
          return `
        <div class="sr-pdf-page" style="width: ${pageWidthPx}px; min-height: ${pageHeightPx}px; ${p.clampPageHeight ? `height: ${pageHeightPx}px;` : ''} background-color: #ffffff; color: #0f172a; padding: ${padY}px ${padX}px; direction: rtl; font-family: ${FONT_STACK}; box-sizing: border-box; display: flex; flex-direction: column; justify-content: space-between; margin-bottom: 12px;">
          <div>
            ${p.headerHtml}
            ${p.cardsHtml}
            <table style="width: 100%; border-collapse: collapse; table-layout: fixed; font-size: ${p.tableFontSize}; color: #0f172a;">
              ${p.colgroupHtml}
              ${p.theadHtml}
              <tbody>${stretchedRows.join('')}</tbody>
              ${p.tfootHtml}
            </table>
            ${p.afterHtml}
          </div>
          <div style="margin-top: ${footerTopMargin}; padding-top: ${footerPadTop}; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 700; color: #64748b;">
            <span>${escapeHtml(footerRightText)}</span>
            <span>Developed by Amir Lamay</span>
            <span>صفحة ${pageIdx + 1} من ${totalPages}</span>
          </div>
        </div>
      `;
        }
      )
      .join('');

    document.body.appendChild(renderHost);
    await new Promise((r) => setTimeout(r, 70));

    const [JsPDFCtor, html2canvas] = await Promise.all([loadJsPDF(), loadHtml2Canvas()]);
    const pdf = new JsPDFCtor({ orientation, unit: 'mm', format: 'a4', compress: true });
    const pdfW = pdf.internal.pageSize.getWidth();
    const pdfH = pdf.internal.pageSize.getHeight();

    const pageEls = Array.from(renderHost.querySelectorAll('.sr-pdf-page')) as HTMLElement[];
    for (let i = 0; i < pageEls.length; i++) {
      const pct = 50 + Math.round(((i + 1) / pageEls.length) * 44);
      setPdfProgress(true, `جاري إنشاء صفحة ${i + 1} من ${pageEls.length}...`, pct);

      const pageEl = pageEls[i];
      const canvas = await html2canvas(pageEl, {
        scale,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        logging: false,
        width: pageEl.offsetWidth,
        height: pageEl.offsetHeight,
      });

      if (i > 0) pdf.addPage();
      const imgData = canvas.toDataURL('image/jpeg', jpegQuality);
      const ratio = Math.min(pdfW / canvas.width, pdfH / canvas.height);
      const drawW = canvas.width * ratio;
      const drawH = canvas.height * ratio;
      const offsetX = Math.max(0, (pdfW - drawW) / 2);
      pdf.addImage(imgData, 'JPEG', offsetX, 0, drawW, drawH);
    }

    setPdfProgress(true, 'جاري حفظ الملف...', 97);
    pdf.save(options.filename);
  } finally {
    if (measureHost.parentNode) measureHost.parentNode.removeChild(measureHost);
    if (renderHost.parentNode) renderHost.parentNode.removeChild(renderHost);
  }
};
