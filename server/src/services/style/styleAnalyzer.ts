import sharp from 'sharp';
import {
  BoundingBox,
  DetectedTextItem,
  FontIdentificationResult,
  TextStyleRun,
} from '../../types/index.js';
import { config } from '../../config/env.js';
import {
  FontIdentificationService,
  GlyphMorphologyMetrics,
  TypographyPreservationService,
} from '../typography/typographyEngine.js';

export interface StyleEstimation {
  estimatedFontSize: number;
  baselineY: number;
  capHeightPx: number;
  xHeightPx: number;
  inkLeftX: number;
  inkWidthPx: number;
  estimatedColor: string;
  estimatedBackgroundColor: string;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  similarFonts: string[];
  fontIdentification: FontIdentificationResult;
  morphology: GlyphMorphologyMetrics;
  provider: 'sharp-local' | 'gemini-vision';
}

export interface WordBoxInput {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  isBold?: boolean;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
  );
}

function colorDistanceSq(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

function median(arr: number[], fallback = 255): number {
  if (arr.length === 0) return fallback;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentile(arr: number[], p: number, fallback = 1): number {
  if (arr.length === 0) return fallback;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * p)));
  return sorted[idx];
}

/**
 * Deterministic pixel-level style & glyph morphology analyzer using Sharp.
 * Works across all supported input formats (PDF raster previews, JPG, JPEG, PNG with opaque or
 * transparent backgrounds, and WEBP):
 * - Extracts perimeter median pixels (including alpha) for background color.
 * - Clusters high-contrast interior ink pixels for foreground text color.
 * - Measures horizontal ink projection profile and tight word boxes to find true `capTopY`,
 *   `baselineY`, `capHeightPx`, and `xHeightPx` (excluding commas `,` and descender tails).
 * - Measures horizontal stroke width (`avgStrokeWidthPx`), stroke contrast modulation,
 *   per-character terminal serif widening, and character pitch uniformity to distinguish
 *   Serif vs Sans-Serif vs Monospace and Bold vs Normal.
 */
