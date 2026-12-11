import zlib from 'zlib';
import {
  PDFDocument,
  PDFPage,
  PDFName,
  PDFRawStream,
  PDFArray,
  PDFRef,
  PDFDict,
  rgb,
  degrees,
} from 'pdf-lib';
import { DetectedTextItem } from '../types/index.js';
import {
  evaluateFontForReplacement,
  inspectPdfPageFonts,
  resolvePdfBaseFontName,
  sanitizeTextForPdfStandardFont,
} from './fontEngine.js';
import {
  cssPixelsToPdfPoints,
  PageGeometry,
  sourcePixelBoxToPdfPoints,
  visualPdfPointToRawMediaBox,
} from '../utils/coordinates.js';

export interface NativePdfEditSummary {
  pageNumber: number;
  deletedCount: number;
  modifiedCount: number;
  addedCount: number;
  preservedCount: number;
  fontDecisions: Array<{
    textId: string;
    resolvedFont: string;
    usedFallback: boolean;
    reason?: string;
  }>;
}

/**
 * Decodes a PDF literal string `(...)` into plain UTF-8 text.
 */
function decodePdfLiteralString(rawInner: string): string {
  let out = '';
  let i = 0;
  while (i < rawInner.length) {
    const ch = rawInner[i];
    if (ch === '\\' && i + 1 < rawInner.length) {
      const next = rawInner[i + 1];
      if (next === 'n') {
        out += '\n';
        i += 2;
      } else if (next === 'r') {
        out += '\r';
        i += 2;
      } else if (next === 't') {
        out += '\t';
        i += 2;
      } else if (next === '(' || next === ')' || next === '\\') {
        out += next;
        i += 2;
      } else if (/[0-7]/.test(next)) {
        const oct = rawInner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] || next;
        out += String.fromCharCode(parseInt(oct, 8));
        i += 1 + oct.length;
      } else {
        out += next;
        i += 2;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/**
 * Decodes a PDF hex string `<...>` into plain text.
 * Supports both 1-byte WinAnsi/ASCII hex pairs and 2-byte UTF-16BE / CID big-endian hex quads.
 */
function decodePdfHexString(rawHex: string): string {
  const clean = rawHex.replace(/\s+/g, '');
  if (!clean) return '';

  // Check if 2-byte big-endian (e.g. 00410042...) where every even byte is 00
  if (clean.length % 4 === 0 && clean.length >= 4) {
    let zeroHighBytes = 0;
    const totalChars = clean.length / 4;
    for (let i = 0; i < clean.length; i += 4) {
      if (clean.slice(i, i + 2) === '00') zeroHighBytes++;
    }
    if (zeroHighBytes >= totalChars * 0.7) {
      let out16 = '';
      for (let i = 0; i < clean.length; i += 4) {
        const code = parseInt(clean.slice(i, i + 4), 16);
        if (!Number.isNaN(code) && code > 0) {
          out16 += String.fromCharCode(code);
        }
      }
      return out16;
    }
  }

  let out8 = '';
  for (let i = 0; i < clean.length; i += 2) {
    const pair = clean.slice(i, i + 2).padEnd(2, '0');
    const code = parseInt(pair, 16);
    if (!Number.isNaN(code) && code > 0) {
      out8 += String.fromCharCode(code);
    }
  }
  return out8;
}

/**
 * Decodes the text operand of a `Tj`, `TJ`, or `'` operator into a normalized string.
 */
export function decodeTextOperand(operand: string): string {
  const trimmed = operand.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return decodePdfLiteralString(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return decodePdfHexString(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    let combined = '';
    const tokenRegex = /\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]*>|[-+]?\d*\.?\d+/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRegex.exec(inner)) !== null) {
      const tok = m[0];
      if (tok.startsWith('(')) {
        combined += decodePdfLiteralString(tok.slice(1, -1));
      } else if (tok.startsWith('<')) {
        combined += decodePdfHexString(tok.slice(1, -1));
      } else {
        const num = parseFloat(tok);
        if (!Number.isNaN(num) && num < -130) {
          if (!combined.endsWith(' ')) combined += ' ';
        }
      }
    }
    return combined;
  }
  return '';
}

function normalizeForComparison(str: string): string {
  return str.replace(/\s+/g, ' ').trim();
}

/**
 * Decompresses a PDFRawStream's bytes if FlateDecode is applied, returning a UTF-8/latin1 string.
 */
function decodeStreamToString(stream: PDFRawStream): {
  text: string;
  wasFlateCompressed: boolean;
  canModify: boolean;
} {
  const rawBytes = Buffer.from(stream.contents);
  const filterObj = stream.dict.lookup(PDFName.of('Filter'));

  let isFlate = false;
  if (filterObj instanceof PDFName) {
    isFlate = filterObj.decodeText() === 'FlateDecode';
  } else if (filterObj instanceof PDFArray) {
    if (filterObj.size() === 1) {
      const first = filterObj.lookup(0);
      if (first instanceof PDFName && first.decodeText() === 'FlateDecode') {
        isFlate = true;
      }
    } else if (filterObj.size() > 1) {
      return { text: '', wasFlateCompressed: false, canModify: false };
    }
  }

  if (isFlate) {
    try {
      const inflated = zlib.inflateSync(rawBytes);
      return {
        text: inflated.toString('latin1'),
        wasFlateCompressed: true,
        canModify: true,
      };
    } catch {
      try {
        const unzipped = zlib.unzipSync(rawBytes);
        return {
          text: unzipped.toString('latin1'),
          wasFlateCompressed: true,
          canModify: true,
        };
      } catch {
        return { text: '', wasFlateCompressed: true, canModify: false };
      }
    }
  }

  return {
    text: rawBytes.toString('latin1'),
    wasFlateCompressed: false,
    canModify: true,
  };
}

function unitRgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * Extracts ordered `(text, fontResourceKey, fontSizePt, colorHex)` tuples directly from a PDFPage's `/Contents` stream(s)
 * by tracking `/FontKey size Tf`, `r g b rg` / `gray g`, and `Tj`/`TJ` operators. This allows 100% accurate font
 * and color attribution even when multiple fonts share the same category (e.g. `/F1` = Arial-BoldMT and `/F2` = ArialMT).
 */
export function extractContentStreamFontOps(
  pdfDoc: PDFDocument,
  pageNumber: number
): Array<{
  text: string;
  fontResourceKey: string;
  fontSizePt?: number;
  colorHex: string;
}> {
  const pageIndex = pageNumber - 1;
  if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) return [];

  const pdfPage = pdfDoc.getPage(pageIndex);
  const contentsObj = pdfPage.node.Contents();
  const streams: PDFRawStream[] = [];

  if (contentsObj instanceof PDFRawStream) {
    streams.push(contentsObj);
  } else if (contentsObj instanceof PDFArray) {
    for (let i = 0; i < contentsObj.size(); i++) {
      const looked = pdfDoc.context.lookup(contentsObj.get(i));
      if (looked instanceof PDFRawStream) streams.push(looked);
    }
  } else if (contentsObj instanceof PDFRef) {
    const looked = pdfDoc.context.lookup(contentsObj);
    if (looked instanceof PDFRawStream) streams.push(looked);
  }

  const results: Array<{
    text: string;
    fontResourceKey: string;
    fontSizePt?: number;
    colorHex: string;
  }> = [];
  let currentFontKey = '';
  let currentFontSizePt: number | undefined;
  let currentColorHex = '#000000'; // Default PDF non-stroking color is black (#000000)

  const tokenRegex =
    /\/([^\s/()<>[\]{}%]+)\s+([-+]?\d*\.?\d+)\s+Tf\b|([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+rg\b|([-+]?\d*\.?\d+)\s+g\b|(\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>|\[(?:\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]*>|[^[\]])*\])\s*(Tj|TJ)\b/g;

  for (const stream of streams) {
    const decoded = decodeStreamToString(stream);
    if (!decoded.text) continue;

    let m: RegExpExecArray | null;
    while ((m = tokenRegex.exec(decoded.text)) !== null) {
      if (m[1]) {
        currentFontKey = m[1];
        const parsedSize = parseFloat(m[2]);
        if (!Number.isNaN(parsedSize) && parsedSize > 0) {
          currentFontSizePt = parsedSize;
        }
      } else if (m[3] !== undefined && m[4] !== undefined && m[5] !== undefined) {
        const r = parseFloat(m[3]);
        const g = parseFloat(m[4]);
        const b = parseFloat(m[5]);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
          currentColorHex = unitRgbToHex(r, g, b);
        }
      } else if (m[6] !== undefined) {
        const gray = parseFloat(m[6]);
        if (!Number.isNaN(gray)) {
          currentColorHex = unitRgbToHex(gray, gray, gray);
        }
      } else if (m[7]) {
        const str = decodeTextOperand(m[7]).trim();
        if (str) {
          results.push({
            text: str,
            fontResourceKey: currentFontKey,
            fontSizePt: currentFontSizePt,
            colorHex: currentColorHex,
          });
        }
      }
    }
  }

  return results;
}

