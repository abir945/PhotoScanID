import { create } from 'zustand';
import {
  DetectedTextItem,
  DocumentSession,
  EditingLifecycleState,
  OriginalTypographySnapshot,
  PageHistorySnapshot,
  PageState,
  PdfFontResourceInfo,
  PdfPageContentType,
  PdfPageMetadata,
  RestorationPatch,
  ServerConfig,
} from '../types/document';
import { PDF_DOCUMENT_RENDER_SCALE } from '../services/pdfClient';
import {
  applyStyleToCharacterRange,
  compressCharsToStyleRuns,
  cssPixelsToPdfPoints,
  expandStyleRunsToChars,
  FABRIC_BASELINE_OFFSET_RATIO,
  getFirstLineMaxFontSize,
  getSelectionFormattingState,
  measureSingleLineTextWidthPx,
  measureSubstringWidthInItemPx,
  pdfPointsToCssPixels,
  preserveStyleRunsOnTextEdit,
} from '../utils/coordinates';

function resolveBaseItemFontWeight(item: DetectedTextItem): 'normal' | 'bold' {
  if (item.styleRuns && item.styleRuns.length > 0) {
    // If ANY run is normal-weight, the base weight of the textbox is 'normal'
    // (mixed-weight items have bold tracked per-run, not at the item level).
    const hasNormalRun = item.styleRuns.some((r) => (r.fontWeight || 'normal') === 'normal');
    return hasNormalRun ? 'normal' : 'bold';
  }
  return item.fontWeight === 'bold' ? 'bold' : 'normal';
}

function buildImmutableTypographySnapshot(item: DetectedTextItem): OriginalTypographySnapshot {
  if (item.originalTypography) {
    return {
      ...item.originalTypography,
      originalPosition: { ...item.originalTypography.originalPosition },
      originalTransform: [...item.originalTypography.originalTransform],
      originalBaseline: { ...item.originalTypography.originalBaseline },
      originalStyleRuns: item.originalTypography.originalStyleRuns
        ? item.originalTypography.originalStyleRuns.map((r) => ({ ...r }))
        : item.styleRuns
          ? item.styleRuns.map((r) => ({ ...r }))
          : undefined,
    };
  }
  const canonicalFontSize =
    item.source === 'pdf-native' && item.pdfFontSizePt
      ? item.pdfFontSizePt
      : item.originalFontSize ?? item.estimatedFontSize;
  const baselinePx =
    item.baselineY ?? Math.round((item.y + item.estimatedFontSize * FABRIC_BASELINE_OFFSET_RATIO) * 100) / 100;
  const baseWeight = resolveBaseItemFontWeight(item);

  return {
    originalFontName: item.rawFontName || item.fontFamily || 'Arial',
    originalFontFamily: item.fontFamily || 'Arial',
    originalFontSize: canonicalFontSize,
    originalFontWeight: baseWeight,
    originalFontStyle: item.fontStyle || 'normal',
    originalColor: item.estimatedColor || '#000000',
    originalCharacterSpacing: item.letterSpacing || 0,
    originalLineHeight: item.lineHeight || 1.15,
    originalTextAlignment: item.textAlign || 'left',
    originalPosition: {
      x: item.x,
      y: item.y,
    },
    originalWidth: item.width,
    originalHeight: item.height,
    originalScaleX: 1,
    originalScaleY: 1,
    originalTransform: [canonicalFontSize, 0, 0, canonicalFontSize, item.x, item.y],
    originalBaseline: {
      px: baselinePx,
      pdfPt: baselinePx,
      ascentRatio: FABRIC_BASELINE_OFFSET_RATIO,
    },
    originalFontResource: 'F1',
    originalStyleRuns: item.styleRuns ? item.styleRuns.map((r) => ({ ...r })) : undefined,
  };
}

function cloneTextItem(item: DetectedTextItem): DetectedTextItem {
  const normalizedWeight = resolveBaseItemFontWeight(item);
  const normalizedItem: DetectedTextItem = {
    ...item,
    fontWeight: normalizedWeight,
    bbox: { ...item.bbox },
    styleRuns: item.styleRuns
      ? item.styleRuns.map((r) => ({
          ...r,
          fontWeight: r.fontWeight || 'normal',
          fontStyle: r.fontStyle || 'normal',
        }))
      : undefined,
    originalFragments: item.originalFragments ? [...item.originalFragments] : undefined,
    similarFonts: item.similarFonts ? [...item.similarFonts] : undefined,
  };
  normalizedItem.originalTypography = buildImmutableTypographySnapshot(normalizedItem);
  return normalizedItem;
}

function clonePageSnapshot(page: PageState): PageHistorySnapshot {
  return {
    textItems: page.textItems.map(cloneTextItem),
    restorationPatches: page.restorationPatches.map((patch) => ({
      ...patch,
      bbox: { ...patch.bbox },
      expandedBbox: { ...patch.expandedBbox },
    })),
    rotation: page.rotation,
  };
}

function serializeSnapshotForComparison(snapshot: PageHistorySnapshot): string {
  return JSON.stringify({
    rotation: snapshot.rotation,
    patches: snapshot.restorationPatches.map((p) => ({
      id: p.id,
      textId: p.textId,
      bbox: p.bbox,
      methodUsed: p.methodUsed,
    })),
    items: snapshot.textItems.map((t) => ({
      id: t.id,
      text: t.text,
      x: Math.round(t.x * 100) / 100,
      y: Math.round(t.y * 100) / 100,
      width: Math.round(t.width * 100) / 100,
      height: Math.round(t.height * 100) / 100,
      estimatedFontSize: t.estimatedFontSize,
      pdfFontSizePt: t.pdfFontSizePt,
      fontFamily: t.fontFamily,
      fontWeight: t.fontWeight,
      fontStyle: t.fontStyle,
      underline: Boolean(t.underline),
      estimatedColor: t.estimatedColor,
      textAlign: t.textAlign,
      letterSpacing: t.letterSpacing,
      lineHeight: t.lineHeight,
      opacity: t.opacity,
      rotation: t.rotation,
      isEdited: t.isEdited,
      isRestored: t.isRestored,
      styleRuns: (t.styleRuns || []).map((r) => ({
        start: r.start,
        end: r.end,
        fontWeight: r.fontWeight || 'normal',
        fontStyle: r.fontStyle || 'normal',
        underline: Boolean(r.underline),
        fontFamily: r.fontFamily,
        fontSize: r.fontSize,
        color: r.color,
      })),
    })),
  });
}

function arePageSnapshotsEqual(a: PageHistorySnapshot, b: PageHistorySnapshot): boolean {
  if (a.rotation !== b.rotation) return false;
  if (a.textItems.length !== b.textItems.length) return false;
  if (a.restorationPatches.length !== b.restorationPatches.length) return false;
  // Quick reference check: if both are the same object, definitely equal
  if (a === b) return true;
  return serializeSnapshotForComparison(a) === serializeSnapshotForComparison(b);
}

interface ActiveHistoryTransaction {
  pageNumber: number;
  textId: string;
  kind: 'typing' | 'property';
  propertyKey: string;
  timestamp: number;
}