export async function analyzeRegionStyleLocal(
  imageBuffer: Buffer,
  bbox: BoundingBox,
  lineCount = 1,
  textContent?: string,
  words?: WordBoxInput[],
  scaleBack = 1.0,
  precomputedStyleRuns?: TextStyleRun[]
): Promise<StyleEstimation> {
  const meta = await sharp(imageBuffer).metadata();
  const imgW = meta.width || 100;
  const imgH = meta.height || 100;

  const left = Math.max(0, Math.min(imgW - 2, Math.floor(bbox.x)));
  const top = Math.max(0, Math.min(imgH - 2, Math.floor(bbox.y)));
  const width = Math.max(2, Math.min(imgW - left, Math.ceil(bbox.width)));
  const height = Math.max(2, Math.min(imgH - top, Math.ceil(bbox.height)));

  const { data, info } = await sharp(imageBuffer)
    .extract({ left, top, width, height })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const channels = info.channels;
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const borderA: number[] = [];

  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (x === 0 || x === info.width - 1 || y === 0 || y === info.height - 1) {
        const idx = (y * info.width + x) * channels;
        borderR.push(data[idx]);
        borderG.push(data[idx + 1]);
        borderB.push(data[idx + 2]);
        borderA.push(data[idx + 3]);
      }
    }
  }

  const bgR = median(borderR, 255);
  const bgG = median(borderG, 255);
  const bgB = median(borderB, 255);
  const bgA = median(borderA, 255);
  const isTransparentBg = bgA < 128;

  const isInkPixel = (idx: number): { isInk: boolean; dist: number } => {
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const a = data[idx + 3];
    if (isTransparentBg) {
      const alphaDiff = a - bgA;
      return { isInk: alphaDiff > 60, dist: alphaDiff * alphaDiff };
    }
    if (a < 64) return { isInk: false, dist: 0 };
    const dist = colorDistanceSq(r, g, b, bgR, bgG, bgB);
    return { isInk: dist > 900, dist };
  };

  const candidates: Array<{ r: number; g: number; b: number; dist: number }> = [];
  const rowInkCount = new Array<number>(info.height).fill(0);
  const colInkCount = new Array<number>(info.width).fill(0);
  const horizontalRuns: number[] = [];
  let minInkY = info.height;
  let maxInkY = 0;
  let minInkX = info.width;
  let maxInkX = 0;

  for (let y = 0; y < info.height; y++) {
    let currentRun = 0;
    for (let x = 0; x < info.width; x++) {
      const idx = (y * info.width + x) * channels;
      const { isInk, dist } = isInkPixel(idx);
      if (isInk) {
        candidates.push({ r: data[idx], g: data[idx + 1], b: data[idx + 2], dist });
        rowInkCount[y]++;
        colInkCount[x]++;
        currentRun++;
        if (y < minInkY) minInkY = y;
        if (y > maxInkY) maxInkY = y;
        if (x < minInkX) minInkX = x;
        if (x > maxInkX) maxInkX = x;
      } else if (currentRun > 0) {
        horizontalRuns.push(currentRun);
        currentRun = 0;
      }
    }
    if (currentRun > 0) {
      horizontalRuns.push(currentRun);
    }
  }

  let fgR = isTransparentBg ? 17 : bgR > 128 ? 17 : 245;
  let fgG = isTransparentBg ? 24 : bgG > 128 ? 24 : 245;
  let fgB = isTransparentBg ? 39 : bgB > 128 ? 39 : 245;

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.dist - a.dist);
    const topSlice = candidates.slice(0, Math.max(1, Math.ceil(candidates.length * 0.35)));
    fgR = median(topSlice.map((c) => c.r), fgR);
    fgG = median(topSlice.map((c) => c.g), fgG);
    fgB = median(topSlice.map((c) => c.b), fgB);
  }

  const maxRowInk = Math.max(1, ...rowInkCount);

  // Determine true capTopY and baselineY for single-line regions
  let capTopY = top + (minInkY < info.height ? minInkY : 0);
  let baselineY = top + (maxInkY >= minInkY ? maxInkY + 1 : info.height);

  if (lineCount <= 1) {
    const hasDescenderOrCommaChars = textContent ? /[gjpqy,;()Q]/.test(textContent) : false;
    let projTopRel = minInkY < info.height ? minInkY : 0;
    for (let y = 0; y < info.height; y++) {
      if (rowInkCount[y] >= Math.max(2, maxRowInk * 0.08)) {
        projTopRel = y;
        break;
      }
    }

    let projBaseRel = maxInkY >= minInkY ? maxInkY : info.height - 1;
    if (hasDescenderOrCommaChars && maxInkY - projTopRel > 10) {
      for (let y = maxInkY; y >= projTopRel + Math.floor((maxInkY - projTopRel) * 0.55); y--) {
        if (rowInkCount[y] >= Math.max(3, maxRowInk * 0.18)) {
          projBaseRel = y;
          break;
        }
      }
    }

    capTopY = top + projTopRel;
    baselineY = top + projBaseRel + 0.5;

    // Refine using tight ink bounds of word boxes that have no descenders or commas
    if (words && words.length > 0) {
      const nonDescenderBottoms: number[] = [];
      const capWordTops: number[] = [];

      for (const w of words) {
        const clean = (w.text || '').trim();
        if (!clean) continue;
        const relX0 = Math.max(0, Math.min(info.width - 1, Math.floor(w.bbox.x0 * scaleBack - left)));
        const relX1 = Math.max(relX0, Math.min(info.width - 1, Math.ceil(w.bbox.x1 * scaleBack - left)));
        if (relX1 <= relX0 + 2) continue;

        let wMinY = info.height;
        let wMaxY = -1;
        for (let y = 0; y < info.height; y++) {
          for (let x = relX0; x <= relX1; x++) {
            const idx = (y * info.width + x) * channels;
            if (isInkPixel(idx).isInk) {
              if (y < wMinY) wMinY = y;
              if (y > wMaxY) wMaxY = y;
            }
          }
        }
        if (wMaxY < wMinY || wMaxY - wMinY < 4) continue;

        if (!/[gjpqy,;()Q]/.test(clean)) {
          nonDescenderBottoms.push(top + wMaxY + 0.5);
        }
        if (/[A-Z0-9bdfhklt]/.test(clean)) {
          capWordTops.push(top + wMinY);
        }
      }

      if (nonDescenderBottoms.length > 0) {
        baselineY = median(nonDescenderBottoms, baselineY);
      }
      if (capWordTops.length > 0) {
        capTopY = median(capWordTops, capTopY);
      }
    }
  } else {
    const singleLineH = bbox.height / lineCount;
    capTopY = bbox.y;
    baselineY = bbox.y + singleLineH * 0.82;
  }

  const rawCapHeightPx = Math.max(
    6,
    lineCount <= 1 ? baselineY - capTopY : (bbox.height / lineCount) * 0.72
  );
  const hasCapOrAscender = textContent ? /[A-Z0-9bdfhklt!$%&()?]/.test(textContent) : true;
  const capHeightPx = hasCapOrAscender ? rawCapHeightPx : rawCapHeightPx / 0.68;
  const xHeightPx = Math.round(capHeightPx * 0.68 * 10) / 10;

  // Compute stroke width & stroke modulation contrast
  const filteredRuns = horizontalRuns.filter(
    (r) => r >= 1 && r <= Math.max(4, Math.ceil(capHeightPx * 0.55))
  );
  const avgStrokeWidthPx =
    filteredRuns.length > 0
      ? filteredRuns.reduce((a, b) => a + b, 0) / filteredRuns.length
      : Math.max(1.5, capHeightPx * 0.18);
  const p25Run = percentile(filteredRuns, 0.25, 2);
  const p75Run = percentile(filteredRuns, 0.75, 3);
  const strokeContrastRatio = p75Run / Math.max(1, p25Run);
  const strokeToCapRatio = avgStrokeWidthPx / Math.max(1, capHeightPx);

  // Segment connected horizontal character columns to measure:
  // 1) Per-character baseline/cap-top serif foot/head widening
  // 2) Monospace pitch regularity
  const charSpans: Array<{ x0: number; x1: number; width: number }> = [];
  let inChar = false;
  let charStart = 0;
  for (let x = 0; x < info.width; x++) {
    if (colInkCount[x] > 0) {
      if (!inChar) {
        inChar = true;
        charStart = x;
      }
    } else if (inChar) {
      inChar = false;
      const w = x - charStart;
      if (w >= 2) {
        charSpans.push({ x0: charStart, x1: x - 1, width: w });
      }
    }
  }
  if (inChar && info.width - charStart >= 2) {
    charSpans.push({ x0: charStart, x1: info.width - 1, width: info.width - charStart });
  }

  // Measure per-character foot/head serif terminal widening vs mid-stem width
  const baseRowIdx = Math.max(
    0,
    Math.min(info.height - 1, Math.round(baselineY - top - 1))
  );
  const capRowIdx = Math.max(0, Math.min(info.height - 1, Math.round(capTopY - top + 1)));
  const midRowIdx = Math.max(
    0,
    Math.min(info.height - 1, Math.round((baseRowIdx + capRowIdx) / 2))
  );

  const baseShelfInk = Math.max(
    rowInkCount[baseRowIdx] || 0,
    rowInkCount[Math.max(0, baseRowIdx - 1)] || 0
  );
  const midStemInk = Math.max(
    1,
    ((rowInkCount[midRowIdx] || 0) +
      (rowInkCount[Math.max(0, midRowIdx - 1)] || 0) +
      (rowInkCount[Math.min(info.height - 1, midRowIdx + 1)] || 0)) /
      3
  );
  const lineShelfScore = Math.max(0, (baseShelfInk - midStemInk) / Math.max(1, maxRowInk));

  // Also check per-character foot widening across individual glyph columns
  let widenedGlyphCount = 0;
  let evaluatedGlyphCount = 0;
  for (const span of charSpans) {
    if (span.width < 3 || span.width > capHeightPx * 1.4) continue;
    let cMinY = info.height;
    let cMaxY = -1;
    for (let y = capRowIdx; y <= baseRowIdx; y++) {
      for (let x = span.x0; x <= span.x1; x++) {
        if (isInkPixel((y * info.width + x) * channels).isInk) {
          if (y < cMinY) cMinY = y;
          if (y > cMaxY) cMaxY = y;
        }
      }
    }
    const cH = cMaxY - cMinY + 1;
    if (cH < capHeightPx * 0.5) continue;
    evaluatedGlyphCount++;

    const countRowSpan = (ry: number): number => {
      if (ry < 0 || ry >= info.height) return 0;
      let minX = span.x1 + 1;
      let maxX = span.x0 - 1;
      for (let x = span.x0; x <= span.x1; x++) {
        if (isInkPixel((ry * info.width + x) * channels).isInk) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
      return maxX >= minX ? maxX - minX + 1 : 0;
    };

    const footSpan = Math.max(countRowSpan(cMaxY), countRowSpan(cMaxY - 1));
    const midY = Math.round((cMinY + cMaxY) / 2);
    const midSpan = Math.max(
      1,
      median([countRowSpan(midY - 1), countRowSpan(midY), countRowSpan(midY + 1)], 1)
    );
    if (footSpan >= midSpan + 2 && footSpan >= midSpan * 1.25) {
      widenedGlyphCount++;
    }
  }

  const glyphSerifFraction =
    evaluatedGlyphCount >= 3 ? widenedGlyphCount / evaluatedGlyphCount : 0;
  const serifTerminalScore = Math.max(lineShelfScore, glyphSerifFraction * 0.35);

  // Detect monospace pitch regularity:
  // In monospace fonts (Courier New, JetBrains Mono), even narrow characters ('i', 'l', '1', 'I')
  // have wide horizontal serifs/cells and character center-to-center pitch has very low variance.
  let isMonospacePitch = false;
  if (charSpans.length >= 5 && textContent) {
    const nonSpaceLen = textContent.replace(/\s+/g, '').length;
    if (Math.abs(charSpans.length - nonSpaceLen) <= Math.max(2, nonSpaceLen * 0.25)) {
      const centers = charSpans.map((s) => (s.x0 + s.x1) / 2);
      const pitches: number[] = [];
      for (let i = 1; i < centers.length; i++) {
        const d = centers[i] - centers[i - 1];
        if (d > capHeightPx * 0.35 && d < capHeightPx * 1.1) {
          pitches.push(d);
        }
      }
      if (pitches.length >= 4) {
        const meanPitch = pitches.reduce((a, b) => a + b, 0) / pitches.length;
        const pitchVar =
          pitches.reduce((acc, p) => acc + (p - meanPitch) * (p - meanPitch), 0) /
          pitches.length;
        const pitchCv = Math.sqrt(pitchVar) / Math.max(1, meanPitch);
        const hasNarrowAndWideLetters =
          /[iIl1tfr]/.test(textContent) && /[a-hk-mp-su-zA-HJ-Z02-9]/.test(textContent);
        const minSpanW = Math.min(...charSpans.map((s) => s.width));
        const medSpanW = median(
          charSpans.map((s) => s.width),
          capHeightPx * 0.5
        );
        if (
          pitchCv < 0.11 &&
          hasNarrowAndWideLetters &&
          minSpanW >= medSpanW * 0.68 &&
          meanPitch / capHeightPx >= 0.72
        ) {
          isMonospacePitch = true;
        }
      }
    }
  }

  const hasMixedNormalRun =
    precomputedStyleRuns &&
    precomputedStyleRuns.length > 0 &&
    precomputedStyleRuns.some((r) => (r.fontWeight || 'normal') === 'normal');
  const fontWeight: 'normal' | 'bold' = hasMixedNormalRun
    ? 'normal'
    : strokeToCapRatio >= 0.232
      ? 'bold'
      : 'normal';
  const inkLeftX = minInkX < info.width ? left + minInkX : bbox.x;
  const inkWidthPx =
    maxInkX >= minInkX ? Math.max(4, maxInkX - minInkX + 1) : bbox.width;

  const morphology: GlyphMorphologyMetrics = {
    capHeightPx,
    xHeightPx,
    baselineY,
    capTopY,
    avgStrokeWidthPx,
    strokeToCapRatio,
    strokeContrastRatio,
    serifTerminalScore,
    isMonospacePitch,
    lineAdvanceWidthPx: inkWidthPx,
    characterCount: (textContent || '').length,
  };

  const { identification, calibratedFontSizePx } =
    FontIdentificationService.identifyScannedFont(
      morphology,
      textContent || '',
      fontWeight,
      'normal',
      precomputedStyleRuns
    );

  const estimatedFontSize = Math.max(8, Math.min(240, Math.round(calibratedFontSizePx)));

  return {
    estimatedFontSize,
    baselineY: Math.round(baselineY * 10) / 10,
    capHeightPx: Math.round(capHeightPx * 10) / 10,
    xHeightPx,
    inkLeftX: Math.round(inkLeftX * 10) / 10,
    inkWidthPx: Math.round(inkWidthPx * 10) / 10,
    estimatedColor: rgbToHex(fgR, fgG, fgB),
    estimatedBackgroundColor: isTransparentBg ? '#ffffff' : rgbToHex(bgR, bgG, bgB),
    fontFamily: identification.resolvedFontFamily,
    fontWeight,
    fontStyle: 'normal',
    similarFonts: identification.alternatives,
    fontIdentification: identification,
    morphology,
    provider: 'sharp-local',
  };
}

