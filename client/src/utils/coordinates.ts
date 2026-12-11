import {
  BoundingBox,
  DetectedTextItem,
  OnlineFontDiscoveryRecord,
  TextStyleRun,
} from '../types/document';

/**
 * Fabric.js Textbox places the first line's alphabetic baseline at:
 *   top + fontSize * _fontSizeMult * (1 - _fontSizeFraction)
 * where _fontSizeMult = 1.13 and _fontSizeFraction = 0.222.
 */
export const FABRIC_BASELINE_OFFSET_RATIO = 1.13 * (1 - 0.222); // 0.87914

/**
 * Single explicit conversion from PDF user-space points (1/72 inch) to Source/CSS pixels.
 * Do not call a second time on an already converted pixel size.
 */
export function pdfPointsToCssPixels(pdfPt: number, renderScale = 1.5): number {
  return Math.round(pdfPt * renderScale * 100) / 100;
}

/**
 * Single explicit conversion from Source/CSS pixels back to PDF user-space points (1/72 inch).
 * Do not call a second time on an already converted PDF point size.
 */
export function cssPixelsToPdfPoints(cssPx: number, renderScale = 1.5): number {
  if (renderScale <= 0) return Math.round(cssPx * 100) / 100;
  return Math.round((cssPx / renderScale) * 100) / 100;
}

/**
 * Separates canonical SourcePixelSpace (Document Coordinates) from ViewportSpace (zoomed canvas)
 * and ExportSpace (target DPI / PDF Points).
 */
export function docToViewport(value: number, zoom: number): number {
  return value * zoom;
}

export function viewportToDoc(value: number, zoom: number): number {
  if (zoom <= 0) return value;
  return Math.round((value / zoom) * 100) / 100;
}

export function docBoxToViewport(box: BoundingBox, zoom: number): BoundingBox {
  return {
    x: box.x * zoom,
    y: box.y * zoom,
    width: box.width * zoom,
    height: box.height * zoom,
  };
}

export function viewportBoxToDoc(box: BoundingBox, zoom: number): BoundingBox {
  return {
    x: viewportToDoc(box.x, zoom),
    y: viewportToDoc(box.y, zoom),
    width: Math.max(4, viewportToDoc(box.width, zoom)),
    height: Math.max(8, viewportToDoc(box.height, zoom)),
  };
}

export function computeFitZoom(
  docWidth: number,
  docHeight: number,
  containerWidth: number,
  containerHeight: number,
  padding = 64
): number {
  if (docWidth <= 0 || docHeight <= 0 || containerWidth <= 0 || containerHeight <= 0) {
    return 1;
  }
  const availW = Math.max(200, containerWidth - padding);
  const availH = Math.max(200, containerHeight - padding);
  const scaleX = availW / docWidth;
  const scaleY = availH / docHeight;
  const raw = Math.min(scaleX, scaleY, 1.5);
  return Math.max(0.15, Math.min(3, Math.round(raw * 100) / 100));
}

export function computeFitWidthZoom(
  docWidth: number,
  containerWidth: number,
  padding = 64
): number {
  if (docWidth <= 0 || containerWidth <= 0) {
    return 1;
  }
  const availW = Math.max(200, containerWidth - padding);
  const raw = availW / docWidth;
  return Math.max(0.15, Math.min(3, Math.round(raw * 100) / 100));
}

export const SUPPORTED_FONT_FAMILIES = [
  'Times New Roman',
  'Arial',
  'Helvetica',
  'Georgia',
  'Cambria',
  'Garamond',
  'Palatino',
  'Calibri',
  'Verdana',
  'Courier New',
  'Inter',
  'Roboto',
  'Open Sans',
  'Lato',
  'Montserrat',
  'Poppins',
  'Merriweather',
  'Playfair Display',
  'JetBrains Mono',
] as const;

const SYSTEM_FONTS = new Set([
  'times new roman',
  'arial',
  'helvetica',
  'georgia',
  'cambria',
  'palatino',
  'calibri',
  'verdana',
  'courier new',
  'tahoma',
  'trebuchet ms',
  'segoe ui',
  'consolas',
]);

export type FabricCharStyleMap = Record<
  number,
  Record<
    number,
    {
      fontWeight?: 'normal' | 'bold';
      fontStyle?: 'normal' | 'italic';
      fontFamily?: string;
      fontSize?: number;
      fill?: string;
      underline?: boolean;
    }
  >
>;

export interface ResolvedCharStyle {
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  underline: boolean;
  fontFamily: string;
  fontSize: number;
  pdfFontSizePt?: number;
  color: string;
  rawFontName?: string;
  fontResourceKey?: string;
}

export interface SelectionFormattingState {
  hasRangeSelection: boolean;
  start: number;
  end: number;
  bold: 'all' | 'none' | 'mixed';
  italic: 'all' | 'none' | 'mixed';
  underline: 'all' | 'none' | 'mixed';
  fontFamily: string;
  isMixedFontFamily: boolean;
  fontSize: number;
  pdfFontSizePt?: number;
  isMixedFontSize: boolean;
  color: string;
  isMixedColor: boolean;
}

/**
 * Expands a `DetectedTextItem`'s `styleRuns` (or base typography) into a per-character
 * style array covering `[0 .. item.text.length - 1]`.
 */