interface EditorStoreState {
  serverConfig: ServerConfig | null;
  document: DocumentSession | null;
  pages: Record<number, PageState>;
  currentPage: number;
  selectedTextId: string | null;
  textSelectionRange: { textId: string; start: number; end: number } | null;
  editingLifecycleState: EditingLifecycleState;
  zoom: number;
  showBoundingBoxes: boolean;
  ocrLanguage: string;
  ocrProvider: 'tesseract' | 'google_vision';
  inpaintMode: 'auto' | 'solid' | 'textured' | 'external_ai';
  isRestoring: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  activeHistoryTransaction: ActiveHistoryTransaction | null;

  setServerConfig: (config: ServerConfig) => void;
  setStatusMessage: (msg: string | null) => void;
  setErrorMessage: (msg: string | null) => void;
  setEditingLifecycleState: (state: EditingLifecycleState) => void;
  commitHistoryTransaction: () => void;
  initImageDocument: (
    doc: DocumentSession,
    width: number,
    height: number,
    baseImageDataUrl: string
  ) => void;
  initPdfDocument: (doc: DocumentSession, pagesMeta: PdfPageMetadata[]) => void;
  resetDocument: () => void;

  setCurrentPage: (pageNumber: number) => void;
  rotateCurrentPage: () => void;
  setPageBaseImage: (
    pageNumber: number,
    dataUrl: string,
    docWidth: number,
    docHeight: number
  ) => void;
  setPageThumbnail: (pageNumber: number, thumbnailDataUrl: string) => void;
  setPageOcrLoading: (pageNumber: number, loading: boolean) => void;
  setPageDetectedTexts: (
    pageNumber: number,
    items: DetectedTextItem[],
    mode: 'ocr' | 'pdf-native',
    provider: string,
    pageType?: PdfPageContentType,
    fonts?: PdfFontResourceInfo[]
  ) => void;

  setZoom: (zoom: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  setShowBoundingBoxes: (show: boolean) => void;
  setOcrLanguage: (lang: string) => void;
  setOcrProvider: (provider: 'tesseract' | 'google_vision') => void;
  setInpaintMode: (mode: 'auto' | 'solid' | 'textured' | 'external_ai') => void;
  setIsRestoring: (restoring: boolean) => void;

  selectTextItem: (id: string | null) => void;
  setTextSelectionRange: (
    range: { textId: string; start: number; end: number } | null
  ) => void;
  applyTextRangeFormatting: (
    id: string,
    format: 'bold' | 'italic' | 'underline',
    explicitRange?: { start: number; end: number } | null
  ) => boolean;
  applyStylePatchToSelection: (
    id: string,
    patch: {
      fontWeight?: 'normal' | 'bold';
      fontStyle?: 'normal' | 'italic';
      underline?: boolean;
      fontFamily?: string;
      fontSize?: number;
      pdfFontSizePt?: number;
      color?: string;
    },
    explicitRange?: { start: number; end: number } | null
  ) => boolean;
  replaceTextPortion: (
    id: string,
    range: { start: number; end: number },
    replacementText: string,
    recordHistory?: boolean
  ) => boolean;
  splitTextPortion: (
    id: string,
    explicitRange?: { start: number; end: number } | null
  ) => DetectedTextItem | null;
  pushHistoryCheckpoint: (pageNumber?: number) => void;
  updateTextItem: (
    id: string,
    updates: Partial<DetectedTextItem>,
    recordHistory?: boolean
  ) => void;
  addNewTextItem: (pageNumber?: number) => DetectedTextItem | null;
  duplicateTextItem: (id: string) => DetectedTextItem | null;
  deleteTextItem: (id: string) => void;

  addRestorationPatch: (
    pageNumber: number,
    patch: RestorationPatch,
    recordHistory?: boolean
  ) => void;
  removeRestorationPatch: (pageNumber: number, patchId: string) => void;

  undo: () => boolean;
  redo: () => boolean;
}

export const useEditorStore = create<EditorStoreState>((set, get) => ({
  serverConfig: null,
  document: null,
  pages: {},
  currentPage: 1,
  selectedTextId: null,
  textSelectionRange: null,
  editingLifecycleState: 'IDLE',
  zoom: 1,
  showBoundingBoxes: true,
  ocrLanguage: 'eng',
  ocrProvider: 'tesseract',
  inpaintMode: 'auto',
  isRestoring: false,
  statusMessage: null,
  errorMessage: null,
  activeHistoryTransaction: null,

  setServerConfig: (serverConfig) =>
    set({
      serverConfig,
      ocrProvider: serverConfig.providers.ocrDefault,
      inpaintMode: serverConfig.providers.inpaintDefault,
    }),

  setStatusMessage: (statusMessage) => set({ statusMessage }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),
  setEditingLifecycleState: (editingLifecycleState) =>
    set((state) => ({
      editingLifecycleState,
      activeHistoryTransaction:
        editingLifecycleState === 'EDITING' ? state.activeHistoryTransaction : null,
    })),
  commitHistoryTransaction: () => set({ activeHistoryTransaction: null }),

  initImageDocument: (doc, width, height, baseImageDataUrl) => {
    const page1: PageState = {
      pageNumber: 1,
      pageType: 'scanned',
      docWidth: width,
      docHeight: height,
      pdfPointWidth: width,
      pdfPointHeight: height,
      rotation: 0,
      hasNativeText: false,
      hasRasterImages: true,
      fonts: [],
      baseImageDataUrl,
      thumbnailDataUrl: baseImageDataUrl,
      initialNativeItems: [],
      textItems: [],
      restorationPatches: [],
      undoStack: [],
      redoStack: [],
      ocrLoaded: false,
      ocrLoading: false,
    };

    set({
      document: doc,
      pages: { 1: page1 },
      currentPage: 1,
      selectedTextId: null,
      editingLifecycleState: 'IDLE',
      zoom: 1,
      errorMessage: null,
    });
  },

  initPdfDocument: (doc, pagesMeta) => {
    const pagesRecord: Record<number, PageState> = {};
    for (const meta of pagesMeta) {
      pagesRecord[meta.pageNumber] = {
        pageNumber: meta.pageNumber,
        pageType: meta.pageType || (meta.hasNativeText ? 'native' : 'scanned'),
        docWidth: Math.round(meta.width * PDF_DOCUMENT_RENDER_SCALE),
        docHeight: Math.round(meta.height * PDF_DOCUMENT_RENDER_SCALE),
        pdfPointWidth: meta.width,
        pdfPointHeight: meta.height,
        rotation: meta.rotation,
        hasNativeText: meta.hasNativeText,
        hasRasterImages: meta.hasRasterImages ?? false,
        fonts: meta.fonts || [],
        baseImageDataUrl: null,
        thumbnailDataUrl: null,
        initialNativeItems: [],
        textItems: [],
        restorationPatches: [],
        undoStack: [],
        redoStack: [],
        ocrLoaded: false,
        ocrLoading: false,
      };
    }

    set({
      document: doc,
      pages: pagesRecord,
      currentPage: 1,
      selectedTextId: null,
      editingLifecycleState: 'IDLE',
      zoom: 1,
      errorMessage: null,
    });
  },

  resetDocument: () =>
    set({
      document: null,
      pages: {},
      currentPage: 1,
      selectedTextId: null,
      editingLifecycleState: 'IDLE',
      zoom: 1,
      statusMessage: null,
      errorMessage: null,
    }),

  setCurrentPage: (pageNumber) => {
    const { document } = get();
    if (!document) return;
    const clamped = Math.max(1, Math.min(document.pageCount, pageNumber));
    set({
      currentPage: clamped,
      selectedTextId: null,
      editingLifecycleState: 'IDLE',
      activeHistoryTransaction: null,
    });
  },

  rotateCurrentPage: () =>
    set((state) => {
      const page = state.pages[state.currentPage];
      if (!page) return state;
      const snapshot = clonePageSnapshot(page);
      const nextRot = (page.rotation + 90) % 360;
      return {
        activeHistoryTransaction: null,
        pages: {
          ...state.pages,
          [state.currentPage]: {
            ...page,
            rotation: nextRot,
            undoStack: nextUndoWithSnapshot(page.undoStack, snapshot),
            redoStack: [],
          },
        },
      };
    }),

  setPageBaseImage: (pageNumber, dataUrl, docWidth, docHeight) =>
    set((state) => {
      const existing = state.pages[pageNumber];
      if (!existing) return state;
      return {
        pages: {
          ...state.pages,
          [pageNumber]: {
            ...existing,
            baseImageDataUrl: dataUrl,
            docWidth,
            docHeight,
          },
        },
      };
    }),

  setPageThumbnail: (pageNumber, thumbnailDataUrl) =>
    set((state) => {
      const existing = state.pages[pageNumber];
      if (!existing) return state;
      return {
        pages: {
          ...state.pages,
          [pageNumber]: {
            ...existing,
            thumbnailDataUrl,
          },
        },
      };
    }),

  setPageOcrLoading: (pageNumber, ocrLoading) =>
    set((state) => {
      const existing = state.pages[pageNumber];
      if (!existing) return state;
      return {
        pages: {
          ...state.pages,
          [pageNumber]: {
            ...existing,
            ocrLoading,
          },
        },
      };
    }),

  setPageDetectedTexts: (pageNumber, items, ocrMode, ocrProvider, pageType, fonts) =>
    set((state) => {
      const existing = state.pages[pageNumber];
      if (!existing) return state;

      // Deduplicate incoming items by stable ID and preserve any user-added items
      const seenIds = new Set<string>();
      const uniqueDetected: DetectedTextItem[] = [];
      for (const item of items) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          uniqueDetected.push({
            ...cloneTextItem(item),
            originalFontSize: item.originalFontSize ?? item.estimatedFontSize,
          });
        }
      }

      const userItems = existing.textItems.filter(
        (t) => t.source === 'user' && !seenIds.has(t.id)
      );
      const nativeOnly = uniqueDetected
        .filter((t) => t.source === 'pdf-native')
        .map(cloneTextItem);

      return {
        pages: {
          ...state.pages,
          [pageNumber]: {
            ...existing,
            pageType: pageType || existing.pageType,
            fonts: fonts && fonts.length > 0 ? fonts : existing.fonts,
            initialNativeItems:
              existing.initialNativeItems.length > 0
                ? existing.initialNativeItems
                : nativeOnly,
            textItems: [...uniqueDetected, ...userItems],
            ocrLoaded: true,
            ocrLoading: false,
            ocrMode,
            ocrProvider,
          },
        },
      };
    }),

  setZoom: (zoom) =>
    set({ zoom: Math.max(0.15, Math.min(4, Math.round(zoom * 100) / 100)) }),

  zoomIn: () => {
    const { zoom } = get();
    set({ zoom: Math.min(4, Math.round((zoom + 0.15) * 100) / 100) });
  },

  zoomOut: () => {
    const { zoom } = get();
    set({ zoom: Math.max(0.15, Math.round((zoom - 0.15) * 100) / 100) });
  },

  setShowBoundingBoxes: (showBoundingBoxes) => set({ showBoundingBoxes }),
  setOcrLanguage: (ocrLanguage) => set({ ocrLanguage }),
  setOcrProvider: (ocrProvider) => set({ ocrProvider }),
  setInpaintMode: (inpaintMode) => set({ inpaintMode }),
  setIsRestoring: (isRestoring) => set({ isRestoring }),

  selectTextItem: (selectedTextId) =>
    set((state) => ({
      selectedTextId,
      activeHistoryTransaction: null,
      textSelectionRange:
        selectedTextId && state.textSelectionRange?.textId === selectedTextId
          ? state.textSelectionRange
          : null,
      editingLifecycleState: selectedTextId
        ? state.editingLifecycleState === 'EDITING' && state.selectedTextId === selectedTextId
          ? 'EDITING'
          : 'SELECTED'
        : 'IDLE',
    })),

  setTextSelectionRange: (textSelectionRange) => set({ textSelectionRange }),

  applyTextRangeFormatting: (id, format, explicitRange) => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page) return false;