/**
 * Inspects word-level pixel stroke width and tight ink density within a detected OCR line
 * to preserve mixed character-level formatting (e.g. `"Date:"` bold + `" October 23, 2026"` normal).
 * Supports both opaque and transparent PNG backgrounds.
 */
export async function detectLineWordStyleRunsLocal(
  imageBuffer: Buffer,
  lineText: string,
  words: WordBoxInput[],
  scaleBack = 1.0
): Promise<{
  styleRuns?: TextStyleRun[];
  dominantWeight: 'normal' | 'bold';
  allBold?: boolean;
}> {
  if (!words || words.length === 0) {
    return { dominantWeight: 'normal' };
  }

  const meta = await sharp(imageBuffer).metadata();
  const imgW = meta.width || 800;
  const imgH = meta.height || 600;

  // Estimate line capHeight from non-descender word boxes
  const wordHeights: number[] = [];
  for (const w of words) {
    const clean = (w.text || '').trim();
    if (!clean) continue;
    const h = (w.bbox.y1 - w.bbox.y0) * scaleBack;
    if (h > 4 && !/[gjpqy,;()Q]/.test(clean)) {
      wordHeights.push(h);
    }
  }
  const lineCapHeight = median(
    wordHeights,
    Math.max(12, ((words[0].bbox.y1 - words[0].bbox.y0) * scaleBack) || 24)
  );

  const wordMetrics: Array<{
    text: string;
    start: number;
    end: number;
    density: number;
    strokeWidth: number;
    swRatio: number;
    explicitBold?: boolean;
  }> = [];

  let searchCursor = 0;

  for (const w of words) {
    const cleanW = (w.text || '').trim();
    if (!cleanW) continue;

    const foundIdx = lineText.indexOf(cleanW, searchCursor);
    const start = foundIdx !== -1 ? foundIdx : searchCursor;
    const end = start + cleanW.length;
    searchCursor = end;

    const left = Math.max(0, Math.min(imgW - 2, Math.floor(w.bbox.x0 * scaleBack)));
    const top = Math.max(0, Math.min(imgH - 2, Math.floor(w.bbox.y0 * scaleBack)));
    const width = Math.max(
      2,
      Math.min(imgW - left, Math.ceil((w.bbox.x1 - w.bbox.x0) * scaleBack))
    );
    const height = Math.max(
      2,
      Math.min(imgH - top, Math.ceil((w.bbox.y1 - w.bbox.y0) * scaleBack))
    );

    let density = 0.25;
    let strokeWidth = lineCapHeight * 0.175;
    try {
      const { data, info } = await sharp(imageBuffer)
        .extract({ left, top, width, height })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const ch = info.channels;
      const bR: number[] = [];
      const bG: number[] = [];
      const bB: number[] = [];
      const bA: number[] = [];
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          if (x === 0 || x === info.width - 1 || y === 0 || y === info.height - 1) {
            const idx = (y * info.width + x) * ch;
            bR.push(data[idx]);
            bG.push(data[idx + 1]);
            bB.push(data[idx + 2]);
            bA.push(data[idx + 3]);
          }
        }
      }
      const bgR = median(bR, 255);
      const bgG = median(bG, 255);
      const bgB = median(bB, 255);
      const bgA = median(bA, 255);
      const isTransparentBg = bgA < 128;

      let inkPixels = 0;
      let minX = info.width;
      let maxX = 0;
      let minY = info.height;
      let maxY = 0;
      const maxValidRun = Math.max(4, Math.ceil(lineCapHeight * 0.55));
      let runSum = 0;
      let runCount = 0;

      for (let y = 0; y < info.height; y++) {
        let curRun = 0;
        for (let x = 0; x < info.width; x++) {
          const idx = (y * info.width + x) * ch;
          const isInk = isTransparentBg
            ? data[idx + 3] > bgA + 60
            : data[idx + 3] >= 64 &&
              colorDistanceSq(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB) > 1200;
          if (isInk) {
            inkPixels++;
            curRun++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          } else if (curRun > 0) {
            if (curRun <= maxValidRun) {
              runSum += curRun;
              runCount++;
            }
            curRun = 0;
          }
        }
        if (curRun > 0 && curRun <= maxValidRun) {
          runSum += curRun;
          runCount++;
        }
      }

      const tightArea = Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
      density = inkPixels / tightArea;
      if (runCount > 0) {
        strokeWidth = runSum / runCount;
      }
    } catch {
      density = 0.25;
    }

    wordMetrics.push({
      text: cleanW,
      start,
      end,
      density,
      strokeWidth,
      swRatio: strokeWidth / Math.max(1, lineCapHeight),
      explicitBold: w.isBold === true ? true : undefined,
    });
  }

  if (wordMetrics.length === 1) {
    const m = wordMetrics[0];
    const isSingleBold =
      m.explicitBold === true ||
      (m.swRatio >= 0.228 && m.density >= 0.31) ||
      m.swRatio >= 0.245;
    return {
      dominantWeight: isSingleBold ? 'bold' : 'normal',
      allBold: isSingleBold,
    };
  }

  const colonWordIdx = wordMetrics.findIndex((m) => m.text.endsWith(':'));

  let wordWeights: Array<'normal' | 'bold'>;

  if (colonWordIdx !== -1 && colonWordIdx < wordMetrics.length - 1) {
    const prefixSlice = wordMetrics.slice(0, colonWordIdx + 1);
    const valueSlice = wordMetrics.slice(colonWordIdx + 1);
    const avgPrefixSw =
      prefixSlice.reduce((acc, m) => acc + m.strokeWidth, 0) / prefixSlice.length;
    const avgValueSw =
      valueSlice.reduce((acc, m) => acc + m.strokeWidth, 0) / valueSlice.length;
    const avgPrefixDensity =
      prefixSlice.reduce((acc, m) => acc + m.density, 0) / prefixSlice.length;
    const avgValueDensity =
      valueSlice.reduce((acc, m) => acc + m.density, 0) / valueSlice.length;

    const isLabelBold =
      avgPrefixSw >= avgValueSw * 1.1 ||
      (avgPrefixSw >= avgValueSw * 1.05 && avgPrefixDensity >= avgValueDensity * 1.06) ||
      avgPrefixSw / lineCapHeight >= 0.205;
    const isValueBold = avgValueSw / lineCapHeight >= 0.235 && avgValueDensity >= 0.36;

    wordWeights = wordMetrics.map((m, idx) => {
      if (m.explicitBold === true) return 'bold';
      if (idx <= colonWordIdx) return isLabelBold ? 'bold' : 'normal';
      return isValueBold ? 'bold' : 'normal';
    });
  } else {
    const hasExplicitWordBoldFlags = wordMetrics.some((m) => m.explicitBold !== undefined);
    if (hasExplicitWordBoldFlags) {
      wordWeights = wordMetrics.map((m) => (m.explicitBold === true ? 'bold' : 'normal'));
    } else {
      const avgLineSwRatio =
        wordMetrics.reduce((acc, m) => acc + m.swRatio, 0) / wordMetrics.length;
      const avgLineDensity =
        wordMetrics.reduce((acc, m) => acc + m.density, 0) / wordMetrics.length;
      const isUniformLineBold =
        avgLineSwRatio >= 0.228 || (avgLineSwRatio >= 0.212 && avgLineDensity >= 0.355);
      wordWeights = wordMetrics.map(() => (isUniformLineBold ? 'bold' : 'normal'));
    }
  }

  const uniqueWeights = new Set(wordWeights);
  const hasNormalWord = wordWeights.some((w) => w === 'normal');
  // Base object weight must remain 'normal' whenever any normal segment exists on the line
  // so that selection, toolbar state, and typing in normal segments never default to bold.
  const dominantWeight: 'normal' | 'bold' = hasNormalWord ? 'normal' : 'bold';

  if (uniqueWeights.size <= 1) {
    return {
      dominantWeight: wordWeights[0] || dominantWeight,
      allBold: wordWeights[0] === 'bold',
    };
  }

  const styleRuns: TextStyleRun[] = [];
  for (let i = 0; i < wordMetrics.length; i++) {
    const weight = wordWeights[i];
    const prev = styleRuns[styleRuns.length - 1];

    if (!prev) {
      styleRuns.push({
        start: 0,
        end: i === wordMetrics.length - 1 ? lineText.length : wordMetrics[i].end,
        text: lineText.slice(0, i === wordMetrics.length - 1 ? lineText.length : wordMetrics[i].end),
        fontWeight: weight,
        fontStyle: 'normal',
      });
    } else if (prev.fontWeight === weight) {
      prev.end = i === wordMetrics.length - 1 ? lineText.length : wordMetrics[i].end;
      prev.text = lineText.slice(prev.start, prev.end);
    } else {
      const transitionIndex = prev.end;
      const runEnd = i === wordMetrics.length - 1 ? lineText.length : wordMetrics[i].end;
      styleRuns.push({
        start: transitionIndex,
        end: runEnd,
        text: lineText.slice(transitionIndex, runEnd),
        fontWeight: weight,
        fontStyle: 'normal',
      });
    }
  }

  if (styleRuns.length > 0) {
    styleRuns[styleRuns.length - 1].end = lineText.length;
    styleRuns[styleRuns.length - 1].text = lineText.slice(
      styleRuns[styleRuns.length - 1].start,
      lineText.length
    );
  }

  return { styleRuns, dominantWeight };
}

