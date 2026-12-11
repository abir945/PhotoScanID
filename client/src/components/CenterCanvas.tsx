import React, { useEffect, useRef } from 'react';
import { Canvas as FabricCanvas, Textbox, FabricObject, cache as fabricCache } from 'fabric';
import { Loader2 } from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import {
  docToViewport,
  ensureFontLoaded,
  FABRIC_BASELINE_OFFSET_RATIO,
  getFirstLineMaxFontSize,
  measureSingleLineTextWidthPx,
  preserveStyleRunsOnTextEdit,
  recordClientTypographyDiagnostic,
  styleRunsToFabricStyles,
  viewportToDoc,
} from '../utils/coordinates';
import { DetectedTextItem } from '../types/document';
import { restoreTextBackground } from '../services/api';

export interface ManagedTextbox extends Textbox {
  sourceTextId: string;
  dataItemId: string;
  documentPageId: number;
  layerRole: 'replacement-text';
  objectType: 'canonical-textbox';
  isPreviewOverlayOnly?: boolean;
  showBboxOutline?: boolean;
  isNativePdfSource?: boolean;
}

interface CenterCanvasProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
}

function getBaseTextboxFontWeight(
  item: DetectedTextItem,
  runsOverride?: DetectedTextItem['styleRuns']
): 'normal' | 'bold' {
  const runs = runsOverride ?? item.styleRuns;
  if (runs && runs.length > 0) {
    const hasNormalRun = runs.some((r) => (r.fontWeight || 'normal') === 'normal');
    return hasNormalRun ? 'normal' : 'bold';
  }
  return item.fontWeight === 'bold' ? 'bold' : 'normal';
}

/**
 * Computes aligned `{ left, top, width }` in viewport pixels for a Textbox so that:
 * 1. Single-line text objects never unexpectedly word-wrap onto multiple lines.
 * 2. Left, Center, and Right alignments stay locked to their exact horizontal anchor
 *    (`item.x`, `item.x + item.width / 2`, or `item.x + item.width`) even when text length changes.
 * 3. Vertical baseline (`item.baselineY`) stays locked even when a word/portion has a custom font size.
 */
function computeAlignedViewportBox(
  item: DetectedTextItem,
  zoom: number,
  fontSizeViewport: number
): { left: number; top: number; width: number } {
  const anchorLeftVp = docToViewport(item.x, zoom);
  const anchorWidthVp = Math.max(16, docToViewport(item.width, zoom));
  const charSpacingPx = docToViewport(item.letterSpacing || 0, zoom);
  const naturalWidthViewport = measureSingleLineTextWidthPx(
    item.text,
    fontSizeViewport,
    item.fontFamily || item.originalTypography?.originalFontFamily || 'Times New Roman',
    getBaseTextboxFontWeight(item),
    item.fontStyle || 'normal',
    charSpacingPx,
    item.styleRuns,
    zoom
  );

  // Add a small 8px safety buffer so browser subpixel glyph advances never trigger unintended wrapping
  const width = Math.max(anchorWidthVp, naturalWidthViewport + 8);

  let left = anchorLeftVp;
  if (item.textAlign === 'center') {
    left = anchorLeftVp + (anchorWidthVp - width) / 2;
  } else if (item.textAlign === 'right') {
    left = anchorLeftVp + anchorWidthVp - width;
  }

  const maxFirstLineDocSize = getFirstLineMaxFontSize(item);
  let docTopY = item.y;
  if (item.baselineY !== undefined) {
    const expectedFromMax =
      item.baselineY - maxFirstLineDocSize * FABRIC_BASELINE_OFFSET_RATIO;
    const expectedFromBase =
      item.baselineY - item.estimatedFontSize * FABRIC_BASELINE_OFFSET_RATIO;
    if (
      Math.abs(item.y - expectedFromMax) <= 2.5 ||
      Math.abs(item.y - expectedFromBase) <= 2.5
    ) {
      docTopY = Math.max(0, expectedFromMax);
    }
  }
  const top = docToViewport(docTopY, zoom);

  return { left, top, width };
}

function computeFabricCharSpacing(
  item: DetectedTextItem,
  zoom: number,
  fontSizeViewport: number
): number {
  if (!item.letterSpacing || fontSizeViewport <= 0) return 0;
  return Math.round((docToViewport(item.letterSpacing, zoom) / fontSizeViewport) * 1000);
}

/**
 * Installs a custom render hook on a ManagedTextbox instance once so that:
 * - When `isPreviewOverlayOnly` is true (item is unedited and unselected in IDLE state),
 *   Layer 1's original pixels remain visible without double-drawing glyph ink on Layer 3,
 *   while still drawing the optional bounding-box indicator and keeping all canonical Textbox properties intact.
 * - When selected, editing, or edited (`isPreviewOverlayOnly === false`), Layer 2 masks/restores Layer 1
 *   and Layer 3 renders the Textbox's exact glyphs and character-level `styles`.
 */
