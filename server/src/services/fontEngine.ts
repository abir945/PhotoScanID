import {
  PDFDocument,
  PDFDict,
  PDFName,
  PDFNumber,
  StandardFonts,
} from 'pdf-lib';

export interface PdfFontResourceInfo {
  resourceKey: string;          // e.g. "F1", "F2", "TT0"
  rawBaseFont: string;          // e.g. "BCDFEE+TimesNewRomanPS-BoldMT" or "Helvetica-Bold"
  cleanFontName: string;        // e.g. "TimesNewRomanPS-BoldMT"
  extractedFamilyName?: string; // e.g. "Times New Roman" or "Lato"
  matchedFamily: string;        // Resolved family name e.g. "Times New Roman", "Lato", "Merriweather"
  pdfStandardFont: StandardFonts;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  isSubset: boolean;            // True when BaseFont has a 6-letter subset prefix (ABCDEF+...)
  isEmbedded: boolean;          // True when FontDescriptor has FontFile / FontFile2 / FontFile3
  subtype: string;              // Type1, TrueType, Type0, etc.
  similarFonts: string[];       // Ordered list of visually & metrically similar licensed fonts
  isExactCatalogMatch?: boolean;
}

export interface FontMatchDecision {
  requestedFontFamily: string;
  resolvedFontFamily: string;
  pdfStandardFont: StandardFonts;
  usedFallback: boolean;
  fallbackReason?: string;
  isSubsetRestricted: boolean;
  similarFonts: string[];
}

export interface CatalogFontEntry {
  family: string;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  source: 'system' | 'google-fonts';
  standardNormal: StandardFonts;
  standardBold: StandardFonts;
  standardItalic: StandardFonts;
  standardBoldItalic: StandardFonts;
  pdfBaseNormal: string;
  pdfBaseBold: string;
  pdfBaseItalic: string;
  pdfBaseBoldItalic: string;
  capHeightRatio: number;
  xHeightRatio: number;
  avgCharWidthRatio: number; // average lowercase/mixed character advance width relative to 1em
  strokeContrast: 'low' | 'medium' | 'high';
  aliases: string[];
}