/**
 * Harmonizes font family and canonical font size across lines on the same page
 * that share BOTH the same font category ('serif', 'sans-serif', 'monospace', 'display')
 * AND the same physical capHeight cluster (within ±1.8px).
 * This preserves mixed-font documents (where one line is Sans-Serif Arial and another is Serif Times New Roman)
 * while stabilizing uniform body paragraphs.
 */
export function harmonizePageScannedTypography(items: DetectedTextItem[]): void {
  const ocrItems = items.filter((it) => it.source === 'ocr' && (it.capHeightPx ?? 0) > 0);
  if (ocrItems.length < 2) return;

  // Group items by (fontCategory, capHeightPx ± 1.8px)
  const clusters: Array<{
    category: string;
    centerCapH: number;
    members: DetectedTextItem[];
  }> = [];

  for (const item of ocrItems) {
    const capH = item.capHeightPx || item.height * 0.72;
    const cat = item.fontIdentification?.fontCategory || 'serif';
    const existing = clusters.find(
      (c) => c.category === cat && Math.abs(c.centerCapH - capH) <= 1.8
    );
    if (existing) {
      existing.members.push(item);
      existing.centerCapH =
        existing.members.reduce((sum, m) => sum + (m.capHeightPx || capH), 0) /
        existing.members.length;
    } else {
      clusters.push({ category: cat, centerCapH: capH, members: [item] });
    }
  }

  for (const cluster of clusters) {
    if (cluster.members.length < 2) continue;

    // Determine dominant family within this (category, capHeight) cluster
    const familyVotes = new Map<string, number>();
    for (const m of cluster.members) {
      const weight = Math.max(1, m.text.length);
      familyVotes.set(m.fontFamily, (familyVotes.get(m.fontFamily) || 0) + weight);
    }
    let clusterFamily = cluster.members[0].fontFamily;
    let maxVotes = -1;
    for (const [fam, votes] of familyVotes.entries()) {
      if (votes > maxVotes) {
        maxVotes = votes;
        clusterFamily = fam;
      }
    }

    const canonicalSizes = cluster.members.map((m) => m.estimatedFontSize);
    const clusterFontSize = Math.round(
      median(canonicalSizes, cluster.members[0].estimatedFontSize)
    );

    for (const item of cluster.members) {
      item.fontFamily = clusterFamily;
      item.estimatedFontSize = clusterFontSize;
      item.originalFontSize = clusterFontSize;
      if (item.baselineY !== undefined) {
        item.y = TypographyPreservationService.computeTopYFromBaseline(
          item.baselineY,
          clusterFontSize
        );
      }
      if (item.styleRuns) {
        item.styleRuns = item.styleRuns.map((r) => ({
          ...r,
          fontFamily: clusterFamily,
          fontSize: clusterFontSize,
        }));
      }
      if (item.fontIdentification) {
        item.fontIdentification.resolvedFontFamily = clusterFamily;
      }
      item.originalTypography = TypographyPreservationService.createSnapshot(item);
    }
  }
}

