import { BoundingBox, OriginalTypographySnapshot } from '../types/index.js';

/**
 * Fabric.js Textbox places the first line's alphabetic baseline at:
 *   top + fontSize * _fontSizeMult * (1 - _fontSizeFraction)
 * where _fontSizeMult = 1.13 and _fontSizeFraction = 0.222.
 * Using this exact constant in both PDF extraction and PDF export eliminates
 * vertical baseline shift when entering/exiting edit mode or exporting.
 */
export const FABRIC_BASELINE_OFFSET_RATIO = 1.13 * (1 - 0.222); // 0.87914

/**
 * Single explicit conversion from PDF user-space points (1/72 inch) to Source/CSS pixels.
 * Do not call a second time on an already converted pixel size.
 */
export function pdfPointsToCssPixels(pdfPt: number, renderScale = 1.5): number {
  return round2(pdfPt * renderScale);
}

/**
 * Single explicit conversion from Source/CSS pixels back to PDF user-space points (1/72 inch).
 * Do not call a second time on an already converted PDF point size.
 */
export function cssPixelsToPdfPoints(cssPx: number, renderScale = 1.5): number {
  if (renderScale <= 0) return round2(cssPx);
  return round2(cssPx / renderScale);
}

/**
 * 4-Coordinate System Transformation Engine for PhoText Studio:
 *
 * 1. PdfPointSpace:
 *    - Units: PDF Points (1 pt = 1/72 inch)
 *    - Origin: Bottom-Left (x right, y up) in unrotated or rotation-normalized PDF space
 *
 * 2. SourcePixelSpace (Canonical Document / OCR Space):
 *    - Units: Pixels at canonical full-page render scale (e.g. 1.5x or 2.0x for PDF, 1.0x for Image)
 *    - Origin: Top-Left (x right, y down)
 *
 * 3. ViewportSpace (Editor Display Space):
 *    - Units: CSS Pixels on interactive canvas (SourcePixelSpace * zoom)
 *    - Origin: Top-Left (x right, y down)
 *
 * 4. ExportSpace:
 *    - Units: PDF Points (for Native/Hybrid PDF export) or High-Res Pixels (SourcePixelSpace * exportScale)
 */

export interface PdfPointBox {
  pdfX: number;       // Left X in PDF points (origin bottom-left of rotation-adjusted page)
  pdfY: number;       // Baseline or Bottom Y in PDF points (origin bottom-left)
  pdfWidth: number;   // Width in PDF points
  pdfHeight: number;  // Height in PDF points
}

export interface PageGeometry {
  pdfPointWidth: number;   // Rotation-adjusted page width in PDF points (72 DPI)
  pdfPointHeight: number;  // Rotation-adjusted page height in PDF points (72 DPI)
  sourcePixelWidth: number;  // Full-page render width in pixels
  sourcePixelHeight: number; // Full-page render height in pixels
  rotation: number;          // 0, 90, 180, 270
}

/**
 * Converts a bounding box from Top-Left SourcePixelSpace (used by editor & full-page OCR)
 * to Bottom-Left PdfPointSpace (used by native PDF content streams and pdf-lib).
 */
export function sourcePixelBoxToPdfPoints(
  box: BoundingBox,
  fontSizePx: number,
  geometry: PageGeometry,
  options?: {
    pdfFontSizePt?: number;
    originalTypography?: OriginalTypographySnapshot;
  }
): PdfPointBox & { pdfFontSize: number; baselinePdfY: number } {
  const scaleX = geometry.pdfPointWidth / Math.max(1, geometry.sourcePixelWidth);
  const scaleY = geometry.pdfPointHeight / Math.max(1, geometry.sourcePixelHeight);
  const renderScale = 1 / Math.max(0.0001, scaleY);

  const orig = options?.originalTypography;
  const xUnchanged =
    orig?.originalPosition?.pdfX !== undefined &&
    Math.abs(box.x - orig.originalPosition.x) < 0.25;
  const yUnchanged =
    orig?.originalBaseline?.pdfPt !== undefined &&
    Math.abs(box.y - orig.originalPosition.y) < 0.25;

  const pdfX = xUnchanged && orig?.originalPosition?.pdfX !== undefined
    ? orig.originalPosition.pdfX
    : box.x * scaleX;
  const pdfWidth = box.width * scaleX;
  const pdfHeight = box.height * scaleY;

  // Use explicit pdfFontSizePt if provided and unmodified; otherwise convert once from SourcePixelSpace
  const pdfFontSize =
    options?.pdfFontSizePt !== undefined && options.pdfFontSizePt > 0
      ? options.pdfFontSizePt
      : cssPixelsToPdfPoints(fontSizePx, renderScale);

  // In Top-Left space, box.y is the top edge.
  // In Bottom-Left PDF space, the top edge is (pdfPointHeight - box.y * scaleY),
  // and the bottom edge is (pdfPointHeight - (box.y + box.height) * scaleY).
  const topPdfY = geometry.pdfPointHeight - box.y * scaleY;
  const bottomPdfY = geometry.pdfPointHeight - (box.y + box.height) * scaleY;

  // Preserve exact original PDF baseline if vertical position was not moved by the user
  const baselinePdfY =
    yUnchanged && orig?.originalBaseline?.pdfPt !== undefined
      ? orig.originalBaseline.pdfPt
      : topPdfY - pdfFontSize * FABRIC_BASELINE_OFFSET_RATIO;

  return {
    pdfX: round2(pdfX),
    pdfY: round2(bottomPdfY),
    pdfWidth: round2(pdfWidth),
    pdfHeight: round2(pdfHeight),
    pdfFontSize: round2(pdfFontSize),
    baselinePdfY: round2(baselinePdfY),
  };
}