/**
 * Writes modified content stream string back into the PDFRawStream,
 * re-applying FlateDecode compression and updating /Length.
 */
function writeStringToStream(
  stream: PDFRawStream,
  newContent: string,
  compressWithFlate: boolean
): void {
  const rawBuf = Buffer.from(newContent, 'latin1');
  if (compressWithFlate) {
    const deflated = zlib.deflateSync(rawBuf);
    (stream as unknown as { contents: Uint8Array }).contents = new Uint8Array(deflated);
    stream.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    stream.dict.set(PDFName.of('Length'), stream.dict.context.obj(deflated.length));
  } else {
    (stream as unknown as { contents: Uint8Array }).contents = new Uint8Array(rawBuf);
    stream.dict.delete(PDFName.of('Filter'));
    stream.dict.set(PDFName.of('Length'), stream.dict.context.obj(rawBuf.length));
  }
}

/**
 * Physically strips target text strings from a PDF content stream string
 * by replacing matching `(string) Tj`, `<hex> Tj`, or `[...] TJ` operators with `() Tj`
 * so surrounding graphics state and positioning matrices remain 100% valid while the target
 * text is completely removed from the PDF binary!
 */
export function removeTargetTextsFromContentStream(
  streamContent: string,
  targetsToRemove: string[]
): { updatedContent: string; removedCount: number } {
  if (targetsToRemove.length === 0) {
    return { updatedContent: streamContent, removedCount: 0 };
  }

  const normalizedTargets = targetsToRemove
    .map(normalizeForComparison)
    .filter((t) => t.length > 0);

  let removedCount = 0;

  const textOpRegex =
    /(\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>|\[(?:\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]*>|[^[\]])*\])\s*(Tj|TJ)\b/g;

  const updatedContent = streamContent.replace(
    textOpRegex,
    (fullMatch, operand: string, operator: string) => {
      const decoded = normalizeForComparison(decodeTextOperand(operand));
      if (!decoded) return fullMatch;

      const isMatch = normalizedTargets.some((target) => {
        if (decoded === target) return true;
        if (target.length >= 4 && decoded.length >= 3 && target.includes(decoded)) {
          return true;
        }
        if (decoded.length >= 4 && target.length >= 3 && decoded.includes(target)) {
          return true;
        }
        return false;
      });

      if (isMatch) {
        removedCount++;
        return operator === 'TJ' ? '[] TJ' : '() Tj';
      }

      return fullMatch;
    }
  );

  return { updatedContent, removedCount };
}