export function expandStyleRunsToChars(item: DetectedTextItem): ResolvedCharStyle[] {
  const text = item.text || '';
  const baseWeight: 'normal' | 'bold' = item.fontWeight === 'bold' ? 'bold' : 'normal';
  const baseStyle: 'normal' | 'italic' = item.fontStyle === 'italic' ? 'italic' : 'normal';
  const baseUnderline = Boolean(item.underline);
  const baseFamily =
    item.fontFamily || item.originalTypography?.originalFontFamily || 'Times New Roman';
  const baseSize = item.estimatedFontSize || 16;
  const basePdfSize = item.pdfFontSizePt;
  const baseColor = item.estimatedColor || '#000000';
  const runs = item.styleRuns || [];

  // Build a per-character run index in O(n+r) instead of O(n*r) with .find()
  const runByChar: Array<typeof runs[number] | undefined> = new Array(text.length);
  for (const run of runs) {
    if (run.end <= run.start) continue;
    const lo = Math.max(0, run.start);
    const hi = Math.min(text.length, run.end);
    for (let i = lo; i < hi; i++) {
      runByChar[i] = run;
    }
  }

  const chars: ResolvedCharStyle[] = new Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const run = runByChar[i];
    chars[i] = {
      fontWeight: (run?.fontWeight || baseWeight) === 'bold' ? 'bold' : 'normal',
      fontStyle: (run?.fontStyle || baseStyle) === 'italic' ? 'italic' : 'normal',
      underline: run?.underline !== undefined ? Boolean(run.underline) : baseUnderline,
      fontFamily: run?.fontFamily || baseFamily,
      fontSize: run?.fontSize || baseSize,
      pdfFontSizePt: run?.pdfFontSizePt ?? basePdfSize,
      color: run?.color || baseColor,
      rawFontName: run?.rawFontName || item.rawFontName,
      fontResourceKey: run?.fontResourceKey || item.fontResourceKey,
    };
  }
  return chars;
}

/**
 * Compresses a per-character `ResolvedCharStyle[]` array into contiguous `TextStyleRun[]` ranges.
 */
export function compressCharsToStyleRuns(
  text: string,
  chars: ResolvedCharStyle[]
): TextStyleRun[] {
  if (!text || chars.length === 0) return [];
  const runs: TextStyleRun[] = [];

  for (let i = 0; i < text.length; i++) {
    const c = chars[i];
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.end === i &&
      prev.fontWeight === c.fontWeight &&
      prev.fontStyle === c.fontStyle &&
      Boolean(prev.underline) === c.underline &&
      prev.fontFamily === c.fontFamily &&
      prev.fontSize === c.fontSize &&
      prev.color === c.color &&
      prev.fontResourceKey === c.fontResourceKey
    ) {
      prev.end = i + 1;
      prev.text = text.slice(prev.start, prev.end);
    } else {
      runs.push({
        start: i,
        end: i + 1,
        text: text.slice(i, i + 1),
        fontWeight: c.fontWeight,
        fontStyle: c.fontStyle,
        underline: c.underline,
        fontFamily: c.fontFamily,
        fontSize: c.fontSize,
        ...(c.pdfFontSizePt !== undefined ? { pdfFontSizePt: c.pdfFontSizePt } : {}),
        color: c.color,
        ...(c.rawFontName ? { rawFontName: c.rawFontName } : {}),
        ...(c.fontResourceKey ? { fontResourceKey: c.fontResourceKey } : {}),
      });
    }
  }
  return runs;
}

/**
 * Inspects the formatting state (`'all' | 'none' | 'mixed'`) for Bold, Italic, Underline,
 * and Font Family across the active character selection `[selectionStart, selectionEnd)`
 * (or across the whole item if no character range is selected).
 */
export function getSelectionFormattingState(
  item: DetectedTextItem,
  selectionStart?: number | null,
  selectionEnd?: number | null
): SelectionFormattingState {
  const textLen = (item.text || '').length;
  const rawS = selectionStart ?? 0;
  const rawE = selectionEnd ?? 0;
  const start = Math.max(0, Math.min(textLen, Math.min(rawS, rawE)));
  const end = Math.max(0, Math.min(textLen, Math.max(rawS, rawE)));
  const hasRangeSelection = end > start;

  const allChars = expandStyleRunsToChars(item);
  const slice = hasRangeSelection ? allChars.slice(start, end) : allChars;

  if (slice.length === 0) {
    return {
      hasRangeSelection: false,
      start: 0,
      end: 0,
      bold: item.fontWeight === 'bold' ? 'all' : 'none',
      italic: item.fontStyle === 'italic' ? 'all' : 'none',
      underline: item.underline ? 'all' : 'none',
      fontFamily: item.fontFamily || 'Times New Roman',
      isMixedFontFamily: false,
      fontSize: item.estimatedFontSize || 16,
      pdfFontSizePt: item.pdfFontSizePt,
      isMixedFontSize: false,
      color: item.estimatedColor || '#000000',
      isMixedColor: false,
    };
  }

  let boldCount = 0;
  let italicCount = 0;
  let underlineCount = 0;
  const families = new Set<string>();
  const sizes = new Set<number>();
  const colors = new Set<string>();

  for (const ch of slice) {
    if (ch.fontWeight === 'bold') boldCount++;
    if (ch.fontStyle === 'italic') italicCount++;
    if (ch.underline) underlineCount++;
    families.add(ch.fontFamily);
    sizes.add(Math.round(ch.fontSize * 100) / 100);
    colors.add(ch.color.toLowerCase());
  }

  const total = slice.length;
  return {
    hasRangeSelection,
    start,
    end,
    bold: boldCount === total ? 'all' : boldCount === 0 ? 'none' : 'mixed',
    italic: italicCount === total ? 'all' : italicCount === 0 ? 'none' : 'mixed',
    underline: underlineCount === total ? 'all' : underlineCount === 0 ? 'none' : 'mixed',
    fontFamily: slice[0].fontFamily,
    isMixedFontFamily: families.size > 1,
    fontSize: slice[0].fontSize,
    pdfFontSizePt: slice[0].pdfFontSizePt,
    isMixedFontSize: sizes.size > 1,
    color: slice[0].color,
    isMixedColor: colors.size > 1,
  };
}