/**
 * Converts a Bottom-Left PDF point position + dimensions into Top-Left SourcePixelSpace.
 */
export function pdfPointsToSourcePixelBox(
  pdfX: number,
  baselinePdfY: number,
  pdfWidth: number,
  pdfHeight: number,
  pdfFontSize: number,
  geometry: PageGeometry
): BoundingBox & { fontSizePx: number } {
  const scaleX = geometry.sourcePixelWidth / Math.max(1, geometry.pdfPointWidth);
  const scaleY = geometry.sourcePixelHeight / Math.max(1, geometry.pdfPointHeight);

  // Top of text box in PDF bottom-left space is baseline + FABRIC_BASELINE_OFFSET_RATIO * pdfFontSize
  const topPdfY = baselinePdfY + pdfFontSize * FABRIC_BASELINE_OFFSET_RATIO;

  const x = pdfX * scaleX;
  const y = (geometry.pdfPointHeight - topPdfY) * scaleY;
  const width = pdfWidth * scaleX;
  const height = pdfHeight * scaleY;
  const fontSizePx = pdfPointsToCssPixels(pdfFontSize, scaleY);

  return {
    x: round2(Math.max(0, x)),
    y: round2(Math.max(0, y)),
    width: round2(Math.max(4, width)),
    height: round2(Math.max(6, height)),
    fontSizePx: round2(Math.max(6, fontSizePx)),
  };
}

/**
 * Maps OCR pixel coordinates (from an image of width ocrImgW x ocrImgH)
 * into canonical SourcePixelSpace (docWidth x docHeight) without clipping or aspect drift.
 */
export function ocrPixelsToSourcePixels(
  bbox: BoundingBox,
  ocrImgW: number,
  ocrImgH: number,
  sourcePixelW: number,
  sourcePixelH: number
): BoundingBox {
  const sx = sourcePixelW / Math.max(1, ocrImgW);
  const sy = sourcePixelH / Math.max(1, ocrImgH);
  return {
    x: round2(bbox.x * sx),
    y: round2(bbox.y * sy),
    width: round2(bbox.width * sx),
    height: round2(bbox.height * sy),
  };
}

/**
 * Maps SourcePixelSpace <-> ViewportSpace (zoomed editor display)
 */
export function sourcePixelToViewport(box: BoundingBox, zoom: number): BoundingBox {
  const z = Math.max(0.05, zoom);
  return {
    x: round2(box.x * z),
    y: round2(box.y * z),
    width: round2(box.width * z),
    height: round2(box.height * z),
  };
}

export function viewportToSourcePixel(box: BoundingBox, zoom: number): BoundingBox {
  const z = Math.max(0.05, zoom);
  return {
    x: round2(box.x / z),
    y: round2(box.y / z),
    width: round2(box.width / z),
    height: round2(box.height / z),
  };
}

/**
 * Maps rotated page PDF coordinates when a page has a /Rotate attribute (0, 90, 180, 270).
 * Given visual Bottom-Left coordinates (visX, visY) on the rotated page viewport,
 * returns the underlying unrotated MediaBox coordinates (rawX, rawY) and text rotation angle.
 */
export function visualPdfPointToRawMediaBox(
  visX: number,
  visY: number,
  rawMediaBoxWidth: number,
  rawMediaBoxHeight: number,
  pageRotationDeg: number
): { rawX: number; rawY: number; drawAngleDeg: number } {
  const rot = ((pageRotationDeg % 360) + 360) % 360;
  if (rot === 90) {
    // When page is rotated 90 deg clockwise, visual width = rawHeight, visual height = rawWidth
    return {
      rawX: round2(rawMediaBoxWidth - visY),
      rawY: round2(visX),
      drawAngleDeg: 90,
    };
  }
  if (rot === 180) {
    return {
      rawX: round2(rawMediaBoxWidth - visX),
      rawY: round2(rawMediaBoxHeight - visY),
      drawAngleDeg: 180,
    };
  }
  if (rot === 270) {
    return {
      rawX: round2(visY),
      rawY: round2(rawMediaBoxHeight - visX),
      drawAngleDeg: 270,
    };
  }
  return {
    rawX: round2(visX),
    rawY: round2(visY),
    drawAngleDeg: 0,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

