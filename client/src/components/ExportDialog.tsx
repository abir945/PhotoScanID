import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Download,
  FileImage,
  FileText,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Archive,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import {
  exportDocumentAsImage,
  exportDocumentAsPdf,
  ExportPagePayload,
} from '../services/api';
import {
  loadPdfDocumentProxy,
  PDF_DOCUMENT_RENDER_SCALE,
  renderPdfPageToDataUrl,
} from '../services/pdfClient';
import { SupportedOutputFormat } from '../types/document';

interface ExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

function parsePageSelection(input: string, maxPages: number): number[] {
  const result = new Set<number>();
  const parts = input
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-').map((s) => s.trim());
      const start = parseInt(startStr, 10);
      const end = parseInt(endStr, 10);
      if (!Number.isNaN(start) && !Number.isNaN(end)) {
        const lo = Math.max(1, Math.min(start, end));
        const hi = Math.min(maxPages, Math.max(start, end));
        for (let p = lo; p <= hi; p++) result.add(p);
      }
    } else {
      const num = parseInt(part, 10);
      if (!Number.isNaN(num) && num >= 1 && num <= maxPages) {
        result.add(num);
      }
    }
  }

  return Array.from(result).sort((a, b) => a - b);
}

export const ExportDialog: React.FC<ExportDialogProps> = ({ isOpen, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const document = useEditorStore((s) => s.document);
  const pages = useEditorStore((s) => s.pages);
  const currentPage = useEditorStore((s) => s.currentPage);
  const setPageBaseImage = useEditorStore((s) => s.setPageBaseImage);

  const [format, setFormat] = useState<SupportedOutputFormat>('png');
  const [pdfMode, setPdfMode] = useState<'auto' | 'flattened'>('auto');
  const [quality, setQuality] = useState<number>(92);
  const [scaleMultiplier, setScaleMultiplier] = useState<number>(2);
  const [pageScope, setPageScope] = useState<'current' | 'all' | 'selected'>('current');
  const [selectedPagesInput, setSelectedPagesInput] = useState<string>('1');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [progressText, setProgressText] = useState<string>('');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (document) {
      setFormat(document.format === 'pdf' ? 'pdf' : 'png');
      setPdfMode('auto');
      setPageScope(document.pageCount > 1 ? 'all' : 'current');
      setSelectedPagesInput(`1-${document.pageCount}`);
    }
  }, [document?.fileId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      setExportError(null);
      setExportSuccess(null);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  // Modern Web Guidance: Mandatory fallback for browsers without native <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleNativeClose = () => {
      dialog.returnValue = '';
      onClose();
    };

    dialog.addEventListener('close', handleNativeClose);

    let cleanupFallback: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const handleBackdropClick = (event: MouseEvent) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const isDialogContent =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (isDialogContent) return;
        dialog.close();
      };
      dialog.addEventListener('click', handleBackdropClick);
      cleanupFallback = () => dialog.removeEventListener('click', handleBackdropClick);
    }

    return () => {
      dialog.removeEventListener('close', handleNativeClose);
      if (cleanupFallback) cleanupFallback();
    };
  }, [onClose]);

  if (!document) return null;

  const isMultiPage = document.pageCount > 1;

  const resolveTargetPageNumbers = (): number[] => {
    if (!isMultiPage || pageScope === 'current') {
      return [currentPage];
    }
    if (pageScope === 'all') {
      return Array.from({ length: document.pageCount }, (_, i) => i + 1);
    }
    return parsePageSelection(selectedPagesInput, document.pageCount);
  };

  const handleStartExport = async (e: React.FormEvent) => {
    e.preventDefault();
    setExportError(null);
    setExportSuccess(null);

    const targetPages = resolveTargetPageNumbers();
    if (targetPages.length === 0) {
      setExportError('Please select at least one valid page number to export.');
      return;
    }

    setIsExporting(true);
    setProgress(10);
    setProgressText('Preparing pages for export...');

    try {
      const exportPagesPayload: ExportPagePayload[] = [];
      const pdfDoc =
        document.format === 'pdf'
          ? await loadPdfDocumentProxy(document.fileId, document.fileUrl)
          : null;

      for (let i = 0; i < targetPages.length; i++) {
        const pageNum = targetPages[i];
        const pageState = pages[pageNum];
        if (!pageState) continue;

        let baseImageDataUrl = pageState.baseImageDataUrl;
        let docW = pageState.docWidth;
        let docH = pageState.docHeight;

        const requiresRasterPage =
          format !== 'pdf' ||
          pdfMode === 'flattened' ||
          pageState.pageType === 'scanned' ||
          pageState.restorationPatches.length > 0;

        if (document.format === 'pdf' && !baseImageDataUrl && pdfDoc && requiresRasterPage) {
          setProgressText(`Rendering full PDF Page ${pageNum} of ${document.pageCount}...`);
          const rendered = await renderPdfPageToDataUrl(
            pdfDoc,
            pageNum,
            PDF_DOCUMENT_RENDER_SCALE
          );
          baseImageDataUrl = rendered.dataUrl;
          docW = rendered.width;
          docH = rendered.height;
          setPageBaseImage(pageNum, baseImageDataUrl, docW, docH);
        }

        exportPagesPayload.push({
          pageNumber: pageNum,
          pageType: pageState.pageType,
          docWidth: docW,
          docHeight: docH,
          pdfPointWidth: pageState.pdfPointWidth,
          pdfPointHeight: pageState.pdfPointHeight,
          rotation: pageState.rotation,
          pageImageDataUrl:
            document.format === 'pdf' && requiresRasterPage
              ? baseImageDataUrl || undefined
              : undefined,
          restorationPatches: pageState.restorationPatches,
          textItems: pageState.textItems,
        });

        setProgress(15 + Math.round(((i + 1) / targetPages.length) * 45));
      }

      setProgress(65);
      setProgressText(
        format === 'pdf'
          ? pdfMode === 'auto'
            ? 'Writing native PDF content streams & vector text...'
            : 'Compositing flattened PDF document...'
          : targetPages.length > 1
            ? `Rendering & packaging ${targetPages.length} ${format.toUpperCase()} images into ZIP...`
            : `Rendering high-resolution ${format.toUpperCase()} image...`
      );

      let filename = '';
      let blob: Blob;
      let modeSummary = '';

      if (format === 'pdf') {
        const pdfRes = await exportDocumentAsPdf({
          fileId: document.fileId,
          mode: pdfMode,
          scaleMultiplier,
          imageFormat: 'png',
          jpgQuality: quality,
          pages: exportPagesPayload,
        });
        filename = pdfRes.filename;
        blob = pdfRes.blob;
        modeSummary = ` (${pdfRes.exportModeUsed})`;
      } else {
        const imgRes = await exportDocumentAsImage({
          fileId: document.fileId,
          format,
          quality,
          scaleMultiplier,
          preserveTransparency: format === 'png',
          pages: exportPagesPayload,
        });
        filename = imgRes.filename;
        blob = imgRes.blob;
      }

      setProgress(100);
      setProgressText('Download started!');

      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      a.download = filename;
      window.document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      setExportSuccess(`Successfully exported "${filename}"${modeSummary}`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as React.DialogHTMLAttributes<HTMLDialogElement>)}
      aria-labelledby={titleId}
      className="m-auto w-full max-w-md rounded-2xl bg-white p-0 text-slate-900 shadow-2xl border border-slate-200 open:flex open:flex-col"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Download className="w-4 h-4 text-indigo-600" />
          <h2 id={titleId} className="text-base font-semibold text-slate-900">
            Export Document
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          aria-label="Close export dialog"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Form Body */}
      <form onSubmit={(e) => void handleStartExport(e)} className="p-5 space-y-4 text-xs">
        {/* 1. Output Format Selection */}
        <div className="space-y-1.5">
          <span className="block font-semibold text-slate-700">Output Format</span>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'pdf', label: 'PDF', desc: 'Selectable / Vector' },
                { id: 'png', label: 'PNG', desc: 'Lossless & Alpha' },
                { id: 'jpg', label: 'JPG', desc: 'Compact Photo' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFormat(opt.id)}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  format === opt.id
                    ? 'border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/15'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">{opt.label}</span>
                  {opt.id === 'pdf' ? (
                    <FileText className="w-3.5 h-3.5 text-indigo-600" />
                  ) : (
                    <FileImage className="w-3.5 h-3.5 text-indigo-600" />
                  )}
                </div>
                <p className="text-[10px] text-slate-500 mt-0.5">{opt.desc}</p>
              </button>
            ))}
          </div>
        </div>

        {/* PDF Export Strategy Selector */}
        {format === 'pdf' && (
          <div className="space-y-1.5">
            <label htmlFor="pdf-export-mode" className="block font-semibold text-slate-700">
              PDF Export Strategy
            </label>
            <select
              id="pdf-export-mode"
              value={pdfMode}
              onChange={(e) => setPdfMode(e.target.value as 'auto' | 'flattened')}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="auto">
                Smart Native &amp; Searchable PDF (Preserves Selectable Text &amp; Vector Objects)
              </option>
              <option value="flattened">
                Flattened Raster PDF (Rasterizes All Pages into Non-Selectable Images)
              </option>
            </select>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              {pdfMode === 'auto'
                ? 'Native PDF pages have their content streams directly updated (deleted text is physically stripped; edited text remains selectable). Scanned pages include a selectable text layer.'
                : 'Flattened mode renders every page into a high-resolution image before embedding into the PDF.'}
            </p>
          </div>
        )}

        {/* 2. Resolution Scale Multiplier */}
        <div className="space-y-1.5">
          <label htmlFor="export-resolution-select" className="block font-semibold text-slate-700">
            Resolution Scale
          </label>
          <select
            id="export-resolution-select"
            value={scaleMultiplier}
            onChange={(e) => setScaleMultiplier(Number(e.target.value))}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
          >
            <option value={1}>1x — Standard Original Resolution</option>
            <option value={1.5}>1.5x — High Definition</option>
            <option value={2}>2x — Ultra HD (Recommended)</option>
            <option value={3}>3x — Print Quality (Max Detail)</option>
          </select>
        </div>

        {/* 3. JPG Quality Control */}
        {format === 'jpg' && (
          <div className="space-y-1">
            <div className="flex justify-between">
              <label htmlFor="export-jpg-quality" className="font-semibold text-slate-700">
                JPG Quality
              </label>
              <span className="font-mono text-slate-800">{quality}%</span>
            </div>
            <input
              id="export-jpg-quality"
              type="range"
              min={20}
              max={100}
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="w-full"
            />
          </div>
        )}

        {/* 4. Page Selection (For Multi-page PDFs) */}
        {isMultiPage && (
          <div className="space-y-2 pt-1 border-t border-slate-200">
            <span className="block font-semibold text-slate-700">Pages to Export</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'current', label: `Current (P.${currentPage})` },
                  { id: 'all', label: `All (${document.pageCount})` },
                  { id: 'selected', label: 'Selected Range' },
                ] as const
              ).map((scope) => (
                <button
                  key={scope.id}
                  type="button"
                  onClick={() => setPageScope(scope.id)}
                  className={`py-2 px-2.5 rounded-lg border font-medium text-center transition-colors cursor-pointer ${
                    pageScope === scope.id
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {scope.label}
                </button>
              ))}
            </div>

            {pageScope === 'selected' && (
              <div className="pt-1">
                <label htmlFor="selected-pages-input" className="block text-[11px] text-slate-500 mb-1">
                  Enter page numbers or ranges (e.g. <code>1, 3-5</code>)
                </label>
                <input
                  id="selected-pages-input"
                  type="text"
                  value={selectedPagesInput}
                  onChange={(e) => setSelectedPagesInput(e.target.value)}
                  placeholder="1, 2, 4-6"
                  className="w-full rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs text-slate-900"
                />
              </div>
            )}

            {format !== 'pdf' &&
              (pageScope === 'all' ||
                (pageScope === 'selected' &&
                  resolveTargetPageNumbers().length > 1)) && (
                <div className="flex items-center gap-2 text-[11px] text-indigo-700 bg-indigo-50/70 px-3 py-2 rounded-lg border border-indigo-200/70">
                  <Archive className="w-4 h-4 shrink-0" />
                  <span>
                    Multiple pages selected for image export will be packaged into a ZIP archive in exact page order.
                  </span>
                </div>
              )}
          </div>
        )}

        {/* Progress Bar */}
        {isExporting && (
          <div className="space-y-1.5 pt-2">
            <div className="flex items-center justify-between text-[11px] text-slate-600">
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                {progressText}
              </span>
              <span className="font-mono">{progress}%</span>
            </div>
            <progress max={100} value={progress} className="w-full h-2 rounded-full" />
          </div>
        )}

        {/* Error Alert */}
        {exportError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{exportError}</span>
          </div>
        )}

        {/* Success Notice */}
        {exportSuccess && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>{exportSuccess}</span>
          </div>
        )}

        {/* Dialog Actions */}
        <div className="pt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isExporting}
            autoFocus
            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-medium inline-flex items-center gap-2 shadow-xs transition-colors cursor-pointer"
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>{isExporting ? 'Exporting...' : `Export ${format.toUpperCase()}`}</span>
          </button>
        </div>
      </form>
    </dialog>
  );
};