export const LICENSED_FONT_CATALOG: CatalogFontEntry[] = [
  {
    family: 'Times New Roman',
    category: 'serif',
    source: 'system',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'TimesNewRomanPSMT',
    pdfBaseBold: 'TimesNewRomanPS-BoldMT',
    pdfBaseItalic: 'TimesNewRomanPS-ItalicMT',
    pdfBaseBoldItalic: 'TimesNewRomanPS-BoldItalicMT',
    capHeightRatio: 0.68,
    xHeightRatio: 0.455,
    avgCharWidthRatio: 0.445,
    strokeContrast: 'high',
    aliases: [
      'times new roman',
      'timesnewroman',
      'timesnewromanps',
      'timesnewromanpsmt',
      'times-roman',
      'times-bold',
      'times-italic',
      'times-bolditalic',
      'timesnewroman-bold',
      'timesnewroman-italic',
      'times',
      'tinos',
      'liberationserif',
      'nimbusromno9l',
    ],
  },
  {
    family: 'Arial',
    category: 'sans-serif',
    source: 'system',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'ArialMT',
    pdfBaseBold: 'Arial-BoldMT',
    pdfBaseItalic: 'Arial-ItalicMT',
    pdfBaseBoldItalic: 'Arial-BoldItalicMT',
    capHeightRatio: 0.716,
    xHeightRatio: 0.519,
    avgCharWidthRatio: 0.502,
    strokeContrast: 'low',
    aliases: ['arial', 'arialmt', 'arial-boldmt', 'arial-italicmt', 'arial-bolditalicmt', 'liberationsans', 'arimo'],
  },
  {
    family: 'Helvetica',
    category: 'sans-serif',
    source: 'system',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Helvetica',
    pdfBaseBold: 'Helvetica-Bold',
    pdfBaseItalic: 'Helvetica-Oblique',
    pdfBaseBoldItalic: 'Helvetica-BoldOblique',
    capHeightRatio: 0.718,
    xHeightRatio: 0.523,
    avgCharWidthRatio: 0.504,
    strokeContrast: 'low',
    aliases: ['helvetica', 'helveticaneue', 'nimbussans', 'swiss721'],
  },
  {
    family: 'Georgia',
    category: 'serif',
    source: 'system',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'Georgia',
    pdfBaseBold: 'Georgia-Bold',
    pdfBaseItalic: 'Georgia-Italic',
    pdfBaseBoldItalic: 'Georgia-BoldItalic',
    capHeightRatio: 0.693,
    xHeightRatio: 0.481,
    avgCharWidthRatio: 0.495,
    strokeContrast: 'high',
    aliases: ['georgia', 'georgiabold', 'georgiaitalic'],
  },
  {
    family: 'Cambria',
    category: 'serif',
    source: 'system',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'Cambria',
    pdfBaseBold: 'Cambria-Bold',
    pdfBaseItalic: 'Cambria-Italic',
    pdfBaseBoldItalic: 'Cambria-BoldItalic',
    capHeightRatio: 0.667,
    xHeightRatio: 0.468,
    avgCharWidthRatio: 0.476,
    strokeContrast: 'medium',
    aliases: ['cambria', 'caladea'],
  },
  {
    family: 'Garamond',
    category: 'serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'Garamond',
    pdfBaseBold: 'Garamond-Bold',
    pdfBaseItalic: 'Garamond-Italic',
    pdfBaseBoldItalic: 'Garamond-BoldItalic',
    capHeightRatio: 0.625,
    xHeightRatio: 0.415,
    avgCharWidthRatio: 0.432,
    strokeContrast: 'high',
    aliases: ['garamond', 'eb garamond', 'ebgaramond', 'cormorant garamond', 'adobegaramond'],
  },
  {
    family: 'Palatino',
    category: 'serif',
    source: 'system',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'PalatinoLinotype-Roman',
    pdfBaseBold: 'PalatinoLinotype-Bold',
    pdfBaseItalic: 'PalatinoLinotype-Italic',
    pdfBaseBoldItalic: 'PalatinoLinotype-BoldItalic',
    capHeightRatio: 0.682,
    xHeightRatio: 0.468,
    avgCharWidthRatio: 0.488,
    strokeContrast: 'medium',
    aliases: ['palatino', 'palatinolinotype', 'book antiqua', 'bookantiqua', 'urwpalladio'],
  },
  {
    family: 'Calibri',
    category: 'sans-serif',
    source: 'system',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Calibri',
    pdfBaseBold: 'Calibri-Bold',
    pdfBaseItalic: 'Calibri-Italic',
    pdfBaseBoldItalic: 'Calibri-BoldItalic',
    capHeightRatio: 0.632,
    xHeightRatio: 0.468,
    avgCharWidthRatio: 0.456,
    strokeContrast: 'low',
    aliases: ['calibri', 'carlito'],
  },
  {
    family: 'Verdana',
    category: 'sans-serif',
    source: 'system',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Verdana',
    pdfBaseBold: 'Verdana-Bold',
    pdfBaseItalic: 'Verdana-Italic',
    pdfBaseBoldItalic: 'Verdana-BoldItalic',
    capHeightRatio: 0.727,
    xHeightRatio: 0.545,
    avgCharWidthRatio: 0.562,
    strokeContrast: 'low',
    aliases: ['verdana', 'tahoma', 'trebuchet', 'trebuchet ms', 'segoe ui', 'segoe'],
  },
  {
    family: 'Courier New',
    category: 'monospace',
    source: 'system',
    standardNormal: StandardFonts.Courier,
    standardBold: StandardFonts.CourierBold,
    standardItalic: StandardFonts.CourierOblique,
    standardBoldItalic: StandardFonts.CourierBoldOblique,
    pdfBaseNormal: 'CourierNewPSMT',
    pdfBaseBold: 'CourierNewPS-BoldMT',
    pdfBaseItalic: 'CourierNewPS-ItalicMT',
    pdfBaseBoldItalic: 'CourierNewPS-BoldItalicMT',
    capHeightRatio: 0.571,
    xHeightRatio: 0.423,
    avgCharWidthRatio: 0.600,
    strokeContrast: 'low',
    aliases: ['courier new', 'couriernew', 'couriernewpsmt', 'courier-bold', 'courier-oblique', 'courier', 'consolas', 'lucida console'],
  },
  {
    family: 'Inter',
    category: 'sans-serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Inter-Regular',
    pdfBaseBold: 'Inter-Bold',
    pdfBaseItalic: 'Inter-Italic',
    pdfBaseBoldItalic: 'Inter-BoldItalic',
    capHeightRatio: 0.727,
    xHeightRatio: 0.536,
    avgCharWidthRatio: 0.505,
    strokeContrast: 'low',
    aliases: ['inter', 'inter-regular', 'inter-bold'],
  },
  {
    family: 'Roboto',
    category: 'sans-serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Roboto-Regular',
    pdfBaseBold: 'Roboto-Bold',
    pdfBaseItalic: 'Roboto-Italic',
    pdfBaseBoldItalic: 'Roboto-BoldItalic',
    capHeightRatio: 0.711,
    xHeightRatio: 0.528,
    avgCharWidthRatio: 0.492,
    strokeContrast: 'low',
    aliases: ['roboto', 'noto sans', 'notosans', 'droid sans', 'ubuntu', 'franklin gothic'],
  },
  {
    family: 'Open Sans',
    category: 'sans-serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'OpenSans-Regular',
    pdfBaseBold: 'OpenSans-Bold',
    pdfBaseItalic: 'OpenSans-Italic',
    pdfBaseBoldItalic: 'OpenSans-BoldItalic',
    capHeightRatio: 0.714,
    xHeightRatio: 0.535,
    avgCharWidthRatio: 0.512,
    strokeContrast: 'low',
    aliases: ['open sans', 'opensans'],
  },
  {
    family: 'Lato',
    category: 'sans-serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Lato-Regular',
    pdfBaseBold: 'Lato-Bold',
    pdfBaseItalic: 'Lato-Italic',
    pdfBaseBoldItalic: 'Lato-BoldItalic',
    capHeightRatio: 0.717,
    xHeightRatio: 0.507,
    avgCharWidthRatio: 0.488,
    strokeContrast: 'low',
    aliases: ['lato', 'lato-regular', 'lato-bold'],
  },
  {
    family: 'Montserrat',
    category: 'sans-serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Montserrat-Regular',
    pdfBaseBold: 'Montserrat-Bold',
    pdfBaseItalic: 'Montserrat-Italic',
    pdfBaseBoldItalic: 'Montserrat-BoldItalic',
    capHeightRatio: 0.700,
    xHeightRatio: 0.525,
    avgCharWidthRatio: 0.542,
    strokeContrast: 'low',
    aliases: ['montserrat', 'avenir', 'futura', 'proxima nova', 'proximanova'],
  },
  {
    family: 'Poppins',
    category: 'sans-serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.Helvetica,
    standardBold: StandardFonts.HelveticaBold,
    standardItalic: StandardFonts.HelveticaOblique,
    standardBoldItalic: StandardFonts.HelveticaBoldOblique,
    pdfBaseNormal: 'Poppins-Regular',
    pdfBaseBold: 'Poppins-Bold',
    pdfBaseItalic: 'Poppins-Italic',
    pdfBaseBoldItalic: 'Poppins-BoldItalic',
    capHeightRatio: 0.698,
    xHeightRatio: 0.548,
    avgCharWidthRatio: 0.535,
    strokeContrast: 'low',
    aliases: ['poppins', 'nunito', 'dm sans', 'dmsans', 'plus jakarta sans'],
  },
  {
    family: 'Merriweather',
    category: 'serif',
    source: 'google-fonts',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'Merriweather-Regular',
    pdfBaseBold: 'Merriweather-Bold',
    pdfBaseItalic: 'Merriweather-Italic',
    pdfBaseBoldItalic: 'Merriweather-BoldItalic',
    capHeightRatio: 0.743,
    xHeightRatio: 0.555,
    avgCharWidthRatio: 0.535,
    strokeContrast: 'medium',
    aliases: ['merriweather', 'minion', 'charter', 'pt serif', 'ptserif', 'lora', 'libre baskerville', 'baskerville'],
  },
  {
    family: 'Playfair Display',
    category: 'display',
    source: 'google-fonts',
    standardNormal: StandardFonts.TimesRoman,
    standardBold: StandardFonts.TimesRomanBold,
    standardItalic: StandardFonts.TimesRomanItalic,
    standardBoldItalic: StandardFonts.TimesRomanBoldItalic,
    pdfBaseNormal: 'PlayfairDisplay-Regular',
    pdfBaseBold: 'PlayfairDisplay-Bold',
    pdfBaseItalic: 'PlayfairDisplay-Italic',
    pdfBaseBoldItalic: 'PlayfairDisplay-BoldItalic',
    capHeightRatio: 0.708,
    xHeightRatio: 0.514,
    avgCharWidthRatio: 0.505,
    strokeContrast: 'high',
    aliases: ['playfair', 'playfair display', 'didot', 'bodoni', 'cinzel', 'trajan'],
  },
  {
    family: 'JetBrains Mono',
    category: 'monospace',
    source: 'google-fonts',
    standardNormal: StandardFonts.Courier,
    standardBold: StandardFonts.CourierBold,
    standardItalic: StandardFonts.CourierOblique,
    standardBoldItalic: StandardFonts.CourierBoldOblique,
    pdfBaseNormal: 'JetBrainsMono-Regular',
    pdfBaseBold: 'JetBrainsMono-Bold',
    pdfBaseItalic: 'JetBrainsMono-Italic',
    pdfBaseBoldItalic: 'JetBrainsMono-BoldItalic',
    capHeightRatio: 0.730,
    xHeightRatio: 0.545,
    avgCharWidthRatio: 0.600,
    strokeContrast: 'low',
    aliases: ['jetbrains', 'jetbrains mono', 'menlo', 'monaco', 'fira code', 'inconsolata', 'source code'],
  },
];