/**
 * Full style analysis supporting Gemini Vision API when GEMINI_API_KEY is configured,
 * combined with local Sharp morphology + width-metric calibration.
 */
export async function analyzeTextStyle(
  imageBuffer: Buffer,
  bbox: BoundingBox,
  lineCount = 1,
  textContent?: string,
  words?: WordBoxInput[],
  scaleBack = 1.0,
  precomputedStyleRuns?: TextStyleRun[]
): Promise<StyleEstimation> {
  const localResult = await analyzeRegionStyleLocal(
    imageBuffer,
    bbox,
    lineCount,
    textContent,
    words,
    scaleBack,
    precomputedStyleRuns
  );

  if (!config.gemini.apiKey) {
    return localResult;
  }

  try {
    const meta = await sharp(imageBuffer).metadata();
    const imgW = meta.width || 100;
    const imgH = meta.height || 100;
    const left = Math.max(0, Math.min(imgW - 2, Math.floor(bbox.x)));
    const top = Math.max(0, Math.min(imgH - 2, Math.floor(bbox.y)));
    const width = Math.max(2, Math.min(imgW - left, Math.ceil(bbox.width)));
    const height = Math.max(2, Math.min(imgH - top, Math.ceil(bbox.height)));

    const croppedPng = await sharp(imageBuffer)
      .extract({ left, top, width, height })
      .png()
      .toBuffer();

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${config.gemini.model}:generateContent?key=${config.gemini.apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: 'Analyze the typography in this cropped image region. Return ONLY a JSON object with keys: "fontFamily" (choose closest from: "Times New Roman", "Georgia", "Merriweather", "Garamond", "Arial", "Helvetica", "Calibri", "Inter", "Roboto", "Open Sans", "Lato", "Montserrat", "Playfair Display", "Courier New", "JetBrains Mono"), "fontWeight" ("normal" or "bold"), "fontStyle" ("normal" or "italic"), "textColorHex" (6-digit hex like "#111827"), "backgroundColorHex" (6-digit hex like "#ffffff").',
              },
              {
                inlineData: {
                  mimeType: 'image/png',
                  data: croppedPng.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (response.ok) {
      const json = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (rawText) {
        const parsed = JSON.parse(rawText) as {
          fontFamily?: string;
          fontWeight?: 'normal' | 'bold';
          fontStyle?: 'normal' | 'italic';
          textColorHex?: string;
          backgroundColorHex?: string;
        };
        const resolvedFam = parsed.fontFamily || localResult.fontFamily;
        return {
          ...localResult,
          estimatedColor:
            parsed.textColorHex && /^#[0-9a-fA-F]{6}$/.test(parsed.textColorHex)
              ? parsed.textColorHex
              : localResult.estimatedColor,
          estimatedBackgroundColor:
            parsed.backgroundColorHex && /^#[0-9a-fA-F]{6}$/.test(parsed.backgroundColorHex)
              ? parsed.backgroundColorHex
              : localResult.estimatedBackgroundColor,
          fontFamily: resolvedFam,
          fontWeight: parsed.fontWeight === 'bold' ? 'bold' : localResult.fontWeight,
          fontStyle: parsed.fontStyle === 'italic' ? 'italic' : 'normal',
          provider: 'gemini-vision',
        };
      }
    }
  } catch (err) {
    console.warn('[StyleAnalyzer] Gemini Vision fallback to local Sharp analyzer:', err);
  }

  return localResult;
}