/**
 * Applies character-level Bold, Italic, Underline, Font Family, Font Size, or Color
 * strictly to the selected character range `[start, end)`, preserving all formatting
 * outside `[start, end)`. Returns `null` if no character range is selected (`end <= start`).
 */
export function applyStyleToCharacterRange(
  item: DetectedTextItem,
  start: number,
  end: number,
  patch: {
    fontWeight?: 'normal' | 'bold';
    fontStyle?: 'normal' | 'italic';
    underline?: boolean;
    fontFamily?: string;
    fontSize?: number;
    pdfFontSizePt?: number;
    color?: string;
  }
): {
  styleRuns: TextStyleRun[];
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  underline: boolean;
} | null {
  const text = item.text || '';
  const s = Math.max(0, Math.min(text.length, Math.min(start, end)));
  const e = Math.max(0, Math.min(text.length, Math.max(start, end)));
  if (e <= s || text.length === 0) {
    return null;
  }

  const chars = expandStyleRunsToChars(item);
  for (let i = s; i < e; i++) {
    if (patch.fontWeight !== undefined) chars[i].fontWeight = patch.fontWeight;
    if (patch.fontStyle !== undefined) chars[i].fontStyle = patch.fontStyle;
    if (patch.underline !== undefined) chars[i].underline = patch.underline;
    if (patch.fontFamily !== undefined) chars[i].fontFamily = patch.fontFamily;
    if (patch.fontSize !== undefined) chars[i].fontSize = patch.fontSize;
    if (patch.pdfFontSizePt !== undefined) chars[i].pdfFontSizePt = patch.pdfFontSizePt;
    if (patch.color !== undefined) chars[i].color = patch.color;
  }

  const styleRuns = compressCharsToStyleRuns(text, chars);
  const allBold = styleRuns.length > 0 && styleRuns.every((r) => r.fontWeight === 'bold');
  const allItalic = styleRuns.length > 0 && styleRuns.every((r) => r.fontStyle === 'italic');
  const allUnderline = styleRuns.length > 0 && styleRuns.every((r) => Boolean(r.underline));

  return {
    styleRuns,
    fontWeight: allBold ? 'bold' : 'normal',
    fontStyle: allItalic ? 'italic' : 'normal',
    underline: allUnderline,
  };
}

/**
 * Converts canonical character-level TextStyleRun[] into Fabric.js IText/Textbox `styles` map
 * indexed by logical newline line index and character offset within that line.
 */
export function styleRunsToFabricStyles(
  text: string,
  runs?: TextStyleRun[],
  zoom = 1
): FabricCharStyleMap {
  if (!text || !runs || runs.length === 0) return {};

  const styles: FabricCharStyleMap = {};
  const lines = text.split('\n');
  let globalIdx = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    // Build per-character run index O(n+r) instead of O(n*r) .find() per character
    const runByChar: Array<TextStyleRun | undefined> = new Array(line.length);
    for (const run of runs) {
      const lo = Math.max(0, run.start - globalIdx);
      const hi = Math.min(line.length, run.end - globalIdx);
      for (let i = lo; i < hi; i++) runByChar[i] = run;
    }
    for (let charIdx = 0; charIdx < line.length; charIdx++) {
      const matchingRun = runByChar[charIdx];
      if (matchingRun) {
        if (!styles[lineIdx]) styles[lineIdx] = {};
        const charStyle: FabricCharStyleMap[number][number] = {
          fontWeight: matchingRun.fontWeight || 'normal',
          fontStyle: matchingRun.fontStyle || 'normal',
          underline: Boolean(matchingRun.underline),
        };
        if (matchingRun.fontFamily) charStyle.fontFamily = matchingRun.fontFamily;
        if (matchingRun.fontSize) {
          charStyle.fontSize = Math.max(6, docToViewport(matchingRun.fontSize, zoom));
        }
        if (matchingRun.color) charStyle.fill = matchingRun.color;
        styles[lineIdx][charIdx] = charStyle;
      }
    }
    globalIdx += line.length + 1; // +1 for '\n'
  }

  return styles;
}

/**
 * Extracts canonical TextStyleRun[] from Fabric.js per-character `styles` object,
 * preserving run-level PDF font resource metadata when overlapping with `existingRuns`.
 */