/**
 * Extracts a clean human-readable font family name from a PostScript / PDF BaseFont string.
 * Example:
 * - "BCDFEE+TimesNewRomanPS-BoldMT" -> "Times New Roman"
 * - "ABCDEF+SourceSansPro-SemiBoldItalic" -> "Source Sans Pro"
 * - "Helvetica-Bold" -> "Helvetica"
 */
export function extractHumanFamilyFromPostScriptName(cleanFontName: string): string {
  const withoutStyle = cleanFontName
    .replace(/PSMT$/i, '')
    .replace(/PS-BoldItalicMT$/i, '')
    .replace(/PS-BoldMT$/i, '')
    .replace(/PS-ItalicMT$/i, '')
    .replace(/PS$/i, '')
    .replace(/MT$/i, '')
    .replace(/[-,_](BoldItalic|BoldOblique|SemiBoldItalic|DemiBoldItalic|ExtraBold|SemiBold|DemiBold|Bold|Italic|Oblique|Regular|Roman|Medium|Light|Thin|Black|Heavy|Book).*$/i, '')
    .replace(/(BoldItalic|BoldOblique|Bold|Italic|Oblique|Regular)$/i, '')
    .trim();

  if (!withoutStyle) return cleanFontName;

  // Insert spaces between camelCase words (e.g. "TimesNewRoman" -> "Times New Roman")
  const spaced = withoutStyle
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return spaced || cleanFontName;
}

