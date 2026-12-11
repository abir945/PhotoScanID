import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TopToolbar } from './TopToolbar';
import { LeftSidebar } from './LeftSidebar';
import { CenterCanvas } from './CenterCanvas';
import { RightSidebar } from './RightSidebar';
import { ExportDialog } from './ExportDialog';
import { useEditorStore } from '../store/useEditorStore';
import { computeFitWidthZoom, computeFitZoom } from '../utils/coordinates';
import {
  destroyActivePdfProxy,
  loadPdfDocumentProxy,
  PDF_DOCUMENT_RENDER_SCALE,
  PDF_THUMBNAIL_RENDER_SCALE,
  renderPdfPageToDataUrl,
} from '../services/pdfClient';
import { restoreTextBackground, runPageOcr } from '../services/api';

export const EditorLayout: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(false);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false);

  const document = useEditorStore((s) => s.document);
  const currentPage = useEditorStore((s) => s.currentPage);
  const pageState = useEditorStore((s) => s.pages[s.currentPage]);
  const setZoom = useEditorStore((s) => s.setZoom);
  const setPageBaseImage = useEditorStore((s) => s.setPageBaseImage);
  const setPageThumbnail = useEditorStore((s) => s.setPageThumbnail);
  const setPageOcrLoading = useEditorStore((s) => s.setPageOcrLoading);
  const setPageDetectedTexts = useEditorStore((s) => s.setPageDetectedTexts);
  const ocrLanguage = useEditorStore((s) => s.ocrLanguage);
  const ocrProvider = useEditorStore((s) => s.ocrProvider);
  const inpaintMode = useEditorStore((s) => s.inpaintMode);
  const setIsRestoring = useEditorStore((s) => s.setIsRestoring);
  const addRestorationPatch = useEditorStore((s) => s.addRestorationPatch);
  const deleteTextItem = useEditorStore((s) => s.deleteTextItem);
  const setErrorMessage = useEditorStore((s) => s.setErrorMessage);
  const errorMessage = useEditorStore((s) => s.errorMessage);

  const handleFitToScreen = useCallback(() => {
    if (!containerRef.current || !pageState) return;
    const rect = containerRef.current.getBoundingClientRect();
    const fit = computeFitZoom(
      pageState.docWidth,
      pageState.docHeight,
      rect.width,
      rect.height
    );
    setZoom(fit);
  // pageState object identity changes on every edit; subscribe to the scalar dims only
  }, [pageState?.docWidth, pageState?.docHeight, setZoom]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleFitToWidth = useCallback(() => {
    if (!containerRef.current || !pageState) return;
    const rect = containerRef.current.getBoundingClientRect();
    const fitW = computeFitWidthZoom(pageState.docWidth, rect.width);
    setZoom(fitW);
  }, [pageState?.docWidth, setZoom]);

  // Trigger Full-Page OCR or Native/Hybrid PDF Extraction
  const triggerPageTextDetection = useCallback(
    async (pageNumber: number, forceOcr = false, overrideDataUrl?: string, overrideW?: number, overrideH?: number) => {
      const state = useEditorStore.getState();
      const doc = state.document;
      const pState = state.pages[pageNumber];
      if (!doc || !pState || pState.ocrLoading) return;

      setPageOcrLoading(pageNumber, true);
      setErrorMessage(null);

      try {
        const targetW = overrideW || pState.docWidth;
        const targetH = overrideH || pState.docHeight;

        const res = await runPageOcr({
          fileId: doc.fileId,
          pageNumber,
          language: state.ocrLanguage,
          provider: state.ocrProvider,
          forceOcr,
          scale: doc.format === 'pdf' ? PDF_DOCUMENT_RENDER_SCALE : 1,
          docWidth: targetW,
          docHeight: targetH,
          pageImageDataUrl:
            doc.format === 'pdf'
              ? overrideDataUrl || pState.baseImageDataUrl || undefined
              : undefined,
        });

        setPageDetectedTexts(
          pageNumber,
          res.textItems,
          res.mode,
          res.provider,
          res.pageType,
          res.fonts
        );
      } catch (err) {
        setPageOcrLoading(pageNumber, false);
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to detect text on page.'
        );
      }
    },
    [setPageOcrLoading, setPageDetectedTexts, setErrorMessage]
  );

  // Quick 1-click background restoration
  const handleQuickRestoreText = useCallback(
    async (textId: string) => {
      const state = useEditorStore.getState();
      const doc = state.document;
      const pState = state.pages[state.currentPage];
      if (!doc || !pState) return;
      const item = pState.textItems.find((t) => t.id === textId);
      if (!item) return;

      setIsRestoring(true);
      setErrorMessage(null);

      try {
        const res = await restoreTextBackground({
          fileId: doc.fileId,
          pageNumber: state.currentPage,
          textId: item.id,
          bbox: item.bbox,
          docWidth: pState.docWidth,
          docHeight: pState.docHeight,
          mode: inpaintMode,
          expandPx: 8,
          dilationRadius: 3,
          pageImageDataUrl:
            doc.format === 'pdf' ? pState.baseImageDataUrl || undefined : undefined,
        });

        addRestorationPatch(state.currentPage, res.patch);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Background restoration failed.'
        );
      } finally {
        setIsRestoring(false);
      }
    },
    [inpaintMode, setIsRestoring, addRestorationPatch, setErrorMessage]
  );

  // Delete text content AND restore background on preview if deleting an existing document text object
  const handleDeleteTextAndCleanBackground = useCallback(
    async (textId: string) => {
      const state = useEditorStore.getState();
      const doc = state.document;
      const pState = state.pages[state.currentPage];
      if (!doc || !pState) return;

      const item = pState.textItems.find((t) => t.id === textId);
      if (!item) return;

      deleteTextItem(textId);

      // If this was an existing OCR or PDF text item without a restoration patch yet,
      // generate a restoration patch so the visual canvas preview immediately removes the underlying text pixels
      const hasPatch = pState.restorationPatches.some((p) => p.textId === textId);
      if (item.source !== 'user' && !hasPatch) {
        try {
          setIsRestoring(true);
          const res = await restoreTextBackground({
            fileId: doc.fileId,
            pageNumber: state.currentPage,
            textId: item.id,
            bbox: item.bbox,
            docWidth: pState.docWidth,
            docHeight: pState.docHeight,
            mode: inpaintMode,
            expandPx: 8,
            dilationRadius: 3,
            pageImageDataUrl:
              doc.format === 'pdf' ? pState.baseImageDataUrl || undefined : undefined,
          });
          addRestorationPatch(state.currentPage, res.patch, false);
        } catch {
          // Ignore background preview error on delete
        } finally {
          setIsRestoring(false);
        }
      }
    },
    [deleteTextItem, inpaintMode, setIsRestoring, addRestorationPatch]
  );

  // Lazy-render full PDF page and run automatic text detection on first visit
  useEffect(() => {
    if (!document) return;

    let cancelled = false;

    const loadCurrentPage = async () => {
      const state = useEditorStore.getState();
      const pState = state.pages[currentPage];
      if (!pState) return;

      if (document.format === 'pdf') {
        try {
          const pdfDoc = await loadPdfDocumentProxy(document.fileId, document.fileUrl);
          if (cancelled) return;

          let pageDataUrl = pState.baseImageDataUrl;
          let renderedW = pState.docWidth;
          let renderedH = pState.docHeight;

          if (!pageDataUrl) {
            const rendered = await renderPdfPageToDataUrl(
              pdfDoc,
              currentPage,
              PDF_DOCUMENT_RENDER_SCALE
            );
            if (cancelled) return;
            pageDataUrl = rendered.dataUrl;
            renderedW = rendered.width;
            renderedH = rendered.height;
            setPageBaseImage(
              currentPage,
              rendered.dataUrl,
              rendered.width,
              rendered.height
            );
          }

          if (!pState.ocrLoaded && !pState.ocrLoading) {
            await triggerPageTextDetection(
              currentPage,
              false,
              pageDataUrl || undefined,
              renderedW,
              renderedH
            );
          }
        } catch (err) {
          if (!cancelled) {
            setErrorMessage(
              err instanceof Error ? err.message : 'Failed to render PDF page.'
            );
          }
        }
      } else {
        if (!pState.ocrLoaded && !pState.ocrLoading) {
          await triggerPageTextDetection(1, false);
        }
      }
    };

    void loadCurrentPage();

    return () => {
      cancelled = true;
    };
  }, [
    document?.fileId,
    currentPage,
    ocrLanguage,
    ocrProvider,
    setPageBaseImage,
    triggerPageTextDetection,
    setErrorMessage,
  ]);

  // Lazy-generate lightweight thumbnails for PDF pages in the background
  useEffect(() => {
    if (!document || document.format !== 'pdf') return;

    let cancelled = false;
    const renderThumbnailsSequentially = async () => {
      try {
        const pdfDoc = await loadPdfDocumentProxy(document.fileId, document.fileUrl);
        const maxInitialThumbs = Math.min(document.pageCount, 30);

        for (let p = 1; p <= maxInitialThumbs; p++) {
          if (cancelled) break;
          const existing = useEditorStore.getState().pages[p];
          if (existing?.thumbnailDataUrl) continue;

          const thumb = await renderPdfPageToDataUrl(
            pdfDoc,
            p,
            PDF_THUMBNAIL_RENDER_SCALE
          );
          if (cancelled) break;
          setPageThumbnail(p, thumb.dataUrl);
        }
      } catch {
        // Ignore
      }
    };

    void renderThumbnailsSequentially();

    return () => {
      cancelled = true;
    };
  }, [document?.fileId, setPageThumbnail]);

  useEffect(() => {
    return () => {
      void destroyActivePdfProxy();
    };
  }, [document?.fileId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      handleFitToScreen();
    }, 60);
    return () => clearTimeout(timer);
  }, [document?.fileId, currentPage, handleFitToScreen]);

  // Global Keyboard Shortcuts (Undo, Redo, Duplicate, Delete, Character-Range Bold/Italic/Underline)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInspectorTextarea = target && target.id === 'inspector-text-content';
      const isInputFocused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const keyLower = e.key.toLowerCase();

      // Ctrl+B / Ctrl+I / Ctrl+U for character-level range formatting
      if ((e.ctrlKey || e.metaKey) && (keyLower === 'b' || keyLower === 'i' || keyLower === 'u')) {
        const state = useEditorStore.getState();
        const selId = state.selectedTextId;
        if (selId) {
          let explicitRange: { start: number; end: number } | undefined;
          if (isInspectorTextarea) {
            const ta = target as HTMLTextAreaElement;
            explicitRange = {
              start: Math.min(ta.selectionStart ?? 0, ta.selectionEnd ?? 0),
              end: Math.max(ta.selectionStart ?? 0, ta.selectionEnd ?? 0),
            };
          }
          const format =
            keyLower === 'b' ? 'bold' : keyLower === 'i' ? 'italic' : 'underline';
          e.preventDefault();
          state.applyTextRangeFormatting(selId, format, explicitRange);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && keyLower === 'z') {
        const isFontSearchInput = target && target.id === 'online-font-search-input';
        if (!isFontSearchInput) {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) {
            useEditorStore.getState().redo();
          } else {
            useEditorStore.getState().undo();
          }
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && keyLower === 'y') {
        const isFontSearchInput = target && target.id === 'online-font-search-input';
        if (!isFontSearchInput) {
          e.preventDefault();
          e.stopPropagation();
          useEditorStore.getState().redo();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && keyLower === 'd') {
        const sel = useEditorStore.getState().selectedTextId;
        if (!isInputFocused && sel) {
          e.preventDefault();
          useEditorStore.getState().duplicateTextItem(sel);
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        const sel = useEditorStore.getState().selectedTextId;
        if (!isInputFocused && sel) {
          e.preventDefault();
          void handleDeleteTextAndCleanBackground(sel);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [handleDeleteTextAndCleanBackground]);

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-slate-100">
      <TopToolbar
        onFitToScreen={handleFitToScreen}
        onFitToWidth={handleFitToWidth}
        onOpenExportDialog={() => setExportOpen(true)}
        onRunOcr={(force) => void triggerPageTextDetection(currentPage, force)}
        leftSidebarOpen={leftSidebarOpen}
        setLeftSidebarOpen={setLeftSidebarOpen}
        rightSidebarOpen={rightSidebarOpen}
        setRightSidebarOpen={setRightSidebarOpen}
      />

      {errorMessage && (
        <div
          role="alert"
          className="bg-red-600 text-white text-xs px-4 py-2 flex items-center justify-between"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="underline font-medium ml-4 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex-1 flex min-h-0 relative">
        <LeftSidebar
          onQuickRestoreText={(id) => void handleQuickRestoreText(id)}
          onRunOcr={(force) => void triggerPageTextDetection(currentPage, force)}
          isOpenMobile={leftSidebarOpen}
          onCloseMobile={() => setLeftSidebarOpen(false)}
        />

        <CenterCanvas containerRef={containerRef} />

        <RightSidebar
          isOpenMobile={rightSidebarOpen}
          onCloseMobile={() => setRightSidebarOpen(false)}
          onDeleteSelectedText={(id) => void handleDeleteTextAndCleanBackground(id)}
        />
      </div>

      <ExportDialog isOpen={exportOpen} onClose={() => setExportOpen(false)} />
    </div>
  );
};
