import fs from 'fs/promises';
import { PDFDocument, PDFPage, rgb, degrees } from 'pdf-lib';
import {
  PageCompositeInput,
  renderPageToImageBuffer,
  dataUrlToBuffer,
} from './imageExporter.js';
import { HttpError } from '../../middleware/upload.js';
import { DetectedTextItem, PdfPageContentType } from '../../types/index.js';
import { applyNativeEditsToPdfPage } from '../pdfNativeEditor.js';
import {
  cssPixelsToPdfPoints,
  PageGeometry,
  sourcePixelBoxToPdfPoints,
  visualPdfPointToRawMediaBox,
} from '../../utils/coordinates.js';
import {
  resolveStandardFont,
  sanitizeTextForPdfStandardFont,
} from '../fontEngine.js';

export interface PdfExportOptions {
  scaleMultiplier?: number;  // e.g. 1.5, 2.0, 3.0 for scanned/hybrid raster operations
  imageFormat?: 'png' | 'jpg';
  jpgQuality?: number;       // 1..100
  mode?: 'auto' | 'native' | 'flattened'; // Default 'auto': preserves native/hybrid vector PDF structure!
  sourcePdfFilePath?: string; // Path to original uploaded PDF when document is a PDF
}

export interface PdfExportPageSpec extends Omit<PageCompositeInput, 'baseImageBuffer'> {
  pageType?: PdfPageContentType;
  pdfPointWidth?: number;    // Rotation-adjusted page width in PDF points (1/72 inch)
  pdfPointHeight?: number;   // Rotation-adjusted page height in PDF points
  rotation?: number;         // 0, 90, 180, 270
  baseImageBuffer?: Buffer;  // Optional for native PDF pages (only required for scanned/flattened pages)
}

function parseHexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = (hex || '#111827').replace('#', '').trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  return { r: 0.07, g: 0.09, b: 0.15 };
}