/**
 * Classifies any raw PDF font name or CSS font family into our font catalog
 * and extracts weight, style, subset flag, and similar font suggestions.
 * Preserves exact family names when a font is recognized or extracts the clean family name.
 */
export function classifyFontName(rawName: string): {
  cleanFontName: string;
  extractedFamilyName: string;
  isSubset: boolean;
  matchedFamily: string;
  isExactCatalogMatch: boolean;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  pdfStandardFont: StandardFonts;
  similarFonts: string[];
} {
  const cleanedSlash = (rawName || 'Helvetica').replace(/^\//, '').trim();
  const subsetMatch = cleanedSlash.match(/^([A-Z]{6})\+(.+)$/);
  const isSubset = Boolean(subsetMatch);
  const cleanFontName = subsetMatch ? subsetMatch[2] : cleanedSlash;
  const extractedFamilyName = extractHumanFamilyFromPostScriptName(cleanFontName);

  const lower = cleanFontName.toLowerCase();
  const extractedLower = extractedFamilyName.toLowerCase();
  const isBold =
    lower.includes('bold') ||
    lower.includes('black') ||
    lower.includes('heavy') ||
    lower.includes('semibold') ||
    lower.includes('demi') ||
    lower.endsWith('-bd') ||
    lower.endsWith('bdmt');
  const isItalic =
    lower.includes('italic') ||
    lower.includes('oblique') ||
    lower.endsWith('-it') ||
    lower.endsWith('itmt');

  let matchedEntry: CatalogFontEntry | undefined;

  // 1. Exact family match first
  for (const entry of LICENSED_FONT_CATALOG) {
    const famLower = entry.family.toLowerCase();
    if (famLower === lower || famLower === extractedLower) {
      matchedEntry = entry;
      break;
    }
  }

  // 2. Alias match
  if (!matchedEntry) {
    for (const entry of LICENSED_FONT_CATALOG) {
      if (
        entry.aliases.some(
          (alias) =>
            lower === alias ||
            extractedLower === alias ||
            lower.includes(alias) ||
            extractedLower.includes(alias)
        )
      ) {
        matchedEntry = entry;
        break;
      }
    }
  }

  const isExactCatalogMatch = Boolean(matchedEntry);
  if (!matchedEntry) {
    // Infer category from name hints if not in static catalog
    const isMonoHint = /mono|courier|code|consol|fixed|typewriter/i.test(cleanFontName);
    const isSerifHint = /serif|roman|times|garamond|baskerville|georgia|cambria|palatino|minion|caslon|bodoni|didot|book|antiqua/i.test(cleanFontName);
    if (isMonoHint) {
      matchedEntry = LICENSED_FONT_CATALOG.find((e) => e.family === 'Courier New')!;
    } else if (isSerifHint) {
      matchedEntry = LICENSED_FONT_CATALOG.find((e) => e.family === 'Times New Roman')!;
    } else {
      matchedEntry = LICENSED_FONT_CATALOG.find((e) => e.family === 'Arial')!;
    }
  }

  let pdfStandardFont = matchedEntry.standardNormal;
  if (isBold && isItalic) {
    pdfStandardFont = matchedEntry.standardBoldItalic;
  } else if (isBold) {
    pdfStandardFont = matchedEntry.standardBold;
  } else if (isItalic) {
    pdfStandardFont = matchedEntry.standardItalic;
  }

  // If the font is in the catalog, use the canonical catalog family name.
  // If it's a valid custom/Google font name (not an internal PDF key like "F1" or "TT0" or "g_d0_f1"),
  // preserve its extracted human family name so OnlineFontDiscoveryService can load it!
  const isInternalToken = /^(f\d+|tt\d+|c\d+|t\d+|g_d\d+_f\d+|font\d+|cidfont.*)$/i.test(cleanFontName);
  const resolvedFamily = isExactCatalogMatch
    ? matchedEntry.family
    : !isInternalToken && extractedFamilyName.length >= 3
      ? extractedFamilyName
      : matchedEntry.family;

  const similarFonts = getSimilarFontsForCategory(
    matchedEntry.category,
    resolvedFamily
  );

  return {
    cleanFontName,
    extractedFamilyName,
    isSubset,
    matchedFamily: resolvedFamily,
    isExactCatalogMatch,
    category: matchedEntry.category,
    fontWeight: isBold ? 'bold' : 'normal',
    fontStyle: isItalic ? 'italic' : 'normal',
    pdfStandardFont,
    similarFonts,
  };
}

export function getSimilarFontsForCategory(
  category: 'sans-serif' | 'serif' | 'monospace' | 'display',
  primaryFamily: string
): string[] {
  const pool: Record<typeof category, string[]> = {
    'sans-serif': ['Arial', 'Helvetica', 'Calibri', 'Inter', 'Roboto', 'Open Sans', 'Lato'],
    serif: ['Times New Roman', 'Georgia', 'Cambria', 'Garamond', 'Merriweather', 'Palatino'],
    display: ['Playfair Display', 'Merriweather', 'Georgia', 'Times New Roman'],
    monospace: ['Courier New', 'JetBrains Mono', 'Roboto'],
  };
  const list = pool[category] || pool['sans-serif'];
  return [primaryFamily, ...list.filter((f) => f !== primaryFamily)];
}

/**
 * Inspects a PDF page's /Resources -> /Font dictionary using pdf-lib
 * to extract all embedded and referenced fonts, subset tags, and descriptors.
 */
export function inspectPdfPageFonts(
  pdfDoc: PDFDocument,
  pageNumber: number
): PdfFontResourceInfo[] {
  const pageIndex = pageNumber - 1;
  if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) {
    return [];
  }

  const page = pdfDoc.getPage(pageIndex);
  const resources = page.node.Resources();
  if (!resources) return [];

  const fontDictObj = resources.lookup(PDFName.of('Font'));
  if (!(fontDictObj instanceof PDFDict)) return [];

  const results: PdfFontResourceInfo[] = [];

  for (const [keyName, valRef] of fontDictObj.entries()) {
    const resourceKey = keyName.decodeText();
    const fontDict = pdfDoc.context.lookup(valRef);
    if (!(fontDict instanceof PDFDict)) continue;

    const baseFontObj = fontDict.lookup(PDFName.of('BaseFont'));
    const subtypeObj = fontDict.lookup(PDFName.of('Subtype'));
    const rawBaseFont =
      baseFontObj instanceof PDFName
        ? baseFontObj.decodeText()
        : baseFontObj?.toString().replace(/^\//, '') || resourceKey;
    const subtype =
      subtypeObj instanceof PDFName ? subtypeObj.decodeText() : 'Type1';

    let isEmbedded = false;
    let descriptorBold = false;
    let descriptorItalic = false;

    const descriptor = fontDict.lookup(PDFName.of('FontDescriptor'));
    if (descriptor instanceof PDFDict) {
      const ff1 = descriptor.get(PDFName.of('FontFile'));
      const ff2 = descriptor.get(PDFName.of('FontFile2'));
      const ff3 = descriptor.get(PDFName.of('FontFile3'));
      isEmbedded = Boolean(ff1 || ff2 || ff3);

      const weightObj = descriptor.lookup(PDFName.of('FontWeight'));
      if (weightObj instanceof PDFNumber && weightObj.asNumber() >= 600) {
        descriptorBold = true;
      }
      const italicAngleObj = descriptor.lookup(PDFName.of('ItalicAngle'));
      if (italicAngleObj instanceof PDFNumber && italicAngleObj.asNumber() !== 0) {
        descriptorItalic = true;
      }
    }

    // Also inspect DescendantFonts for Type0 / CIDFont composite fonts
    const descendants = fontDict.lookup(PDFName.of('DescendantFonts'));
    if (descendants && 'asArray' in descendants && typeof descendants.asArray === 'function') {
      const arr = descendants.asArray();
      for (const item of arr) {
        const cidDict = pdfDoc.context.lookup(item);
        if (cidDict instanceof PDFDict) {
          const cidDesc = cidDict.lookup(PDFName.of('FontDescriptor'));
          if (cidDesc instanceof PDFDict) {
            const ff1 = cidDesc.get(PDFName.of('FontFile'));
            const ff2 = cidDesc.get(PDFName.of('FontFile2'));
            const ff3 = cidDesc.get(PDFName.of('FontFile3'));
            if (ff1 || ff2 || ff3) isEmbedded = true;
          }
        }
      }
    }

    const classified = classifyFontName(rawBaseFont);
    const finalWeight =
      descriptorBold || classified.fontWeight === 'bold' ? 'bold' : 'normal';
    const finalStyle =
      descriptorItalic || classified.fontStyle === 'italic' ? 'italic' : 'normal';

    results.push({
      resourceKey,
      rawBaseFont,
      cleanFontName: classified.cleanFontName,
      extractedFamilyName: classified.extractedFamilyName,
      matchedFamily: classified.matchedFamily,
      pdfStandardFont: resolveStandardFont(
        classified.matchedFamily,
        finalWeight,
        finalStyle
      ),
      category: classified.category,
      fontWeight: finalWeight,
      fontStyle: finalStyle,
      isSubset: classified.isSubset,
      isEmbedded,
      subtype,
      similarFonts: classified.similarFonts,
      isExactCatalogMatch: classified.isExactCatalogMatch,
    });
  }

  return results;
}

export function resolveStandardFont(
  family: string,
  weight: 'normal' | 'bold',
  style: 'normal' | 'italic'
): StandardFonts {
  const lower = (family || 'Arial').toLowerCase();
  const entry =
    LICENSED_FONT_CATALOG.find(
      (e) =>
        e.family.toLowerCase() === lower ||
        e.aliases.some((a) => lower.includes(a))
    ) || LICENSED_FONT_CATALOG[0];

  if (weight === 'bold' && style === 'italic') return entry.standardBoldItalic;
  if (weight === 'bold') return entry.standardBold;
  if (style === 'italic') return entry.standardItalic;
  return entry.standardNormal;
}

export function resolvePdfBaseFontName(
  family: string,
  weight: 'normal' | 'bold',
  style: 'normal' | 'italic'
): string {
  const lower = (family || 'Arial').toLowerCase();
  const entry =
    LICENSED_FONT_CATALOG.find(
      (e) =>
        e.family.toLowerCase() === lower ||
        e.aliases.some((a) => lower.includes(a))
    ) || LICENSED_FONT_CATALOG[0];

  if (weight === 'bold' && style === 'italic') return entry.pdfBaseBoldItalic;
  if (weight === 'bold') return entry.pdfBaseBold;
  if (style === 'italic') return entry.pdfBaseItalic;
  return entry.pdfBaseNormal;
}

/**
 * Checks whether replacement text can use the original embedded font or must fall back
 * to a full-character-set licensed font due to subset glyph limitations or WinAnsi bounds.
 */
export function evaluateFontForReplacement(
  originalText: string,
  newText: string,
  requestedFamily: string,
  fontWeight: 'normal' | 'bold',
  fontStyle: 'normal' | 'italic',
  isSubset = false
): FontMatchDecision {
  const classified = classifyFontName(requestedFamily);
  const pdfStandardFont = resolveStandardFont(
    classified.matchedFamily,
    fontWeight,
    fontStyle
  );

  // Check if newText introduces characters not present in originalText when font was a subset
  const origChars = new Set(originalText.split(''));
  const hasNewGlyphs = newText.split('').some((ch) => !origChars.has(ch) && ch.trim().length > 0);

  if (isSubset && hasNewGlyphs) {
    return {
      requestedFontFamily: requestedFamily,
      resolvedFontFamily: classified.matchedFamily,
      pdfStandardFont,
      usedFallback: true,
      fallbackReason: `Original embedded font is a subset font and may lack glyphs for newly added characters. Switched to full-glyph licensed equivalent (${classified.matchedFamily}).`,
      isSubsetRestricted: true,
      similarFonts: classified.similarFonts,
    };
  }

  return {
    requestedFontFamily: requestedFamily,
    resolvedFontFamily: classified.matchedFamily,
    pdfStandardFont,
    usedFallback: false,
    isSubsetRestricted: isSubset,
    similarFonts: classified.similarFonts,
  };
}

/**
 * Ensures every character in `text` is WinAnsi-encodable for pdf-lib StandardFonts,
 * replacing unsupported Unicode punctuation with safe typographic equivalents.
 */
export function sanitizeTextForPdfStandardFont(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '?');
}