    const idx = page.textItems.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const currentItem = page.textItems[idx];

    const range =
      explicitRange ??
      (state.textSelectionRange?.textId === id ? state.textSelectionRange : null);

    // Requirement 2: When no text range is selected, do not accidentally apply formatting to the entire text.
    if (!range || range.end <= range.start) {
      set({
        statusMessage:
          'Select specific words or characters in the text to apply Bold, Italic, or Underline.',
      });
      return false;
    }

    const selState = getSelectionFormattingState(currentItem, range.start, range.end);
    const patch: {
      fontWeight?: 'normal' | 'bold';
      fontStyle?: 'normal' | 'italic';
      underline?: boolean;
    } = {};

    if (format === 'bold') {
      patch.fontWeight = selState.bold === 'all' ? 'normal' : 'bold';
    } else if (format === 'italic') {
      patch.fontStyle = selState.italic === 'all' ? 'normal' : 'italic';
    } else if (format === 'underline') {
      patch.underline = selState.underline !== 'all';
    }

    const applied = applyStyleToCharacterRange(
      currentItem,
      range.start,
      range.end,
      patch
    );
    if (!applied) return false;

    const snapshot = clonePageSnapshot(page);
    const nextUndo = nextUndoWithSnapshot(page.undoStack, snapshot);

    const measuredW = measureSingleLineTextWidthPx(
      currentItem.text,
      currentItem.estimatedFontSize,
      currentItem.fontFamily,
      applied.fontWeight,
      applied.fontStyle,
      currentItem.letterSpacing,
      applied.styleRuns
    );
    const hasOverflowWarning = measuredW > currentItem.bbox.width * 1.15;

    const updatedItem: DetectedTextItem = {
      ...currentItem,
      fontWeight: applied.fontWeight,
      fontStyle: applied.fontStyle,
      underline: applied.underline,
      styleRuns: applied.styleRuns,
      hasOverflowWarning,
      isEdited: true,
    };

    const nextItems = [...page.textItems];
    nextItems[idx] = updatedItem;