export function fabricStylesToStyleRuns(
  text: string,
  fabricStyles?: FabricCharStyleMap,
  defaultWeight: 'normal' | 'bold' = 'normal',
  defaultStyle: 'normal' | 'italic' = 'normal',
  existingRuns?: TextStyleRun[]
): TextStyleRun[] | undefined {
  if (!text || !fabricStyles || Object.keys(fabricStyles).length === 0) {
    return existingRuns && existingRuns.length > 1 ? existingRuns : undefined;
  }

  const lines = text.split('\n');
  const runs: TextStyleRun[] = [];
  let globalIdx = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineStyles = fabricStyles[lineIdx] || {};
    for (let charIdx = 0; charIdx < line.length; charIdx++) {
      const absPos = globalIdx + charIdx;
      const cs = lineStyles[charIdx];
      const weight = (cs?.fontWeight as 'normal' | 'bold' | undefined) || defaultWeight;
      const style = (cs?.fontStyle as 'normal' | 'italic' | undefined) || defaultStyle;
      const family = cs?.fontFamily;
      const color = cs?.fill;
      const underline = cs?.underline;

      const prev = runs[runs.length - 1];
      if (
        prev &&
        prev.end === absPos &&
        prev.fontWeight === weight &&
        prev.fontStyle === style &&
        prev.fontFamily === family &&
        prev.color === color &&
        prev.underline === underline
      ) {
        prev.end = absPos + 1;
        prev.text = text.slice(prev.start, prev.end);
      } else {
        // Inherit PDF font resource metadata from matching existing run if available
        const templateRun = existingRuns?.find(
          (er) =>
            (absPos >= er.start && absPos < er.end && er.fontWeight === weight) ||
            (er.fontWeight === weight && er.fontStyle === style)
        );
        runs.push({
          ...(templateRun || {}),
          start: absPos,
          end: absPos + 1,
          text: text.slice(absPos, absPos + 1),
          fontWeight: weight,
          fontStyle: style,
          ...(family ? { fontFamily: family } : {}),
          ...(color ? { color } : {}),
          ...(underline !== undefined ? { underline } : {}),
        });
      }
    }
    globalIdx += line.length + 1;
  }

  // Only keep styleRuns if there is actual mixed formatting or explicit run overrides
  const hasVariation = runs.some(
    (r) =>
      r.fontWeight !== defaultWeight ||
      r.fontStyle !== defaultStyle ||
      Boolean(r.fontFamily) ||
      Boolean(r.color) ||
      Boolean(r.underline)
  );
  return hasVariation ? runs : undefined;
}

/**
 * Preserves character-level style ranges across arbitrary multi-run text edits
 * (e.g. changing "Date: October 23, 2026" -> "Date: October 23, 2029" keeps "Date:" bold
 * and " October 23, 2029" normal, and preserves 3+ runs when editing middle/end words)
 * using exact common-prefix + common-suffix diffing.
 */
