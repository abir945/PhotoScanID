import React, { useEffect, useRef, useState } from 'react';
import {
  Bold,
  Italic,
  Underline,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Copy,
  Trash2,
  Wand2,
  RotateCcw,
  Sparkles,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Sliders,
  FileCode2,
  ChevronDown,
  ChevronRight,
  Globe,
  Search,
  ShieldCheck,
  Scissors,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import {
  ensureFontLoaded,
  getDynamicallyLoadedFontFamilies,
  getSelectionFormattingState,
  getSuggestedFallbackFont,
  isFontFamilyVerified,
  registerVerifiedOnlineFontRecord,
  SUPPORTED_FONT_FAMILIES,
} from '../utils/coordinates';
import {
  analyzeTextRegionStyle,
  discoverOnlineFontVariants,
  identifyRegionFontOnline,
  restoreTextBackground,
  searchOnlineFonts,
} from '../services/api';
import { OnlineFontCandidate } from '../types/document';

interface RightSidebarProps {
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onDeleteSelectedText: (textId: string) => void;
}

export const RightSidebar: React.FC<RightSidebarProps> = ({
  isOpenMobile,
  onDeleteSelectedText,
}) => {
  const document = useEditorStore((s) => s.document);
  const currentPage = useEditorStore((s) => s.currentPage);
  const pageState = useEditorStore((s) => s.pages[s.currentPage]);
  const selectedTextId = useEditorStore((s) => s.selectedTextId);
  const textSelectionRange = useEditorStore((s) => s.textSelectionRange);
  const setTextSelectionRange = useEditorStore((s) => s.setTextSelectionRange);
  const applyTextRangeFormatting = useEditorStore((s) => s.applyTextRangeFormatting);
  const applyStylePatchToSelection = useEditorStore((s) => s.applyStylePatchToSelection);
  const replaceTextPortion = useEditorStore((s) => s.replaceTextPortion);
  const splitTextPortion = useEditorStore((s) => s.splitTextPortion);
  const updateTextItem = useEditorStore((s) => s.updateTextItem);
  const commitHistoryTransaction = useEditorStore((s) => s.commitHistoryTransaction);
  const duplicateTextItem = useEditorStore((s) => s.duplicateTextItem);
  const inpaintMode = useEditorStore((s) => s.inpaintMode);
  const setInpaintMode = useEditorStore((s) => s.setInpaintMode);
  const isRestoring = useEditorStore((s) => s.isRestoring);
  const setIsRestoring = useEditorStore((s) => s.setIsRestoring);
  const addRestorationPatch = useEditorStore((s) => s.addRestorationPatch);
  const removeRestorationPatch = useEditorStore((s) => s.removeRestorationPatch);
  const serverConfig = useEditorStore((s) => s.serverConfig);
  const statusMessage = useEditorStore((s) => s.statusMessage);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [expandPx, setExpandPx] = useState(8);
  const [isAnalyzingStyle, setIsAnalyzingStyle] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fontVerified, setFontVerified] = useState(true);
  const [fontLoading, setFontLoading] = useState(false);
  const [sizeInputDraft, setSizeInputDraft] = useState<string>('');
  const [isSizeInputFocused, setIsSizeInputFocused] = useState(false);

  // Online Font Discovery & WhatFontIs Visual Recognition State
  const [onlineFontsOpen, setOnlineFontsOpen] = useState(false);
  const [onlineFontTab, setOnlineFontTab] = useState<'search' | 'identify'>('search');
  const [onlineSearchQuery, setOnlineSearchQuery] = useState('');
  const [onlineSearchCategory, setOnlineSearchCategory] = useState<
    '' | 'sans-serif' | 'serif' | 'monospace'
  >('');
  const [onlineCandidates, setOnlineCandidates] = useState<OnlineFontCandidate[]>([]);
  const [onlineSearchLoading, setOnlineSearchLoading] = useState(false);
  const [whatFontIsMode, setWhatFontIsMode] = useState<'fast' | 'pro'>('fast');
  const [externalConsentGranted, setExternalConsentGranted] = useState(false);
  const [identificationStatusMsg, setIdentificationStatusMsg] = useState<string | null>(
    null
  );
  const [applyingOnlineFont, setApplyingOnlineFont] = useState<string | null>(null);

  const selectedItem = pageState?.textItems.find((t) => t.id === selectedTextId);

  // Verify that the selected font family is actually loaded and rendered
  useEffect(() => {
    if (!selectedItem) return;
    let cancelled = false;
    const fam = selectedItem.fontFamily || 'Times New Roman';
    const weight = selectedItem.fontWeight || 'normal';
    const style = selectedItem.fontStyle || 'normal';

    setFontLoading(true);
    void ensureFontLoaded(fam, weight, style, selectedItem.estimatedFontSize || 16).then(
      (ok) => {
        if (!cancelled) {
          setFontVerified(ok || isFontFamilyVerified(fam, weight, style));
          setFontLoading(false);
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [
    selectedItem?.id,
    selectedItem?.fontFamily,
    selectedItem?.fontWeight,
    selectedItem?.fontStyle,
    selectedItem?.estimatedFontSize,
  ]);

  if (!document || !pageState) return null;

  const activePatch = selectedItem
    ? pageState.restorationPatches.find((p) => p.textId === selectedItem.id)
    : undefined;

  const activeRange =
    selectedItem && textSelectionRange?.textId === selectedItem.id
      ? textSelectionRange
      : null;

  const selFormat = selectedItem
    ? getSelectionFormattingState(selectedItem, activeRange?.start, activeRange?.end)
    : null;
  const hasPortionSelection = Boolean(selFormat?.hasRangeSelection);
  const activeFontFamily =
    hasPortionSelection && selFormat
      ? selFormat.fontFamily
      : selectedItem?.fontFamily || 'Times New Roman';
  const activeFontSizeValue = selectedItem
    ? selectedItem.pdfFontSizePt !== undefined
      ? hasPortionSelection && selFormat?.pdfFontSizePt !== undefined
        ? selFormat.pdfFontSizePt
        : selectedItem.pdfFontSizePt
      : hasPortionSelection && selFormat
        ? selFormat.fontSize
        : selectedItem.estimatedFontSize
    : 16;
  const activeColorValue =
    hasPortionSelection && selFormat
      ? selFormat.color
      : selectedItem?.estimatedColor || '#000000';

  const wordTokens: Array<{ word: string; start: number; end: number }> = [];
  if (selectedItem?.text) {
    const tokenRegex = /\S+/g;
    let tokMatch: RegExpExecArray | null;
    while ((tokMatch = tokenRegex.exec(selectedItem.text)) !== null) {
      wordTokens.push({
        word: tokMatch[0],
        start: tokMatch.index,
        end: tokMatch.index + tokMatch[0].length,
      });
    }
  }

  const syncTextareaSelection = () => {
    const el = textareaRef.current;
    if (!el || !selectedItem) return;
    const s = Math.min(el.selectionStart ?? 0, el.selectionEnd ?? 0);
    const e = Math.max(el.selectionStart ?? 0, el.selectionEnd ?? 0);
    setTextSelectionRange({
      textId: selectedItem.id,
      start: s,
      end: e,
    });
  };

  const handleRunBackgroundRestoration = async (recordHistory = false) => {
    if (!selectedItem || !document) return;
    setLocalError(null);
    setIsRestoring(true);

    try {
      const res = await restoreTextBackground({
        fileId: document.fileId,
        pageNumber: currentPage,
        textId: selectedItem.id,
        bbox: selectedItem.bbox,
        docWidth: pageState.docWidth,
        docHeight: pageState.docHeight,
        mode: inpaintMode,
        expandPx,
        dilationRadius: 3,
        pageImageDataUrl:
          document.format === 'pdf' ? pageState.baseImageDataUrl || undefined : undefined,
      });

      addRestorationPatch(currentPage, res.patch, recordHistory);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Background restoration failed.'
      );
    } finally {
      setIsRestoring(false);
    }
  };

  const handleSearchOnlineRepositories = async (
    queryOverride?: string,
    catOverride?: '' | 'sans-serif' | 'serif' | 'monospace'
  ) => {
    setOnlineSearchLoading(true);
    setLocalError(null);
    try {
      const q = queryOverride !== undefined ? queryOverride : onlineSearchQuery;
      const cat = catOverride !== undefined ? catOverride : onlineSearchCategory;
      const res = await searchOnlineFonts({
        query: q,
        category: cat || undefined,
        limit: 10,
      });
      setOnlineCandidates(res.candidates);
      for (const c of res.candidates.slice(0, 6)) {
        void ensureFontLoaded(c.family, 'normal', 'normal', 14);
      }
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Online font search failed.'
      );
    } finally {
      setOnlineSearchLoading(false);
    }
  };

  const handleIdentifyFontFromRegion = async () => {
    if (!selectedItem || !document) return;
    setOnlineSearchLoading(true);
    setLocalError(null);
    setIdentificationStatusMsg(null);
    try {
      const res = await identifyRegionFontOnline({
        fileId: document.fileId,
        pageNumber: currentPage,
        bbox: selectedItem.bbox,
        docWidth: pageState.docWidth,
        docHeight: pageState.docHeight,
        pageImageDataUrl:
          document.format === 'pdf' ? pageState.baseImageDataUrl || undefined : undefined,
        text: selectedItem.text,
        mode: whatFontIsMode,
        userConsentGranted: externalConsentGranted,
      });
      setOnlineCandidates(res.candidates);
      setIdentificationStatusMsg(res.statusMessage);
      for (const c of res.candidates.slice(0, 6)) {
        void ensureFontLoaded(c.family, 'normal', 'normal', 14);
      }
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Font identification failed.'
      );
    } finally {
      setOnlineSearchLoading(false);
    }
  };

  const handleApplyOnlineCandidate = async (candidate: OnlineFontCandidate) => {
    if (!selectedItem) return;
    if (!candidate.licensePermitted) {
      setLocalError(
        `Font "${candidate.family}" cannot be loaded because its license (${candidate.license}) is not permitted.`
      );
      return;
    }

    setApplyingOnlineFont(candidate.family);
    setLocalError(null);
    try {
      const variants = await discoverOnlineFontVariants(candidate.family);
      await Promise.all([
        registerVerifiedOnlineFontRecord(variants.regular),
        registerVerifiedOnlineFontRecord(variants.bold),
        registerVerifiedOnlineFontRecord(variants.italic),
      ]);
      const loaded = await ensureFontLoaded(
        candidate.family,
        selectedItem.fontWeight || 'normal',
        selectedItem.fontStyle || 'normal',
        selectedItem.estimatedFontSize || 16
      );
      setFontVerified(loaded || isFontFamilyVerified(candidate.family));

      if (hasPortionSelection && activeRange) {
        applyStylePatchToSelection(
          selectedItem.id,
          { fontFamily: candidate.family },
          activeRange
        );
      } else {
        updateTextItem(
          selectedItem.id,
          {
            fontFamily: candidate.family,
            fontIdentification: {
              priority: candidate.isExactMatch ? 2 : 4,
              confidence: candidate.isExactMatch
                ? 'Verified Match'
                : candidate.confidenceLabel,
              confidenceScore: candidate.similarityScore,
              detectedFontName:
                selectedItem.fontIdentification?.detectedFontName || candidate.family,
              resolvedFontFamily: candidate.family,
              fontCategory: candidate.category,
              fontWeight: selectedItem.fontWeight || 'normal',
              fontStyle: selectedItem.fontStyle || 'normal',
              source:
                candidate.repositoryProvider === 'fontsource'
                  ? 'online-fontsource'
                  : 'online-google-fonts',
              isExactFamilyMatch: candidate.isExactMatch,
              isEmbeddedResource: false,
              isSubsetResource: false,
              onlineCssUrl: candidate.cssUrl,
              alternatives: onlineCandidates
                .map((c) => c.family)
                .filter((f) => f !== candidate.family)
                .slice(0, 4),
              notes: candidate.notes,
            },
          },
          true
        );
      }

      if (
        selectedItem.source !== 'user' &&
        !selectedItem.isRestored &&
        !isRestoring
      ) {
        void handleRunBackgroundRestoration(false);
      }
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : `Failed to load online font "${candidate.family}".`
      );
    } finally {
      setApplyingOnlineFont(null);
    }
  };

  const handleAnalyzeStyle = async () => {
    if (!selectedItem || !document) return;
    setLocalError(null);
    setIsAnalyzingStyle(true);

    try {
      const res = await analyzeTextRegionStyle({
        fileId: document.fileId,
        pageNumber: currentPage,
        bbox: selectedItem.bbox,
        docWidth: pageState.docWidth,
        docHeight: pageState.docHeight,
        pageImageDataUrl:
          document.format === 'pdf' ? pageState.baseImageDataUrl || undefined : undefined,
      });

      updateTextItem(
        selectedItem.id,
        {
          estimatedFontSize:
            selectedItem.source === 'pdf-native' && selectedItem.originalFontSize
              ? selectedItem.originalFontSize
              : res.style.estimatedFontSize,
          estimatedColor: res.style.estimatedColor,
          estimatedBackgroundColor: res.style.estimatedBackgroundColor,
          fontFamily:
            selectedItem.source === 'pdf-native'
              ? selectedItem.fontFamily
              : res.style.fontFamily,
          ...(selectedItem.styleRuns && selectedItem.styleRuns.length > 0
            ? {}
            : {
                fontWeight: res.style.fontWeight,
                fontStyle: res.style.fontStyle,
              }),
        },
        true
      );
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Style analysis failed.'
      );
    } finally {
      setIsAnalyzingStyle(false);
    }
  };

  const handleFormatButtonClick = (format: 'bold' | 'italic' | 'underline') => {
    if (!selectedItem) return;
    setLocalError(null);

    let applied = false;
    if (hasPortionSelection && activeRange) {
      applied = applyTextRangeFormatting(selectedItem.id, format, activeRange);
    } else {
      if (format === 'bold') {
        const nextW = selFormat?.bold === 'all' ? 'normal' : 'bold';
        updateTextItem(selectedItem.id, { fontWeight: nextW }, true);
        applied = true;
      } else if (format === 'italic') {
        const nextS = selFormat?.italic === 'all' ? 'normal' : 'italic';
        updateTextItem(selectedItem.id, { fontStyle: nextS }, true);
        applied = true;
      } else if (format === 'underline') {
        const nextU = selFormat?.underline !== 'all';
        updateTextItem(selectedItem.id, { underline: nextU }, true);
        applied = true;
      }
    }

    if (
      applied &&
      selectedItem.source !== 'user' &&
      !selectedItem.isRestored &&
      !isRestoring
    ) {
      void handleRunBackgroundRestoration();
    }
  };

  const formatBtnClass = (state: 'all' | 'none' | 'mixed' | undefined) => {
    if (state === 'all') {
      return 'bg-indigo-600 text-white shadow-2xs';
    }
    if (state === 'mixed') {
      return 'bg-amber-50 text-amber-800 ring-1 ring-amber-300';
    }
    return 'text-slate-600 hover:text-slate-900 hover:bg-white/60';
  };

  const isManualFontChange =
    selectedItem?.originalTypography &&
    selectedItem.fontFamily !== selectedItem.originalTypography.originalFontFamily;

  return (
    <aside
      className={`${
        isOpenMobile
          ? 'fixed inset-y-14 right-0 z-30 w-80 shadow-xl'
          : 'hidden lg:flex w-80'
      } bg-white border-l border-slate-200 flex-col shrink-0 select-none overflow-y-auto`}
    >
      {!selectedItem ? (
        <div className="flex-1 p-6 flex flex-col items-center justify-center text-center text-slate-500 space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400">
            <Sliders className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-800">
              No Text Selected
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">
              Click any text region on the canvas to edit content, format selected words, or change typography.
            </p>
          </div>

          {pageState.fonts && pageState.fonts.length > 0 && (
            <div className="w-full mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200 text-left space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <FileCode2 className="w-3.5 h-3.5 text-indigo-600" />
                <span>Embedded PDF Fonts (Page {currentPage})</span>
              </div>
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {pageState.fonts.map((f) => (
                  <div
                    key={f.resourceKey}
                    className="p-2 rounded-lg bg-white border border-slate-200/80 text-[11px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-slate-800 truncate" title={f.rawBaseFont}>
                        {f.cleanFontName}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        {f.matchedFamily}
                      </p>
                    </div>
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-mono shrink-0 bg-slate-100 text-slate-700">
                      {f.isSubset ? 'Subset' : f.isEmbedded ? 'Embedded' : 'Standard'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-4 space-y-4 text-xs">
          {/* Header & Copy / Delete Actions */}
          <div className="flex items-center justify-between pb-2.5 border-b border-slate-200">
            <span className="text-xs font-semibold text-slate-700">
              {selectedItem.source === 'pdf-native'
                ? 'Native PDF Text'
                : selectedItem.source === 'user'
                  ? 'Added Text'
                  : 'Text Region'}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => duplicateTextItem(selectedItem.id)}
                className="p-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Duplicate Text (Ctrl+D)"
                aria-label="Duplicate Text"
              >
                <Copy className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onDeleteSelectedText(selectedItem.id)}
                className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                title="Delete Text (Del)"
                aria-label="Delete Text Content"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>

          {localError && (
            <div
              role="alert"
              className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-700 flex items-start gap-2 text-[11px]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{localError}</span>
            </div>
          )}

          {statusMessage && (
            <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 flex items-center justify-between gap-2 text-[11px]">
              <span>{statusMessage}</span>
              <button
                type="button"
                onClick={() => setStatusMessage(null)}
                className="text-[10px] font-medium underline shrink-0 cursor-pointer"
              >
                OK
              </button>
            </div>
          )}

          {/* 1. Text Content, Edit Scope (Full Line vs Specific Portion) & Reset */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="inspector-text-content" className="font-semibold text-slate-700">
                Text Content
              </label>
              <div className="flex items-center gap-2">
                {selectedItem.originalText !== selectedItem.text && (
                  <button
                    type="button"
                    onClick={() => {
                      const origRuns = selectedItem.originalTypography?.originalStyleRuns?.map(
                        (r) => ({
                          ...r,
                          fontFamily: selectedItem.fontFamily,
                          fontSize: selectedItem.estimatedFontSize,
                          ...(selectedItem.pdfFontSizePt !== undefined
                            ? { pdfFontSizePt: selectedItem.pdfFontSizePt }
                            : {}),
                          color: selectedItem.estimatedColor,
                        })
                      );
                      updateTextItem(
                        selectedItem.id,
                        {
                          text: selectedItem.originalText,
                          styleRuns: origRuns,
                        },
                        true
                      );
                    }}
                    className="text-[11px] text-indigo-600 hover:underline cursor-pointer"
                  >
                    Reset to original
                  </button>
                )}
              </div>
            </div>

            {/* Editing Scope Toggle: Full Line vs Specific Portion */}
            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[11px]">
              <button
                type="button"
                onClick={() => setTextSelectionRange(null)}
                className={`flex-1 py-1 px-2 rounded-md font-medium transition-colors cursor-pointer ${
                  !hasPortionSelection
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Full Line
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!hasPortionSelection && wordTokens.length > 0) {
                    const firstTok = wordTokens[0];
                    setTextSelectionRange({
                      textId: selectedItem.id,
                      start: firstTok.start,
                      end: firstTok.end,
                    });
                  }
                }}
                className={`flex-1 py-1 px-2 rounded-md font-medium transition-colors cursor-pointer ${
                  hasPortionSelection
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Specific Portion
              </button>
            </div>

            {/* Quick Word / Portion Selector Chips */}
            {wordTokens.length > 1 && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span>Click word to edit portion (Shift+click for multi-word):</span>
                </div>
                <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto p-1.5 rounded-lg bg-slate-50 border border-slate-200/80">
                  {wordTokens.map((tok, idx) => {
                    const isSelectedTok =
                      Boolean(activeRange) &&
                      tok.start >= (activeRange?.start ?? 0) &&
                      tok.end <= (activeRange?.end ?? 0) &&
                      (activeRange?.end ?? 0) > (activeRange?.start ?? 0);

                    return (
                      <button
                        key={`${tok.start}-${idx}`}
                        type="button"
                        onClick={(ev) => {
                          if (ev.shiftKey && activeRange && activeRange.end > activeRange.start) {
                            setTextSelectionRange({
                              textId: selectedItem.id,
                              start: Math.min(activeRange.start, tok.start),
                              end: Math.max(activeRange.end, tok.end),
                            });
                          } else {
                            setTextSelectionRange({
                              textId: selectedItem.id,
                              start: tok.start,
                              end: tok.end,
                            });
                          }
                        }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors cursor-pointer border ${
                          isSelectedTok
                            ? 'bg-indigo-600 border-indigo-600 text-white font-semibold'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300 hover:text-indigo-700'
                        }`}
                      >
                        {tok.word}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Dedicated Specific Portion Inline Editor & Detach Button */}
            {hasPortionSelection && selFormat && activeRange && (
              <div className="p-2 rounded-xl bg-indigo-50/70 border border-indigo-200/90 space-y-1.5">
                <div className="flex items-center justify-between gap-1">
                  <label
                    htmlFor="inspector-portion-text"
                    className="text-[10px] font-semibold text-indigo-800"
                  >
                    Selected Portion [{selFormat.start}..{selFormat.end}]
                  </label>
                  {!(selFormat.start === 0 && selFormat.end === selectedItem.text.length) && (
                    <button
                      type="button"
                      onClick={() => {
                        const detached = splitTextPortion(selectedItem.id, activeRange);
                        if (
                          detached &&
                          selectedItem.source !== 'user' &&
                          !selectedItem.isRestored &&
                          !isRestoring
                        ) {
                          void handleRunBackgroundRestoration(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-[10px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                      title="Detach this selected portion into its own independent text box at exact position"
                    >
                      <Scissors className="w-2.5 h-2.5" />
                      <span>Detach Portion</span>
                    </button>
                  )}
                </div>
                <input
                  id="inspector-portion-text"
                  type="text"
                  value={selectedItem.text.slice(selFormat.start, selFormat.end)}
                  onFocus={() => commitHistoryTransaction()}
                  onBlur={() => commitHistoryTransaction()}
                  onChange={(e) => {
                    const nextPortion = e.target.value;
                    replaceTextPortion(selectedItem.id, activeRange, nextPortion, false);
                    if (
                      selectedItem.source !== 'user' &&
                      !selectedItem.isRestored &&
                      !isRestoring
                    ) {
                      void handleRunBackgroundRestoration(false);
                    }
                  }}
                  placeholder="Edit selected portion only..."
                  className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-indigo-600"
                />
              </div>
            )}

            <textarea
              ref={textareaRef}
              id="inspector-text-content"
              rows={2}
              value={selectedItem.text}
              onFocus={() => {
                commitHistoryTransaction();
                syncTextareaSelection();
              }}
              onBlur={() => {
                commitHistoryTransaction();
              }}
              onSelect={syncTextareaSelection}
              onKeyUp={syncTextareaSelection}
              onMouseUp={syncTextareaSelection}
              onChange={(e) => {
                const nextVal = e.target.value;
                updateTextItem(selectedItem.id, { text: nextVal }, false);
                syncTextareaSelection();
                if (
                  nextVal !== selectedItem.originalText &&
                  selectedItem.source !== 'user' &&
                  !selectedItem.isRestored &&
                  !isRestoring
                ) {
                  void handleRunBackgroundRestoration(false);
                }
              }}
              placeholder="Enter full line text..."
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
            />
          </div>

          {/* 2. Font Family, Match Source Style & Find Fonts Online */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <label htmlFor="inspector-font-family" className="font-semibold text-slate-700">
                Font Family
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextOpen = !onlineFontsOpen;
                    setOnlineFontsOpen(nextOpen);
                    if (nextOpen && onlineCandidates.length === 0) {
                      void handleSearchOnlineRepositories('', '');
                    }
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-700 cursor-pointer"
                  title="Search Google Fonts & Fontsource or identify fonts online"
                >
                  <Globe className="w-3 h-3" />
                  <span>Find Fonts Online</span>
                </button>
                {selectedItem.source !== 'user' && (
                  <button
                    type="button"
                    disabled={isAnalyzingStyle}
                    onClick={() => void handleAnalyzeStyle()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    title="Re-detect source font and color from document pixels"
                  >
                    {isAnalyzingStyle ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                    <span>Match Source Style</span>
                  </button>
                )}
              </div>
            </div>

            <select
              id="inspector-font-family"
              value={activeFontFamily}
              onChange={(e) => {
                const nextFont = e.target.value;
                void ensureFontLoaded(
                  nextFont,
                  selectedItem.fontWeight || 'normal',
                  selectedItem.fontStyle || 'normal',
                  selectedItem.estimatedFontSize || 16
                ).then((ok) => {
                  setFontVerified(ok || isFontFamilyVerified(nextFont));
                });
                if (hasPortionSelection && activeRange) {
                  applyStylePatchToSelection(
                    selectedItem.id,
                    { fontFamily: nextFont },
                    activeRange
                  );
                } else {
                  updateTextItem(
                    selectedItem.id,
                    { fontFamily: nextFont },
                    true
                  );
                }
                if (
                  selectedItem.source !== 'user' &&
                  !selectedItem.isRestored &&
                  !isRestoring
                ) {
                  void handleRunBackgroundRestoration(false);
                }
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-indigo-500"
            >
              {Array.from(
                new Set([
                  activeFontFamily,
                  selectedItem.fontFamily,
                  ...getDynamicallyLoadedFontFamilies(),
                  ...SUPPORTED_FONT_FAMILIES,
                ])
              )
                .filter(Boolean)
                .map((font) => (
                  <option key={font} value={font} style={{ fontFamily: font }}>
                    {font}
                  </option>
                ))}
            </select>

            {/* Honest Font Verification & Match Status */}
            <div className="flex items-center justify-between text-[10px] text-slate-500 px-0.5">
              <span className="truncate">
                {selectedItem.source === 'pdf-native' ? (
                  isManualFontChange ? (
                    <>Manual Font: <strong className="text-slate-700">{selectedItem.fontFamily}</strong></>
                  ) : (
                    <>PDF Font: <strong className="text-slate-700">{selectedItem.rawFontName || selectedItem.fontFamily}</strong></>
                  )
                ) : selectedItem.source === 'ocr' ? (
                  isManualFontChange ? (
                    <>Selected Font: <strong className="text-slate-700">{selectedItem.fontFamily}</strong></>
                  ) : (
                    <>
                      Estimated Match ({selectedItem.fontIdentification?.confidence === 'Exact Match'
                        ? 'High Similarity'
                        : selectedItem.fontIdentification?.confidence || 'High Similarity'})
                    </>
                  )
                ) : (
                  <>Font: <strong className="text-slate-700">{selectedItem.fontFamily}</strong></>
                )}
              </span>
              <span
                className={`shrink-0 font-medium ${
                  fontLoading
                    ? 'text-slate-400'
                    : fontVerified
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                }`}
              >
                {fontLoading ? 'Loading...' : fontVerified ? '✓ Rendered' : 'Fallback Active'}
              </span>
            </div>

            {!fontLoading && !fontVerified && (
              <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[10px] flex items-center justify-between gap-2">
                <span>
                  Font &ldquo;{selectedItem.fontFamily}&rdquo; is unavailable locally.
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateTextItem(
                      selectedItem.id,
                      { fontFamily: getSuggestedFallbackFont(selectedItem.fontFamily) },
                      true
                    )
                  }
                  className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 font-semibold shrink-0 cursor-pointer"
                >
                  Use {getSuggestedFallbackFont(selectedItem.fontFamily)}
                </button>
              </div>
            )}

            {/* Find Fonts Online Panel (Repository Search + WhatFontIs Visual Identification) */}
            {onlineFontsOpen && (
              <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-indigo-200/80 space-y-2.5">
                <div className="flex items-center justify-between gap-1 bg-slate-200/70 p-0.5 rounded-lg text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setOnlineFontTab('search');
                      setIdentificationStatusMsg(null);
                      void handleSearchOnlineRepositories();
                    }}
                    className={`flex-1 py-1 px-2 rounded-md font-medium transition-colors cursor-pointer ${
                      onlineFontTab === 'search'
                        ? 'bg-white text-indigo-700 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Search Repositories
                  </button>
                  {selectedItem.source !== 'pdf-native' && (
                    <button
                      type="button"
                      onClick={() => setOnlineFontTab('identify')}
                      className={`flex-1 py-1 px-2 rounded-md font-medium transition-colors cursor-pointer ${
                        onlineFontTab === 'identify'
                          ? 'bg-white text-indigo-700 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Identify from Crop
                    </button>
                  )}
                </div>

                {onlineFontTab === 'search' ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                        <input
                          id="online-font-search-input"
                          type="text"
                          value={onlineSearchQuery}
                          onChange={(e) => setOnlineSearchQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleSearchOnlineRepositories(onlineSearchQuery);
                            }
                          }}
                          placeholder="Search Google Fonts / Fontsource (e.g. Lora, Fira Sans)..."
                          className="w-full rounded-lg border border-slate-200 bg-white pl-7 pr-2 py-1.5 text-[11px] text-slate-900 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={onlineSearchLoading}
                        onClick={() => void handleSearchOnlineRepositories(onlineSearchQuery)}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium cursor-pointer"
                      >
                        {onlineSearchLoading ? '...' : 'Find'}
                      </button>
                    </div>

                    <div className="flex items-center gap-1 text-[10px]">
                      {(
                        [
                          { id: '', label: 'All' },
                          { id: 'serif', label: 'Serif' },
                          { id: 'sans-serif', label: 'Sans' },
                          { id: 'monospace', label: 'Mono' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.label}
                          type="button"
                          onClick={() => {
                            setOnlineSearchCategory(cat.id);
                            void handleSearchOnlineRepositories(onlineSearchQuery, cat.id);
                          }}
                          className={`px-2 py-0.5 rounded-full border cursor-pointer ${
                            onlineSearchCategory === cat.id
                              ? 'bg-indigo-100 border-indigo-300 text-indigo-800 font-semibold'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600 font-medium">Recognition Mode:</span>
                      <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5">
                        {(['fast', 'pro'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setWhatFontIsMode(m)}
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase cursor-pointer ${
                              whatFontIsMode === m
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>

                    <label className="flex items-start gap-2 p-2 rounded-lg bg-white border border-slate-200 text-[10px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={externalConsentGranted}
                        onChange={(e) => setExternalConsentGranted(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-indigo-600"
                      />
                      <span>
                        I consent to sending a cropped image of the selected text region to the external WhatFontIs recognition API (when configured).
                      </span>
                    </label>

                    <button
                      type="button"
                      disabled={onlineSearchLoading}
                      onClick={() => void handleIdentifyFontFromRegion()}
                      className="w-full py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {onlineSearchLoading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>Identify Candidate Fonts ({whatFontIsMode.toUpperCase()})</span>
                    </button>

                    {identificationStatusMsg && (
                      <div className="p-2 rounded-lg bg-indigo-50/90 border border-indigo-200 text-[10px] text-indigo-900 leading-relaxed">
                        {identificationStatusMsg}
                      </div>
                    )}
                  </div>
                )}

                {/* Candidate Results List */}
                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
                  {onlineSearchLoading ? (
                    <div className="py-4 text-center text-slate-400 text-[11px] flex items-center justify-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Searching font repositories...</span>
                    </div>
                  ) : onlineCandidates.length === 0 ? (
                    <div className="py-3 text-center text-slate-500 text-[10px]">
                      No matching open-licensed fonts found for this query. Try another family name.
                    </div>
                  ) : (
                    onlineCandidates.map((cand) => {
                      const isCurrent =
                        selectedItem.fontFamily.toLowerCase() ===
                        cand.family.toLowerCase();
                      const isApplying = applyingOnlineFont === cand.family;
                      const previewSample =
                        (selectedItem.text || 'Sample AaBbCc 123').slice(0, 28);

                      return (
                        <div
                          key={cand.family}
                          className="p-2 rounded-lg bg-white border border-slate-200/90 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-slate-800 text-[11px] truncate">
                                  {cand.family}
                                </span>
                                <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[9px] uppercase">
                                  {cand.repositoryProvider === 'fontsource'
                                    ? 'Fontsource'
                                    : cand.repositoryProvider === 'system'
                                      ? 'System'
                                      : 'Google Fonts'}
                                </span>
                              </div>
                              <p
                                className="text-xs text-slate-700 truncate mt-0.5"
                                style={{ fontFamily: `"${cand.family}", ${cand.category}` }}
                              >
                                {previewSample}
                              </p>
                            </div>

                            <button
                              type="button"
                              disabled={isApplying || isCurrent}
                              onClick={() => void handleApplyOnlineCandidate(cand)}
                              className={`px-2.5 py-1 rounded-md text-[10px] font-semibold shrink-0 cursor-pointer transition-colors ${
                                isCurrent
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                              }`}
                            >
                              {isApplying
                                ? 'Loading...'
                                : isCurrent
                                  ? 'Active'
                                  : 'Apply'}
                            </button>
                          </div>

                          <div className="flex items-center justify-between text-[9px] text-slate-500 pt-0.5 border-t border-slate-100">
                            <span>
                              {cand.matchType === 'visual-similarity' ? (
                                <>
                                  Visual Similarity: <strong>{Math.round(cand.similarityScore * 100)}%</strong> (Estimate)
                                </>
                              ) : cand.isExactMatch ? (
                                <strong className="text-emerald-700">Exact Family Match</strong>
                              ) : (
                                <>Weights: {cand.weights.join(', ')}</>
                              )}
                            </span>
                            <span className="inline-flex items-center gap-0.5 text-emerald-700 font-medium">
                              <ShieldCheck className="w-2.5 h-2.5" />
                              {cand.license}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 3. Font Size, Character-Range / Full-Line Bold/Italic/Underline & Alignment */}
          <div className="flex items-end gap-2">
            <div className="w-20">
              <label htmlFor="inspector-font-size" className="block text-[10px] text-slate-500 mb-1">
                {selectedItem.pdfFontSizePt !== undefined ? 'Size (pt)' : 'Size (px)'}
                {hasPortionSelection ? ' *' : ''}
              </label>
              <input
                id="inspector-font-size"
                type="number"
                min={4}
                max={300}
                value={isSizeInputFocused ? sizeInputDraft : activeFontSizeValue}
                onFocus={() => {
                  setIsSizeInputFocused(true);
                  setSizeInputDraft(String(activeFontSizeValue));
                }}
                onBlur={() => {
                  setIsSizeInputFocused(false);
                  const parsed = Number(sizeInputDraft);
                  if (!Number.isNaN(parsed) && parsed > 0) {
                    const clamped = Math.max(4, Math.min(300, parsed));
                    if (hasPortionSelection && activeRange) {
                      applyStylePatchToSelection(
                        selectedItem.id,
                        selectedItem.pdfFontSizePt !== undefined
                          ? { pdfFontSizePt: clamped }
                          : { fontSize: clamped },
                        activeRange
                      );
                    } else if (selectedItem.pdfFontSizePt !== undefined) {
                      updateTextItem(selectedItem.id, { pdfFontSizePt: clamped }, true);
                    } else {
                      updateTextItem(selectedItem.id, { estimatedFontSize: clamped }, true);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    (e.target as HTMLInputElement).blur();
                  }
                }}
                onChange={(e) => {
                  const raw = e.target.value;
                  setSizeInputDraft(raw);
                  const parsed = Number(raw);
                  if (raw.trim() === '' || Number.isNaN(parsed) || parsed < 4 || parsed > 300) {
                    return;
                  }
                  if (hasPortionSelection && activeRange) {
                    applyStylePatchToSelection(
                      selectedItem.id,
                      selectedItem.pdfFontSizePt !== undefined
                        ? { pdfFontSizePt: parsed }
                        : { fontSize: parsed },
                      activeRange
                    );
                  } else if (selectedItem.pdfFontSizePt !== undefined) {
                    updateTextItem(selectedItem.id, { pdfFontSizePt: parsed }, true);
                  } else {
                    updateTextItem(selectedItem.id, { estimatedFontSize: parsed }, true);
                  }
                  if (
                    selectedItem.source !== 'user' &&
                    !selectedItem.isRestored &&
                    !isRestoring
                  ) {
                    void handleRunBackgroundRestoration();
                  }
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-mono text-slate-900"
              />
            </div>

            <div>
              <span className="block text-[10px] text-slate-500 mb-1">
                Format {selFormat?.bold === 'mixed' || selFormat?.italic === 'mixed' || selFormat?.underline === 'mixed' ? '(Mixed)' : ''}
              </span>
              <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleFormatButtonClick('bold')}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer relative ${formatBtnClass(
                    selFormat?.bold
                  )}`}
                  title={
                    selFormat?.bold === 'mixed'
                      ? 'Bold (Mixed in selection — click or press Ctrl+B to apply Bold to selected text)'
                      : 'Bold selected text (Ctrl+B)'
                  }
                  aria-label="Bold"
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleFormatButtonClick('italic')}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer relative ${formatBtnClass(
                    selFormat?.italic
                  )}`}
                  title={
                    selFormat?.italic === 'mixed'
                      ? 'Italic (Mixed in selection — click or press Ctrl+I to apply Italic to selected text)'
                      : 'Italic selected text (Ctrl+I)'
                  }
                  aria-label="Italic"
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleFormatButtonClick('underline')}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer relative ${formatBtnClass(
                    selFormat?.underline
                  )}`}
                  title={
                    selFormat?.underline === 'mixed'
                      ? 'Underline (Mixed in selection — click or press Ctrl+U to apply Underline to selected text)'
                      : 'Underline selected text (Ctrl+U)'
                  }
                  aria-label="Underline"
                >
                  <Underline className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div>
              <span className="block text-[10px] text-slate-500 mb-1">Align</span>
              <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                {(['left', 'center', 'right'] as const).map((align) => (
                  <button
                    key={align}
                    type="button"
                    onClick={() =>
                      updateTextItem(selectedItem.id, { textAlign: align }, true)
                    }
                    className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                      selectedItem.textAlign === align
                        ? 'bg-white text-indigo-600 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                    title={`Align ${align}`}
                    aria-label={`Align ${align}`}
                  >
                    {align === 'left' && <AlignLeft className="w-3.5 h-3.5" />}
                    {align === 'center' && <AlignCenter className="w-3.5 h-3.5" />}
                    {align === 'right' && <AlignRight className="w-3.5 h-3.5" />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 4. Text Color */}
          <div>
            <label htmlFor="inspector-text-color" className="block font-semibold text-slate-700 mb-1">
              Text Color {hasPortionSelection ? '(Selected Portion)' : ''}
            </label>
            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg p-1.5">
              <input
                id="inspector-text-color"
                type="color"
                value={/^#[0-9a-fA-F]{6}$/.test(activeColorValue) ? activeColorValue : '#000000'}
                onChange={(e) => {
                  if (hasPortionSelection && activeRange) {
                    applyStylePatchToSelection(
                      selectedItem.id,
                      { color: e.target.value },
                      activeRange
                    );
                  } else {
                    updateTextItem(
                      selectedItem.id,
                      { estimatedColor: e.target.value },
                      true
                    );
                  }
                  if (
                    selectedItem.source !== 'user' &&
                    !selectedItem.isRestored &&
                    !isRestoring
                  ) {
                    void handleRunBackgroundRestoration();
                  }
                }}
                className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent"
              />
              <input
                type="text"
                aria-label="Text Color Hex"
                value={activeColorValue}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^#[0-9a-fA-F]{0,6}$/.test(val)) {
                    if (hasPortionSelection && activeRange && val.length === 7) {
                      applyStylePatchToSelection(
                        selectedItem.id,
                        { color: val },
                        activeRange
                      );
                    } else if (!hasPortionSelection) {
                      updateTextItem(selectedItem.id, { estimatedColor: val }, true);
                    }
                  }
                }}
                className="w-full font-mono text-xs text-slate-800 bg-transparent focus:outline-none"
              />
            </div>
          </div>

          {/* 5. Compact Background Restoration Section */}
          {selectedItem.source !== 'user' && (
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/90 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700 flex items-center gap-1.5 text-[11px]">
                  <Wand2 className="w-3.5 h-3.5 text-indigo-600" />
                  Background Restoration
                </span>
                {activePatch && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700">
                    <CheckCircle2 className="w-3 h-3" />
                    Restored
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  id="inpaint-mode-select"
                  aria-label="Restoration Method"
                  value={inpaintMode}
                  onChange={(e) =>
                    setInpaintMode(
                      e.target.value as 'auto' | 'solid' | 'textured' | 'external_ai'
                    )
                  }
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-[11px] text-slate-800"
                >
                  <option value="auto">Auto</option>
                  <option value="solid">Solid</option>
                  <option value="textured">Textured</option>
                  <option value="external_ai">
                    AI {serverConfig?.providers.externalAiInpaintAvailable ? '' : '(Key)'}
                  </option>
                </select>

                <button
                  type="button"
                  disabled={isRestoring}
                  onClick={() => void handleRunBackgroundRestoration(true)}
                  className="flex-1 py-1.5 px-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                >
                  {isRestoring ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  <span>{activePatch ? 'Retry Restoration' : 'Restore Background'}</span>
                </button>

                {activePatch && (
                  <button
                    type="button"
                    onClick={() => removeRestorationPatch(currentPage, activePatch.id)}
                    className="py-1.5 px-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                    title="Undo background restoration"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Undo</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 6. Collapsed Advanced Settings Section */}
          <div className="pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="w-full py-1.5 flex items-center justify-between text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              aria-expanded={advancedOpen}
            >
              <span>Advanced Settings</span>
              {advancedOpen ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {advancedOpen && (
              <div className="mt-3 space-y-3.5">
                {/* Similar Font Suggestions */}
                {selectedItem.similarFonts && selectedItem.similarFonts.length > 0 && (
                  <div className="space-y-1">
                    <span className="block text-[10px] font-medium text-slate-500">
                      Similar Font Suggestions
                    </span>
                    <div className="flex items-center flex-wrap gap-1">
                      {selectedItem.similarFonts.map((simFont) => (
                        <button
                          key={simFont}
                          type="button"
                          onClick={() => {
                            if (hasPortionSelection && activeRange) {
                              applyStylePatchToSelection(
                                selectedItem.id,
                                { fontFamily: simFont },
                                activeRange
                              );
                            } else {
                              updateTextItem(selectedItem.id, { fontFamily: simFont }, true);
                            }
                          }}
                          className={`px-2 py-0.5 rounded-md text-[10px] border transition-colors cursor-pointer ${
                            activeFontFamily === simFont
                              ? 'bg-indigo-50 border-indigo-300 text-indigo-700 font-semibold'
                              : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {simFont}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Character Spacing & Line Height */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <label htmlFor="inspector-letter-spacing" className="text-slate-600 font-medium">
                        Char Spacing
                      </label>
                      <span className="font-mono text-slate-800">
                        {selectedItem.letterSpacing}px
                      </span>
                    </div>
                    <input
                      id="inspector-letter-spacing"
                      type="range"
                      min={-4}
                      max={20}
                      step={0.5}
                      value={selectedItem.letterSpacing}
                      onMouseUp={() => commitHistoryTransaction()}
                      onChange={(e) =>
                        updateTextItem(
                          selectedItem.id,
                          { letterSpacing: Number(e.target.value) },
                          true
                        )
                      }
                      className="w-full"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <label htmlFor="inspector-line-height" className="text-slate-600 font-medium">
                        Line Height
                      </label>
                      <span className="font-mono text-slate-800">
                        {selectedItem.lineHeight.toFixed(2)}
                      </span>
                    </div>
                    <input
                      id="inspector-line-height"
                      type="range"
                      min={0.8}
                      max={2.5}
                      step={0.05}
                      value={selectedItem.lineHeight}
                      onMouseUp={() => commitHistoryTransaction()}
                      onChange={(e) =>
                        updateTextItem(
                          selectedItem.id,
                          { lineHeight: Number(e.target.value) },
                          true
                        )
                      }
                      className="w-full"
                    />
                  </div>
                </div>

                {/* Opacity & Rotation */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <label htmlFor="inspector-opacity" className="text-slate-600 font-medium">
                        Opacity
                      </label>
                      <span className="font-mono text-slate-800">
                        {Math.round((selectedItem.opacity ?? 1) * 100)}%
                      </span>
                    </div>
                    <input
                      id="inspector-opacity"
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={selectedItem.opacity ?? 1}
                      onMouseUp={() => commitHistoryTransaction()}
                      onChange={(e) =>
                        updateTextItem(
                          selectedItem.id,
                          { opacity: Number(e.target.value) },
                          true
                        )
                      }
                      className="w-full"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px] mb-1">
                      <label htmlFor="inspector-rotation" className="text-slate-600 font-medium">
                        Rotation
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          updateTextItem(selectedItem.id, { rotation: 0 }, true)
                        }
                        className="font-mono text-indigo-600 hover:underline cursor-pointer"
                        title="Click to reset rotation to 0°"
                      >
                        {Math.round(selectedItem.rotation || 0)}°
                      </button>
                    </div>
                    <input
                      id="inspector-rotation"
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={selectedItem.rotation || 0}
                      onMouseUp={() => commitHistoryTransaction()}
                      onChange={(e) =>
                        updateTextItem(
                          selectedItem.id,
                          { rotation: Number(e.target.value) },
                          true
                        )
                      }
                      className="w-full"
                    />
                  </div>
                </div>

                {/* Position & Dimensions */}
                <div className="space-y-1.5">
                  <span className="block text-[10px] font-medium text-slate-500">
                    Position &amp; Dimensions (px)
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                      <label htmlFor="pos-x-input" className="text-slate-400 font-mono text-[11px]">
                        X
                      </label>
                      <input
                        id="pos-x-input"
                        type="number"
                        value={Math.round(selectedItem.x)}
                        onChange={(e) =>
                          updateTextItem(
                            selectedItem.id,
                            { x: Number(e.target.value) || 0 },
                            true
                          )
                        }
                        className="w-16 text-right font-mono text-xs text-slate-800 bg-transparent focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                      <label htmlFor="pos-y-input" className="text-slate-400 font-mono text-[11px]">
                        Y
                      </label>
                      <input
                        id="pos-y-input"
                        type="number"
                        value={Math.round(selectedItem.y)}
                        onChange={(e) =>
                          updateTextItem(
                            selectedItem.id,
                            { y: Number(e.target.value) || 0 },
                            true
                          )
                        }
                        className="w-16 text-right font-mono text-xs text-slate-800 bg-transparent focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                      <label htmlFor="dim-w-input" className="text-slate-400 font-mono text-[11px]">
                        W
                      </label>
                      <input
                        id="dim-w-input"
                        type="number"
                        min={10}
                        value={Math.round(selectedItem.width)}
                        onChange={(e) =>
                          updateTextItem(
                            selectedItem.id,
                            { width: Math.max(10, Number(e.target.value) || 40) },
                            true
                          )
                        }
                        className="w-16 text-right font-mono text-xs text-slate-800 bg-transparent focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                      <label htmlFor="dim-h-input" className="text-slate-400 font-mono text-[11px]">
                        H
                      </label>
                      <input
                        id="dim-h-input"
                        type="number"
                        min={10}
                        value={Math.round(selectedItem.height)}
                        onChange={(e) =>
                          updateTextItem(
                            selectedItem.id,
                            { height: Math.max(10, Number(e.target.value) || 20) },
                            true
                          )
                        }
                        className="w-16 text-right font-mono text-xs text-slate-800 bg-transparent focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Mask Padding & Region Metadata */}
                {selectedItem.source !== 'user' && (
                  <div className="space-y-2 pt-1 border-t border-slate-100">
                    <div className="flex justify-between text-[11px]">
                      <label htmlFor="mask-expand-input" className="text-slate-500">
                        Restoration Mask Padding
                      </label>
                      <span className="font-mono text-slate-700">{expandPx}px</span>
                    </div>
                    <input
                      id="mask-expand-input"
                      type="range"
                      min={2}
                      max={24}
                      value={expandPx}
                      onChange={(e) => setExpandPx(Number(e.target.value))}
                      className="w-full"
                    />
                    {selectedItem.source === 'ocr' && (
                      <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                        <span>OCR Confidence</span>
                        <span>{Math.round(selectedItem.confidence)}%</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