function installManagedTextboxRenderHook(tb: ManagedTextbox): void {
  const originalRenderText = tb._renderText.bind(tb);
  tb._renderText = function (ctx: CanvasRenderingContext2D) {
    if (this.isPreviewOverlayOnly && !this.isEditing) {
      if (this.showBboxOutline) {
        ctx.save();
        const w = this.width || 20;
        const h = this.height || 16;
        ctx.strokeStyle = this.isNativePdfSource ? '#059669' : '#4f46e5';
        ctx.lineWidth = 1.25;
        if (!this.isNativePdfSource) {
          ctx.setLineDash([4, 3]);
        }
        ctx.fillStyle = this.isNativePdfSource
          ? 'rgba(16, 185, 129, 0.05)'
          : 'rgba(79, 70, 229, 0.06)';
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      return;
    }
    originalRenderText(ctx);
  };
}

export const CenterCanvas: React.FC<CenterCanvasProps> = ({ containerRef }) => {
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const fabricRef = useRef<FabricCanvas | null>(null);
  const objectRegistryRef = useRef<Map<string, ManagedTextbox>>(new Map());
  const activePageKeyRef = useRef<string>('');
  const isInternalSyncRef = useRef(false);
  const autoRestoringIdsRef = useRef<Set<string>>(new Set());
  const autoRestoredOnceRef = useRef<Set<string>>(new Set());

  const document = useEditorStore((s) => s.document);
  const currentPage = useEditorStore((s) => s.currentPage);
  const pageState = useEditorStore((s) => s.pages[s.currentPage]);
  const zoom = useEditorStore((s) => s.zoom);
  const showBoundingBoxes = useEditorStore((s) => s.showBoundingBoxes);
  const selectedTextId = useEditorStore((s) => s.selectedTextId);
  const editingLifecycleState = useEditorStore((s) => s.editingLifecycleState);
  const selectTextItem = useEditorStore((s) => s.selectTextItem);
  const updateTextItem = useEditorStore((s) => s.updateTextItem);
  const setEditingLifecycleState = useEditorStore((s) => s.setEditingLifecycleState);

  const docWidth = pageState?.docWidth || 800;
  const docHeight = pageState?.docHeight || 600;
  const viewportWidth = Math.max(100, Math.round(docToViewport(docWidth, zoom)));
  const viewportHeight = Math.max(100, Math.round(docToViewport(docHeight, zoom)));

  // Stable lookup & idempotent update functions for the object registry
  const findObjectBySourceId = (sourceId: string): ManagedTextbox | undefined => {
    return objectRegistryRef.current.get(sourceId);
  };

  const updateExistingText = (
    sourceId: string,
    newProperties: Record<string, unknown>
  ): ManagedTextbox => {
    const object = findObjectBySourceId(sourceId);
    if (!object) {
      throw new Error(`Existing text object not found for sourceTextId: ${sourceId}`);
    }
    object.set(newProperties);
    object.setCoords();
    return object;
  };

  // Trigger non-destructive background restoration once when an un-restored document text item is edited
  const triggerBackgroundRestoreIfNeeded = (itemId: string) => {
    const state = useEditorStore.getState();
    const doc = state.document;
    const pState = state.pages[state.currentPage];
    if (!doc || !pState) return;

    const item = pState.textItems.find((t) => t.id === itemId);
    if (!item || item.source === 'user' || item.isRestored) return;

    const alreadyHasPatch = pState.restorationPatches.some((p) => p.textId === itemId);
    if (
      alreadyHasPatch ||
      autoRestoringIdsRef.current.has(itemId) ||
      autoRestoredOnceRef.current.has(itemId)
    ) {
      return;
    }

    autoRestoringIdsRef.current.add(itemId);
    autoRestoredOnceRef.current.add(itemId);
    void restoreTextBackground({
      fileId: doc.fileId,
      pageNumber: state.currentPage,
      textId: item.id,
      bbox: item.bbox,
      docWidth: pState.docWidth,
      docHeight: pState.docHeight,
      mode: state.inpaintMode,
      expandPx: 6,
      dilationRadius: 3,
      pageImageDataUrl:
        doc.format === 'pdf' ? pState.baseImageDataUrl || undefined : undefined,
    })
      .then((res) => {
        const latestState = useEditorStore.getState();
        const latestPage = latestState.pages[state.currentPage];
        const latestItem = latestPage?.textItems.find((t) => t.id === itemId);
        if (!latestItem || latestItem.isEdited) {
          latestState.addRestorationPatch(state.currentPage, res.patch, false);
        }
      })
      .catch(() => {
        // Immediate Layer 2 CSS background mask still covers the original text cleanly
      })
      .finally(() => {
        autoRestoringIdsRef.current.delete(itemId);
      });
  };

  // Initialize Fabric.js canvas and register lifecycle event listeners ONCE
  useEffect(() => {
    if (!canvasElRef.current) return;

    const fc = new FabricCanvas(canvasElRef.current, {
      width: viewportWidth,
      height: viewportHeight,
      enableRetinaScaling: true,
      selection: false,
      preserveObjectStacking: true,
      renderOnAddRemove: false,
    });

    fabricRef.current = fc;
    const registry = objectRegistryRef.current;

    const syncCanvasTextSelection = (target?: ManagedTextbox) => {
      if (!target?.sourceTextId || !target.isEditing) return;
      const rawStart = target.selectionStart ?? 0;
      const rawEnd = target.selectionEnd ?? 0;
      useEditorStore.getState().setTextSelectionRange({
        textId: target.sourceTextId,
        start: Math.min(rawStart, rawEnd),
        end: Math.max(rawStart, rawEnd),
      });
    };

    const handleSelection = () => {
      if (isInternalSyncRef.current) return;
      const active = fc.getActiveObject() as ManagedTextbox | undefined;
      if (active?.sourceTextId) {
        const state = useEditorStore.getState();
        const pState = state.pages[state.currentPage];
        const item = pState?.textItems.find((t) => t.id === active.sourceTextId);
        if (item) {
          recordClientTypographyDiagnostic('BEFORE_SELECTION', item, {
            scaleX: active.scaleX ?? 1,
            scaleY: active.scaleY ?? 1,
            visualReplacementActive: !active.isPreviewOverlayOnly,
          });
        }
        selectTextItem(active.sourceTextId);
        if (item) {
          const isEditedOrUser =
            item.source === 'user' || item.isEdited || item.isRestored;
          active.isPreviewOverlayOnly = !isEditedOrUser;
          recordClientTypographyDiagnostic('AFTER_SINGLE_CLICK', item, {
            scaleX: active.scaleX ?? 1,
            scaleY: active.scaleY ?? 1,
            visualReplacementActive: isEditedOrUser,
          });
        }
      }
    };

    const handleCleared = () => {
      if (isInternalSyncRef.current) return;
      const state = useEditorStore.getState();
      const prevId = state.selectedTextId;
      selectTextItem(null);
      if (prevId) {
        const pState = state.pages[state.currentPage];
        const item = pState?.textItems.find((t) => t.id === prevId);
        if (item) {
          recordClientTypographyDiagnostic('AFTER_DESELECTION', item, {
            scaleX: 1,
            scaleY: 1,
            visualReplacementActive:
              item.source === 'user' || item.isEdited || item.isRestored,
          });
        }
      }
    };

    const handleEditingEntered = (e: { target?: FabricObject }) => {
      if (isInternalSyncRef.current || !e.target) return;
      const target = e.target as ManagedTextbox;
      if (!target.sourceTextId) return;

      const state = useEditorStore.getState();
      const pState = state.pages[state.currentPage];
      const item = pState?.textItems.find((t) => t.id === target.sourceTextId);

      // Lock canonical fontSize, fontFamily, fontWeight, alignment, and unit scaling on editing entry
      if (item) {
        const canonicalViewportFontSize = Math.max(
          6,
          docToViewport(item.estimatedFontSize, state.zoom)
        );
        const alignedBox = computeAlignedViewportBox(
          item,
          state.zoom,
          canonicalViewportFontSize
        );
        const charSpacing = computeFabricCharSpacing(
          item,
          state.zoom,
          canonicalViewportFontSize
        );
        const baseWeight = getBaseTextboxFontWeight(item);
        target.isPreviewOverlayOnly = false;
        target.set({
          left: alignedBox.left,
          top: alignedBox.top,
          width: alignedBox.width,
          fontSize: canonicalViewportFontSize,
          fontFamily:
            item.fontFamily ||
            item.originalTypography?.originalFontFamily ||
            'Times New Roman',
          fontWeight: baseWeight,
          fontStyle: item.fontStyle || 'normal',
          underline: Boolean(item.underline),
          fill: item.estimatedColor || item.originalTypography?.originalColor || '#000000',
          textAlign: item.textAlign || 'left',
          lineHeight: item.lineHeight || 1.15,
          charSpacing,
          scaleX: 1,
          scaleY: 1,
          styles: styleRunsToFabricStyles(item.text, item.styleRuns, state.zoom),
        });
        target.initDimensions();
        target.setCoords();

        recordClientTypographyDiagnostic('AFTER_DOUBLE_CLICK', item, {
          scaleX: target.scaleX ?? 1,
          scaleY: target.scaleY ?? 1,
          visualReplacementActive: true,
        });
      }

      useEditorStore.getState().commitHistoryTransaction();
      setEditingLifecycleState('EDITING');
      syncCanvasTextSelection(target);
      fc.requestRenderAll();
    };

    const handleEditingExited = (e: { target?: FabricObject }) => {
      if (isInternalSyncRef.current || !e.target) return;
      const target = e.target as ManagedTextbox;
      if (!target.sourceTextId) return;

      setEditingLifecycleState('SAVING');

      const state = useEditorStore.getState();
      const pState = state.pages[state.currentPage];
      const item = pState?.textItems.find((t) => t.id === target.sourceTextId);
      if (item) {
        const nextText = target.text ?? item.text;
        const textChanged = nextText !== item.text;
        const templateRuns =
          item.styleRuns && item.styleRuns.length > 0 ? item.styleRuns : undefined;
        const preservedRuns = preserveStyleRunsOnTextEdit(
          item.text,
          nextText,
          templateRuns
        );
        const canonicalViewportFontSize = Math.max(
          6,
          docToViewport(item.estimatedFontSize, state.zoom)
        );
        const baseWeight = getBaseTextboxFontWeight(item, preservedRuns);
        const tempItem: DetectedTextItem = {
          ...item,
          text: nextText,
          fontWeight: baseWeight,
          styleRuns: preservedRuns,
        };
        const alignedBox = computeAlignedViewportBox(
          tempItem,
          state.zoom,
          canonicalViewportFontSize
        );
        const charSpacing = computeFabricCharSpacing(
          item,
          state.zoom,
          canonicalViewportFontSize
        );

        const willBeEdited =
          item.source === 'user' || item.isEdited || item.isRestored || textChanged;
        target.isPreviewOverlayOnly = !willBeEdited;
        target.set({
          left: alignedBox.left,
          top: alignedBox.top,
          width: alignedBox.width,
          fontSize: canonicalViewportFontSize,
          fontFamily:
            item.fontFamily ||
            item.originalTypography?.originalFontFamily ||
            'Times New Roman',
          fontWeight: baseWeight,
          fontStyle: item.fontStyle || 'normal',
          underline: Boolean(item.underline),
          fill: item.estimatedColor || item.originalTypography?.originalColor || '#000000',
          textAlign: item.textAlign || 'left',
          lineHeight: item.lineHeight || 1.15,
          charSpacing,
          scaleX: 1,
          scaleY: 1,
          styles: styleRunsToFabricStyles(nextText, preservedRuns, state.zoom),
        });
        target.initDimensions();
        target.setCoords();

        if (textChanged) {
          updateTextItem(
            item.id,
            {
              text: nextText,
              styleRuns: preservedRuns,
            },
            false
          );
          triggerBackgroundRestoreIfNeeded(target.sourceTextId);
        }

        const updatedState = useEditorStore.getState();
        const updatedItem =
          updatedState.pages[updatedState.currentPage]?.textItems.find(
            (t) => t.id === item.id
          ) || item;
        recordClientTypographyDiagnostic('AFTER_TEXT_EDIT', updatedItem, {
          scaleX: target.scaleX ?? 1,
          scaleY: target.scaleY ?? 1,
          visualReplacementActive: willBeEdited,
        });
      }

      const stillSelected = useEditorStore.getState().selectedTextId === target.sourceTextId;
      setEditingLifecycleState(stillSelected ? 'SELECTED' : 'IDLE');
      fc.requestRenderAll();
    };

    const handleTextChanged = (e: { target?: FabricObject }) => {
      if (isInternalSyncRef.current || !e.target) return;
      const target = e.target as ManagedTextbox;
      if (!target.sourceTextId) return;

      const state = useEditorStore.getState();
      const pState = state.pages[state.currentPage];
      const item = pState?.textItems.find((t) => t.id === target.sourceTextId);
      if (!item) return;

      const nextText = target.text || '';
      const templateRuns =
        item.styleRuns && item.styleRuns.length > 0 ? item.styleRuns : undefined;
      const preservedRuns = preserveStyleRunsOnTextEdit(
        item.text,
        nextText,
        templateRuns
      );
      const canonicalViewportFontSize = Math.max(
        6,
        docToViewport(item.estimatedFontSize, state.zoom)
      );
      const baseWeight = getBaseTextboxFontWeight(item, preservedRuns);

      // Recompute aligned single-line Textbox geometry without altering fontSize or fontFamily
      const tempItem: DetectedTextItem = {
        ...item,
        text: nextText,
        fontWeight: baseWeight,
        styleRuns: preservedRuns,
      };
      const alignedBox = computeAlignedViewportBox(
        tempItem,
        state.zoom,
        canonicalViewportFontSize
      );
      const charSpacing = computeFabricCharSpacing(
        item,
        state.zoom,
        canonicalViewportFontSize
      );

      target.set({
        left: alignedBox.left,
        top: alignedBox.top,
        width: alignedBox.width,
        fontSize: canonicalViewportFontSize,
        fontFamily:
          item.fontFamily ||
          item.originalTypography?.originalFontFamily ||
          'Times New Roman',
        fontWeight: baseWeight,
        fontStyle: item.fontStyle || 'normal',
        underline: Boolean(item.underline),
        fill: item.estimatedColor || item.originalTypography?.originalColor || '#000000',
        textAlign: item.textAlign || 'left',
        lineHeight: item.lineHeight || 1.15,
        charSpacing,
        scaleX: 1,
        scaleY: 1,
        styles: styleRunsToFabricStyles(nextText, preservedRuns, state.zoom),
      });
      target.initDimensions();
      target.setCoords();

      updateTextItem(
        target.sourceTextId,
        {
          text: nextText,
          styleRuns: preservedRuns,
        },
        false
      );
      if (nextText !== item.originalText) {
        triggerBackgroundRestoreIfNeeded(target.sourceTextId);
      }
      syncCanvasTextSelection(target);
      fc.requestRenderAll();
    };

    const handleObjectModified = (e: { target?: FabricObject }) => {
      if (isInternalSyncRef.current || !e.target) return;
      const target = e.target as ManagedTextbox;
      const itemId = target.sourceTextId;
      if (!itemId) return;

      const state = useEditorStore.getState();
      const currentZoom = state.zoom;
      const pState = state.pages[state.currentPage];
      const item = pState?.textItems.find((t) => t.id === itemId);
      if (!item) return;

      const scaleX = target.scaleX || 1;
      const newDocX = viewportToDoc(target.left || 0, currentZoom);
      const newDocY = viewportToDoc(target.top || 0, currentZoom);
      const newDocW = Math.max(
        12,
        viewportToDoc((target.width || 40) * scaleX, currentZoom)
      );
      const rotation = Math.round((target.angle || 0) * 10) / 10;

      // Keep fontSize and object scaling strictly separate (Rule 6: never multiply fontSize by scaleX/scaleY)
      const canonicalViewportFontSize = Math.max(
        6,
        docToViewport(item.estimatedFontSize, currentZoom)
      );
      target.set({
        fontSize: canonicalViewportFontSize,
        scaleX: 1,
        scaleY: 1,
        width: docToViewport(newDocW, currentZoom),
      });
      target.initDimensions();
      target.setCoords();

      const movedOrRotated =
        Math.abs(newDocX - item.x) > 0.5 ||
        Math.abs(newDocY - item.y) > 0.5 ||
        Math.abs(rotation - (item.rotation || 0)) > 0.5;

      updateTextItem(
        itemId,
        {
          x: newDocX,
          y: newDocY,
          width: newDocW,
          rotation,
        },
        true
      );
      if (movedOrRotated) {
        target.isPreviewOverlayOnly = false;
        triggerBackgroundRestoreIfNeeded(itemId);
      }
      fc.requestRenderAll();
    };

    const handleMouseDblClick = (e: {
      target?: FabricObject;
      e?: MouseEvent | PointerEvent | TouchEvent;
    }) => {
      const target = e.target as ManagedTextbox | undefined;
      if (!target?.sourceTextId) return;

      if (!target.isEditing) {
        target.isPreviewOverlayOnly = false;
        if (e.e) {
          target.enterEditing(e.e as MouseEvent);
          try {
            const clickIdx = target.getSelectionStartFromPointer(e.e as MouseEvent);
            target.selectWord(clickIdx);
          } catch {
            // Keep cursor at pointer position if selectWord unavailable
          }
        } else {
          target.enterEditing();
        }
        syncCanvasTextSelection(target);
        fc.requestRenderAll();
      } else {
        syncCanvasTextSelection(target);
      }
    };

    const handleMouseUp = () => {
      if (isInternalSyncRef.current) return;
      const active = fc.getActiveObject() as ManagedTextbox | undefined;
      if (active?.sourceTextId && active.isEditing) {
        syncCanvasTextSelection(active);
      }
    };

    const handleSelectionChanged = (e: { target?: FabricObject }) => {
      if (isInternalSyncRef.current || !e.target) return;
      syncCanvasTextSelection(e.target as ManagedTextbox);
    };

    fc.on('selection:created', handleSelection);
    fc.on('selection:updated', handleSelection);
    fc.on('selection:cleared', handleCleared);
    fc.on('text:editing:entered', handleEditingEntered);
    fc.on('text:editing:exited', handleEditingExited);
    fc.on('text:changed', handleTextChanged);
    fc.on('text:selection:changed', handleSelectionChanged);
    fc.on('object:modified', handleObjectModified);
    fc.on('mouse:dblclick', handleMouseDblClick);
    fc.on('mouse:up', handleMouseUp);

    return () => {
      registry.clear();
      fc.dispose();
      fabricRef.current = null;
    };
  }, []);

  // Idempotent reconciliation of the Object Registry with canonical page state
  useEffect(() => {
    const fc = fabricRef.current;
    if (!fc || !pageState) return;

    const registry = objectRegistryRef.current;
    const pageKey = `${document?.fileId ?? 'none'}:${currentPage}`;

    isInternalSyncRef.current = true;

    try {
      // Only clear the canvas & registry when switching to a different document or page
      if (activePageKeyRef.current !== pageKey) {
        fc.clear();
        registry.clear();
        activePageKeyRef.current = pageKey;
      }

      if (fc.getWidth() !== viewportWidth || fc.getHeight() !== viewportHeight) {
        fc.setDimensions({ width: viewportWidth, height: viewportHeight });
      }

      const items: DetectedTextItem[] = pageState.textItems || [];
      const currentIds = new Set(items.map((i) => i.id));

      // 1. Remove any objects from the registry that were deleted from pageState.textItems
      for (const [existingId, existingObj] of registry.entries()) {
        if (!currentIds.has(existingId)) {
          if (existingObj.isEditing) {
            existingObj.exitEditing();
          }
          fc.remove(existingObj);
          registry.delete(existingId);
        }
      }

      // 2. Upsert every DetectedTextItem in-place without recreating existing Textbox instances
      for (const item of items) {
        const isSelected = item.id === selectedTextId;
        const existingTb = findObjectBySourceId(item.id);
        const isCurrentlyEditing =
          Boolean(existingTb?.isEditing) ||
          (isSelected && editingLifecycleState === 'EDITING');

        // CRITICAL RULE (Problem 1 Fix):
        // Single-clicking an unedited item (`isSelected && editingLifecycleState === 'SELECTED'`)
        // must NEVER activate visual replacement or mask Layer 1.
        // Only active editing (`isCurrentlyEditing`) or actual edits (`item.isEdited || item.isRestored || item.source === 'user'`)
        // activate Layer 3 replacement rendering!
        const isVisualReplacementActive =
          item.source === 'user' ||
          item.isEdited ||
          item.isRestored ||
          isCurrentlyEditing;

        if (!item.isEdited && !item.isRestored) {
          autoRestoredOnceRef.current.delete(item.id);
        } else if (item.source !== 'user' && item.isEdited && !item.isRestored) {
          triggerBackgroundRestoreIfNeeded(item.id);
        }

        const fontSizeViewport = Math.max(6, docToViewport(item.estimatedFontSize, zoom));
        const { left, top, width } = computeAlignedViewportBox(
          item,
          zoom,
          fontSizeViewport
        );
        const charSpacing = computeFabricCharSpacing(item, zoom, fontSizeViewport);
        const fabricStyles = styleRunsToFabricStyles(item.text, item.styleRuns, zoom);
        const resolvedFontFamily =
          item.fontFamily || item.originalTypography?.originalFontFamily || 'Times New Roman';
        const baseTextboxWeight = getBaseTextboxFontWeight(item);

        const fontLoadPromises: Promise<boolean>[] = [
          ensureFontLoaded(
            resolvedFontFamily,
            baseTextboxWeight,
            item.fontStyle || 'normal',
            fontSizeViewport
          ),
        ];
        if (item.styleRuns && item.styleRuns.length > 0) {
          const seenSpecs = new Set<string>([
            `${resolvedFontFamily}:${baseTextboxWeight}:${item.fontStyle || 'normal'}`,
          ]);
          for (const r of item.styleRuns) {
            const rf = r.fontFamily || resolvedFontFamily;
            const rw = r.fontWeight || baseTextboxWeight;
            const rs = r.fontStyle || item.fontStyle || 'normal';
            const rk = `${rf}:${rw}:${rs}`;
            if (!seenSpecs.has(rk)) {
              seenSpecs.add(rk);
              fontLoadPromises.push(ensureFontLoaded(rf, rw, rs, fontSizeViewport));
            }
          }
        }

        void Promise.all(fontLoadPromises).then((results) => {
          if (results.some(Boolean)) {
            const tbObj = objectRegistryRef.current.get(item.id);
            if (tbObj) {
              try {
                fabricCache.clearFontCache(resolvedFontFamily);
                if (item.styleRuns) {
                  for (const r of item.styleRuns) {
                    if (r.fontFamily) fabricCache.clearFontCache(r.fontFamily);
                  }
                }
              } catch {
                // Ignore if cache entry absent
              }
              tbObj.dirty = true;
              tbObj.initDimensions();
              tbObj.setCoords();
              fabricRef.current?.requestRenderAll();
            }
          }
        });

        if (existingTb) {
          existingTb.isPreviewOverlayOnly = !isVisualReplacementActive;
          existingTb.showBboxOutline = showBoundingBoxes;
          existingTb.isNativePdfSource = item.source === 'pdf-native';
          existingTb.objectCaching = false;

          if (isCurrentlyEditing) {
            const textLen = (item.text || '').length;
            const prevStart = Math.min(textLen, existingTb.selectionStart ?? 0);
            const prevEnd = Math.min(textLen, existingTb.selectionEnd ?? 0);
            const textDiffersFromCanvas = existingTb.text !== item.text;
            // If user is actively typing, undoing/redoing, or applying range formatting inside this Textbox, keep text, geometry, and canonical styles synchronized
            updateExistingText(item.id, {
              ...(textDiffersFromCanvas ? { text: item.text } : {}),
              left,
              top,
              width,
              fontSize: fontSizeViewport,
              fontFamily: resolvedFontFamily,
              fontWeight: baseTextboxWeight,
              fontStyle: item.fontStyle || 'normal',
              underline: Boolean(item.underline),
              fill: item.estimatedColor || item.originalTypography?.originalColor || '#000000',
              textAlign: item.textAlign || 'left',
              lineHeight: item.lineHeight || 1.15,
              charSpacing,
              opacity: item.opacity ?? 1,
              angle: item.rotation || 0,
              scaleX: 1,
              scaleY: 1,
              styles: fabricStyles,
            });
            if (
              textDiffersFromCanvas &&
              (existingTb as unknown as { hiddenTextarea?: HTMLTextAreaElement }).hiddenTextarea
            ) {
              (existingTb as unknown as { hiddenTextarea: HTMLTextAreaElement }).hiddenTextarea.value =
                item.text;
            }
            existingTb.dirty = true;
            existingTb.initDimensions();
            existingTb.setSelectionStart(prevStart);
            existingTb.setSelectionEnd(prevEnd);
            existingTb.setCoords();
          } else {
            updateExistingText(item.id, {
              text: item.text,
              left,
              top,
              width,
              fontSize: fontSizeViewport,
              fontFamily: resolvedFontFamily,
              fontWeight: baseTextboxWeight,
              fontStyle: item.fontStyle || 'normal',
              underline: Boolean(item.underline),
              fill: item.estimatedColor || item.originalTypography?.originalColor || '#000000',
              textAlign: item.textAlign || 'left',
              lineHeight: item.lineHeight || 1.15,
              charSpacing,
              opacity: item.opacity ?? 1,
              angle: item.rotation || 0,
              scaleX: 1,
              scaleY: 1,
              styles: fabricStyles,
            });
            existingTb.dirty = true;
            existingTb.initDimensions();
            existingTb.setCoords();
          }

          if (isSelected && fc.getActiveObject() !== existingTb) {
            fc.setActiveObject(existingTb);
          } else if (!isSelected && fc.getActiveObject() === existingTb) {
            fc.discardActiveObject();
          }
          continue;
        }

        // Create the single persistent ManagedTextbox instance for this item.id
        const tb = new Textbox(item.text, {
          left,
          top,
          width,
          originX: 'left',
          originY: 'top',
          fontSize: fontSizeViewport,
          fontFamily: resolvedFontFamily,
          fontWeight: baseTextboxWeight,
          fontStyle: item.fontStyle || 'normal',
          underline: Boolean(item.underline),
          fill: item.estimatedColor || item.originalTypography?.originalColor || '#000000',
          textAlign: item.textAlign || 'left',
          lineHeight: item.lineHeight || 1.15,
          charSpacing,
          opacity: item.opacity ?? 1,
          angle: item.rotation || 0,
          scaleX: 1,
          scaleY: 1,
          styles: fabricStyles,
          objectCaching: false,
          borderColor: '#4f46e5',
          cornerColor: '#4f46e5',
          cornerStyle: 'circle',
          cornerSize: 8,
          transparentCorners: false,
          padding: 0,
          lockScalingY: true,
          lockUniScaling: true,
          splitByGrapheme: false,
          editable: true,
        }) as unknown as ManagedTextbox;

        tb.sourceTextId = item.id;
        tb.dataItemId = item.id;
        tb.documentPageId = currentPage;
        tb.layerRole = 'replacement-text';
        tb.objectType = 'canonical-textbox';
        tb.isPreviewOverlayOnly = !isVisualReplacementActive;
        tb.showBboxOutline = showBoundingBoxes;
        tb.isNativePdfSource = item.source === 'pdf-native';

        installManagedTextboxRenderHook(tb);
        registry.set(item.id, tb);
        fc.add(tb);

        if (isSelected) {
          fc.setActiveObject(tb);
        }
      }

      fc.requestRenderAll();
    } finally {
      isInternalSyncRef.current = false;
    }
  }, [
    document?.fileId,
    pageState?.textItems,
    pageState?.restorationPatches,
    currentPage,
    zoom,
    viewportWidth,
    viewportHeight,
    showBoundingBoxes,
    selectedTextId,
    editingLifecycleState,
  ]);

  if (!document || !pageState) return null;

  const patchedIds = new Set(
    pageState.restorationPatches.map((p) => p.textId).filter(Boolean)
  );

  // Only mask Layer 1 when an item is actively being edited (`editingLifecycleState === 'EDITING'`)
  // or has already been edited/restored (`item.isEdited || item.isRestored`).
  // Single-clicking an unedited item (`editingLifecycleState === 'SELECTED'`) never masks Layer 1!
  const immediateMaskItems = (pageState.textItems || []).filter(
    (item) =>
      item.source !== 'user' &&
      !patchedIds.has(item.id) &&
      (item.isEdited ||
        item.isRestored ||
        (item.id === selectedTextId && editingLifecycleState === 'EDITING'))
  );

  return (
    <main
      ref={containerRef}
      data-editing-lifecycle={editingLifecycleState}
      data-object-count={objectRegistryRef.current.size}
      className="flex-1 bg-slate-200/75 overflow-auto flex p-4 sm:p-8 relative"
    >
      {/* Document Canvas Stage: m-auto shrink-0 prevents top/left flex overflow clipping! */}
      <div
        className="m-auto shrink-0 relative bg-white shadow-xl ring-1 ring-slate-900/10 transition-transform select-none"
        style={{
          width: `${viewportWidth}px`,
          height: `${viewportHeight}px`,
        }}
      >
        {/* LAYER 1: Immutable Original Image / Full-Page Rendered PDF Preview */}
        {pageState.baseImageDataUrl ? (
          <img
            src={pageState.baseImageDataUrl}
            alt={`Document page ${currentPage}`}
            draggable={false}
            className="absolute inset-0 w-full h-full object-fill pointer-events-none select-none"
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-50 text-slate-500">
            <Loader2 className="w-7 h-7 animate-spin text-indigo-600" />
            <span className="text-xs font-medium">
              Rendering Full PDF Page {currentPage}...
            </span>
          </div>
        )}

        {/* LAYER 2A: Immediate Background Mask for Active/Edited Text Regions without an Inpaint Patch yet */}
        {immediateMaskItems.map((item) => {
          const pad = 2;
          const left = docToViewport(Math.max(0, item.bbox.x - pad), zoom);
          const top = docToViewport(Math.max(0, item.bbox.y - pad), zoom);
          const width = docToViewport(item.bbox.width + pad * 2, zoom);
          const height = docToViewport(item.bbox.height + pad * 2, zoom);

          return (
            <div
              key={`mask-${item.id}`}
              data-layer-role="background-mask"
              data-source-text-id={item.id}
              className="absolute pointer-events-none select-none"
              style={{
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                height: `${height}px`,
                backgroundColor: item.estimatedBackgroundColor || '#ffffff',
              }}
            />
          );
        })}

        {/* LAYER 2B: Non-Destructive AI / Telea Background Restoration Patches */}
        {pageState.restorationPatches.map((patch) => {
          const box = patch.expandedBbox || patch.bbox;
          const left = docToViewport(box.x, zoom);
          const top = docToViewport(box.y, zoom);
          const width = docToViewport(box.width, zoom);
          const height = docToViewport(box.height, zoom);

          return (
            <img
              key={patch.id}
              data-layer-role="restoration-patch"
              data-source-text-id={patch.textId}
              src={patch.patchDataUrl}
              alt="Restored background patch"
              draggable={false}
              className="absolute pointer-events-none select-none bg-white"
              style={{
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                height: `${height}px`,
              }}
            />
          );
        })}

        {/* LAYER 3: Interactive Fabric.js Overlay Canvas (Single Persistent Textbox per Source ID) */}
        <div className="absolute inset-0">
          <canvas ref={canvasElRef} />
        </div>
      </div>
    </main>
  );
};