export function preserveStyleRunsOnTextEdit(
  oldText: string,
  newText: string,
  oldRuns?: TextStyleRun[]
): TextStyleRun[] | undefined {
  if (!oldRuns || oldRuns.length === 0 || !newText) return oldRuns;
  if (oldText === newText) {
    return oldRuns.map((r) => ({ ...r, text: newText.slice(r.start, r.end) }));
  }

  // Deterministic Label: Value preservation (e.g., "Date:" bold + " October 23, 2026" normal)
  if (
    oldRuns.length === 2 &&
    oldRuns[0].start === 0 &&
    oldRuns[0].fontWeight !== oldRuns[1].fontWeight
  ) {
    const oldPrefix = oldText.slice(0, oldRuns[0].end);
    const oldColon = oldPrefix.indexOf(':');
    const newColon = newText.indexOf(':');
    if (oldColon !== -1 && newColon !== -1) {
      const splitAt = newColon + 1;
      return [
        {
          ...oldRuns[0],
          start: 0,
          end: splitAt,
          text: newText.slice(0, splitAt),
        },
        {
          ...oldRuns[1],
          start: splitAt,
          end: newText.length,
          text: newText.slice(splitAt),
        },
      ];
    }
  }

  // Find common prefix length
  let prefixLen = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefixLen < minLen && oldText[prefixLen] === newText[prefixLen]) {
    prefixLen++;
  }

  // Find common suffix length without overlapping prefix
  let suffixLen = 0;
  while (
    suffixLen < oldText.length - prefixLen &&
    suffixLen < newText.length - prefixLen &&
    oldText[oldText.length - 1 - suffixLen] === newText[newText.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const oldEditStart = prefixLen;
  const oldEditEnd = oldText.length - suffixLen;
  const delta = newText.length - oldText.length;

  // When inserting text at a boundary `pos === oldEditStart` between a normal run and a bold run,
  // expand the normal run so newly inserted text inherits normal weight instead of automatically becoming bold.
  const mapBoundaryAtRunIndex = (pos: number, leftRunIdx: number): number => {
    if (pos <= 0) return 0;
    if (pos >= oldText.length) return newText.length;
    if (pos < oldEditStart) return pos;
    if (pos > oldEditEnd) return pos + delta;
    if (pos === oldEditStart && pos === oldEditEnd && delta > 0) {
      const leftRun = oldRuns[leftRunIdx];
      const rightRun = oldRuns[leftRunIdx + 1];
      const leftWeight = leftRun?.fontWeight || 'normal';
      const rightWeight = rightRun?.fontWeight || 'normal';
      if (leftWeight === 'normal' && rightWeight === 'bold') {
        return oldEditStart + delta;
      }
      return oldEditStart;
    }
    if (pos === oldEditStart) return oldEditStart;
    if (pos === oldEditEnd) return oldEditEnd + delta;
    return oldEditStart;
  };

  const updated: TextStyleRun[] = [];
  for (let i = 0; i < oldRuns.length; i++) {
    const r = oldRuns[i];
    const newStart =
      i === 0
        ? 0
        : Math.max(0, Math.min(newText.length, mapBoundaryAtRunIndex(r.start, i - 1)));
    const newEnd =
      i === oldRuns.length - 1
        ? newText.length
        : Math.max(newStart, Math.min(newText.length, mapBoundaryAtRunIndex(r.end, i)));

    if (newEnd > newStart) {
      updated.push({
        ...r,
        start: newStart,
        end: newEnd,
        text: newText.slice(newStart, newEnd),
      });
    }
  }

  if (updated.length > 0) {
    updated[0].start = 0;
    updated[0].text = newText.slice(0, updated[0].end);
    updated[updated.length - 1].end = newText.length;
    updated[updated.length - 1].text = newText.slice(
      updated[updated.length - 1].start,
      newText.length
    );
    for (let i = 0; i < updated.length - 1; i++) {
      if (updated[i].end !== updated[i + 1].start) {
        updated[i].end = updated[i + 1].start;
        updated[i].text = newText.slice(updated[i].start, updated[i].end);
      }
    }
    return updated;
  }

  return [
    {
      ...oldRuns[0],
      start: 0,
      end: newText.length,
      text: newText,
    },
  ];
}

let sharedMeasureCanvas: HTMLCanvasElement | null = null;

function resolveGenericFallback(fontFamily: string): 'serif' | 'monospace' | 'sans-serif' {
  if (/times|georgia|garamond|cambria|palatino|merriweather|playfair|serif|baskerville|lora/i.test(fontFamily)) {
    return 'serif';
  }
  if (/courier|mono|consol|fira code|inconsolata/i.test(fontFamily)) {
    return 'monospace';
  }
  return 'sans-serif';
}

/**
 * Returns the maximum font size (in document pixels) used on the first line of `item`
 * so Fabric.js Textbox top-Y placement keeps the alphabetic baseline locked even when
 * a specific portion of the line has a custom font size.
 */
export function getFirstLineMaxFontSize(item: DetectedTextItem): number {
  const baseSize = item.estimatedFontSize || 16;
  if (!item.styleRuns || item.styleRuns.length === 0) return baseSize;
  const text = item.text || '';
  const firstNewline = text.indexOf('\n');
  const firstLineEnd = firstNewline === -1 ? text.length : firstNewline;
  let maxSize = baseSize;
  for (const r of item.styleRuns) {
    if (r.start < firstLineEnd && r.end > 0 && r.fontSize && r.fontSize > maxSize) {
      maxSize = r.fontSize;
    }
  }
  return maxSize;
}

/**
 * Measures the natural single-line width of text in pixels so Fabric.js Textbox
 * never auto-wraps a single-line text object onto two lines due to tight bbox widths.
 */
export function measureSingleLineTextWidthPx(
  text: string,
  fontSizePx: number,
  fontFamily = 'Times New Roman',
  fontWeight: 'normal' | 'bold' = 'normal',
  fontStyle: 'normal' | 'italic' = 'normal',
  letterSpacingPx = 0,
  styleRuns?: TextStyleRun[],
  runSizeScale = 1
): number {
  if (!text) return 24;
  const lines = text.split(/\r?\n/);

  if (typeof document !== 'undefined') {
    try {
      if (!sharedMeasureCanvas) {
        sharedMeasureCanvas = document.createElement('canvas');
      }
      const ctx = sharedMeasureCanvas.getContext('2d');
      if (ctx) {
        let maxLineW = 0;
        let globalOffset = 0;
        for (const line of lines) {
          let lineW = 0;
          if (styleRuns && styleRuns.length > 0) {
            // Build per-character run index O(n+r) to avoid O(n*r) .find() per character
            const runByChar: Array<TextStyleRun | undefined> = new Array(line.length);
            for (const run of styleRuns) {
              const lo = Math.max(0, run.start - globalOffset);
              const hi = Math.min(line.length, run.end - globalOffset);
              for (let i = lo; i < hi; i++) runByChar[i] = run;
            }
            for (let i = 0; i < line.length; i++) {
              const run = runByChar[i];
              const w = run?.fontWeight || fontWeight;
              const s = run?.fontStyle || fontStyle;
              const fam = run?.fontFamily || fontFamily;
              const sz =
                run?.fontSize && run.fontSize > 0
                  ? Math.max(6, run.fontSize * runSizeScale)
                  : fontSizePx;
              const generic = resolveGenericFallback(fam);
              ctx.font = `${s} ${w} ${sz}px "${fam}", ${generic}`;
              lineW += ctx.measureText(line[i]).width + letterSpacingPx;
            }
          } else {
            const generic = resolveGenericFallback(fontFamily);
            ctx.font = `${fontStyle} ${fontWeight} ${fontSizePx}px "${fontFamily}", ${generic}`;
            lineW = ctx.measureText(line).width + Math.max(0, line.length - 1) * letterSpacingPx;
          }
          if (lineW > maxLineW) maxLineW = lineW;
          globalOffset += line.length + 1;
        }
        return Math.ceil(maxLineW);
      }
    } catch {
      // Fallback to deterministic character width estimate below
    }
  }

  if (styleRuns && styleRuns.length > 0) {
    let maxW = 0;
    let offset = 0;
    for (const line of lines) {
      let w = 0;
      for (let i = 0; i < line.length; i++) {
        const absIdx = offset + i;
        const run = styleRuns.find((r) => absIdx >= r.start && absIdx < r.end);
        const rw = (run?.fontWeight || fontWeight) === 'bold' ? 0.62 : 0.56;
        const rsz =
          run?.fontSize && run.fontSize > 0 ? run.fontSize * runSizeScale : fontSizePx;
        w += rsz * rw + letterSpacingPx;
      }
      if (w > maxW) maxW = w;
      offset += line.length + 1;
    }
    return Math.ceil(maxW);
  }

  const longestLine = lines.reduce((a, b) => (a.length >= b.length ? a : b), '');
  const avgFactor = fontWeight === 'bold' ? 0.62 : 0.56;
  return Math.ceil(longestLine.length * fontSizePx * avgFactor + longestLine.length * letterSpacingPx);
}

/**
 * Measures the horizontal pixel advance of a substring `[start, end)` within `item`
 * in canonical SourcePixelSpace so split/detached text portions stay aligned at their exact X position.
 */
export function measureSubstringWidthInItemPx(
  item: DetectedTextItem,
  start: number,
  end: number
): number {
  const text = item.text || '';
  const s = Math.max(0, Math.min(text.length, start));
  const e = Math.max(s, Math.min(text.length, end));
  if (e <= s) return 0;

  const slice = text.slice(s, e);
  const shiftedRuns = item.styleRuns
    ?.map((r): TextStyleRun | null => {
      const rs = Math.max(s, r.start) - s;
      const re = Math.min(e, r.end) - s;
      return re > rs ? { ...r, start: rs, end: re, text: slice.slice(rs, re) } : null;
    })
    .filter((r): r is TextStyleRun => r !== null);

  return measureSingleLineTextWidthPx(
    slice,
    item.estimatedFontSize || 16,
    item.fontFamily || 'Times New Roman',
    item.fontWeight || 'normal',
    item.fontStyle || 'normal',
    item.letterSpacing || 0,
    shiftedRuns,
    1
  );
}

const injectedGoogleFontLinks = new Set<string>();
const verifiedFontSpecs = new Set<string>();
const failedFontSpecs = new Set<string>();
const clientFontDiscoveryCache = new Map<string, OnlineFontDiscoveryRecord>();
const dynamicallyLoadedFontFamilies = new Set<string>();

export function getDynamicallyLoadedFontFamilies(): string[] {
  return Array.from(dynamicallyLoadedFontFamilies);
}

/**
 * Registers a verified OnlineFontDiscoveryRecord on the client, loading its binary data URL
 * or remote WOFF2/TTF URL via the browser FontFace API when available and recording the
 * specific (family, weight, style) variant as verified.
 */
export async function registerVerifiedOnlineFontRecord(
  record: OnlineFontDiscoveryRecord
): Promise<boolean> {
  if (!record || !record.family || record.licensePermitted === false) {
    return false;
  }
  const cleanFamily = record.family.trim();
  const weight = record.weight || 'normal';
  const style = record.style || 'normal';
  const specKey = `${cleanFamily.toLowerCase()}:${weight}:${style}`;
  clientFontDiscoveryCache.set(specKey, record);

  if (!record.verified) {
    failedFontSpecs.add(specKey);
    return false;
  }

  dynamicallyLoadedFontFamilies.add(cleanFamily);

  if (typeof document !== 'undefined' && 'fonts' in document && typeof FontFace !== 'undefined') {
    const srcUrl = record.cachedDataUrl || record.fontFileUrl;
    if (srcUrl) {
      try {
        const ff = new FontFace(cleanFamily, `url("${srcUrl}")`, {
          weight: weight === 'bold' ? '700' : '400',
          style,
        });
        const loadedFace = await ff.load();
        document.fonts.add(loadedFace);
        await document.fonts.ready;
      } catch {
        // Fallback to CSS link if FontFace binary load fails
      }
    }
  }

  verifiedFontSpecs.add(specKey);
  failedFontSpecs.delete(specKey);
  return true;
}

/**
 * Verifies whether a requested font family and weight are genuinely rendered by the browser's
 * 2D canvas text shaper (rather than silently falling back to a default browser font) by
 * comparing advance widths of a glyph probe string against contrasting fallback stacks.
 */
export function verifyFontFamilyRendered(
  fontFamily: string,
  fontWeight: 'normal' | 'bold' = 'normal',
  fontStyle: 'normal' | 'italic' = 'normal'
): boolean {
  const cleanFamily = (fontFamily || 'Times New Roman').trim();
  const specKey = `${cleanFamily.toLowerCase()}:${fontWeight}:${fontStyle}`;
  if (verifiedFontSpecs.has(specKey)) {
    return true;
  }

  if (typeof document === 'undefined') {
    return (
      SYSTEM_FONTS.has(cleanFamily.toLowerCase()) ||
      (SUPPORTED_FONT_FAMILIES as readonly string[]).some(
        (f) => f.toLowerCase() === cleanFamily.toLowerCase()
      )
    );
  }

  try {
    if (!sharedMeasureCanvas) {
      sharedMeasureCanvas = document.createElement('canvas');
    }
    const ctx = sharedMeasureCanvas.getContext('2d');
    if (!ctx) return true;

    const probe = 'MWil10OQgjpqyAVTa@#%';
    ctx.font = `${fontStyle} ${fontWeight} 72px monospace`;
    const monoW = ctx.measureText(probe).width;

    ctx.font = `${fontStyle} ${fontWeight} 72px serif`;
    const serifW = ctx.measureText(probe).width;

    ctx.font = `${fontStyle} ${fontWeight} 72px sans-serif`;
    const sansW = ctx.measureText(probe).width;

    ctx.font = `${fontStyle} ${fontWeight} 72px "${cleanFamily}", monospace`;
    const withMonoFallbackW = ctx.measureText(probe).width;

    ctx.font = `${fontStyle} ${fontWeight} 72px "${cleanFamily}", serif`;
    const withSerifFallbackW = ctx.measureText(probe).width;

    ctx.font = `${fontStyle} ${fontWeight} 72px "${cleanFamily}", sans-serif`;
    const withSansFallbackW = ctx.measureText(probe).width;

    // If the font is genuinely active, its advance width will remain consistent regardless of the
    // fallback generic family AND will differ from at least one contrasting generic baseline.
    const consistentAcrossFallbacks =
      Math.abs(withMonoFallbackW - withSerifFallbackW) < 0.1 &&
      Math.abs(withSerifFallbackW - withSansFallbackW) < 0.1;

    const differsFromAtLeastOneBaseline =
      Math.abs(withMonoFallbackW - monoW) > 0.1 ||
      Math.abs(withSerifFallbackW - serifW) > 0.1 ||
      Math.abs(withSansFallbackW - sansW) > 0.1;

    return consistentAcrossFallbacks && differsFromAtLeastOneBaseline;
  } catch {
    return true;
  }
}

export function isFontFamilyVerified(
  fontFamily: string,
  fontWeight: 'normal' | 'bold' = 'normal',
  fontStyle: 'normal' | 'italic' = 'normal'
): boolean {
  const cleanFamily = (fontFamily || 'Times New Roman').trim();
  const specKey = `${cleanFamily.toLowerCase()}:${fontWeight}:${fontStyle}`;
  if (verifiedFontSpecs.has(specKey)) return true;
  if (failedFontSpecs.has(specKey)) return false;
  const verified = verifyFontFamilyRendered(cleanFamily, fontWeight, fontStyle);
  if (verified) verifiedFontSpecs.add(specKey);
  return verified;
}

export function getSuggestedFallbackFont(fontFamily: string): string {
  const generic = resolveGenericFallback(fontFamily);
  if (generic === 'serif') return 'Times New Roman';
  if (generic === 'monospace') return 'Courier New';
  return 'Arial';
}

/**
 * DynamicFontLoader: Ensures the requested font is loaded AND verified before text measurement
 * and canvas rendering. Dynamically retrieves & caches font files via /api/fonts/discover,
 * loads them via the FontFace API, and injects Google Fonts CSS when a non-system font is requested.
 */
export async function ensureFontLoaded(
  fontFamily: string,
  fontWeight: 'normal' | 'bold' = 'normal',
  fontStyle: 'normal' | 'italic' = 'normal',
  fontSizePx = 16
): Promise<boolean> {
  const cleanFamily = (fontFamily || 'Times New Roman').trim();
  const specKey = `${cleanFamily.toLowerCase()}:${fontWeight}:${fontStyle}`;
  if (verifiedFontSpecs.has(specKey)) {
    return true;
  }

  if (typeof document === 'undefined' || !('fonts' in document)) {
    const ok = verifyFontFamilyRendered(cleanFamily, fontWeight, fontStyle);
    if (ok) verifiedFontSpecs.add(specKey);
    else failedFontSpecs.add(specKey);
    return ok;
  }

  try {
    await document.fonts.ready;
    const spec = `${fontStyle} ${fontWeight} ${Math.max(12, Math.round(fontSizePx))}px "${cleanFamily}"`;

    if (
      SYSTEM_FONTS.has(cleanFamily.toLowerCase()) &&
      verifyFontFamilyRendered(cleanFamily, fontWeight, fontStyle)
    ) {
      verifiedFontSpecs.add(specKey);
      failedFontSpecs.delete(specKey);
      return true;
    }

    // 1. Try loading via backend /api/fonts/discover + FontFace API first (supports both Google Fonts & Fontsource)
    if (!SYSTEM_FONTS.has(cleanFamily.toLowerCase())) {
      let record = clientFontDiscoveryCache.get(specKey);
      if (!record) {
        try {
          const res = await fetch('/api/fonts/discover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fontFamily: cleanFamily,
              fontWeight,
              fontStyle,
            }),
          });
          if (res.ok) {
            record = (await res.json()) as OnlineFontDiscoveryRecord;
            clientFontDiscoveryCache.set(specKey, record);
          }
        } catch {
          // Ignore network error and fall back to stylesheet link
        }
      }

      if (record && record.verified && record.licensePermitted !== false) {
        const srcUrl = record.cachedDataUrl || record.fontFileUrl;
        if (srcUrl && typeof FontFace !== 'undefined') {
          try {
            const ff = new FontFace(cleanFamily, `url("${srcUrl}")`, {
              weight: fontWeight === 'bold' ? '700' : '400',
              style: fontStyle,
            });
            const loadedFace = await ff.load();
            document.fonts.add(loadedFace);
            await document.fonts.ready;
            dynamicallyLoadedFontFamilies.add(cleanFamily);
          } catch {
            // Continue to CSS stylesheet injection below
          }
        }
      }
    }

    // 2. Also inject Google Fonts stylesheet so all weights/italics are registered in CSS
    if (
      !SYSTEM_FONTS.has(cleanFamily.toLowerCase()) &&
      !injectedGoogleFontLinks.has(cleanFamily.toLowerCase())
    ) {
      injectedGoogleFontLinks.add(cleanFamily.toLowerCase());
      const encoded = encodeURIComponent(cleanFamily);
      const href = `https://fonts.googleapis.com/css2?family=${encoded}:ital,wght@0,400;0,700;1,400;1,700&display=swap`;
      if (!document.querySelector(`link[href="${href}"]`)) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
      }
    }

    await document.fonts.load(spec);
    const verified =
      document.fonts.check(spec) &&
      verifyFontFamilyRendered(cleanFamily, fontWeight, fontStyle);
    if (verified) {
      verifiedFontSpecs.add(specKey);
      failedFontSpecs.delete(specKey);
      dynamicallyLoadedFontFamilies.add(cleanFamily);
      return true;
    }

    failedFontSpecs.add(specKey);
    return false;
  } catch {
    failedFontSpecs.add(specKey);
    return false;
  }
}