function parseHexColorToRgb(hex: string): { r: number; g: number; b: number } {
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

/**
 * Applies native PDF text deletions, edits, replacements, and additions directly to a PDFPage
 * in `pdfDoc` without rasterizing or flattening the page!
 * Preserves character-level mixed formatting (`styleRuns`, e.g., "Date:" bold + "October 24, 2026" normal).
 */
export async function applyNativeEditsToPdfPage(
  pdfDoc: PDFDocument,
  pageNumber: number,
  currentItems: DetectedTextItem[],
  initialNativeItems: DetectedTextItem[],
  geometry: PageGeometry
): Promise<NativePdfEditSummary> {
  const pageIndex = pageNumber - 1;
  const pdfPage: PDFPage = pdfDoc.getPage(pageIndex);
  const pageFonts = inspectPdfPageFonts(pdfDoc, pageNumber);

  // Determine which original native items were deleted vs modified vs untouched
  const currentIds = new Set(currentItems.map((i) => i.id));
  const deletedNativeItems = initialNativeItems.filter(
    (orig) => !currentIds.has(orig.id)
  );

  const modifiedNativeItems = currentItems.filter(
    (item) => item.source === 'pdf-native' && item.isEdited
  );

  const addedUserItems = currentItems.filter((item) => item.source === 'user');
  const preservedCount = currentItems.filter(
    (item) => item.source === 'pdf-native' && !item.isEdited
  ).length;

  // Collect all original strings (and their constituent original fragments) to strip from /Contents
  const stringsToStripFromStream: string[] = [];
  for (const item of [...deletedNativeItems, ...modifiedNativeItems]) {
    if (item.originalText && item.originalText.trim()) {
      stringsToStripFromStream.push(item.originalText);
    }
    if (item.originalFragments && item.originalFragments.length > 0) {
      for (const frag of item.originalFragments) {
        if (frag && frag.trim()) {
          stringsToStripFromStream.push(frag);
        }
      }
    }
  }

  // 1. Physically remove deleted & replaced text operators from all /Contents streams on this page
  if (stringsToStripFromStream.length > 0) {
    const contentsObj = pdfPage.node.Contents();
    const streamsToProcess: PDFRawStream[] = [];

    if (contentsObj instanceof PDFRawStream) {
      streamsToProcess.push(contentsObj);
    } else if (contentsObj instanceof PDFArray) {
      for (let i = 0; i < contentsObj.size(); i++) {
        const ref = contentsObj.get(i);
        const lookedUp = pdfDoc.context.lookup(ref);
        if (lookedUp instanceof PDFRawStream) {
          streamsToProcess.push(lookedUp);
        }
      }
    } else if (contentsObj instanceof PDFRef) {
      const lookedUp = pdfDoc.context.lookup(contentsObj);
      if (lookedUp instanceof PDFRawStream) {
        streamsToProcess.push(lookedUp);
      }
    }

    for (const stream of streamsToProcess) {
      const decoded = decodeStreamToString(stream);
      if (!decoded.canModify || !decoded.text) continue;

      const { updatedContent, removedCount } = removeTargetTextsFromContentStream(
        decoded.text,
        stringsToStripFromStream
      );
      if (removedCount > 0) {
        writeStringToStream(stream, updatedContent, decoded.wasFlateCompressed);
      }
    }

    // Also inspect any Form XObjects on the page
    const resources = pdfPage.node.Resources();
    if (resources) {
      const xObjectDict = resources.lookup(PDFName.of('XObject'));
      if (xObjectDict instanceof PDFDict) {
        for (const [, xRef] of xObjectDict.entries()) {
          const xStream = pdfDoc.context.lookup(xRef);
          if (xStream instanceof PDFRawStream) {
            const subtype = xStream.dict.lookup(PDFName.of('Subtype'));
            if (subtype instanceof PDFName && subtype.decodeText() === 'Form') {
              const decoded = decodeStreamToString(xStream);
              if (decoded.canModify && decoded.text) {
                const { updatedContent, removedCount } =
                  removeTargetTextsFromContentStream(
                    decoded.text,
                    stringsToStripFromStream
                  );
                if (removedCount > 0) {
                  writeStringToStream(
                    xStream,
                    updatedContent,
                    decoded.wasFlateCompressed
                  );
                }
              }
            }
          }
        }
      }
    }
  }

  // 2. Write real selectable vector PDF text operations for modified and newly added items
  const itemsToDraw = [...modifiedNativeItems, ...addedUserItems].filter(
    (item) => item.text && item.text.trim().length > 0
  );

  const fontDecisions: NativePdfEditSummary['fontDecisions'] = [];
  const rawSize = pdfPage.getSize();

  for (const item of itemsToDraw) {
    const matchingPageFont = pageFonts.find(
      (f) =>
        f.matchedFamily.toLowerCase() === (item.fontFamily || 'Inter').toLowerCase()
    );
    const isSubset = matchingPageFont?.isSubset ?? false;

    const fontDecision = evaluateFontForReplacement(
      item.originalText || '',
      item.text,
      item.fontFamily || 'Inter',
      item.fontWeight || 'normal',
      item.fontStyle || 'normal',
      isSubset
    );

    fontDecisions.push({
      textId: item.id,
      resolvedFont: fontDecision.resolvedFontFamily,
      usedFallback: fontDecision.usedFallback,
      reason: fontDecision.fallbackReason,
    });

    const pdfCoords = sourcePixelBoxToPdfPoints(
      { x: item.x, y: item.y, width: item.width, height: item.height },
      item.estimatedFontSize,
      geometry,
      {
        pdfFontSizePt: item.pdfFontSizePt,
        originalTypography: item.originalTypography,
      }
    );

    const defaultRgb = parseHexColorToRgb(item.estimatedColor || '#000000');
    const opacity = Math.max(0.05, Math.min(1, item.opacity ?? 1));

    // Check if the item has character-level styleRuns on a single line (e.g., "Date:" bold + " October 24, 2026" normal)
    const hasMixedStyleRuns =
      item.styleRuns &&
      item.styleRuns.length > 0 &&
      !item.text.includes('\n');

    if (hasMixedStyleRuns && item.styleRuns) {
      // Pre-embed fonts and measure each run so alignment and x-advancement are exact
      const pageRenderScale = geometry.sourcePixelHeight / Math.max(1, geometry.pdfPointHeight);
      const preparedRuns: Array<{
        safeText: string;
        embeddedFont: Awaited<ReturnType<typeof pdfDoc.embedFont>>;
        baseFontName: string;
        fontSizePts: number;
        widthPts: number;
        colorRgb: { r: number; g: number; b: number };
        underline: boolean;
      }> = [];

      let totalWidthPts = 0;
      for (const run of item.styleRuns) {
        const slice = item.text.slice(run.start, run.end);
        const safeSlice = sanitizeTextForPdfStandardFont(slice);
        if (!safeSlice) continue;

        const runFamily = run.fontFamily || item.fontFamily || 'Arial';
        const runWeight = run.fontWeight || item.fontWeight || 'normal';
        const runStyle = run.fontStyle || item.fontStyle || 'normal';
        const runFontSizePts =
          run.pdfFontSizePt && run.pdfFontSizePt > 0
            ? run.pdfFontSizePt
            : run.fontSize && run.fontSize > 0
              ? cssPixelsToPdfPoints(run.fontSize, pageRenderScale)
              : pdfCoords.pdfFontSize;

        const runDecision = evaluateFontForReplacement(
          item.originalText || '',
          safeSlice,
          runFamily,
          runWeight,
          runStyle,
          isSubset
        );
        const runFont = await pdfDoc.embedFont(runDecision.pdfStandardFont);
        const baseFontName = resolvePdfBaseFontName(
          runDecision.resolvedFontFamily,
          runWeight,
          runStyle
        );

        const wPts = runFont.widthOfTextAtSize(safeSlice, runFontSizePts);
        totalWidthPts += wPts;

        preparedRuns.push({
          safeText: safeSlice,
          embeddedFont: runFont,
          baseFontName,
          fontSizePts: runFontSizePts,
          widthPts: wPts,
          colorRgb: run.color ? parseHexColorToRgb(run.color) : defaultRgb,
          underline: run.underline ?? Boolean(item.underline),
        });
      }

      let cursorVisX = pdfCoords.pdfX;
      if (item.textAlign === 'center') {
        cursorVisX = pdfCoords.pdfX + (pdfCoords.pdfWidth - totalWidthPts) / 2;
      } else if (item.textAlign === 'right') {
        cursorVisX = pdfCoords.pdfX + pdfCoords.pdfWidth - totalWidthPts;
      }

      const alignedVisY = pdfCoords.baselinePdfY;

      for (const prep of preparedRuns) {
        const mapped = visualPdfPointToRawMediaBox(
          cursorVisX,
          alignedVisY,
          rawSize.width,
          rawSize.height,
          geometry.rotation
        );
        const totalAngle = mapped.drawAngleDeg - (item.rotation || 0);

        pdfPage.drawText(prep.safeText, {
          x: mapped.rawX,
          y: mapped.rawY,
          size: prep.fontSizePts,
          font: prep.embeddedFont,
          color: rgb(prep.colorRgb.r, prep.colorRgb.b !== undefined ? prep.colorRgb.g : defaultRgb.g, prep.colorRgb.b),
          opacity,
          rotate: degrees(totalAngle),
        });

        await prep.embeddedFont.embed();
        (prep.embeddedFont as unknown as { isModified?: boolean }).isModified = false;
        const runFontDict = pdfDoc.context.lookup(prep.embeddedFont.ref);
        if (runFontDict instanceof PDFDict) {
          runFontDict.set(PDFName.of('BaseFont'), PDFName.of(prep.baseFontName));
        }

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
      continue;
    }

    const embeddedFont = await pdfDoc.embedFont(fontDecision.pdfStandardFont);
    const lines = item.text.split(/\r?\n/);
    const lineHeightPts = pdfCoords.pdfFontSize * (item.lineHeight || 1.2);

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const safeLine = sanitizeTextForPdfStandardFont(lines[lineIdx]);
      if (!safeLine) continue;

      const lineWidthPts = embeddedFont.widthOfTextAtSize(
        safeLine,
        pdfCoords.pdfFontSize
      );

      let alignedVisX = pdfCoords.pdfX;
      if (item.textAlign === 'center') {
        alignedVisX = pdfCoords.pdfX + (pdfCoords.pdfWidth - lineWidthPts) / 2;
      } else if (item.textAlign === 'right') {
        alignedVisX = pdfCoords.pdfX + pdfCoords.pdfWidth - lineWidthPts;
      }

      const alignedVisY = pdfCoords.baselinePdfY - lineIdx * lineHeightPts;

      const mapped = visualPdfPointToRawMediaBox(
        alignedVisX,
        alignedVisY,
        rawSize.width,
        rawSize.height,
        geometry.rotation
      );

      const totalAngle = mapped.drawAngleDeg - (item.rotation || 0);

      pdfPage.drawText(safeLine, {
        x: mapped.rawX,
        y: mapped.rawY,
        size: pdfCoords.pdfFontSize,
        font: embeddedFont,
        color: rgb(defaultRgb.r, defaultRgb.g, defaultRgb.b),
        opacity,
        rotate: degrees(totalAngle),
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

    await embeddedFont.embed();
    (embeddedFont as unknown as { isModified?: boolean }).isModified = false;
    const fontDict = pdfDoc.context.lookup(embeddedFont.ref);
    if (fontDict instanceof PDFDict) {
      const baseFontName = resolvePdfBaseFontName(
        fontDecision.resolvedFontFamily,
        item.fontWeight || 'normal',
        item.fontStyle || 'normal'
      );
      fontDict.set(PDFName.of('BaseFont'), PDFName.of(baseFontName));
    }
  }

  return {
    pageNumber,
    deletedCount: deletedNativeItems.length,
    modifiedCount: modifiedNativeItems.length,
    addedCount: addedUserItems.length,
    preservedCount,
    fontDecisions,
  };
}