    set({
      statusMessage: null,
      activeHistoryTransaction: null,
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: nextItems,
          undoStack: nextUndo,
          redoStack: [],
        },
      },
    });
    return true;
  },

  applyStylePatchToSelection: (id, patch, explicitRange) => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page) return false;

    const idx = page.textItems.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const currentItem = page.textItems[idx];

    const range =
      explicitRange ??
      (state.textSelectionRange?.textId === id ? state.textSelectionRange : null);

    if (!range || range.end <= range.start) {
      return false;
    }

    const pageRenderScale =
      currentItem.renderScale ||
      (page.pdfPointHeight > 0 ? page.docHeight / page.pdfPointHeight : 1);

    const normalizedPatch = { ...patch };
    if (
      normalizedPatch.pdfFontSizePt !== undefined &&
      normalizedPatch.fontSize === undefined
    ) {
      normalizedPatch.fontSize = pdfPointsToCssPixels(
        normalizedPatch.pdfFontSizePt,
        pageRenderScale
      );
    } else if (
      normalizedPatch.fontSize !== undefined &&
      normalizedPatch.pdfFontSizePt === undefined &&
      currentItem.pdfFontSizePt !== undefined
    ) {
      normalizedPatch.pdfFontSizePt = cssPixelsToPdfPoints(
        normalizedPatch.fontSize,
        pageRenderScale
      );
    }

    const applied = applyStyleToCharacterRange(
      currentItem,
      range.start,
      range.end,
      normalizedPatch
    );
    if (!applied) return false;

    const preEditSnapshot = clonePageSnapshot(page);

    const prevMaxFirstLine = getFirstLineMaxFontSize(currentItem);
    const tempWithRuns: DetectedTextItem = {
      ...currentItem,
      fontWeight: applied.fontWeight,
      fontStyle: applied.fontStyle,
      underline: applied.underline,
      styleRuns: applied.styleRuns,
    };
    const nextMaxFirstLine = getFirstLineMaxFontSize(tempWithRuns);

    let nextY = currentItem.y;
    if (currentItem.baselineY !== undefined && nextMaxFirstLine !== prevMaxFirstLine) {
      const prevExpectedTopY =
        currentItem.baselineY - prevMaxFirstLine * FABRIC_BASELINE_OFFSET_RATIO;
      if (Math.abs(currentItem.y - prevExpectedTopY) <= 2.5) {
        nextY =
          Math.round(
            Math.max(
              0,
              currentItem.baselineY - nextMaxFirstLine * FABRIC_BASELINE_OFFSET_RATIO
            ) * 100
          ) / 100;
      }
    }

    const measuredW = measureSingleLineTextWidthPx(
      currentItem.text,
      currentItem.estimatedFontSize,
      currentItem.fontFamily,
      applied.fontWeight,
      applied.fontStyle,
      currentItem.letterSpacing,
      applied.styleRuns
    );
    const hasOverflowWarning = measuredW > currentItem.bbox.width * 1.15;

    const updatedItem: DetectedTextItem = {
      ...currentItem,
      y: nextY,
      fontWeight: applied.fontWeight,
      fontStyle: applied.fontStyle,
      underline: applied.underline,
      styleRuns: applied.styleRuns,
      hasOverflowWarning,
      isEdited: true,
    };

    const nextItems = [...page.textItems];
    nextItems[idx] = updatedItem;

    const candidatePage: PageState = { ...page, textItems: nextItems };
    if (arePageSnapshotsEqual(preEditSnapshot, clonePageSnapshot(candidatePage))) {
      return false;
    }

    const now = Date.now();
    const patchKeys = Object.keys(patch);
    const isColorSlider = patchKeys.length === 1 && patchKeys[0] === 'color';
    const canCoalesceColor =
      isColorSlider &&
      state.activeHistoryTransaction !== null &&
      state.activeHistoryTransaction.pageNumber === state.currentPage &&
      state.activeHistoryTransaction.textId === id &&
      state.activeHistoryTransaction.kind === 'property' &&
      state.activeHistoryTransaction.propertyKey === 'rangeColor' &&
      now - state.activeHistoryTransaction.timestamp < 350;

    const nextUndo = canCoalesceColor
      ? page.undoStack
      : nextUndoWithSnapshot(page.undoStack, preEditSnapshot);

    set({
      statusMessage: null,
      activeHistoryTransaction: isColorSlider
        ? {
            pageNumber: state.currentPage,
            textId: id,
            kind: 'property',
            propertyKey: 'rangeColor',
            timestamp: now,
          }
        : null,
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: nextItems,
          undoStack: nextUndo,
          redoStack: [],
        },
      },
    });
    return true;
  },

  replaceTextPortion: (id, range, replacementText, recordHistory = false) => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page) return false;

    const idx = page.textItems.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const currentItem = page.textItems[idx];

    const oldText = currentItem.text || '';
    const s = Math.max(0, Math.min(oldText.length, Math.min(range.start, range.end)));
    const e = Math.max(s, Math.min(oldText.length, Math.max(range.start, range.end)));

    const nextText = oldText.slice(0, s) + replacementText + oldText.slice(e);
    if (nextText === oldText) {
      set({
        textSelectionRange: {
          textId: id,
          start: s,
          end: s + replacementText.length,
        },
      });
      return false;
    }

    const oldChars = expandStyleRunsToChars(currentItem);
    const inheritedStyle =
      oldChars[s] ||
      oldChars[Math.max(0, s - 1)] || {
        fontWeight: currentItem.fontWeight === 'bold' ? 'bold' : 'normal',
        fontStyle: currentItem.fontStyle === 'italic' ? 'italic' : 'normal',
        underline: Boolean(currentItem.underline),
        fontFamily: currentItem.fontFamily || 'Times New Roman',
        fontSize: currentItem.estimatedFontSize || 16,
        pdfFontSizePt: currentItem.pdfFontSizePt,
        color: currentItem.estimatedColor || '#000000',
        rawFontName: currentItem.rawFontName,
        fontResourceKey: currentItem.fontResourceKey,
      };

    const replacementChars = Array.from({ length: replacementText.length }, () => ({
      ...inheritedStyle,
    }));
    const nextChars = [
      ...oldChars.slice(0, s),
      ...replacementChars,
      ...oldChars.slice(e),
    ];

    const hadRuns = Boolean(currentItem.styleRuns && currentItem.styleRuns.length > 0);
    const compressedRuns = compressCharsToStyleRuns(nextText, nextChars);
    const nextStyleRuns =
      hadRuns || compressedRuns.length > 1 ? compressedRuns : undefined;
    const nextFontWeight: 'normal' | 'bold' = nextStyleRuns
      ? nextStyleRuns.some((r) => (r.fontWeight || 'normal') === 'normal')
        ? 'normal'
        : 'bold'
      : currentItem.fontWeight;

    const measuredW = measureSingleLineTextWidthPx(
      nextText,
      currentItem.estimatedFontSize,
      currentItem.fontFamily,
      nextFontWeight,
      currentItem.fontStyle,
      currentItem.letterSpacing,
      nextStyleRuns
    );
    const hasOverflowWarning = measuredW > currentItem.bbox.width * 1.15;

    const preEditSnapshot = clonePageSnapshot(page);
    const updatedItem: DetectedTextItem = {
      ...currentItem,
      text: nextText,
      fontWeight: nextFontWeight,
      styleRuns: nextStyleRuns,
      hasOverflowWarning,
      isEdited: true,
    };

    const nextItems = [...page.textItems];
    nextItems[idx] = updatedItem;

    const now = Date.now();
    const canCoalesce =
      !recordHistory &&
      state.activeHistoryTransaction !== null &&
      state.activeHistoryTransaction.pageNumber === state.currentPage &&
      state.activeHistoryTransaction.textId === id &&
      state.activeHistoryTransaction.kind === 'typing' &&
      now - state.activeHistoryTransaction.timestamp < 2500;

    const nextUndo = canCoalesce
      ? page.undoStack
      : nextUndoWithSnapshot(page.undoStack, preEditSnapshot);

    set({
      textSelectionRange: {
        textId: id,
        start: s,
        end: s + replacementText.length,
      },
      activeHistoryTransaction: recordHistory
        ? null
        : {
            pageNumber: state.currentPage,
            textId: id,
            kind: 'typing',
            propertyKey: 'portionText',
            timestamp: now,
          },
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: nextItems,
          undoStack: nextUndo,
          redoStack: [],
        },
      },
    });
    return true;
  },

  splitTextPortion: (id, explicitRange) => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page) return null;

    const idx = page.textItems.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const currentItem = page.textItems[idx];

    const range =
      explicitRange ??
      (state.textSelectionRange?.textId === id ? state.textSelectionRange : null);
    const fullText = currentItem.text || '';
    if (!range) return null;

    const s = Math.max(0, Math.min(fullText.length, Math.min(range.start, range.end)));
    const e = Math.max(s, Math.min(fullText.length, Math.max(range.start, range.end)));
    if (e <= s || (s === 0 && e === fullText.length)) {
      return null;
    }

    const selectedSlice = fullText.slice(s, e);
    if (!selectedSlice.trim()) return null;

    const allChars = expandStyleRunsToChars(currentItem);
    const totalAdvance = Math.max(1, measureSubstringWidthInItemPx(currentItem, 0, fullText.length));
    const widthScale =
      currentItem.width > 0 ? currentItem.width / totalAdvance : 1;

    const buildSegmentItem = (
      segStart: number,
      segEnd: number,
      reuseOriginalId: boolean
    ): DetectedTextItem | null => {
      let trimStart = segStart;
      let trimEnd = segEnd;
      while (trimStart < trimEnd && /\s/.test(fullText[trimStart])) trimStart++;
      while (trimEnd > trimStart && /\s/.test(fullText[trimEnd - 1])) trimEnd--;
      if (trimEnd <= trimStart) return null;

      const segText = fullText.slice(trimStart, trimEnd);
      const segChars = allChars.slice(trimStart, trimEnd);
      const segRuns = compressCharsToStyleRuns(segText, segChars);

      const offsetPx =
        Math.round(
          measureSubstringWidthInItemPx(currentItem, 0, trimStart) * widthScale * 100
        ) / 100;
      const segWidthPx = Math.max(
        8,
        Math.round(
          measureSubstringWidthInItemPx(currentItem, trimStart, trimEnd) *
            widthScale *
            100
        ) / 100
      );
      const segX = Math.round((currentItem.x + offsetPx) * 100) / 100;

      const primaryChar = segChars[0];
      const segFontSize = primaryChar?.fontSize || currentItem.estimatedFontSize;
      const segPdfSize = primaryChar?.pdfFontSizePt ?? currentItem.pdfFontSizePt;
      const segFamily = primaryChar?.fontFamily || currentItem.fontFamily;
      const segColor = primaryChar?.color || currentItem.estimatedColor;
      const allBold = segChars.every((c) => c.fontWeight === 'bold');
      const allItalic = segChars.every((c) => c.fontStyle === 'italic');
      const allUnderline = segChars.every((c) => c.underline);

      const segTopY =
        currentItem.baselineY !== undefined
          ? Math.round(
              Math.max(
                0,
                currentItem.baselineY - segFontSize * FABRIC_BASELINE_OFFSET_RATIO
              ) * 100
            ) / 100
          : currentItem.y;

      const segBbox = {
        x: segX,
        y: currentItem.bbox.y,
        width: segWidthPx,
        height: currentItem.bbox.height,
      };

      const segId = reuseOriginalId
        ? currentItem.id
        : `${currentItem.source}-${state.currentPage}-${Date.now().toString(36)}-${Math.random()
            .toString(36)
            .slice(2, 6)}`;

      const built: DetectedTextItem = {
        ...cloneTextItem(currentItem),
        id: segId,
        originalText: segText,
        text: segText,
        bbox: segBbox,
        x: segX,
        y: segTopY,
        width: segWidthPx,
        height: currentItem.height,
        estimatedFontSize: segFontSize,
        originalFontSize: segFontSize,
        pdfFontSizePt: segPdfSize,
        fontFamily: segFamily,
        estimatedColor: segColor,
        fontWeight: allBold ? 'bold' : 'normal',
        fontStyle: allItalic ? 'italic' : 'normal',
        underline: allUnderline,
        styleRuns: segRuns.length > 1 ? segRuns : undefined,
        textAlign: 'left',
        isEdited: currentItem.isEdited,
        isRestored: currentItem.isRestored,
      };
      built.originalTypography = buildImmutableTypographySnapshot(built);
      return built;
    };

    const snapshot = clonePageSnapshot(page);
    const replacementSegments: DetectedTextItem[] = [];
    let reusedOriginal = false;

    if (s > 0) {
      const prefixItem = buildSegmentItem(0, s, true);
      if (prefixItem) {
        replacementSegments.push(prefixItem);
        reusedOriginal = true;
      }
    }

    const detachedItem = buildSegmentItem(s, e, false);
    if (!detachedItem) return null;
    replacementSegments.push(detachedItem);

    if (e < fullText.length) {
      const suffixItem = buildSegmentItem(e, fullText.length, !reusedOriginal);
      if (suffixItem) {
        replacementSegments.push(suffixItem);
      }
    }

    const nextItems = [
      ...page.textItems.slice(0, idx),
      ...replacementSegments,
      ...page.textItems.slice(idx + 1),
    ];

    set({
      selectedTextId: detachedItem.id,
      textSelectionRange: null,
      editingLifecycleState: 'SELECTED',
      activeHistoryTransaction: null,
      statusMessage: null,
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: nextItems,
          undoStack: nextUndoWithSnapshot(page.undoStack, snapshot),
          redoStack: [],
        },
      },
    });

    return detachedItem;
  },

  pushHistoryCheckpoint: (pageNumber) =>
    set((state) => {
      const targetPage = pageNumber ?? state.currentPage;
      const page = state.pages[targetPage];
      if (!page) return state;
      const snapshot = clonePageSnapshot(page);
      const nextUndo = nextUndoWithSnapshot(page.undoStack, snapshot);
      if (nextUndo === page.undoStack) return state;
      return {
        activeHistoryTransaction: null,
        pages: {
          ...state.pages,
          [targetPage]: {
            ...page,
            undoStack: nextUndo,
            redoStack: [],
          },
        },
      };
    }),

  updateTextItem: (id, updates, recordHistory = false) =>
    set((state) => {
      const page = state.pages[state.currentPage];
      if (!page) return state;

      const idx = page.textItems.findIndex((t) => t.id === id);
      if (idx === -1) return state;

      const currentItem = page.textItems[idx];
      const nextText = updates.text !== undefined ? updates.text : currentItem.text;

      // Preserve character-level styleRuns (e.g., "Date:" bold + "October 24, 2026" normal)
      // IMPORTANT: Use only `currentItem.styleRuns` (never resurrect stale `originalTypography.originalStyleRuns`
      // when `currentItem.styleRuns` was cleared or modified, as doing so would overwrite user-updated font/size/color!).
      const hasExplicitStyleRuns = 'styleRuns' in updates;
      const templateRuns =
        currentItem.styleRuns && currentItem.styleRuns.length > 0
          ? currentItem.styleRuns
          : undefined;
      let nextStyleRuns = hasExplicitStyleRuns ? updates.styleRuns : currentItem.styleRuns;
      if (
        updates.text !== undefined &&
        !hasExplicitStyleRuns &&
        templateRuns &&
        templateRuns.length > 0
      ) {
        nextStyleRuns = preserveStyleRunsOnTextEdit(
          currentItem.text,
          nextText,
          templateRuns
        );
      }

      // Only if the user explicitly passed uniform fontWeight/fontStyle/underline on the item
      // should character-level styleRuns be updated uniformly
      if (updates.fontWeight !== undefined && !hasExplicitStyleRuns && nextStyleRuns) {
        nextStyleRuns = nextStyleRuns.map((r) => ({
          ...r,
          fontWeight: updates.fontWeight,
        }));
      }
      if (updates.fontStyle !== undefined && !hasExplicitStyleRuns && nextStyleRuns) {
        nextStyleRuns = nextStyleRuns.map((r) => ({
          ...r,
          fontStyle: updates.fontStyle,
        }));
      }
      if (updates.underline !== undefined && !hasExplicitStyleRuns && nextStyleRuns) {
        nextStyleRuns = nextStyleRuns.map((r) => ({
          ...r,
          underline: updates.underline,
        }));
      }
      if (updates.fontFamily !== undefined && !hasExplicitStyleRuns && nextStyleRuns) {
        nextStyleRuns = nextStyleRuns.map((r) => ({
          ...r,
          fontFamily: updates.fontFamily,
        }));
      }
      if (updates.estimatedColor !== undefined && !hasExplicitStyleRuns && nextStyleRuns) {
        nextStyleRuns = nextStyleRuns.map((r) => ({
          ...r,
          color: updates.estimatedColor,
        }));
      }

      const pageRenderScale =
        currentItem.renderScale ||
        (page.pdfPointHeight > 0 ? page.docHeight / page.pdfPointHeight : 1);

      let nextFontSize = currentItem.estimatedFontSize;
      let nextPdfFontSizePt = currentItem.pdfFontSizePt;

      if (updates.pdfFontSizePt !== undefined && updates.estimatedFontSize === undefined) {
        nextPdfFontSizePt = updates.pdfFontSizePt;
        nextFontSize = pdfPointsToCssPixels(updates.pdfFontSizePt, pageRenderScale);
      } else if (updates.estimatedFontSize !== undefined) {
        nextFontSize = updates.estimatedFontSize;
        if (
          updates.pdfFontSizePt === undefined &&
          updates.estimatedFontSize !== currentItem.estimatedFontSize &&
          currentItem.pdfFontSizePt !== undefined
        ) {
          nextPdfFontSizePt = cssPixelsToPdfPoints(updates.estimatedFontSize, pageRenderScale);
        }
      }

      if (
        (updates.estimatedFontSize !== undefined || updates.pdfFontSizePt !== undefined) &&
        !hasExplicitStyleRuns &&
        nextStyleRuns
      ) {
        nextStyleRuns = nextStyleRuns.map((r) => ({
          ...r,
          fontSize: nextFontSize,
          ...(nextPdfFontSizePt !== undefined ? { pdfFontSizePt: nextPdfFontSizePt } : {}),
        }));
      }

      // Keep vertical baseline locked when fontSize changes (unless user explicitly changed `y`)
      // and keep `baselineY` synchronized when user explicitly drags/edits `y`.
      let nextY = updates.y !== undefined ? updates.y : currentItem.y;
      let nextBaselineY =
        updates.baselineY !== undefined ? updates.baselineY : currentItem.baselineY;

      const prevMaxFirstLine = getFirstLineMaxFontSize(currentItem);
      const nextMaxFirstLine = getFirstLineMaxFontSize({
        ...currentItem,
        text: nextText,
        estimatedFontSize: nextFontSize,
        styleRuns: nextStyleRuns,
      });

      if (updates.y !== undefined) {
        if (currentItem.baselineY !== undefined) {
          nextBaselineY =
            Math.round(
              (updates.y + nextMaxFirstLine * FABRIC_BASELINE_OFFSET_RATIO) * 10
            ) / 10;
        }
      } else if (
        currentItem.baselineY !== undefined &&
        nextMaxFirstLine !== prevMaxFirstLine
      ) {
        const prevExpectedTopY =
          currentItem.baselineY - prevMaxFirstLine * FABRIC_BASELINE_OFFSET_RATIO;
        if (Math.abs(currentItem.y - prevExpectedTopY) <= 2.5) {
          nextY =
            Math.round(
              Math.max(
                0,
                currentItem.baselineY - nextMaxFirstLine * FABRIC_BASELINE_OFFSET_RATIO
              ) * 100
            ) / 100;
        }
      }

      const nextFontFamily =
        updates.fontFamily !== undefined ? updates.fontFamily : currentItem.fontFamily;
      const nextFontIdentification =
        updates.fontIdentification !== undefined
          ? updates.fontIdentification
          : updates.fontFamily !== undefined && currentItem.fontIdentification
            ? {
                ...currentItem.fontIdentification,
                resolvedFontFamily: updates.fontFamily,
              }
            : currentItem.fontIdentification;
      const nextFontWeight: 'normal' | 'bold' =
        updates.fontWeight !== undefined
          ? updates.fontWeight
          : nextStyleRuns && nextStyleRuns.length > 0
            ? nextStyleRuns.some((r) => (r.fontWeight || 'normal') === 'normal')
              ? 'normal'
              : 'bold'
            : currentItem.fontWeight || 'normal';
      const nextFontStyle =
        updates.fontStyle !== undefined ? updates.fontStyle : currentItem.fontStyle;
      const nextLetterSpacing =
        updates.letterSpacing !== undefined
          ? updates.letterSpacing
          : currentItem.letterSpacing;

      const measuredW = measureSingleLineTextWidthPx(
        nextText,
        nextFontSize,
        nextFontFamily,
        nextFontWeight,
        nextFontStyle,
        nextLetterSpacing,
        nextStyleRuns
      );
      const hasOverflowWarning = measuredW > currentItem.bbox.width * 1.15;

      const isEdited =
        updates.isEdited !== undefined
          ? updates.isEdited
          : currentItem.isEdited ||
            nextText !== currentItem.originalText ||
            updates.x !== undefined ||
            updates.y !== undefined ||
            updates.estimatedFontSize !== undefined ||
            updates.pdfFontSizePt !== undefined ||
            updates.estimatedColor !== undefined ||
            updates.fontFamily !== undefined ||
            updates.fontWeight !== undefined ||
            updates.fontStyle !== undefined ||
            updates.underline !== undefined ||
            updates.rotation !== undefined ||
            updates.textAlign !== undefined ||
            updates.letterSpacing !== undefined ||
            updates.lineHeight !== undefined ||
            updates.opacity !== undefined;

      const updatedItem: DetectedTextItem = {
        ...currentItem,
        ...updates,
        y: nextY,
        baselineY: nextBaselineY,
        bbox:
          currentItem.source === 'user'
            ? {
                x: updates.x ?? currentItem.x,
                y: nextY,
                width: updates.width ?? currentItem.width,
                height: updates.height ?? currentItem.height,
              }
            : updates.bbox ?? currentItem.bbox,
        fontFamily: nextFontFamily,
        fontIdentification: nextFontIdentification,
        fontWeight: nextFontWeight,
        estimatedFontSize: nextFontSize,
        pdfFontSizePt: nextPdfFontSizePt,
        originalTypography: currentItem.originalTypography,
        styleRuns: nextStyleRuns,
        hasOverflowWarning,
        isEdited,
      };

      const nextItems = [...page.textItems];
      nextItems[idx] = updatedItem;

      // Check if anything actually changed compared to current page state.
      // Clone both snapshots and compare their serialized forms to avoid
      // pushing identical history entries.
      const preEditSnapshot = clonePageSnapshot(page);
      const candidatePage: PageState = {
        ...page,
        textItems: nextItems,
      };
      const postEditSnapshot = clonePageSnapshot(candidatePage);
      if (arePageSnapshotsEqual(preEditSnapshot, postEditSnapshot)) {
        return state;
      }

      // Centralized History Transaction Grouping:
      // 1. Continuous typing (`updates.text !== undefined` with `recordHistory === false`)
      //    automatically starts a typing transaction on the first character change (pushing
      //    preEditSnapshot and clearing redoStack), and coalesces subsequent keystrokes within
      //    the same typing burst.
      // 2. Discrete edits (`recordHistory === true`) record a snapshot immediately (coalescing
      //    only rapid continuous slider ticks on the same scalar property within 300ms).
      const now = Date.now();
      const updateKeys = Object.keys(updates).filter((k) => k !== 'styleRuns');
      const isPureTypingUpdate =
        !recordHistory &&
        updates.text !== undefined &&
        updateKeys.every((k) => k === 'text');

      const scalarSliderKeys = new Set([
        'letterSpacing',
        'lineHeight',
        'opacity',
        'rotation',
        'estimatedColor',
      ]);
      const singlePropKey = updateKeys.length === 1 ? updateKeys[0] : '';
      const isContinuousScalarSlider =
        recordHistory && scalarSliderKeys.has(singlePropKey);

      let nextUndo = page.undoStack;
      let nextRedo = page.redoStack;
      let nextActiveTx: ActiveHistoryTransaction | null = state.activeHistoryTransaction;

      if (isPureTypingUpdate) {
        const canCoalesceTyping =
          state.activeHistoryTransaction !== null &&
          state.activeHistoryTransaction.pageNumber === state.currentPage &&
          state.activeHistoryTransaction.textId === id &&
          state.activeHistoryTransaction.kind === 'typing' &&
          now - state.activeHistoryTransaction.timestamp < 2500;

        if (!canCoalesceTyping) {
          nextUndo = nextUndoWithSnapshot(page.undoStack, preEditSnapshot);
        }
        nextRedo = [];
        nextActiveTx = {
          pageNumber: state.currentPage,
          textId: id,
          kind: 'typing',
          propertyKey: 'text',
          timestamp: now,
        };
      } else if (isContinuousScalarSlider) {
        const canCoalesceProp =
          state.activeHistoryTransaction !== null &&
          state.activeHistoryTransaction.pageNumber === state.currentPage &&
          state.activeHistoryTransaction.textId === id &&
          state.activeHistoryTransaction.kind === 'property' &&
          state.activeHistoryTransaction.propertyKey === singlePropKey &&
          now - state.activeHistoryTransaction.timestamp < 350;

        if (!canCoalesceProp) {
          nextUndo = nextUndoWithSnapshot(page.undoStack, preEditSnapshot);
        }
        nextRedo = [];
        nextActiveTx = {
          pageNumber: state.currentPage,
          textId: id,
          kind: 'property',
          propertyKey: singlePropKey,
          timestamp: now,
        };
      } else if (recordHistory) {
        nextUndo = nextUndoWithSnapshot(page.undoStack, preEditSnapshot);
        nextRedo = [];
        nextActiveTx = null;
      }

      return {
        activeHistoryTransaction: nextActiveTx,
        pages: {
          ...state.pages,
          [state.currentPage]: {
            ...page,
            textItems: nextItems,
            undoStack: nextUndo,
            redoStack: nextRedo,
          },
        },
      };
    }),

  addNewTextItem: (pageNumber) => {
    const state = get();
    const targetPage = pageNumber ?? state.currentPage;
    const page = state.pages[targetPage];
    if (!page) return null;

    const snapshot = clonePageSnapshot(page);
    const id = `user-${targetPage}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const defaultW = Math.min(260, Math.round(page.docWidth * 0.4));
    const defaultH = 44;
    const defaultX = Math.max(20, Math.round((page.docWidth - defaultW) / 2));
    const defaultY = Math.max(20, Math.round((page.docHeight - defaultH) / 3));

    const newItem: DetectedTextItem = {
      id,
      originalText: 'New Editable Text',
      text: 'New Editable Text',
      bbox: { x: defaultX, y: defaultY, width: defaultW, height: defaultH },
      x: defaultX,
      y: defaultY,
      width: defaultW,
      height: defaultH,
      confidence: 100,
      pageNumber: targetPage,
      estimatedFontSize: 24,
      originalFontSize: 24,
      estimatedColor: '#111827',
      estimatedBackgroundColor: '#ffffff',
      fontFamily: 'Inter',
      fontWeight: 'normal',
      fontStyle: 'normal',
      underline: false,
      textAlign: 'left',
      letterSpacing: 0,
      lineHeight: 1.2,
      opacity: 1,
      rotation: 0,
      source: 'user',
      isEdited: true,
      isRestored: true,
    };

    set({
      selectedTextId: id,
      editingLifecycleState: 'SELECTED',
      activeHistoryTransaction: null,
      pages: {
        ...state.pages,
        [targetPage]: {
          ...page,
          textItems: [...page.textItems, newItem],
          undoStack: nextUndoWithSnapshot(page.undoStack, snapshot),
          redoStack: [],
        },
      },
    });

    return newItem;
  },

  duplicateTextItem: (id) => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page) return null;

    const original = page.textItems.find((t) => t.id === id);
    if (!original) return null;

    const snapshot = clonePageSnapshot(page);
    const newId = `user-${state.currentPage}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const offset = 18;
    const dup: DetectedTextItem = {
      ...cloneTextItem(original),
      id: newId,
      x: Math.min(page.docWidth - original.width, original.x + offset),
      y: Math.min(page.docHeight - original.height, original.y + offset),
      bbox: {
        x: Math.min(page.docWidth - original.width, original.x + offset),
        y: Math.min(page.docHeight - original.height, original.y + offset),
        width: original.width,
        height: original.height,
      },
      source: 'user',
      isEdited: true,
      isRestored: true,
    };

    set({
      selectedTextId: newId,
      editingLifecycleState: 'SELECTED',
      activeHistoryTransaction: null,
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: [...page.textItems, dup],
          undoStack: nextUndoWithSnapshot(page.undoStack, snapshot),
          redoStack: [],
        },
      },
    });

    return dup;
  },

  deleteTextItem: (id) =>
    set((state) => {
      const page = state.pages[state.currentPage];
      if (!page) return state;
      const exists = page.textItems.some((t) => t.id === id);
      if (!exists) return state;

      const snapshot = clonePageSnapshot(page);
      const isClearingSelected = state.selectedTextId === id;
      return {
        selectedTextId: isClearingSelected ? null : state.selectedTextId,
        editingLifecycleState: isClearingSelected ? 'IDLE' : state.editingLifecycleState,
        activeHistoryTransaction: null,
        pages: {
          ...state.pages,
          [state.currentPage]: {
            ...page,
            textItems: page.textItems.filter((t) => t.id !== id),
            undoStack: nextUndoWithSnapshot(page.undoStack, snapshot),
            redoStack: [],
          },
        },
      };
    }),

  addRestorationPatch: (pageNumber, patch, recordHistory = true) =>
    set((state) => {
      const page = state.pages[pageNumber];
      if (!page) return state;

      const snapshot = clonePageSnapshot(page);
      const nextPatches = [
        ...page.restorationPatches.filter((p) => p.textId !== patch.textId || !patch.textId),
        patch,
      ];

      const nextTextItems = page.textItems.map((item) =>
        item.id === patch.textId
          ? { ...item, isRestored: true, isEdited: true }
          : item
      );

      return {
        ...(recordHistory ? { activeHistoryTransaction: null } : {}),
        pages: {
          ...state.pages,
          [pageNumber]: {
            ...page,
            restorationPatches: nextPatches,
            textItems: nextTextItems,
            undoStack: recordHistory
              ? nextUndoWithSnapshot(page.undoStack, snapshot)
              : page.undoStack,
            redoStack: recordHistory ? [] : page.redoStack,
          },
        },
      };
    }),

  removeRestorationPatch: (pageNumber, patchId) =>
    set((state) => {
      const page = state.pages[pageNumber];
      if (!page) return state;

      const patchToRemove = page.restorationPatches.find((p) => p.id === patchId);
      if (!patchToRemove) return state;

      const snapshot = clonePageSnapshot(page);
      const nextPatches = page.restorationPatches.filter((p) => p.id !== patchId);
      const nextTextItems = page.textItems.map((item) =>
        item.id === patchToRemove.textId
          ? { ...item, isRestored: false }
          : item
      );

      return {
        activeHistoryTransaction: null,
        pages: {
          ...state.pages,
          [pageNumber]: {
            ...page,
            restorationPatches: nextPatches,
            textItems: nextTextItems,
            undoStack: nextUndoWithSnapshot(page.undoStack, snapshot),
            redoStack: [],
          },
        },
      };
    }),

  undo: () => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page || page.undoStack.length === 0) return false;

    const currentSnapshot = clonePageSnapshot(page);
    const previous = page.undoStack[page.undoStack.length - 1];
    const nextUndo = page.undoStack.slice(0, -1);
    const nextRedo = [...page.redoStack, currentSnapshot];
    const restoredItems = previous.textItems.map(cloneTextItem);

    // Keep selection valid if the currently selected item still exists; if a deleted item was just restored, select it
    let nextSelectedId = state.selectedTextId;
    if (nextSelectedId && !restoredItems.some((t) => t.id === nextSelectedId)) {
      nextSelectedId = null;
    } else if (!nextSelectedId && restoredItems.length > page.textItems.length) {
      const currentIds = new Set(page.textItems.map((t) => t.id));
      const readded = restoredItems.find((t) => !currentIds.has(t.id));
      if (readded) nextSelectedId = readded.id;
    }

    set({
      selectedTextId: nextSelectedId,
      activeHistoryTransaction: null,
      editingLifecycleState: nextSelectedId
        ? state.editingLifecycleState === 'EDITING'
          ? 'EDITING'
          : 'SELECTED'
        : 'IDLE',
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: restoredItems,
          restorationPatches: previous.restorationPatches.map((p) => ({
            ...p,
            bbox: { ...p.bbox },
            expandedBbox: { ...p.expandedBbox },
          })),
          rotation: previous.rotation,
          undoStack: nextUndo,
          redoStack: nextRedo,
        },
      },
    });
    return true;
  },

  redo: () => {
    const state = get();
    const page = state.pages[state.currentPage];
    if (!page || page.redoStack.length === 0) return false;

    const currentSnapshot = clonePageSnapshot(page);
    const nextState = page.redoStack[page.redoStack.length - 1];
    const nextRedo = page.redoStack.slice(0, -1);
    const nextUndo = nextUndoWithSnapshot(page.undoStack, currentSnapshot);
    const restoredItems = nextState.textItems.map(cloneTextItem);

    let nextSelectedId = state.selectedTextId;
    if (nextSelectedId && !restoredItems.some((t) => t.id === nextSelectedId)) {
      nextSelectedId = null;
    } else if (!nextSelectedId && restoredItems.length > page.textItems.length) {
      const currentIds = new Set(page.textItems.map((t) => t.id));
      const readded = restoredItems.find((t) => !currentIds.has(t.id));
      if (readded) nextSelectedId = readded.id;
    }

    set({
      selectedTextId: nextSelectedId,
      activeHistoryTransaction: null,
      editingLifecycleState: nextSelectedId
        ? state.editingLifecycleState === 'EDITING'
          ? 'EDITING'
          : 'SELECTED'
        : 'IDLE',
      pages: {
        ...state.pages,
        [state.currentPage]: {
          ...page,
          textItems: restoredItems,
          restorationPatches: nextState.restorationPatches.map((p) => ({
            ...p,
            bbox: { ...p.bbox },
            expandedBbox: { ...p.expandedBbox },
          })),
          rotation: nextState.rotation,
          undoStack: nextUndo,
          redoStack: nextRedo,
        },
      },
    });
    return true;
  },
}));

function nextUndoWithSnapshot(
  undoStack: PageHistorySnapshot[],
  snapshot: PageHistorySnapshot
): PageHistorySnapshot[] {
  if (
    undoStack.length > 0 &&
    arePageSnapshotsEqual(undoStack[undoStack.length - 1], snapshot)
  ) {
    return undoStack;
  }
  return [...undoStack.slice(-49), snapshot];
}