async function drawStyledTextItemOnPdfPage(
  pdfDoc: PDFDocument,
  pdfPage: PDFPage,
  item: DetectedTextItem,
  geometry: PageGeometry,
  rawMediaBoxSize?: { width: number; height: number }
): Promise<void> {
  const pdfCoords = sourcePixelBoxToPdfPoints(
    { x: item.x, y: item.y, width: item.width, height: item.height },
    item.estimatedFontSize,
    geometry,
    {
      pdfFontSizePt: item.pdfFontSizePt,
      originalTypography: item.originalTypography,
    }
  );
  const defaultRgb = parseHexToRgb(item.estimatedColor);
  const opacity = item.opacity ?? 1;
  const pageRenderScale = geometry.sourcePixelHeight / Math.max(1, geometry.pdfPointHeight);
  const mediaBox = rawMediaBoxSize || {
    width: geometry.pdfPointWidth,
    height: geometry.pdfPointHeight,
  };

  if (item.styleRuns && item.styleRuns.length > 0 && !item.text.includes('\n')) {
    const preparedRuns: Array<{
      slice: string;
      font: Awaited<ReturnType<typeof pdfDoc.embedFont>>;
      fontSizePts: number;
      widthPts: number;
      colorRgb: { r: number; g: number; b: number };
      underline: boolean;
    }> = [];
    let totalWidthPts = 0;

    for (const run of item.styleRuns) {
      const slice = sanitizeTextForPdfStandardFont(item.text.slice(run.start, run.end));
      if (!slice) continue;
      const runStdFont = resolveStandardFont(
        run.fontFamily || item.fontFamily || 'Inter',
        run.fontWeight || item.fontWeight || 'normal',
        run.fontStyle || item.fontStyle || 'normal'
      );
      const runEmbedded = await pdfDoc.embedFont(runStdFont);
      const runFontSizePts =
        run.pdfFontSizePt && run.pdfFontSizePt > 0
          ? run.pdfFontSizePt
          : run.fontSize && run.fontSize > 0
            ? cssPixelsToPdfPoints(run.fontSize, pageRenderScale)
            : pdfCoords.pdfFontSize;
      const wPts = runEmbedded.widthOfTextAtSize(slice, runFontSizePts);
      totalWidthPts += wPts;

      preparedRuns.push({
        slice,
        font: runEmbedded,
        fontSizePts: runFontSizePts,
        widthPts: wPts,
        colorRgb: run.color ? parseHexToRgb(run.color) : defaultRgb,
        underline: run.underline ?? Boolean(item.underline),
      });
    }

    let cursorVisX = pdfCoords.pdfX;
    if (item.textAlign === 'center') {
      cursorVisX = pdfCoords.pdfX + (pdfCoords.pdfWidth - totalWidthPts) / 2;
    } else if (item.textAlign === 'right') {
      cursorVisX = pdfCoords.pdfX + pdfCoords.pdfWidth - totalWidthPts;
    }

    for (const prep of preparedRuns) {
      const mapped = visualPdfPointToRawMediaBox(
        cursorVisX,
        pdfCoords.baselinePdfY,
        mediaBox.width,
        mediaBox.height,
        geometry.rotation
      );
      pdfPage.drawText(prep.slice, {
        x: mapped.rawX,
        y: mapped.rawY,
        size: prep.fontSizePts,
        font: prep.font,
        color: rgb(prep.colorRgb.r, prep.colorRgb.g, prep.colorRgb.b),
        opacity,
        rotate: degrees(mapped.drawAngleDeg - (item.rotation || 0)),
      });
      if (prep.underline) {
        const underlineY = mapped.rawY - prep.fontSizePts * 0.12;
        pdfPage.drawLine({
          start: { x: mapped.rawX, y: underlineY },
          end: { x: mapped.rawX + prep.widthPts, y: underlineY },
          thickness: Math.max(0.75, prep.fontSizePts * 0.06),
          color: rgb(prep.colorRgb.r, prep.colorRgb.g, prep.colorRgb.b),
          opacity,
        });
      }
      cursorVisX += prep.widthPts;
    }
    return;
  }

  const stdFont = resolveStandardFont(
    item.fontFamily || 'Inter',
    item.fontWeight || 'normal',
    item.fontStyle || 'normal'
  );
  const embeddedFont = await pdfDoc.embedFont(stdFont);
  const lines = item.text.split(/\r?\n/);
  const lineHeightPts = pdfCoords.pdfFontSize * (item.lineHeight || 1.2);

  for (let idx = 0; idx < lines.length; idx++) {
    const safeLine = sanitizeTextForPdfStandardFont(lines[idx]);
    if (!safeLine) continue;
    const lineWidthPts = embeddedFont.widthOfTextAtSize(safeLine, pdfCoords.pdfFontSize);
    let alignedVisX = pdfCoords.pdfX;
    if (item.textAlign === 'center') {
      alignedVisX = pdfCoords.pdfX + (pdfCoords.pdfWidth - lineWidthPts) / 2;
    } else if (item.textAlign === 'right') {
      alignedVisX = pdfCoords.pdfX + pdfCoords.pdfWidth - lineWidthPts;
    }
    const alignedVisY = pdfCoords.baselinePdfY - idx * lineHeightPts;
    const mapped = visualPdfPointToRawMediaBox(
      alignedVisX,
      alignedVisY,
      mediaBox.width,
      mediaBox.height,
      geometry.rotation
    );

    pdfPage.drawText(safeLine, {
      x: mapped.rawX,
      y: mapped.rawY,
      size: pdfCoords.pdfFontSize,
      font: embeddedFont,
      color: rgb(defaultRgb.r, defaultRgb.g, defaultRgb.b),
      opacity,
      rotate: degrees(mapped.drawAngleDeg - (item.rotation || 0)),
    });
    if (item.underline) {
      const underlineY = mapped.rawY - pdfCoords.pdfFontSize * 0.12;
      pdfPage.drawLine({
        start: { x: mapped.rawX, y: underlineY },
        end: { x: mapped.rawX + lineWidthPts, y: underlineY },
        thickness: Math.max(0.75, pdfCoords.pdfFontSize * 0.06),
        color: rgb(defaultRgb.r, defaultRgb.g, defaultRgb.b),
        opacity,
      });
    }
  }
}

/**
 * Smart Dual-Engine PDF Exporter:
 * - Strategy A (Native PDF): Copies the original PDF page, edits the actual PDF content stream
 *   via `applyNativeEditsToPdfPage` (physically removing deleted/replaced text operators and
 *   writing real selectable vector PDF text), preserving 100% of unaffected vector graphics and selectable text.
 * - Strategy C (Hybrid PDF): Preserves the native PDF page and edits native text in-stream,
 *   while overlaying localized background restoration patches (`RestorationPatch`) and selectable
 *   replacement text only on the modified scanned image regions.
 * - Strategy B (Scanned PDF / Image-to-PDF / Explicit Flattened Mode): Embeds the high-resolution
 *   restored page image and writes any replacement/added text as selectable vector PDF text on top.
 */
