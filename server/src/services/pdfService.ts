import fs from 'fs/promises';
import { PDFDocument, PDFDict, PDFName, PDFRawStream } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import crypto from 'crypto';
import { config } from '../config/env.js';
import { HttpError } from '../middleware/upload.js';
import {
  DetectedTextItem,
  OriginalTypographySnapshot,
  PdfPageContentType,
  PdfPageMetadata,
  TextStyleRun,
} from '../types/index.js';
import {
  classifyFontName,
  inspectPdfPageFonts,
  PdfFontResourceInfo,
} from './fontEngine.js';
import { FontIdentificationService } from './typography/typographyEngine.js';
import { extractContentStreamFontOps } from './pdfNativeEditor.js';
import {
  FABRIC_BASELINE_OFFSET_RATIO,
  pdfPointsToCssPixels,
} from '../utils/coordinates.js';

export interface PdfInspectionResult {
  pageCount: number;
  documentType: 'native' | 'scanned' | 'hybrid';
  title?: string;
  author?: string;
  creator?: string;
  pages: PdfPageMetadata[];
}

interface RawPdfFragment {
  str: string;
  x: number;
  y: number;
  baselineY: number;
  pdfX: number;
  pdfBaselineY: number;
  width: number;
  height: number;
  fontSize: number;      // in SourcePixelSpace (pdfPointsToCssPixels(pdfFontSizePt, targetScale))
  pdfFontSizePt: number; // Canonical PDF font size in points (e.g. 12)
  pdfFontName: string;   // Raw PDF BaseFont (e.g. "ABCDEF+Arial-BoldMT")
  fontResourceKey: string;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  colorHex: string;
  transform: number[];
  scaleX: number;
  scaleY: number;
}

interface MergedPdfBlock extends RawPdfFragment {
  styleRuns?: TextStyleRun[];
  originalFragments: string[];
}

/**
 * Counts embedded Image XObjects on a PDFPage by inspecting its /Resources -> /XObject dictionary.
 */
function countPageImageXObjects(pdfDoc: PDFDocument, pageIndex: number): number {
  const page = pdfDoc.getPage(pageIndex);
  const resources = page.node.Resources();
  if (!resources) return 0;

  const xObjectDict = resources.lookup(PDFName.of('XObject'));
  if (!(xObjectDict instanceof PDFDict)) return 0;

  let imageCount = 0;
  for (const [, ref] of xObjectDict.entries()) {
    const obj = pdfDoc.context.lookup(ref);
    if (obj instanceof PDFRawStream || (obj && 'dict' in obj)) {
      const dict = (obj as { dict: PDFDict }).dict;
      const subtype = dict.lookup(PDFName.of('Subtype'));
      if (subtype instanceof PDFName && subtype.decodeText() === 'Image') {
        imageCount++;
      }
    }
  }
  return imageCount;
}

/**
 * Inspects a PDF file and classifies every page individually into:
 * - 'native': Contains real extractable PDF text objects and no raster image objects
 * - 'scanned': Contains rasterized/scanned image objects and 0 native text objects
 * - 'hybrid': Contains BOTH real extractable PDF text objects AND embedded raster images
 */