export type ClientDiagnosticStage =
  | 'BEFORE_SELECTION'
  | 'AFTER_SINGLE_CLICK'
  | 'AFTER_DESELECTION'
  | 'AFTER_DOUBLE_CLICK'
  | 'AFTER_TEXT_EDIT';

export interface ClientTypographyDiagnosticEntry {
  stage: ClientDiagnosticStage;
  timestamp: number;
  textId: string;
  text: string;
  fontResourceName: string;
  fontFamily: string;
  fontMatchConfidence: string;
  fontSizePx: number;
  pdfFontSizePt?: number;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  baselineY: number;
  color: string;
  styleRunsCount: number;
  visualReplacementActive: boolean;
}

/**
 * Records structured before/after typography diagnostics across selection & editing lifecycle events
 * (Part 13 Diagnostic Comparison Report).
 */
export function recordClientTypographyDiagnostic(
  stage: ClientDiagnosticStage,
  item: DetectedTextItem,
  options?: {
    scaleX?: number;
    scaleY?: number;
    visualReplacementActive?: boolean;
  }
): ClientTypographyDiagnosticEntry {
  const entry: ClientTypographyDiagnosticEntry = {
    stage,
    timestamp: Date.now(),
    textId: item.id,
    text: item.text,
    fontResourceName:
      item.rawFontName || item.originalTypography?.originalFontResource || item.fontFamily,
    fontFamily: item.fontFamily,
    fontMatchConfidence: item.fontIdentification?.confidence || 'Verified Match',
    fontSizePx: item.estimatedFontSize,
    pdfFontSizePt: item.pdfFontSizePt,
    fontWeight: item.fontWeight,
    fontStyle: item.fontStyle,
    scaleX: options?.scaleX ?? item.originalTypography?.originalScaleX ?? 1,
    scaleY: options?.scaleY ?? item.originalTypography?.originalScaleY ?? 1,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    baselineY:
      item.baselineY ??
      Math.round((item.y + item.estimatedFontSize * FABRIC_BASELINE_OFFSET_RATIO) * 10) / 10,
    color: item.estimatedColor,
    styleRunsCount: item.styleRuns?.length ?? 1,
    visualReplacementActive: Boolean(options?.visualReplacementActive),
  };

  if (typeof window !== 'undefined') {
    const win = window as unknown as {
      __PHOTEXT_TYPOGRAPHY_DIAGNOSTICS__?: ClientTypographyDiagnosticEntry[];
    };
    if (!win.__PHOTEXT_TYPOGRAPHY_DIAGNOSTICS__) {
      win.__PHOTEXT_TYPOGRAPHY_DIAGNOSTICS__ = [];
    }
    win.__PHOTEXT_TYPOGRAPHY_DIAGNOSTICS__.push(entry);
    if (win.__PHOTEXT_TYPOGRAPHY_DIAGNOSTICS__.length > 100) {
      win.__PHOTEXT_TYPOGRAPHY_DIAGNOSTICS__.shift();
    }
  }

  return entry;
}