export async function exportDocumentToPdf(
  pages: PdfExportPageSpec[],
  options: PdfExportOptions = {}
): Promise<{
  pdfBuffer: Buffer;
  pageCount: number;
  exportModeUsed: 'native-vector' | 'hybrid-vector' | 'scanned-searchable' | 'flattened';
}> {
  if (!pages || pages.length === 0) {
    throw new HttpError(400, 'At least one page is required to export a PDF.', 'NO_PAGES_TO_EXPORT');
  }

  const sortedPages = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const requestedMode = options.mode || 'auto';
  const scaleMultiplier = Math.max(1, Math.min(4, options.scaleMultiplier || 2));
  const useFormat = options.imageFormat || 'png';
  const jpgQuality = options.jpgQuality || 92;

  let sourcePdfDoc: PDFDocument | null = null;
  if (options.sourcePdfFilePath) {
    try {
      const rawPdfBytes = await fs.readFile(options.sourcePdfFilePath);
      sourcePdfDoc = await PDFDocument.load(rawPdfBytes, { updateMetadata: false });
    } catch {
      sourcePdfDoc = null;
    }
  }

  const outPdf = await PDFDocument.create();
  outPdf.setProducer('PhoText Studio Dual-Engine PDF Processor');
  outPdf.setCreationDate(new Date());

  let anyNativeUsed = false;
  let anyHybridUsed = false;
  let anyScannedUsed = false;

  for (const pageSpec of sortedPages) {
    const pageType: PdfPageContentType =
      pageSpec.pageType || (sourcePdfDoc ? 'native' : 'scanned');

    const useNativeStreamEngine =
      sourcePdfDoc !== null &&
      requestedMode !== 'flattened' &&
      (pageType === 'native' || pageType === 'hybrid');

    if (useNativeStreamEngine && sourcePdfDoc) {
      const srcPageIndex = pageSpec.pageNumber - 1;
      if (srcPageIndex < 0 || srcPageIndex >= sourcePdfDoc.getPageCount()) {
        throw new HttpError(
          400,
          `Page ${pageSpec.pageNumber} does not exist in source PDF.`,
          'INVALID_EXPORT_PAGE'
        );
      }

      // Copy the single page into a temporary working PDFDocument so applyNativeEditsToPdfPage
      // can safely mutate its content stream and embed fonts, then copy into outPdf
      const tempDoc = await PDFDocument.create();
      const [copiedTempPage] = await tempDoc.copyPages(sourcePdfDoc, [srcPageIndex]);
      tempDoc.addPage(copiedTempPage);

      const rawSize = copiedTempPage.getSize();
      const rawRot = (copiedTempPage.getRotation().angle % 360 + 360) % 360;
      const isRotated90or270 = rawRot === 90 || rawRot === 270;
      const visWidthPts =
        pageSpec.pdfPointWidth || (isRotated90or270 ? rawSize.height : rawSize.width);
      const visHeightPts =
        pageSpec.pdfPointHeight || (isRotated90or270 ? rawSize.width : rawSize.height);

      const geometry: PageGeometry = {
        pdfPointWidth: visWidthPts,
        pdfPointHeight: visWidthPts && visHeightPts ? visHeightPts : rawSize.height,
        sourcePixelWidth: pageSpec.docWidth || visWidthPts,
        sourcePixelHeight: pageSpec.docHeight || visHeightPts,
        rotation: pageSpec.rotation ?? rawRot,
      };

      // Apply native content stream edits (physical deletion of old Tj/TJ operators + vector text replacement)
      await applyNativeEditsToPdfPage(
        tempDoc,
        1,
        pageSpec.textItems || [],
        pageSpec.initialNativeItems || [],
        geometry
      );

      const editedTempPage = tempDoc.getPage(0);

      // For Hybrid pages (or if user applied AI background restoration patches on an image region of a page),
      // embed only the localized restoration patches at their exact PDF point coordinates
      // and write any edited OCR text items as selectable vector PDF text over the restored region!
      if ((pageSpec.restorationPatches && pageSpec.restorationPatches.length > 0) || pageType === 'hybrid') {
        anyHybridUsed = true;
        for (const patch of pageSpec.restorationPatches || []) {
          if (!patch.patchDataUrl) continue;
          const patchBuf = dataUrlToBuffer(patch.patchDataUrl);
          const embeddedPatch = await tempDoc.embedPng(patchBuf);
          const box = patch.expandedBbox || patch.bbox;
          const pdfBox = sourcePixelBoxToPdfPoints(box, 12, geometry);

          const mapped = visualPdfPointToRawMediaBox(
            pdfBox.pdfX,
            pdfBox.pdfY,
            rawSize.width,
            rawSize.height,
            geometry.rotation
          );

          editedTempPage.drawImage(embeddedPatch, {
            x: mapped.rawX,
            y: mapped.rawY,
            width: pdfBox.pdfWidth,
            height: pdfBox.pdfHeight,
            rotate: degrees(mapped.drawAngleDeg),
          });
        }

        // Also draw any edited OCR text items on hybrid pages as real selectable PDF text
        const editedOcrItems = (pageSpec.textItems || []).filter(
          (item) => item.source === 'ocr' && (item.isEdited || item.isRestored) && item.text.trim().length > 0
        );

        for (const ocrItem of editedOcrItems) {
          await drawStyledTextItemOnPdfPage(tempDoc, editedTempPage, ocrItem, geometry, rawSize);
        }
      } else {
        anyNativeUsed = true;
      }

      const [finalPage] = await outPdf.copyPages(tempDoc, [0]);
      outPdf.addPage(finalPage);
      continue;
    }

    // Strategy B: Scanned PDF Page, Standalone Image Document, or Explicit Flattened PDF Export
    anyScannedUsed = true;
    if (!pageSpec.baseImageBuffer) {
      throw new HttpError(
        400,
        `Rendered image buffer is required to export scanned/flattened page ${pageSpec.pageNumber}.`,
        'MISSING_SCANNED_PAGE_IMAGE'
      );
    }

    // When requestedMode === 'flattened', render text into the raster image;
    // Otherwise ('auto' or 'native' on a scanned/image document), render the restored background image
    // AND write the edited/added text items as a real selectable PDF text layer on top!
    const rasterizeTextIntoImage = requestedMode === 'flattened';

    const rendered = await renderPageToImageBuffer(
      {
        ...pageSpec,
        baseImageBuffer: pageSpec.baseImageBuffer,
        textItems: rasterizeTextIntoImage ? pageSpec.textItems : [],
      },
      {
        format: useFormat,
        quality: jpgQuality,
        scaleMultiplier,
        preserveTransparency: true,
      }
    );

    const embeddedImage =
      rendered.extension === 'jpg'
        ? await outPdf.embedJpg(rendered.buffer)
        : await outPdf.embedPng(rendered.buffer);

    const pageWidthPts = Math.max(
      36,
      pageSpec.pdfPointWidth || pageSpec.docWidth || rendered.width
    );
    const pageHeightPts = Math.max(
      36,
      pageSpec.pdfPointHeight || pageSpec.docHeight || rendered.height
    );

    const pdfPage = outPdf.addPage([pageWidthPts, pageHeightPts]);
    pdfPage.drawImage(embeddedImage, {
      x: 0,
      y: 0,
      width: pageWidthPts,
      height: pageHeightPts,
    });

    if (!rasterizeTextIntoImage) {
      const geometry: PageGeometry = {
        pdfPointWidth: pageWidthPts,
        pdfPointHeight: pageHeightPts,
        sourcePixelWidth: pageSpec.docWidth || pageWidthPts,
        sourcePixelHeight: pageSpec.docHeight || pageHeightPts,
        rotation: 0,
      };

      const activeItems = (pageSpec.textItems || []).filter(
        (item) =>
          item.text.trim().length > 0 &&
          (item.source === 'user' || item.isEdited || item.isRestored)
      );

      for (const item of activeItems) {
        await drawStyledTextItemOnPdfPage(outPdf, pdfPage, item, geometry);
      }
    }
  }

  const pdfBytes = await outPdf.save();
  const exportModeUsed =
    requestedMode === 'flattened'
      ? 'flattened'
      : anyHybridUsed
        ? 'hybrid-vector'
        : anyNativeUsed
          ? 'native-vector'
          : 'scanned-searchable';

  return {
    pdfBuffer: Buffer.from(pdfBytes),
    pageCount: sortedPages.length,
    exportModeUsed,
  };
}

// Keep backwards-compatible alias
export const exportFlattenedPdf = exportDocumentToPdf;