export async function inspectPdfFile(filePath: string): Promise<PdfInspectionResult> {
  let pdfBytes: Buffer;
  try {
    pdfBytes = await fs.readFile(filePath);
  } catch (err) {
    throw new HttpError(400, 'Failed to read uploaded PDF file.', 'PDF_READ_ERROR', err);
  }

  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(pdfBytes, {
      updateMetadata: false,
      ignoreEncryption: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown PDF error';
    if (msg.toLowerCase().includes('encrypt')) {
      throw new HttpError(
        400,
        'Encrypted or password-protected PDF files are not supported.',
        'PDF_ENCRYPTED'
      );
    }
    throw new HttpError(400, `Malformed or corrupted PDF file: ${msg}`, 'MALFORMED_PDF');
  }

  const pageCount = pdfDoc.getPageCount();
  if (pageCount === 0) {
    throw new HttpError(400, 'PDF document contains 0 pages.', 'EMPTY_PDF');
  }

  if (pageCount > config.limits.maxPdfPages) {
    throw new HttpError(
      400,
      `PDF has ${pageCount} pages, exceeding the maximum limit of ${config.limits.maxPdfPages} pages.`,
      'PDF_PAGE_LIMIT_EXCEEDED'
    );
  }

  const uint8 = new Uint8Array(pdfBytes);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfjsDoc = await loadingTask.promise;
  const pages: PdfPageMetadata[] = [];

  try {
    for (let i = 1; i <= pageCount; i++) {
      const pdfLibPage = pdfDoc.getPage(i - 1);
      const { width: origW, height: origH } = pdfLibPage.getSize();
      const rawRotation = pdfLibPage.getRotation().angle % 360;
      const rotation = (rawRotation + 360) % 360;

      const page = await pdfjsDoc.getPage(i);
      const viewport = page.getViewport({ scale: 1.0 });

      let nativeTextCount = 0;
      try {
        const textContent = await page.getTextContent();
        for (const item of textContent.items) {
          if ('str' in item && typeof item.str === 'string' && item.str.trim().length > 0) {
            nativeTextCount++;
          }
        }
      } catch {
        nativeTextCount = 0;
      }

      const imageObjectCount = countPageImageXObjects(pdfDoc, i - 1);
      const hasNativeText = nativeTextCount > 0;
      const hasRasterImages = imageObjectCount > 0;

      let pageType: PdfPageContentType = 'native';
      if (hasNativeText && hasRasterImages) {
        pageType = 'hybrid';
      } else if (!hasNativeText) {
        pageType = 'scanned';
      } else {
        pageType = 'native';
      }

      const fonts = inspectPdfPageFonts(pdfDoc, i);

      pages.push({
        pageNumber: i,
        pageType,
        width: Math.round(viewport.width * 100) / 100,
        height: Math.round(viewport.height * 100) / 100,
        originalWidth: Math.round(origW * 100) / 100,
        originalHeight: Math.round(origH * 100) / 100,
        rotation,
        hasNativeText,
        hasRasterImages,
        nativeTextCount,
        imageObjectCount,
        fonts,
      });
    }
  } finally {
    await pdfjsDoc.destroy();
  }

  const hasAnyNative = pages.some((p) => p.pageType === 'native');
  const hasAnyScanned = pages.some((p) => p.pageType === 'scanned');
  const hasAnyHybrid = pages.some((p) => p.pageType === 'hybrid');

  let documentType: 'native' | 'scanned' | 'hybrid' = 'native';
  if (hasAnyHybrid || (hasAnyNative && hasAnyScanned)) {
    documentType = 'hybrid';
  } else if (hasAnyScanned) {
    documentType = 'scanned';
  }

  return {
    pageCount,
    documentType,
    title: pdfDoc.getTitle() || undefined,
    author: pdfDoc.getAuthor() || undefined,
    creator: pdfDoc.getCreator() || undefined,
    pages,
  };
}

/**
 * Extracts embedded native text items from a specific PDF page using PDF.js + pdf-lib Font Inspector
 * + Content Stream Font Operator Correlation, preserving character-level styleRuns (e.g., "Date:" bold
 * + "October 23, 2026" normal) and canonical font size.
 */
export async function extractNativePdfPageText(
  filePath: string,
  pageNumber: number,
  targetScale = 1.5
): Promise<{
  pageNumber: number;
  docWidth: number;
  docHeight: number;
  pdfPointWidth: number;
  pdfPointHeight: number;
  rotation: number;
  fonts: PdfFontResourceInfo[];
  textItems: DetectedTextItem[];
}> {
  const pdfBytes = await fs.readFile(filePath);
  const pdfDoc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const pageFonts = inspectPdfPageFonts(pdfDoc, pageNumber);
  const streamFontOps = extractContentStreamFontOps(pdfDoc, pageNumber);
  let streamOpCursor = 0;

  const uint8 = new Uint8Array(pdfBytes);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfjsDoc = await loadingTask.promise;
  try {
    if (pageNumber < 1 || pageNumber > pdfjsDoc.numPages) {
      throw new HttpError(
        400,
        `Page number ${pageNumber} is out of range (1..${pdfjsDoc.numPages}).`,
        'INVALID_PAGE'
      );
    }

    const page = await pdfjsDoc.getPage(pageNumber);
    const pointViewport = page.getViewport({ scale: 1.0 });
    const viewport = page.getViewport({ scale: targetScale });

    // Populate page.commonObjs with actual PDF FontFaceObjects so rawItem.fontName resolves 100% reliably
    try {
      await page.getOperatorList();
    } catch {
      // Continue with content stream and dictionary font inspection if operator list partially fails
    }

    const textContent = await page.getTextContent();
    const stylesDict = (textContent.styles || {}) as Record<
      string,
      { fontFamily?: string; ascent?: number; descent?: number }
    >;

    const rawFragments: RawPdfFragment[] = [];

    for (const rawItem of textContent.items) {
      if (!('str' in rawItem)) continue;
      const str = rawItem.str;
      if (!str || !str.trim()) continue;

      const rawTransform: number[] = Array.isArray(rawItem.transform)
        ? rawItem.transform.map((n: number) => Number(n) || 0)
        : [12, 0, 0, 12, 0, 0];

      // Extract canonical unscaled PDF font size in PDF points directly from the PDF text matrix
      const matrixFontSizePt = Math.hypot(rawTransform[2], rawTransform[3]);
      const matrixScaleXPt = Math.hypot(rawTransform[0], rawTransform[1]);
      const pdfX = rawTransform[4];
      const pdfBaselineY = rawTransform[5];

      const tx = pdfjsLib.Util.transform(viewport.transform, rawTransform);
      const x = tx[4];
      const baselineY = tx[5];

      const internalKey = rawItem.fontName || '';
      const styleEntry = stylesDict[internalKey];

      // 0. Check PDF.js commonObjs for the loaded PDF font object
      interface PdfJsCommonFontObj {
        name?: string;
        bold?: boolean;
        italic?: boolean;
        ascent?: number;
        descent?: number;
      }
      let commonFontObj = null as PdfJsCommonFontObj | null;
      if (internalKey) {
        try {
          const commonObjs = (page as unknown as {
            commonObjs?: { has?: (k: string) => boolean; get?: (k: string) => unknown };
          }).commonObjs;
          if (commonObjs && typeof commonObjs.get === 'function') {
            if (!commonObjs.has || commonObjs.has(internalKey)) {
              commonFontObj = (commonObjs.get(internalKey) as PdfJsCommonFontObj) || null;
            }
          }
        } catch {
          commonFontObj = null;
        }
      }

      // 1. Try exact match from content stream Tf -> Tj/TJ sequence
      let resolvedRawFontName = '';
      let resolvedResourceKey = internalKey || 'F1';
      let streamFontSizePt: number | undefined;
      let resolvedColorHex = '#000000';

      const trimmedStr = str.trim();
      for (let k = streamOpCursor; k < streamFontOps.length; k++) {
        const op = streamFontOps[k];
        if (op.text === trimmedStr || op.text.includes(trimmedStr) || trimmedStr.includes(op.text)) {
          resolvedResourceKey = op.fontResourceKey || resolvedResourceKey;
          streamFontSizePt = op.fontSizePt;
          resolvedColorHex = op.colorHex || '#000000';
          const matchedRes = pageFonts.find((f) => f.resourceKey === op.fontResourceKey);
          if (matchedRes) {
            resolvedRawFontName = matchedRes.rawBaseFont;
            streamOpCursor = k + 1;
            break;
          }
        }
      }

      // 2. If commonFontObj from PDF.js has the exact PDF BaseFont name, use it
      if (!resolvedRawFontName && commonFontObj?.name) {
        resolvedRawFontName = commonFontObj.name;
        const matchedByBase = pageFonts.find(
          (f) =>
            f.rawBaseFont === commonFontObj?.name ||
            f.cleanFontName === commonFontObj?.name
        );
        if (matchedByBase) {
          resolvedResourceKey = matchedByBase.resourceKey;
        }
      }

      // 3. Fallback to direct resourceKey or g_d0_fN 1-based index
      if (!resolvedRawFontName) {
        const directResourceMatch = pageFonts.find(
          (f) => f.resourceKey === internalKey
        );
        if (directResourceMatch) {
          resolvedRawFontName = directResourceMatch.rawBaseFont;
          resolvedResourceKey = directResourceMatch.resourceKey;
        } else {
          const idxMatch = internalKey.match(/_f(\d+)$/);
          if (idxMatch) {
            const idx0 = parseInt(idxMatch[1], 10) - 1;
            if (idx0 >= 0 && idx0 < pageFonts.length) {
              resolvedRawFontName = pageFonts[idx0].rawBaseFont;
              resolvedResourceKey = pageFonts[idx0].resourceKey;
            }
          }
        }
      }

      // 4. Fallback to style category match
      if (!resolvedRawFontName) {
        if (pageFonts.length === 1) {
          resolvedRawFontName = pageFonts[0].rawBaseFont;
          resolvedResourceKey = pageFonts[0].resourceKey;
        } else if (styleEntry?.fontFamily) {
          const styleFam = styleEntry.fontFamily.toLowerCase();
          const categoryMatch = pageFonts.find(
            (f) =>
              f.category === styleFam ||
              f.cleanFontName.toLowerCase().includes(styleFam)
          );
          resolvedRawFontName =
            categoryMatch?.rawBaseFont ||
            pageFonts[0]?.rawBaseFont ||
            styleEntry.fontFamily;
          if (categoryMatch) resolvedResourceKey = categoryMatch.resourceKey;
        } else if (pageFonts.length > 0) {
          resolvedRawFontName = pageFonts[0].rawBaseFont;
          resolvedResourceKey = pageFonts[0].resourceKey;
        } else {
          resolvedRawFontName = internalKey || 'Helvetica';
        }
      }

      const classified = classifyFontName(resolvedRawFontName);
      const finalWeight: 'normal' | 'bold' =
        classified.fontWeight === 'bold' || commonFontObj?.bold ? 'bold' : 'normal';
      const finalStyle: 'normal' | 'italic' =
        classified.fontStyle === 'italic' || commonFontObj?.italic ? 'italic' : 'normal';

      // Canonical PDF font size in points (e.g. 12 pt)
      const rawPt =
        matrixFontSizePt > 0
          ? matrixFontSizePt
          : streamFontSizePt && streamFontSizePt > 0
            ? streamFontSizePt
            : 12;
      const pdfFontSizePt = Math.max(4, Math.round(rawPt * 100) / 100);

      // Single explicit conversion from PDF points to SourcePixelSpace
      const canonicalFontSizePx = Math.max(
        6,
        pdfPointsToCssPixels(pdfFontSizePt, targetScale)
      );

      const widthPx =
        rawItem.width && rawItem.width > 0
          ? rawItem.width * targetScale
          : str.length * (canonicalFontSizePx * 0.52);
      const heightPx = Math.max(
        canonicalFontSizePx,
        Math.round(canonicalFontSizePx * 1.15 * 100) / 100
      );

      // Align top edge `y` with Fabric.js Textbox first-line baseline offset (FABRIC_BASELINE_OFFSET_RATIO)
      const y = baselineY - canonicalFontSizePx * FABRIC_BASELINE_OFFSET_RATIO;

      const horizRatio =
        matrixFontSizePt > 0 && matrixScaleXPt > 0
          ? Math.round((matrixScaleXPt / matrixFontSizePt) * 1000) / 1000
          : 1;

      rawFragments.push({
        str,
        x: Math.max(0, x),
        y: Math.max(0, y),
        baselineY: Math.max(0, baselineY),
        pdfX: Math.round(pdfX * 100) / 100,
        pdfBaselineY: Math.round(pdfBaselineY * 100) / 100,
        width: Math.max(4, widthPx),
        height: Math.max(8, heightPx),
        fontSize: canonicalFontSizePx,
        pdfFontSizePt,
        pdfFontName: resolvedRawFontName,
        fontResourceKey: resolvedResourceKey,
        fontFamily: classified.matchedFamily,
        fontWeight: finalWeight,
        fontStyle: finalStyle,
        colorHex: resolvedColorHex,
        transform: rawTransform,
        scaleX: horizRatio || 1,
        scaleY: 1,
      });
    }

    const mergedBlocks = mergeAdjacentPdfTextFragments(rawFragments);

    const textItems: DetectedTextItem[] = mergedBlocks.map((block, idx) => {
      const fontClassified = classifyFontName(block.pdfFontName);
      const roundedX = Math.round(block.x * 100) / 100;
      const roundedY = Math.round(block.y * 100) / 100;
      const roundedW = Math.round(block.width * 100) / 100;
      const roundedH = Math.round(block.height * 100) / 100;
      const roundedBaselinePx = Math.round(block.baselineY * 100) / 100;
      const resolvedFamily = block.fontFamily || fontClassified.matchedFamily;
      const resolvedColor = block.colorHex || '#000000';
      const fontIdentification = FontIdentificationService.identifyPdfFont(
        block.pdfFontName,
        block.fontResourceKey,
        pageFonts,
        block.fontWeight,
        block.fontStyle
      );

      const originalTypography: OriginalTypographySnapshot = {
        originalFontName: block.pdfFontName,
        originalFontFamily: resolvedFamily,
        originalFontSize: block.pdfFontSizePt,
        originalFontWeight: block.fontWeight,
        originalFontStyle: block.fontStyle,
        originalColor: resolvedColor,
        originalCharacterSpacing: 0,
        originalLineHeight: 1.15,
        originalTextAlignment: 'left',
        originalPosition: {
          x: roundedX,
          y: roundedY,
          pdfX: block.pdfX,
          pdfY: block.pdfBaselineY,
        },
        originalWidth: roundedW,
        originalHeight: roundedH,
        originalScaleX: block.scaleX || 1,
        originalScaleY: block.scaleY || 1,
        originalTransform: block.transform,
        originalBaseline: {
          px: roundedBaselinePx,
          pdfPt: block.pdfBaselineY,
          ascentRatio: FABRIC_BASELINE_OFFSET_RATIO,
        },
        originalFontResource: block.fontResourceKey,
        originalStyleRuns: block.styleRuns ? block.styleRuns.map((r) => ({ ...r })) : undefined,
        fontIdentification,
      };

      return {
        id: `pdf-native-${pageNumber}-${idx + 1}-${crypto
          .createHash('md5')
          .update(`${pageNumber}:${block.pdfX.toFixed(1)}:${block.pdfBaselineY.toFixed(1)}:${block.str}`)
          .digest('hex')
          .slice(0, 6)}`,
        originalText: block.str,
        text: block.str,
        bbox: {
          x: roundedX,
          y: roundedY,
          width: roundedW,
          height: roundedH,
        },
        x: roundedX,
        y: roundedY,
        width: roundedW,
        height: roundedH,
        confidence: 100,
        pageNumber,
        estimatedFontSize: block.fontSize,
        originalFontSize: block.fontSize,
        pdfFontSizePt: block.pdfFontSizePt,
        renderScale: targetScale,
        baselineY: roundedBaselinePx,
        estimatedColor: resolvedColor,
        estimatedBackgroundColor: '#ffffff',
        fontFamily: resolvedFamily,
        rawFontName: fontClassified.cleanFontName,
        fontResourceKey: block.fontResourceKey,
        isSubsetFont: fontClassified.isSubset,
        isEmbeddedFont: fontIdentification.isEmbeddedResource,
        similarFonts: fontClassified.similarFonts,
        fontIdentification,
        fontWeight: block.fontWeight,
        fontStyle: block.fontStyle,
        underline: false,
        styleRuns: block.styleRuns,
        originalFragments: block.originalFragments,
        originalTypography,
        textAlign: 'left',
        letterSpacing: 0,
        lineHeight: 1.15,
        opacity: 1,
        rotation: 0,
        source: 'pdf-native',
        isEdited: false,
        isRestored: false,
      };
    });

    return {
      pageNumber,
      docWidth: Math.round(viewport.width * 100) / 100,
      docHeight: Math.round(viewport.height * 100) / 100,
      pdfPointWidth: Math.round(pointViewport.width * 100) / 100,
      pdfPointHeight: Math.round(pointViewport.height * 100) / 100,
      rotation: viewport.rotation,
      fonts: pageFonts,
      textItems,
    };
  } finally {
    await pdfjsDoc.destroy();
  }
}

/**
 * Merges adjacent PDF text fragments on the same baseline into logical lines while
 * preserving per-fragment character style runs (e.g., "Date:" bold + "October 23, 2026" normal).
 */
function mergeAdjacentPdfTextFragments(fragments: RawPdfFragment[]): MergedPdfBlock[] {
  if (fragments.length === 0) return [];

  const sorted = [...fragments].sort((a, b) => {
    if (Math.abs(a.y - b.y) <= Math.min(a.height, b.height) * 0.45) {
      return a.x - b.x;
    }
    return a.y - b.y;
  });

  const merged: MergedPdfBlock[] = [];
  for (const frag of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({
        ...frag,
        originalFragments: [frag.str],
        styleRuns: [
          {
            start: 0,
            end: frag.str.length,
            text: frag.str,
            fontWeight: frag.fontWeight,
            fontStyle: frag.fontStyle,
            fontFamily: frag.fontFamily,
            rawFontName: frag.pdfFontName,
            fontResourceKey: frag.fontResourceKey,
            fontSize: frag.fontSize,
            pdfFontSizePt: frag.pdfFontSizePt,
            color: frag.colorHex,
            scaleX: frag.scaleX,
            pdfX: frag.pdfX,
            pdfBaselineY: frag.pdfBaselineY,
            transform: frag.transform,
          },
        ],
      });
      continue;
    }

    const sameLine = Math.abs(prev.y - frag.y) <= Math.min(prev.height, frag.height) * 0.45;
    const horizontalGap = frag.x - (prev.x + prev.width);
    const maxAllowedGap = prev.fontSize * 1.4;
    const similarSize = Math.abs(prev.fontSize - frag.fontSize) <= 3;

    if (
      sameLine &&
      horizontalGap >= -prev.fontSize * 0.5 &&
      horizontalGap <= maxAllowedGap &&
      similarSize
    ) {
      const needsSpace =
        horizontalGap > prev.fontSize * 0.18 &&
        !prev.str.endsWith(' ') &&
        !frag.str.startsWith(' ');
      const spaceStr = needsSpace ? ' ' : '';
      const runStart = prev.str.length;
      prev.str = `${prev.str}${spaceStr}${frag.str}`;
      const runEnd = prev.str.length;

      prev.originalFragments.push(frag.str);
      if (!prev.styleRuns) {
        prev.styleRuns = [];
      }
      const lastRun = prev.styleRuns[prev.styleRuns.length - 1];
      if (
        lastRun &&
        lastRun.fontWeight === frag.fontWeight &&
        lastRun.fontStyle === frag.fontStyle &&
        lastRun.fontFamily === frag.fontFamily &&
        lastRun.fontResourceKey === frag.fontResourceKey &&
        lastRun.color === frag.colorHex
      ) {
        lastRun.end = runEnd;
        lastRun.text = prev.str.slice(lastRun.start, runEnd);
      } else {
        prev.styleRuns.push({
          start: runStart,
          end: runEnd,
          text: prev.str.slice(runStart, runEnd),
          fontWeight: frag.fontWeight,
          fontStyle: frag.fontStyle,
          fontFamily: frag.fontFamily,
          rawFontName: frag.pdfFontName,
          fontResourceKey: frag.fontResourceKey,
          fontSize: frag.fontSize,
          pdfFontSizePt: frag.pdfFontSizePt,
          color: frag.colorHex,
          scaleX: frag.scaleX,
          pdfX: frag.pdfX,
          pdfBaselineY: frag.pdfBaselineY,
          transform: frag.transform,
        });
      }

      const rightEdge = Math.max(prev.x + prev.width, frag.x + frag.width);
      prev.x = Math.min(prev.x, frag.x);
      prev.width = rightEdge - prev.x;
      prev.y = Math.min(prev.y, frag.y);
      prev.height = Math.max(prev.height, frag.height);
    } else {
      merged.push({
        ...frag,
        originalFragments: [frag.str],
        styleRuns: [
          {
            start: 0,
            end: frag.str.length,
            text: frag.str,
            fontWeight: frag.fontWeight,
            fontStyle: frag.fontStyle,
            fontFamily: frag.fontFamily,
            rawFontName: frag.pdfFontName,
            fontResourceKey: frag.fontResourceKey,
            fontSize: frag.fontSize,
            pdfFontSizePt: frag.pdfFontSizePt,
            color: frag.colorHex,
            scaleX: frag.scaleX,
            pdfX: frag.pdfX,
            pdfBaselineY: frag.pdfBaselineY,
            transform: frag.transform,
          },
        ],
      });
    }
  }

  // Normalize styleRuns: only keep `styleRuns` array when there is mixed formatting on the line,
  // and set the block's default weight/style to the dominant (longest) run's weight/style.
  for (const block of merged) {
    const runs = block.styleRuns || [];
    if (runs.length <= 1) {
      block.styleRuns = undefined;
      continue;
    }

    const first = runs[0];
    const hasMixed = runs.some(
      (r) =>
        r.fontWeight !== first.fontWeight ||
        r.fontStyle !== first.fontStyle ||
        r.fontFamily !== first.fontFamily
    );

    if (!hasMixed) {
      block.styleRuns = undefined;
    } else {
      // Base Textbox fontWeight must remain 'normal' whenever any normal segment exists on the line
      // so selection, toolbar state, and typing in normal segments never default to bold.
      const hasNormalRun = runs.some((r) => (r.fontWeight || 'normal') === 'normal');
      block.fontWeight = hasNormalRun ? 'normal' : 'bold';
      block.styleRuns = runs.map((r) => ({
        ...r,
        fontWeight: r.fontWeight || 'normal',
        fontStyle: r.fontStyle || 'normal',
      }));
    }
  }

  return merged;
}
