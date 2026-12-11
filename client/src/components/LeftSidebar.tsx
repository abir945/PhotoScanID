import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Type,
  Sparkles,
  CheckCircle2,
  Loader2,
  Layers,
  RotateCw,
  Wand2,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';

interface LeftSidebarProps {
  onQuickRestoreText: (textId: string) => void;
  onRunOcr: (forceOcr: boolean) => void;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  onQuickRestoreText,
  onRunOcr,
  isOpenMobile,
  onCloseMobile,
}) => {
  const document = useEditorStore((s) => s.document);
  const pages = useEditorStore((s) => s.pages);
  const currentPage = useEditorStore((s) => s.currentPage);
  const setCurrentPage = useEditorStore((s) => s.setCurrentPage);
  const selectedTextId = useEditorStore((s) => s.selectedTextId);
  const selectTextItem = useEditorStore((s) => s.selectTextItem);
  const addNewTextItem = useEditorStore((s) => s.addNewTextItem);
  const ocrLanguage = useEditorStore((s) => s.ocrLanguage);
  const setOcrLanguage = useEditorStore((s) => s.setOcrLanguage);
  const ocrProvider = useEditorStore((s) => s.ocrProvider);
  const setOcrProvider = useEditorStore((s) => s.setOcrProvider);
  const serverConfig = useEditorStore((s) => s.serverConfig);
  const isRestoring = useEditorStore((s) => s.isRestoring);

  const [activeTab, setActiveTab] = useState<'texts' | 'pages'>(
    document?.format === 'pdf' && document.pageCount > 1 ? 'pages' : 'texts'
  );

  if (!document) return null;

  const pageState = pages[currentPage];
  const textItems = pageState?.textItems || [];
  const isPdf = document.format === 'pdf';
  const totalPages = document.pageCount;

  const pageList = Object.values(pages).sort((a, b) => a.pageNumber - b.pageNumber);

  return (
    <aside
      className={`${
        isOpenMobile
          ? 'fixed inset-y-14 left-0 z-30 w-72 shadow-xl'
          : 'hidden lg:flex w-72'
      } bg-white border-r border-slate-200 flex-col shrink-0 select-none`}
    >
      {/* Top Action: Add New Text */}
      <div className="p-3 border-b border-slate-200 space-y-2.5">
        <button
          type="button"
          onClick={() => {
            addNewTextItem(currentPage);
            onCloseMobile();
          }}
          className="w-full py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs sm:text-sm inline-flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Text</span>
        </button>

        {/* PDF Page Navigation Bar */}
        {isPdf && (
          <div className="flex items-center justify-between bg-slate-100 rounded-lg p-1 border border-slate-200">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage(currentPage - 1)}
              className="p-1 rounded-md text-slate-700 hover:bg-white disabled:opacity-35 transition-colors cursor-pointer"
              title="Previous Page"
              aria-label="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
              <span>
                Page <strong className="font-semibold text-slate-900">{currentPage}</strong> of{' '}
                {totalPages}
              </span>
              {pageState?.rotation ? (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-mono"
                  title={`Page rotated ${pageState.rotation}°`}
                >
                  <RotateCw className="w-2.5 h-2.5" />
                  {pageState.rotation}°
                </span>
              ) : null}
            </div>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage(currentPage + 1)}
              className="p-1 rounded-md text-slate-700 hover:bg-white disabled:opacity-35 transition-colors cursor-pointer"
              title="Next Page"
              aria-label="Next Page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Tab Switcher between Detected Text List and PDF Page Thumbnails */}
        {isPdf && (
          <div className="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('texts')}
              className={`py-1.5 rounded-md inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'texts'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Type className="w-3.5 h-3.5" />
              <span>Texts ({textItems.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pages')}
              className={`py-1.5 rounded-md inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'pages'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Pages ({totalPages})</span>
            </button>
          </div>
        )}
      </div>

      {/* Tab Content */}
      {isPdf && activeTab === 'pages' ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {pageList.map((p) => {
            const isActive = p.pageNumber === currentPage;
            const deletedCount = Math.max(
              0,
              (p.initialNativeItems?.length || 0) -
                p.textItems.filter((t) => t.source === 'pdf-native').length
            );
            const editCount =
              p.textItems.filter((t) => t.isEdited || t.source === 'user').length +
              p.restorationPatches.length +
              deletedCount;

            return (
              <div
                key={p.pageNumber}
                onClick={() => {
                  setCurrentPage(p.pageNumber);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setCurrentPage(p.pageNumber);
                  }
                }}
                className={`group rounded-xl border p-2 transition-all cursor-pointer ${
                  isActive
                    ? 'border-indigo-600 bg-indigo-50/40 ring-2 ring-indigo-600/15'
                    : 'border-slate-200 hover:border-slate-300 bg-slate-50/50'
                }`}
              >
                <div className="aspect-[3/4] w-full bg-white rounded-lg border border-slate-200/80 overflow-hidden flex items-center justify-center relative">
                  {p.thumbnailDataUrl || p.baseImageDataUrl ? (
                    <img
                      src={p.thumbnailDataUrl || p.baseImageDataUrl || ''}
                      alt={`Page ${p.pageNumber} thumbnail`}
                      loading="lazy"
                      className="max-w-full max-h-full object-contain"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-slate-400 text-xs">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Page {p.pageNumber}</span>
                    </div>
                  )}

                  {/* Per-Page Type Classification Badge */}
                  <span
                    className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide shadow-2xs ${
                      p.pageType === 'native'
                        ? 'bg-emerald-600 text-white'
                        : p.pageType === 'hybrid'
                          ? 'bg-amber-500 text-white'
                          : 'bg-slate-700 text-white'
                    }`}
                  >
                    {p.pageType}
                  </span>

                  {editCount > 0 ? (
                    <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-semibold shadow-xs">
                      Edited ({editCount})
                    </span>
                  ) : (
                    <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-full bg-slate-200/90 text-slate-600 text-[10px] font-medium">
                      Unedited
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-center justify-between text-xs px-1">
                  <span className="font-medium text-slate-700">Page {p.pageNumber}</span>
                  <div className="flex items-center gap-1.5">
                    {p.rotation > 0 && (
                      <span className="text-[10px] font-mono text-amber-700 bg-amber-50 px-1 rounded">
                        {p.rotation}°
                      </span>
                    )}
                    <span className="text-[10px] text-slate-400 font-mono">
                      {Math.round(p.pdfPointWidth)}×{Math.round(p.pdfPointHeight)}pt
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* OCR Provider & Language Header */}
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs">
            <select
              aria-label="OCR Language"
              value={ocrLanguage}
              onChange={(e) => setOcrLanguage(e.target.value)}
              className="bg-white border border-slate-200 rounded-md px-2 py-1 text-xs text-slate-700 focus:outline-none focus:border-indigo-500"
            >
              <option value="eng">English (eng)</option>
              <option value="spa">Spanish (spa)</option>
              <option value="fra">French (fra)</option>
              <option value="deu">German (deu)</option>
              <option value="ita">Italian (ita)</option>
              <option value="por">Portuguese (por)</option>
            </select>

            <select
              aria-label="OCR Engine Provider"
              value={ocrProvider}
              onChange={(e) =>
                setOcrProvider(e.target.value as 'tesseract' | 'google_vision')
              }
              className="bg-white border border-slate-200 rounded-md px-2 py-1 text-xs text-slate-700 focus:outline-none focus:border-indigo-500 truncate max-w-[125px]"
            >
              <option value="tesseract">Tesseract OCR</option>
              <option
                value="google_vision"
                disabled={!serverConfig?.providers.googleVisionAvailable}
              >
                Google Vision {serverConfig?.providers.googleVisionAvailable ? '' : '(No Key)'}
              </option>
            </select>
          </div>

          {/* Detected Text List */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-500 pb-1">
              <span className="font-medium text-slate-700">
                Page {currentPage} Text ({textItems.length})
              </span>
              {pageState?.pageType && (
                <span
                  className={`px-1.5 py-0.5 rounded font-mono text-[10px] uppercase ${
                    pageState.pageType === 'native'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : pageState.pageType === 'hybrid'
                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                        : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                  }`}
                >
                  {pageState.pageType}
                </span>
              )}
            </div>

            {pageState?.ocrLoading ? (
              <div className="py-12 flex flex-col items-center justify-center text-center gap-2 text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
                <p className="text-xs font-medium">Analyzing full-page text &amp; fonts...</p>
              </div>
            ) : textItems.length === 0 ? (
              <div className="py-10 px-3 text-center rounded-xl border border-dashed border-slate-200 space-y-2">
                <p className="text-xs text-slate-500">
                  No text regions detected on this page yet.
                </p>
                <button
                  type="button"
                  onClick={() => onRunOcr(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-medium transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Run Full-Page OCR
                </button>
              </div>
            ) : (
              textItems.map((item) => {
                const isSelected = item.id === selectedTextId;
                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      selectTextItem(item.id);
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectTextItem(item.id);
                      }
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'border-indigo-600 bg-indigo-50/60 ring-2 ring-indigo-600/15'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-medium text-slate-900 line-clamp-2 break-words flex-1">
                        {item.text || <span className="italic text-slate-400">(Empty)</span>}
                      </p>
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0 mt-0.5"
                        style={{ backgroundColor: item.estimatedColor }}
                        title={`Text color: ${item.estimatedColor}`}
                      />
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-1 text-[11px] text-slate-500">
                      <div className="flex items-center flex-wrap gap-1">
                        <span
                          className={`font-mono px-1.5 py-0.5 rounded text-[10px] ${
                            item.source === 'pdf-native'
                              ? 'bg-emerald-50 text-emerald-700'
                              : item.source === 'user'
                                ? 'bg-purple-50 text-purple-700'
                                : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {item.source === 'pdf-native'
                            ? 'Native PDF'
                            : item.source === 'user'
                              ? 'Added'
                              : `OCR ${Math.round(item.confidence)}%`}
                        </span>
                        <span className="font-mono text-[10px] text-slate-600">
                          {item.fontFamily} · {item.estimatedFontSize}px
                        </span>
                        {item.isSubsetFont && (
                          <span
                            className="text-[9px] font-mono bg-amber-50 text-amber-800 px-1 rounded border border-amber-200"
                            title={`Embedded subset font (${item.rawFontName})`}
                          >
                            Subset
                          </span>
                        )}
                        {item.isRestored && (
                          <span
                            className="inline-flex items-center gap-0.5 text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded text-[10px] font-medium"
                            title="Background restored"
                          >
                            <CheckCircle2 className="w-2.5 h-2.5" />
                            Inpainted
                          </span>
                        )}
                      </div>

                      {item.source !== 'user' && !item.isRestored && (
                        <button
                          type="button"
                          disabled={isRestoring}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectTextItem(item.id);
                            onQuickRestoreText(item.id);
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-medium text-[10px] transition-colors cursor-pointer shrink-0"
                          title="Erase original text & restore background behind this item"
                        >
                          <Wand2 className="w-2.5 h-2.5" />
                          Restore BG
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
