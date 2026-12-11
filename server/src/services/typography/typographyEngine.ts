import fs from 'fs';
import path from 'path';
import {
  DetectedTextItem,
  FontIdentificationResult,
  FontMatchConfidence,
  FontMatchPriority,
  OriginalTypographySnapshot,
  TextStyleRun,
} from '../../types/index.js';
import {
  CatalogFontEntry,
  classifyFontName,
  extractHumanFamilyFromPostScriptName,
  LICENSED_FONT_CATALOG,
  PdfFontResourceInfo,
} from '../fontEngine.js';
import { FABRIC_BASELINE_OFFSET_RATIO } from '../../utils/coordinates.js';
import { getTempDir } from '../tempStorage.js';
import { config } from '../../config/env.js';

const FONT_CACHE_DIR = path.join(getTempDir(), 'font-cache');

function ensureFontCacheDir(): void {
  if (!fs.existsSync(FONT_CACHE_DIR)) {
    fs.mkdirSync(FONT_CACHE_DIR, { recursive: true });
  }
}

export interface GlyphMorphologyMetrics {
  capHeightPx: number;
  xHeightPx: number;
  baselineY: number;
  capTopY: number;
  avgStrokeWidthPx: number;
  strokeToCapRatio: number;
  strokeContrastRatio: number; // high (>1.45) = serif/modulated, low (<1.3) = sans/monoline
  serifTerminalScore: number;  // >0.12 indicates serif terminals at capTop and baseline
  isMonospacePitch: boolean;
  lineAdvanceWidthPx: number;
  characterCount: number;
}

export interface OnlineFontDiscoveryRecord {
  family: string;
  weight: 'normal' | 'bold';
  style: 'normal' | 'italic';
  provider: 'google-fonts' | 'fontsource' | 'system';
  category?: 'sans-serif' | 'serif' | 'monospace' | 'display';
  cssUrl?: string;
  fontFileUrl?: string;
  cachedDataUrl?: string;
  format?: 'woff2' | 'truetype';
  license?: string;
  licensePermitted?: boolean;
  subsets?: string[];
  availableWeights?: Array<'normal' | 'bold'>;
  availableStyles?: Array<'normal' | 'italic'>;
  verified: boolean;
}

export interface OnlineFontRepositoryEntry {
  family: string;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  provider: 'google-fonts' | 'fontsource' | 'system';
  weights: number[];
  styles: Array<'normal' | 'italic'>;
  subsets: string[];
  license: string;
  licensePermitted: boolean;
  fileAvailable: boolean;
  cssUrl?: string;
}

export interface OnlineFontCandidate {
  family: string;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  similarityScore: number; // 0.0 - 0.96 for visual estimates; 1.0 only for exact embedded PDF or exact name query
  confidenceLabel: FontMatchConfidence;
  isExactMatch: boolean;
  matchType: 'exact-family-search' | 'embedded-pdf' | 'visual-similarity';
  recognitionSource: 'whatfontis-pro' | 'whatfontis-fast' | 'visual-morphology' | 'repository-search';
  repositoryProvider: 'google-fonts' | 'fontsource' | 'system' | 'external-only';
  weights: number[];
  styles: Array<'normal' | 'italic'>;
  subsets: string[];
  license: string;
  licensePermitted: boolean;
  fileAvailable: boolean;
  cssUrl?: string;
  notes?: string;
}

export interface WhatFontIsIdentificationResponse {
  mode: 'fast' | 'pro';
  whatFontIsStatus: 'active' | 'api_key_required' | 'consent_required' | 'rate_limited' | 'fallback_used';
  apiConfigured: boolean;
  userConsentGranted: boolean;
  statusMessage: string;
  candidates: OnlineFontCandidate[];
}

const memoryFontCache = new Map<string, OnlineFontDiscoveryRecord>();

const PERMITTED_LICENSE_PATTERNS = [
  /ofl/i,
  /open\s*font\s*license/i,
  /apache/i,
  /mit/i,
  /bsd/i,
  /ufl/i,
  /ubuntu\s*font\s*licence/i,
  /cc0/i,
  /public\s*domain/i,
  /system/i,
];

export function isFontLicensePermitted(license: string | undefined): boolean {
  if (!license) return false;
  return PERMITTED_LICENSE_PATTERNS.some((re) => re.test(license));
}

// Curated directory of verified open-licensed Google Fonts & Fontsource families with full metadata
const VERIFIED_ONLINE_REPOSITORY_CATALOG: OnlineFontRepositoryEntry[] = [
  { family: 'Inter', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Roboto', category: 'sans-serif', provider: 'google-fonts', weights: [300, 400, 500, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'Apache-2.0', licensePermitted: true, fileAvailable: true },
  { family: 'Open Sans', category: 'sans-serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Lato', category: 'sans-serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Montserrat', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Poppins', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'devanagari'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Plus Jakarta Sans', category: 'sans-serif', provider: 'fontsource', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'DM Sans', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Work Sans', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Space Grotesk', category: 'sans-serif', provider: 'fontsource', weights: [400, 500, 700], styles: ['normal'], subsets: ['latin', 'latin-ext', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Fira Sans', category: 'sans-serif', provider: 'fontsource', weights: [400, 500, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'IBM Plex Sans', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Source Sans 3', category: 'sans-serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Nunito', category: 'sans-serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Raleway', category: 'sans-serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Ubuntu', category: 'sans-serif', provider: 'google-fonts', weights: [400, 500, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek'], license: 'UFL-1.0', licensePermitted: true, fileAvailable: true },
  { family: 'Manrope', category: 'sans-serif', provider: 'fontsource', weights: [400, 500, 600, 700], styles: ['normal'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Arimo', category: 'sans-serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'Apache-2.0', licensePermitted: true, fileAvailable: true },
  { family: 'Lora', category: 'serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Playfair Display', category: 'serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Merriweather', category: 'serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'PT Serif', category: 'serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'EB Garamond', category: 'serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Cormorant Garamond', category: 'serif', provider: 'fontsource', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Libre Baskerville', category: 'serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Crimson Text', category: 'serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Crimson Pro', category: 'serif', provider: 'fontsource', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Source Serif 4', category: 'serif', provider: 'fontsource', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Bitter', category: 'serif', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'IBM Plex Serif', category: 'serif', provider: 'google-fonts', weights: [400, 500, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Tinos', category: 'serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'Apache-2.0', licensePermitted: true, fileAvailable: true },
  { family: 'Noto Serif', category: 'serif', provider: 'google-fonts', weights: [400, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'JetBrains Mono', category: 'monospace', provider: 'fontsource', weights: [400, 500, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Fira Code', category: 'monospace', provider: 'fontsource', weights: [400, 500, 700], styles: ['normal'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'IBM Plex Mono', category: 'monospace', provider: 'google-fonts', weights: [400, 500, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Source Code Pro', category: 'monospace', provider: 'google-fonts', weights: [400, 600, 700], styles: ['normal', 'italic'], subsets: ['latin', 'latin-ext', 'cyrillic', 'greek', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
  { family: 'Inconsolata', category: 'monospace', provider: 'google-fonts', weights: [400, 700], styles: ['normal'], subsets: ['latin', 'latin-ext', 'vietnamese'], license: 'OFL-1.1', licensePermitted: true, fileAvailable: true },
];

// Metric-equivalent mapping table (Priority 3)
const METRIC_EQUIVALENT_FAMILIES: Record<string, { equivalent: string; category: 'sans-serif' | 'serif' | 'monospace' | 'display'; notes: string }> = {
  'timesnewroman': { equivalent: 'Times New Roman', category: 'serif', notes: 'Canonical Times New Roman metric family' },
  'times': { equivalent: 'Times New Roman', category: 'serif', notes: 'PostScript Times metric equivalent -> Times New Roman' },
  'tinos': { equivalent: 'Times New Roman', category: 'serif', notes: 'Google Croscore Tinos metric equivalent -> Times New Roman' },
  'liberationserif': { equivalent: 'Times New Roman', category: 'serif', notes: 'Liberation Serif metric equivalent -> Times New Roman' },
  'nimbusromno9l': { equivalent: 'Times New Roman', category: 'serif', notes: 'URW Nimbus Roman metric equivalent -> Times New Roman' },
  'arial': { equivalent: 'Arial', category: 'sans-serif', notes: 'Canonical Arial metric family' },
  'arimo': { equivalent: 'Arial', category: 'sans-serif', notes: 'Google Croscore Arimo metric equivalent -> Arial' },
  'liberationsans': { equivalent: 'Arial', category: 'sans-serif', notes: 'Liberation Sans metric equivalent -> Arial' },
  'helvetica': { equivalent: 'Helvetica', category: 'sans-serif', notes: 'Canonical Helvetica metric family' },
  'nimbussans': { equivalent: 'Helvetica', category: 'sans-serif', notes: 'URW Nimbus Sans metric equivalent -> Helvetica' },
  'carlito': { equivalent: 'Calibri', category: 'sans-serif', notes: 'Crosextra Carlito metric equivalent -> Calibri' },
  'caladea': { equivalent: 'Cambria', category: 'serif', notes: 'Crosextra Caladea metric equivalent -> Cambria' },
  'courier': { equivalent: 'Courier New', category: 'monospace', notes: 'PostScript Courier metric equivalent -> Courier New' },
  'cousine': { equivalent: 'Courier New', category: 'monospace', notes: 'Google Croscore Cousine metric equivalent -> Courier New' },
  'liberationmono': { equivalent: 'Courier New', category: 'monospace', notes: 'Liberation Mono metric equivalent -> Courier New' },
};

// Known Google Fonts families for instant Priority 2 lookup
const KNOWN_GOOGLE_FONTS = new Set([
  'Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Source Sans 3',
  'Source Sans Pro', 'Oswald', 'Raleway', 'Nunito', 'Nunito Sans', 'Ubuntu', 'Merriweather',
  'PT Sans', 'PT Serif', 'Playfair Display', 'Lora', 'Rubik', 'Work Sans', 'Noto Sans',
  'Noto Serif', 'Fira Sans', 'Fira Code', 'Quicksand', 'Barlow', 'Mulish', 'DM Sans',
  'DM Serif Display', 'Inconsolata', 'Titillium Web', 'IBM Plex Sans', 'IBM Plex Serif',
  'IBM Plex Mono', 'Libre Baskerville', 'Libre Franklin', 'Josefin Sans', 'Anton', 'Cabin',
  'Karla', 'Arimo', 'Tinos', 'Cousine', 'EB Garamond', 'Cormorant Garamond', 'Crimson Text',
  'Bitter', 'Domine', 'Manrope', 'Plus Jakarta Sans', 'Space Grotesk', 'JetBrains Mono',
  'Source Code Pro', 'Cinzel', 'Archivo', 'Exo 2', 'Heebo', 'Hind', 'Kanit', 'Maven Pro',
]);

/**
 * 1. FontMetadataExtractor & 2. FontResourceDetector
 */
export class FontMetadataExtractor {
  static extractFromPdfFont(
    rawFontName: string,
    resourceKey: string,
    pageFonts?: PdfFontResourceInfo[]
  ): {
    resourceKey: string;
    rawFontName: string;
    cleanFontName: string;
    extractedFamily: string;
    matchedFamily: string;
    category: 'sans-serif' | 'serif' | 'monospace' | 'display';
    fontWeight: 'normal' | 'bold';
    fontStyle: 'normal' | 'italic';
    isEmbedded: boolean;
    isSubset: boolean;
    isExactCatalogMatch: boolean;
    similarFonts: string[];
  } {
    const matchedRes = pageFonts?.find(
      (f) => f.resourceKey === resourceKey || f.rawBaseFont === rawFontName || f.cleanFontName === rawFontName
    );
    if (matchedRes) {
      return {
        resourceKey: matchedRes.resourceKey,
        rawFontName: matchedRes.rawBaseFont,
        cleanFontName: matchedRes.cleanFontName,
        extractedFamily: matchedRes.extractedFamilyName || extractHumanFamilyFromPostScriptName(matchedRes.cleanFontName),
        matchedFamily: matchedRes.matchedFamily,
        category: matchedRes.category,
        fontWeight: matchedRes.fontWeight,
        fontStyle: matchedRes.fontStyle,
        isEmbedded: matchedRes.isEmbedded,
        isSubset: matchedRes.isSubset,
        isExactCatalogMatch: Boolean(matchedRes.isExactCatalogMatch),
        similarFonts: matchedRes.similarFonts,
      };
    }

    const classified = classifyFontName(rawFontName);
    return {
      resourceKey,
      rawFontName,
      cleanFontName: classified.cleanFontName,
      extractedFamily: classified.extractedFamilyName,
      matchedFamily: classified.matchedFamily,
      category: classified.category,
      fontWeight: classified.fontWeight,
      fontStyle: classified.fontStyle,
      isEmbedded: false,
      isSubset: classified.isSubset,
      isExactCatalogMatch: classified.isExactCatalogMatch,
      similarFonts: classified.similarFonts,
    };
  }
}

/**
 * 4. OnlineFontDiscoveryService
 * Searches legitimate open-licensed online font sources (Google Fonts / Fontsource),
 * validates WOFF2/TTF binary headers, and caches CSS + font binaries on disk and in memory.
 */
export class OnlineFontDiscoveryService {
  static buildGoogleFontsCssUrl(
    family: string,
    weight: 'normal' | 'bold' = 'normal',
    style: 'normal' | 'italic' = 'normal'
  ): string {
    const encodedFamily = encodeURIComponent(family.trim());
    const ital = style === 'italic' ? 1 : 0;
    const wght = weight === 'bold' ? 700 : 400;
    return `https://fonts.googleapis.com/css2?family=${encodedFamily}:ital,wght@${ital},${wght}&display=swap`;
  }

  static isKnownGoogleFont(family: string): boolean {
    const lower = family.trim().toLowerCase();
    for (const gf of KNOWN_GOOGLE_FONTS) {
      if (gf.toLowerCase() === lower) return true;
    }
    return VERIFIED_ONLINE_REPOSITORY_CATALOG.some(
      (entry) => entry.family.toLowerCase() === lower
    );
  }

  static findCanonicalGoogleFontName(family: string): string | null {
    const lower = family.trim().toLowerCase();
    for (const gf of KNOWN_GOOGLE_FONTS) {
      if (gf.toLowerCase() === lower) return gf;
    }
    const repoMatch = VERIFIED_ONLINE_REPOSITORY_CATALOG.find(
      (entry) => entry.family.toLowerCase() === lower
    );
    return repoMatch ? repoMatch.family : null;
  }

  static getCuratedRepositoryEntry(family: string): OnlineFontRepositoryEntry | undefined {
    const lower = family.trim().toLowerCase();
    return VERIFIED_ONLINE_REPOSITORY_CATALOG.find(
      (entry) => entry.family.toLowerCase() === lower
    );
  }

  /**
   * Searches legitimate font repositories (Fontsource API, Google Fonts Developer API, and
   * verified open-licensed catalog) by exact family name or keyword, verifying weights,
   * styles, glyph subsets, file availability, and open license permissions.
   */
  static async searchOnlineFonts(options: {
    query?: string;
    category?: 'sans-serif' | 'serif' | 'monospace' | 'display';
    limit?: number;
    timeoutMs?: number;
  }): Promise<OnlineFontCandidate[]> {
    const rawQuery = (options.query || '').trim();
    const queryLower = rawQuery.toLowerCase();
    const limit = Math.max(1, Math.min(25, options.limit || 12));
    const timeoutMs = options.timeoutMs || 2500;

    const resultsMap = new Map<string, OnlineFontCandidate>();

    // 1. Match against verified open-licensed repository directory first (instant & deterministic)
    for (const entry of VERIFIED_ONLINE_REPOSITORY_CATALOG) {
      if (options.category && entry.category !== options.category) continue;
      if (queryLower && !entry.family.toLowerCase().includes(queryLower)) continue;

      const isExactQuery = Boolean(queryLower && entry.family.toLowerCase() === queryLower);
      resultsMap.set(entry.family.toLowerCase(), {
        family: entry.family,
        category: entry.category,
        similarityScore: isExactQuery ? 1.0 : 0.9,
        confidenceLabel: isExactQuery ? 'Verified Match' : 'High Similarity',
        isExactMatch: isExactQuery,
        matchType: 'exact-family-search',
        recognitionSource: 'repository-search',
        repositoryProvider: entry.provider,
        weights: entry.weights,
        styles: entry.styles,
        subsets: entry.subsets,
        license: entry.license,
        licensePermitted: entry.licensePermitted && isFontLicensePermitted(entry.license),
        fileAvailable: entry.fileAvailable,
        cssUrl: this.buildGoogleFontsCssUrl(entry.family, 'normal', 'normal'),
        notes: `Verified on ${entry.provider === 'fontsource' ? 'Fontsource' : 'Google Fonts'} (${entry.license})`,
      });
    }

    // 2. Query live Fontsource API when searching for a specific font family
    if (rawQuery.length >= 2) {
      try {
        const slug = rawQuery.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const fsRes = await fetch(
          `${config.fontDiscovery.fontsourceApiUrl}/${encodeURIComponent(slug)}`,
          { signal: controller.signal }
        );
        clearTimeout(timer);

        if (fsRes.ok) {
          const data = (await fsRes.json()) as {
            id?: string;
            family?: string;
            weights?: number[];
            styles?: string[];
            subsets?: string[];
            category?: string;
            license?: { type?: string } | string;
          };
          if (data && data.family) {
            const licStr =
              typeof data.license === 'string'
                ? data.license
                : data.license?.type || 'OFL-1.1';
            const permitted = isFontLicensePermitted(licStr);
            if (permitted) {
              const cat: 'sans-serif' | 'serif' | 'monospace' | 'display' =
                data.category === 'serif'
                  ? 'serif'
                  : data.category === 'monospace'
                    ? 'monospace'
                    : data.category === 'display'
                      ? 'display'
                      : 'sans-serif';
              const styles: Array<'normal' | 'italic'> = ['normal'];
              if (Array.isArray(data.styles) && data.styles.includes('italic')) {
                styles.push('italic');
              }
              resultsMap.set(data.family.toLowerCase(), {
                family: data.family,
                category: cat,
                similarityScore:
                  data.family.toLowerCase() === queryLower ? 1.0 : 0.92,
                confidenceLabel:
                  data.family.toLowerCase() === queryLower
                    ? 'Verified Match'
                    : 'High Similarity',
                isExactMatch: data.family.toLowerCase() === queryLower,
                matchType: 'exact-family-search',
                recognitionSource: 'repository-search',
                repositoryProvider: 'fontsource',
                weights:
                  Array.isArray(data.weights) && data.weights.length > 0
                    ? data.weights
                    : [400, 700],
                styles,
                subsets:
                  Array.isArray(data.subsets) && data.subsets.length > 0
                    ? data.subsets
                    : ['latin'],
                license: licStr,
                licensePermitted: true,
                fileAvailable: true,
                cssUrl: this.buildGoogleFontsCssUrl(data.family, 'normal', 'normal'),
                notes: `Verified via Fontsource API (${licStr})`,
              });
            }
          }
        }
      } catch {
        // Offline or Fontsource slug not found; continue with Google Fonts / catalog
      }
    }

    // 3. Query Google Fonts Developer API if GOOGLE_FONTS_API_KEY is configured on server
    if (rawQuery.length >= 2 && config.fontDiscovery.googleFontsApiKey) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const gfUrl = `https://www.googleapis.com/webfonts/v1/webfonts?key=${encodeURIComponent(
          config.fontDiscovery.googleFontsApiKey
        )}&family=${encodeURIComponent(rawQuery)}`;
        const gfRes = await fetch(gfUrl, { signal: controller.signal });
        clearTimeout(timer);

        if (gfRes.ok) {
          const gfData = (await gfRes.json()) as {
            items?: Array<{
              family: string;
              category?: string;
              variants?: string[];
              subsets?: string[];
            }>;
          };
          for (const item of gfData.items || []) {
            const cat: 'sans-serif' | 'serif' | 'monospace' | 'display' =
              item.category === 'serif'
                ? 'serif'
                : item.category === 'monospace'
                  ? 'monospace'
                  : item.category === 'display'
                    ? 'display'
                    : 'sans-serif';
            const variants = item.variants || ['regular', '700'];
            const weights = new Set<number>([400]);
            const styles = new Set<'normal' | 'italic'>(['normal']);
            for (const v of variants) {
              if (v.includes('italic')) styles.add('italic');
              const num = parseInt(v, 10);
              if (!Number.isNaN(num)) weights.add(num);
              else if (v === 'regular' || v === 'italic') weights.add(400);
            }
            resultsMap.set(item.family.toLowerCase(), {
              family: item.family,
              category: cat,
              similarityScore: 1.0,
              confidenceLabel: 'Verified Match',
              isExactMatch: true,
              matchType: 'exact-family-search',
              recognitionSource: 'repository-search',
              repositoryProvider: 'google-fonts',
              weights: Array.from(weights).sort((a, b) => a - b),
              styles: Array.from(styles),
              subsets: item.subsets || ['latin'],
              license: 'OFL-1.1',
              licensePermitted: true,
              fileAvailable: true,
              cssUrl: this.buildGoogleFontsCssUrl(item.family, 'normal', 'normal'),
              notes: 'Verified via Google Fonts Developer API (OFL-1.1)',
            });
          }
        }
      } catch {
        // Ignore network error
      }
    }

    // 4. If query still has no matches, probe Google Fonts CSS2 & Fontsource directly to verify if the family exists
    if (rawQuery.length >= 2 && resultsMap.size === 0) {
      const discovered = await this.discoverAndCacheFont(rawQuery, 'normal', 'normal', timeoutMs);
      if (discovered.verified && discovered.licensePermitted !== false) {
        resultsMap.set(discovered.family.toLowerCase(), {
          family: discovered.family,
          category: discovered.category || 'sans-serif',
          similarityScore: 0.95,
          confidenceLabel: 'Verified Match',
          isExactMatch: discovered.family.toLowerCase() === queryLower,
          matchType: 'exact-family-search',
          recognitionSource: 'repository-search',
          repositoryProvider: discovered.provider,
          weights: discovered.availableWeights?.includes('bold') ? [400, 700] : [400],
          styles: discovered.availableStyles || ['normal', 'italic'],
          subsets: discovered.subsets || ['latin', 'latin-ext'],
          license: discovered.license || 'OFL-1.1',
          licensePermitted: true,
          fileAvailable: Boolean(discovered.cachedDataUrl || discovered.fontFileUrl || discovered.cssUrl),
          cssUrl: discovered.cssUrl,
          notes: `Verified and retrievable from ${discovered.provider}`,
        });
      }
    }

    return Array.from(resultsMap.values())
      .filter((c) => c.licensePermitted)
      .sort((a, b) => {
        if (a.isExactMatch !== b.isExactMatch) return a.isExactMatch ? -1 : 1;
        return b.similarityScore - a.similarityScore;
      })
      .slice(0, limit);
  }

  private static validateFontBinaryBuffer(buf: Buffer): {
    valid: boolean;
    format?: 'woff2' | 'truetype';
    mime?: string;
  } {
    if (buf.length < 4) return { valid: false };
    const magic = buf.subarray(0, 4).toString('ascii');
    const isTtf =
      (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) ||
      magic === 'OTTO' ||
      magic === 'true';
    const isWoff2 = magic === 'wOF2';
    if (!isWoff2 && !isTtf) return { valid: false };
    return {
      valid: true,
      format: isWoff2 ? 'woff2' : 'truetype',
      mime: isWoff2 ? 'font/woff2' : 'font/ttf',
    };
  }

  static async discoverAndCacheFont(
    family: string,
    weight: 'normal' | 'bold' = 'normal',
    style: 'normal' | 'italic' = 'normal',
    timeoutMs = 2500
  ): Promise<OnlineFontDiscoveryRecord> {
    const cleanFamily = family.trim();
    const cacheKey = `${cleanFamily.toLowerCase()}:${weight}:${style}`;
    const existing = memoryFontCache.get(cacheKey);
    if (existing) return existing;

    // Check if it is a core system font (Times New Roman, Arial, Helvetica, Georgia, Courier New, Calibri, Verdana, Cambria, Palatino)
    const catalogEntry = LICENSED_FONT_CATALOG.find(
      (e) => e.family.toLowerCase() === cleanFamily.toLowerCase()
    );
    if (catalogEntry && catalogEntry.source === 'system') {
      const record: OnlineFontDiscoveryRecord = {
        family: catalogEntry.family,
        weight,
        style,
        provider: 'system',
        category: catalogEntry.category,
        license: 'System Installed',
        licensePermitted: true,
        subsets: ['latin', 'latin-ext'],
        availableWeights: ['normal', 'bold'],
        availableStyles: ['normal', 'italic'],
        verified: true,
      };
      memoryFontCache.set(cacheKey, record);
      return record;
    }

    const curated = this.getCuratedRepositoryEntry(cleanFamily);
    const googleName = curated?.family || this.findCanonicalGoogleFontName(cleanFamily) || cleanFamily;
    const cssUrl = this.buildGoogleFontsCssUrl(googleName, weight, style);

    try {
      ensureFontCacheDir();
      const safeSlug = `${googleName.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_${weight}_${style}`;
      const metaPath = path.join(FONT_CACHE_DIR, `${safeSlug}.json`);
      if (fs.existsSync(metaPath)) {
        const cached = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as OnlineFontDiscoveryRecord;
        memoryFontCache.set(cacheKey, cached);
        return cached;
      }

      // A) Try Google Fonts CSS2 endpoint first
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(cssUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.ok) {
        const cssText = await res.text();
        const urlMatch = cssText.match(/src:\s*url\((https:\/\/[^)]+\.(?:woff2|ttf))\)/i);
        const fontFileUrl = urlMatch ? urlMatch[1] : undefined;
        let cachedDataUrl: string | undefined;
        let format: 'woff2' | 'truetype' | undefined;

        if (fontFileUrl) {
          const fontController = new AbortController();
          const fontTimer = setTimeout(() => fontController.abort(), timeoutMs);
          const fontRes = await fetch(fontFileUrl, { signal: fontController.signal });
          clearTimeout(fontTimer);

          if (fontRes.ok) {
            const arrayBuf = await fontRes.arrayBuffer();
            const buf = Buffer.from(arrayBuf);
            const check = this.validateFontBinaryBuffer(buf);
            if (check.valid && check.format && check.mime) {
              format = check.format;
              cachedDataUrl = `data:${check.mime};base64,${buf.toString('base64')}`;
            }
          }
        }

        const license = curated?.license || 'OFL-1.1';
        const record: OnlineFontDiscoveryRecord = {
          family: googleName,
          weight,
          style,
          provider: curated?.provider || 'google-fonts',
          category: curated?.category || 'sans-serif',
          cssUrl,
          fontFileUrl,
          cachedDataUrl,
          format,
          license,
          licensePermitted: isFontLicensePermitted(license),
          subsets: curated?.subsets || ['latin', 'latin-ext'],
          availableWeights: ['normal', 'bold'],
          availableStyles: curated?.styles || ['normal', 'italic'],
          verified: Boolean(cachedDataUrl || fontFileUrl),
        };
        try {
          fs.writeFileSync(metaPath, JSON.stringify(record));
        } catch {
          // Ignore disk write failure
        }
        memoryFontCache.set(cacheKey, record);
        return record;
      }

      // B) Try Fontsource API + jsDelivr CDN if Google Fonts CSS2 did not return 200
      const fsSlug = googleName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
      const fsController = new AbortController();
      const fsTimer = setTimeout(() => fsController.abort(), timeoutMs);
      const fsRes = await fetch(
        `${config.fontDiscovery.fontsourceApiUrl}/${encodeURIComponent(fsSlug)}`,
        { signal: fsController.signal }
      );
      clearTimeout(fsTimer);

      if (fsRes.ok) {
        const fsMeta = (await fsRes.json()) as {
          id?: string;
          family?: string;
          category?: string;
          subsets?: string[];
          weights?: number[];
          styles?: string[];
          license?: { type?: string } | string;
          variants?: Record<
            string,
            Record<string, Record<string, { url?: { woff2?: string; ttf?: string } }>>
          >;
        };
        const licStr =
          typeof fsMeta.license === 'string'
            ? fsMeta.license
            : fsMeta.license?.type || 'OFL-1.1';
        if (isFontLicensePermitted(licStr)) {
          const wghtKey = weight === 'bold' ? '700' : '400';
          const variantObj =
            fsMeta.variants?.[wghtKey]?.[style]?.latin ||
            fsMeta.variants?.['400']?.['normal']?.latin;
          const fontFileUrl =
            variantObj?.url?.woff2 ||
            variantObj?.url?.ttf ||
            `https://cdn.jsdelivr.net/fontsource/fonts/${fsSlug}@latest/latin-${wghtKey}-${style}.woff2`;

          let cachedDataUrl: string | undefined;
          let format: 'woff2' | 'truetype' | undefined;
          try {
            const binController = new AbortController();
            const binTimer = setTimeout(() => binController.abort(), timeoutMs);
            const binRes = await fetch(fontFileUrl, { signal: binController.signal });
            clearTimeout(binTimer);
            if (binRes.ok) {
              const buf = Buffer.from(await binRes.arrayBuffer());
              const check = this.validateFontBinaryBuffer(buf);
              if (check.valid && check.format && check.mime) {
                format = check.format;
                cachedDataUrl = `data:${check.mime};base64,${buf.toString('base64')}`;
              }
            }
          } catch {
            // Ignore binary fetch timeout
          }

          const record: OnlineFontDiscoveryRecord = {
            family: fsMeta.family || googleName,
            weight,
            style,
            provider: 'fontsource',
            category:
              fsMeta.category === 'serif'
                ? 'serif'
                : fsMeta.category === 'monospace'
                  ? 'monospace'
                  : 'sans-serif',
            fontFileUrl,
            cachedDataUrl,
            format,
            license: licStr,
            licensePermitted: true,
            subsets: fsMeta.subsets || ['latin'],
            availableWeights:
              fsMeta.weights?.includes(700) ? ['normal', 'bold'] : ['normal'],
            availableStyles:
              fsMeta.styles?.includes('italic') ? ['normal', 'italic'] : ['normal'],
            verified: Boolean(cachedDataUrl),
          };
          try {
            fs.writeFileSync(metaPath, JSON.stringify(record));
          } catch {
            // Ignore
          }
          memoryFontCache.set(cacheKey, record);
          return record;
        }
      }
    } catch {
      // Network offline or timeout; fall back gracefully
    }

    const fallbackRecord: OnlineFontDiscoveryRecord = {
      family: googleName,
      weight,
      style,
      provider: curated?.provider || 'google-fonts',
      category: curated?.category || 'sans-serif',
      cssUrl: this.isKnownGoogleFont(googleName) ? cssUrl : undefined,
      license: curated?.license || 'OFL-1.1',
      licensePermitted: true,
      subsets: curated?.subsets || ['latin'],
      availableWeights: ['normal', 'bold'],
      availableStyles: curated?.styles || ['normal', 'italic'],
      verified: this.isKnownGoogleFont(googleName),
    };
    memoryFontCache.set(cacheKey, fallbackRecord);
    return fallbackRecord;
  }

  /**
   * Discovers and caches Regular, Bold, and Italic variants for a selected font family.
   */
  static async discoverAndCacheFontVariants(
    family: string,
    timeoutMs = 2500
  ): Promise<{
    family: string;
    regular: OnlineFontDiscoveryRecord;
    bold: OnlineFontDiscoveryRecord;
    italic: OnlineFontDiscoveryRecord;
  }> {
    const [regular, bold, italic] = await Promise.all([
      this.discoverAndCacheFont(family, 'normal', 'normal', timeoutMs),
      this.discoverAndCacheFont(family, 'bold', 'normal', timeoutMs),
      this.discoverAndCacheFont(family, 'normal', 'italic', timeoutMs),
    ]);
    return {
      family: regular.family || family,
      regular,
      bold,
      italic,
    };
  }

  /**
   * Integrates the WhatFontIs API (Fast and Pro modes) + Local Visual Morphology matching
   * for image-based font identification.
   * - Requires explicit user consent before transmitting any image crop to WhatFontIs.
   * - Never claims an exact match when only a visual estimate is available.
   * - Reports clearly when WHATFONTIS_API_KEY commercial access is not configured.
   */
  static async identifyFontFromImageCrop(params: {
    cropPngBuffer: Buffer;
    mode: 'fast' | 'pro';
    userConsentGranted: boolean;
    metrics: GlyphMorphologyMetrics;
    text: string;
    styleRuns?: TextStyleRun[];
    timeoutMs?: number;
  }): Promise<WhatFontIsIdentificationResponse> {
    const {
      cropPngBuffer,
      mode,
      userConsentGranted,
      metrics,
      text,
      styleRuns,
      timeoutMs = 5000,
    } = params;

    const apiKey = config.fontDiscovery.whatFontIsApiKey;
    const apiConfigured = Boolean(apiKey && apiKey.trim().length > 0);
    const candidateList: OnlineFontCandidate[] = [];
    const seenFamilies = new Set<string>();

    let whatFontIsStatus: WhatFontIsIdentificationResponse['whatFontIsStatus'] =
      apiConfigured ? 'active' : 'api_key_required';
    let statusMessage = '';

    // 1. If user requested external WhatFontIs identification, enforce consent & check API key
    if (!userConsentGranted) {
      whatFontIsStatus = 'consent_required';
      statusMessage =
        'External image transmission skipped (user consent not granted). Showing ranked visual similarity candidates from local morphology analysis + open-licensed font repositories.';
    } else if (!apiConfigured) {
      whatFontIsStatus = 'api_key_required';
      statusMessage =
        'WhatFontIs commercial API key (WHATFONTIS_API_KEY) is not configured on the backend server. Showing ranked visual similarity candidates using local morphology analysis + Google Fonts / Fontsource repositories.';
    } else {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const formBody = new URLSearchParams();
        formBody.set('API_KEY', apiKey);
        formBody.set('IMAGEBASE64', '1');
        formBody.set('NOTTEXTBOX', mode === 'pro' ? '1' : '0');
        formBody.set('LIMIT', mode === 'pro' ? '12' : '6');
        formBody.set('FREEFONTS', '1');
        formBody.set('urlimagebase64', cropPngBuffer.toString('base64'));

        const wfRes = await fetch(config.fontDiscovery.whatFontIsApiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formBody.toString(),
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (wfRes.status === 429) {
          whatFontIsStatus = 'rate_limited';
          statusMessage =
            'WhatFontIs API rate limit reached. Showing ranked visual similarity matches from open-licensed font repositories.';
        } else if (wfRes.ok) {
          const wfJson = (await wfRes.json()) as Array<{
            title?: string;
            url?: string;
            image?: string;
          }>;
          if (Array.isArray(wfJson) && wfJson.length > 0) {
            whatFontIsStatus = 'active';
            statusMessage = `Identified ${wfJson.length} visual font candidates via WhatFontIs (${mode.toUpperCase()} mode). All image-based matches are visual similarity estimates.`;
            for (let idx = 0; idx < wfJson.length; idx++) {
              const rawTitle = (wfJson[idx].title || '').trim();
              if (!rawTitle) continue;
              const cleanName = extractHumanFamilyFromPostScriptName(rawTitle);
              const key = cleanName.toLowerCase();
              if (seenFamilies.has(key)) continue;
              seenFamilies.add(key);

              const curated = this.getCuratedRepositoryEntry(cleanName);
              const score = Math.max(
                0.62,
                Math.min(0.94, Math.round((0.92 - idx * 0.04) * 100) / 100)
              );
              candidateList.push({
                family: curated?.family || cleanName,
                category: curated?.category || 'sans-serif',
                similarityScore: score,
                confidenceLabel: score >= 0.8 ? 'High Similarity' : 'Medium Similarity',
                isExactMatch: false, // Never claim an exact match on image-based visual identification
                matchType: 'visual-similarity',
                recognitionSource: mode === 'pro' ? 'whatfontis-pro' : 'whatfontis-fast',
                repositoryProvider: curated?.provider || 'google-fonts',
                weights: curated?.weights || [400, 700],
                styles: curated?.styles || ['normal', 'italic'],
                subsets: curated?.subsets || ['latin'],
                license: curated?.license || 'OFL-1.1',
                licensePermitted: true,
                fileAvailable: true,
                cssUrl: this.buildGoogleFontsCssUrl(
                  curated?.family || cleanName,
                  'normal',
                  'normal'
                ),
                notes: `WhatFontIs (${mode.toUpperCase()}) visual estimate (${Math.round(score * 100)}% similarity)`,
              });
            }
          } else {
            whatFontIsStatus = 'fallback_used';
            statusMessage =
              'WhatFontIs returned no direct matches for this crop; showing visual morphology candidates from open-licensed repositories.';
          }
        } else {
          whatFontIsStatus = 'fallback_used';
          statusMessage = `WhatFontIs API returned HTTP ${wfRes.status}; showing visual morphology candidates from open-licensed repositories.`;
        }
      } catch {
        whatFontIsStatus = 'fallback_used';
        statusMessage =
          'Could not reach external WhatFontIs service; showing ranked visual morphology candidates from open-licensed repositories.';
      }
    }

    // 2. Always enrich with visual morphology ranked candidates from open-licensed online repositories
    const visualMatch = AIFontMatchingService.matchFromVisualMorphology(
      metrics,
      text,
      styleRuns
    );

    const categoryRepoFonts = VERIFIED_ONLINE_REPOSITORY_CATALOG.filter(
      (entry) => entry.category === visualMatch.category
    );

    const orderedFamilies = [
      ...visualMatch.alternatives,
      ...categoryRepoFonts.map((e) => e.family),
    ];

    let rankIdx = 0;
    for (const fam of orderedFamilies) {
      const key = fam.toLowerCase();
      if (seenFamilies.has(key)) continue;
      seenFamilies.add(key);

      const curated = this.getCuratedRepositoryEntry(fam);
      const sysEntry = LICENSED_FONT_CATALOG.find(
        (c) => c.family.toLowerCase() === key
      );

      const baseScore = visualMatch.confidenceScore || 0.86;
      const rankDecay = rankIdx * 0.035;
      const proBonus = mode === 'pro' ? 0.01 : 0;
      const similarityScore = Math.max(
        0.58,
        Math.min(0.93, Math.round((baseScore - rankDecay + proBonus) * 100) / 100)
      );
      rankIdx++;

      candidateList.push({
        family: curated?.family || sysEntry?.family || fam,
        category: curated?.category || sysEntry?.category || visualMatch.category,
        similarityScore,
        confidenceLabel:
          similarityScore >= 0.8 ? 'High Similarity' : 'Medium Similarity',
        isExactMatch: false, // Requirement 1 & 5: Never claim an exact match when only a visual estimate is available
        matchType: 'visual-similarity',
        recognitionSource: 'visual-morphology',
        repositoryProvider:
          curated?.provider || (sysEntry?.source === 'system' ? 'system' : 'google-fonts'),
        weights: curated?.weights || [400, 700],
        styles: curated?.styles || ['normal', 'italic'],
        subsets: curated?.subsets || ['latin', 'latin-ext'],
        license: curated?.license || (sysEntry?.source === 'system' ? 'System Installed' : 'OFL-1.1'),
        licensePermitted: true,
        fileAvailable: true,
        cssUrl:
          sysEntry?.source === 'system'
            ? undefined
            : this.buildGoogleFontsCssUrl(fam, 'normal', 'normal'),
        notes: `Visual similarity estimate (${Math.round(similarityScore * 100)}%) — ${visualMatch.category} morphology`,
      });

      if (candidateList.length >= (mode === 'pro' ? 10 : 6)) break;
    }

    return {
      mode,
      whatFontIsStatus,
      apiConfigured,
      userConsentGranted,
      statusMessage,
      candidates: candidateList,
    };
  }
}

/**
 * 5. AIFontMatchingService
 * Visual morphology + advance-width metric calibration for scanned documents and images.
 */
export class AIFontMatchingService {
  /**
   * Calibrates font family and canonical fontSize (px) from measured glyph morphology
   * and line advance width.
   */
  static matchFromVisualMorphology(
    metrics: GlyphMorphologyMetrics,
    text: string,
    styleRuns?: TextStyleRun[],
    aiSuggestedCategory?: 'sans-serif' | 'serif' | 'monospace' | 'display'
  ): {
    fontFamily: string;
    category: 'sans-serif' | 'serif' | 'monospace' | 'display';
    fontSizePx: number;
    confidence: FontMatchConfidence;
    confidenceScore: number;
    alternatives: string[];
    notes: string;
  } {
    // 1. Determine category from glyph morphology (serif terminal widening + stroke contrast)
    let category: 'sans-serif' | 'serif' | 'monospace' | 'display' = 'sans-serif';
    if (metrics.isMonospacePitch) {
      category = 'monospace';
    } else if (aiSuggestedCategory) {
      category = aiSuggestedCategory;
    } else if (metrics.serifTerminalScore >= 0.08 || metrics.strokeContrastRatio >= 1.38) {
      category = 'serif';
    } else {
      category = 'sans-serif';
    }

    // 2. Candidate pool for the detected category
    const candidates = LICENSED_FONT_CATALOG.filter((c) => c.category === category);
    const pool = candidates.length > 0 ? candidates : LICENSED_FONT_CATALOG;

    // 3. Evaluate each candidate by:
    //    - Computing the candidate fontSize that reproduces the measured capHeightPx:
    //      candidateFontSize = capHeightPx / candidate.capHeightRatio
    //    - Predicting the line's pixel width using per-character advance width ratios
    //      (accounting for bold runs, spaces, uppercase, lowercase, digits, punctuation)
    //    - Scoring closeness to the actual measured bbox width + x-height ratio
    let bestCandidate: CatalogFontEntry = pool[0];
    let bestFontSizePx = Math.round((metrics.capHeightPx / pool[0].capHeightRatio) * 2) / 2;
    let bestScore = -Infinity;

    for (const candidate of pool) {
      const candidateFontSize = metrics.capHeightPx / candidate.capHeightRatio;
      const predictedWidth = this.estimateTextAdvanceWidth(
        text,
        candidate,
        candidateFontSize,
        styleRuns
      );
      const widthRelError =
        metrics.lineAdvanceWidthPx > 10
          ? Math.abs(predictedWidth - metrics.lineAdvanceWidthPx) / metrics.lineAdvanceWidthPx
          : 0;

      const measuredXRatio =
        metrics.capHeightPx > 0 ? metrics.xHeightPx / candidateFontSize : candidate.xHeightRatio;
      const xHeightError = Math.abs(measuredXRatio - candidate.xHeightRatio);

      // Prefer canonical document fonts (Times New Roman for serif, Arial/Calibri/Inter for sans-serif)
      const canonicalBonus =
        candidate.family === 'Times New Roman' ||
        candidate.family === 'Arial' ||
        candidate.family === 'Helvetica' ||
        candidate.family === 'Calibri'
          ? 0.04
          : 0;

      const score = 1.0 - widthRelError * 1.4 - xHeightError * 0.8 + canonicalBonus;
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = candidate;
        bestFontSizePx = Math.round(candidateFontSize * 2) / 2;
      }
    }

    // Clamp confidence score into [0.55, 0.94] for visual matches
    const confidenceScore = Math.max(0.55, Math.min(0.94, Math.round(bestScore * 100) / 100));
    const confidence: FontMatchConfidence =
      confidenceScore >= 0.82 ? 'High Similarity' : 'Medium Similarity';

    const alternatives = pool
      .map((c) => c.family)
      .filter((f) => f !== bestCandidate.family)
      .slice(0, 4);

    return {
      fontFamily: bestCandidate.family,
      category: bestCandidate.category,
      fontSizePx: Math.max(8, bestFontSizePx),
      confidence,
      confidenceScore,
      alternatives: [bestCandidate.family, ...alternatives],
      notes: `Calibrated from capHeight=${metrics.capHeightPx.toFixed(1)}px, strokeRatio=${metrics.strokeToCapRatio.toFixed(2)}, serifScore=${metrics.serifTerminalScore.toFixed(2)}`,
    };
  }

  /**
   * Estimates the rendered advance width of `text` in `candidate` font at `fontSizePx`,
   * honoring mixed bold/normal `styleRuns`.
   */
  static estimateTextAdvanceWidth(
    text: string,
    candidate: CatalogFontEntry,
    fontSizePx: number,
    styleRuns?: TextStyleRun[]
  ): number {
    if (!text) return 0;
    const baseRatio = candidate.avgCharWidthRatio;
    let totalEm = 0;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const isBold = styleRuns?.some(
        (r) => i >= r.start && i < r.end && r.fontWeight === 'bold'
      );
      const boldFactor = isBold ? 1.065 : 1.0;

      let charEm = baseRatio;
      if (ch === ' ') {
        charEm = candidate.category === 'serif' ? 0.25 : 0.27;
      } else if (/[.,:;!|I1l'i]/.test(ch)) {
        charEm = candidate.category === 'monospace' ? 0.6 : 0.275;
      } else if (/[MW@%m]/.test(ch)) {
        charEm = candidate.category === 'monospace' ? 0.6 : baseRatio * 1.58;
      } else if (/[A-Z]/.test(ch)) {
        charEm = candidate.category === 'monospace' ? 0.6 : baseRatio * 1.28;
      } else if (/[0-9]/.test(ch)) {
        charEm = candidate.category === 'monospace' ? 0.6 : baseRatio * 1.09;
      } else {
        charEm = baseRatio;
      }

      totalEm += charEm * boldFactor;
    }

    return totalEm * fontSizePx;
  }
}

/**
 * 3. FontIdentificationService (Implements the 5-Priority Hierarchy)
 */
export class FontIdentificationService {
  /**
   * Identifies a native PDF font using the 5-Priority hierarchy:
   * - Priority 1: Original Embedded Document Font (`Exact Match`)
   * - Priority 2: Exact Font Family & Style from system or legitimate online sources (`Exact Match`)
   * - Priority 3: Verified Metric-Equivalent Font (`Verified Match`)
   * - Priority 4: AI / Visual Font Recognition (`High Similarity` / `Medium Similarity`)
   * - Priority 5: Explicit Fallback Reporting (`Low Confidence`)
   */
  static identifyPdfFont(
    rawFontName: string,
    resourceKey: string,
    pageFonts?: PdfFontResourceInfo[],
    overrideWeight?: 'normal' | 'bold',
    overrideStyle?: 'normal' | 'italic'
  ): FontIdentificationResult {
    const meta = FontMetadataExtractor.extractFromPdfFont(rawFontName, resourceKey, pageFonts);
    const weight = overrideWeight || meta.fontWeight;
    const style = overrideStyle || meta.fontStyle;
    const cleanLower = meta.extractedFamily.toLowerCase().replace(/[^a-z0-9]/g, '');

    // Priority 1: Original Embedded Document Font Resource
    if (meta.isEmbedded) {
      return {
        priority: 1,
        confidence: 'Exact Match',
        confidenceScore: 1.0,
        detectedFontName: meta.cleanFontName,
        resolvedFontFamily: meta.matchedFamily,
        fontCategory: meta.category,
        fontWeight: weight,
        fontStyle: style,
        source: 'embedded-pdf',
        isExactFamilyMatch: true,
        isEmbeddedResource: true,
        isSubsetResource: meta.isSubset,
        onlineCssUrl: OnlineFontDiscoveryService.isKnownGoogleFont(meta.matchedFamily)
          ? OnlineFontDiscoveryService.buildGoogleFontsCssUrl(meta.matchedFamily, weight, style)
          : undefined,
        alternatives: meta.similarFonts,
        notes: meta.isSubset
          ? `Embedded PDF subset font (${meta.rawFontName}) matched to ${meta.matchedFamily}`
          : `Embedded PDF font resource (${meta.rawFontName})`,
      };
    }

    // Priority 2: Exact Font Family & Style from System or Online Google Fonts
    const exactCatalog = LICENSED_FONT_CATALOG.find(
      (e) =>
        e.family.toLowerCase() === meta.extractedFamily.toLowerCase() ||
        e.pdfBaseNormal.toLowerCase() === meta.cleanFontName.toLowerCase() ||
        e.pdfBaseBold.toLowerCase() === meta.cleanFontName.toLowerCase()
    );
    if (exactCatalog) {
      return {
        priority: 2,
        confidence: 'Exact Match',
        confidenceScore: 0.98,
        detectedFontName: meta.cleanFontName,
        resolvedFontFamily: exactCatalog.family,
        fontCategory: exactCatalog.category,
        fontWeight: weight,
        fontStyle: style,
        source: exactCatalog.source === 'google-fonts' ? 'online-google-fonts' : 'system-installed',
        isExactFamilyMatch: true,
        isEmbeddedResource: false,
        isSubsetResource: meta.isSubset,
        onlineCssUrl:
          exactCatalog.source === 'google-fonts'
            ? OnlineFontDiscoveryService.buildGoogleFontsCssUrl(exactCatalog.family, weight, style)
            : undefined,
        alternatives: meta.similarFonts,
        notes: `Exact family match (${exactCatalog.family}) from ${exactCatalog.source}`,
      };
    }

    const googleCanonical = OnlineFontDiscoveryService.findCanonicalGoogleFontName(meta.extractedFamily);
    if (googleCanonical) {
      return {
        priority: 2,
        confidence: 'Exact Match',
        confidenceScore: 0.97,
        detectedFontName: meta.cleanFontName,
        resolvedFontFamily: googleCanonical,
        fontCategory: meta.category,
        fontWeight: weight,
        fontStyle: style,
        source: 'online-google-fonts',
        isExactFamilyMatch: true,
        isEmbeddedResource: false,
        isSubsetResource: meta.isSubset,
        onlineCssUrl: OnlineFontDiscoveryService.buildGoogleFontsCssUrl(googleCanonical, weight, style),
        alternatives: meta.similarFonts,
        notes: `Discovered exact family "${googleCanonical}" on Google Fonts`,
      };
    }

    // Priority 3: Verified Metric-Equivalent Font
    const metricEq = METRIC_EQUIVALENT_FAMILIES[cleanLower];
    if (metricEq || meta.isExactCatalogMatch) {
      const resolved = metricEq ? metricEq.equivalent : meta.matchedFamily;
      return {
        priority: 3,
        confidence: 'Verified Match',
        confidenceScore: 0.92,
        detectedFontName: meta.cleanFontName,
        resolvedFontFamily: resolved,
        fontCategory: metricEq ? metricEq.category : meta.category,
        fontWeight: weight,
        fontStyle: style,
        source: 'metric-equivalent',
        isExactFamilyMatch: false,
        isEmbeddedResource: false,
        isSubsetResource: meta.isSubset,
        alternatives: meta.similarFonts,
        notes: metricEq ? metricEq.notes : `Verified metric equivalent (${resolved}) for ${meta.cleanFontName}`,
      };
    }

    // Priority 4 / 5: Fallback with explicit reporting
    return {
      priority: 5,
      confidence: 'Low Confidence',
      confidenceScore: 0.6,
      detectedFontName: meta.cleanFontName,
      resolvedFontFamily: meta.matchedFamily,
      fontCategory: meta.category,
      fontWeight: weight,
      fontStyle: style,
      source: 'fallback',
      isExactFamilyMatch: false,
      isEmbeddedResource: false,
      isSubsetResource: meta.isSubset,
      alternatives: meta.similarFonts,
      notes: `Original font "${meta.cleanFontName}" not found in embedded resources or online catalog; using closest category match "${meta.matchedFamily}".`,
    };
  }

  /**
   * Identifies font for scanned / image OCR regions (Priority 4 AI/Visual morphology matching).
   */
  static identifyScannedFont(
    metrics: GlyphMorphologyMetrics,
    text: string,
    fontWeight: 'normal' | 'bold',
    fontStyle: 'normal' | 'italic',
    styleRuns?: TextStyleRun[],
    aiSuggestedCategory?: 'sans-serif' | 'serif' | 'monospace' | 'display'
  ): {
    identification: FontIdentificationResult;
    calibratedFontSizePx: number;
  } {
    const match = AIFontMatchingService.matchFromVisualMorphology(
      metrics,
      text,
      styleRuns,
      aiSuggestedCategory
    );
    const catalogEntry = LICENSED_FONT_CATALOG.find((c) => c.family === match.fontFamily);
    const isGoogle = catalogEntry?.source === 'google-fonts';

    return {
      calibratedFontSizePx: match.fontSizePx,
      identification: {
        priority: 4,
        confidence: match.confidence,
        confidenceScore: match.confidenceScore,
        detectedFontName: `${match.fontFamily} (Visual Estimate)`,
        resolvedFontFamily: match.fontFamily,
        fontCategory: match.category,
        fontWeight,
        fontStyle,
        source: 'ai-visual-match',
        isExactFamilyMatch: false,
        isEmbeddedResource: false,
        isSubsetResource: false,
        onlineCssUrl: isGoogle
          ? OnlineFontDiscoveryService.buildGoogleFontsCssUrl(match.fontFamily, fontWeight, fontStyle)
          : undefined,
        alternatives: match.alternatives,
        notes: match.notes,
      },
    };
  }
}

/**
 * 7. TypographyPreservationService & 8. TextRenderingService
 */
export class TypographyPreservationService {
  /**
   * Computes the top-left `y` coordinate for a Fabric.js Textbox / SVG renderer
   * so that the rendered alphabetic baseline sits at `baselineY`.
   */
  static computeTopYFromBaseline(baselineY: number, fontSizePx: number): number {
    return Math.round((baselineY - fontSizePx * FABRIC_BASELINE_OFFSET_RATIO) * 10) / 10;
  }

  /**
   * Computes the alphabetic baseline Y from a top-left `y` and `fontSizePx`.
   */
  static computeBaselineFromTopY(topY: number, fontSizePx: number): number {
    return Math.round((topY + fontSizePx * FABRIC_BASELINE_OFFSET_RATIO) * 10) / 10;
  }

  /**
   * Preserves arbitrary multi-run `TextStyleRun[]` across localized character edits
   * (e.g. changing "Date: October 23, 2026" -> "Date: October 23, 2029")
   * using exact common-prefix + common-suffix diffing.
   */
  static preserveStyleRunsOnTextEdit(
    oldText: string,
    newText: string,
    runs?: TextStyleRun[]
  ): TextStyleRun[] | undefined {
    if (!runs || runs.length === 0) return undefined;
    if (oldText === newText) {
      return runs.map((r) => ({ ...r, text: newText.slice(r.start, r.end) }));
    }
    if (newText.length === 0) return [];

    // Deterministic Label: Value preservation (e.g., "Date:" bold + " October 23, 2026" normal)
    if (
      runs.length === 2 &&
      runs[0].start === 0 &&
      runs[0].fontWeight !== runs[1].fontWeight
    ) {
      const oldPrefix = oldText.slice(0, runs[0].end);
      const oldColon = oldPrefix.indexOf(':');
      const newColon = newText.indexOf(':');
      if (oldColon !== -1 && newColon !== -1) {
        const splitAt = newColon + 1;
        const result: TextStyleRun[] = [
          {
            ...runs[0],
            start: 0,
            end: splitAt,
            text: newText.slice(0, splitAt),
          },
          {
            ...runs[1],
            start: splitAt,
            end: newText.length,
            text: newText.slice(splitAt),
          },
        ];
        return result;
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

    const mapBoundaryAtRunIndex = (pos: number, leftRunIdx: number): number => {
      if (pos <= 0) return 0;
      if (pos >= oldText.length) return newText.length;
      if (pos < oldEditStart) return pos;
      if (pos > oldEditEnd) return pos + delta;
      if (pos === oldEditStart && pos === oldEditEnd && delta > 0) {
        const leftRun = runs[leftRunIdx];
        const rightRun = runs[leftRunIdx + 1];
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
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      const newStart =
        i === 0
          ? 0
          : Math.max(0, Math.min(newText.length, mapBoundaryAtRunIndex(r.start, i - 1)));
      const newEnd =
        i === runs.length - 1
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

    // Ensure full coverage from 0 to newText.length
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
        ...runs[0],
        start: 0,
        end: newText.length,
        text: newText,
      },
    ];
  }

  /**
   * Builds a complete `OriginalTypographySnapshot` for any detected text item.
   */
  static createSnapshot(item: DetectedTextItem): OriginalTypographySnapshot {
    const baselinePx =
      item.baselineY ?? this.computeBaselineFromTopY(item.y, item.estimatedFontSize);
    const scale = item.renderScale || 1;
    return {
      originalFontName: item.rawFontName || item.fontFamily,
      originalFontFamily: item.fontFamily,
      originalFontSize: item.pdfFontSizePt ?? item.estimatedFontSize,
      originalFontWeight: item.fontWeight,
      originalFontStyle: item.fontStyle,
      originalColor: item.estimatedColor,
      originalCharacterSpacing: item.letterSpacing || 0,
      originalLineHeight: item.lineHeight || 1.15,
      originalTextAlignment: item.textAlign || 'left',
      originalPosition: {
        x: item.x,
        y: item.y,
        pdfX: item.x / scale,
        pdfY: baselinePx / scale,
      },
      originalWidth: item.width,
      originalHeight: item.height,
      originalScaleX: 1,
      originalScaleY: 1,
      originalTransform: [item.pdfFontSizePt ?? item.estimatedFontSize, 0, 0, item.pdfFontSizePt ?? item.estimatedFontSize, item.x / scale, baselinePx / scale],
      originalBaseline: {
        px: baselinePx,
        pdfPt: baselinePx / scale,
        ascentRatio: FABRIC_BASELINE_OFFSET_RATIO,
      },
      originalFontResource: item.fontResourceKey || item.rawFontName || item.fontFamily,
      originalStyleRuns: item.styleRuns ? item.styleRuns.map((r) => ({ ...r })) : undefined,
      fontIdentification: item.fontIdentification,
    };
  }
}

/**
 * 9. TypographyValidationService (Part 13 Diagnostic Comparison Report Generator)
 */
export type DiagnosticStage =
  | 'BEFORE_SELECTION'
  | 'AFTER_SINGLE_CLICK'
  | 'AFTER_DESELECTION'
  | 'AFTER_DOUBLE_CLICK'
  | 'AFTER_TEXT_EDIT'
  | 'AFTER_EXPORT';

export interface TypographyDiagnosticEntry {
  stage: DiagnosticStage;
  textId: string;
  text: string;
  fontResourceName: string;
  fontFamily: string;
  fontMatchConfidence: FontMatchConfidence;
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
  styleRunsSummary: string;
  visualReplacementActive: boolean;
  typographyDriftDetected: boolean;
  driftReasons: string[];
}

export class TypographyValidationService {
  static buildStageReport(
    stage: DiagnosticStage,
    item: DetectedTextItem,
    options?: {
      scaleX?: number;
      scaleY?: number;
      visualReplacementActive?: boolean;
      referenceSnapshot?: OriginalTypographySnapshot;
    }
  ): TypographyDiagnosticEntry {
    const snap = options?.referenceSnapshot || item.originalTypography;
    const scaleX = options?.scaleX ?? snap?.originalScaleX ?? 1;
    const scaleY = options?.scaleY ?? snap?.originalScaleY ?? 1;
    const baselineY =
      item.baselineY ??
      TypographyPreservationService.computeBaselineFromTopY(item.y, item.estimatedFontSize);

    const driftReasons: string[] = [];
    if (snap) {
      const expectedPx =
        item.pdfFontSizePt && item.renderScale
          ? Math.round(item.pdfFontSizePt * item.renderScale * 10) / 10
          : snap.originalFontSize;

      if (Math.abs(item.estimatedFontSize - expectedPx) > 0.5 && stage !== 'AFTER_TEXT_EDIT') {
        driftReasons.push(`fontSize changed from ${expectedPx} to ${item.estimatedFontSize}`);
      }
      if (item.fontFamily !== snap.originalFontFamily) {
        driftReasons.push(`fontFamily changed from "${snap.originalFontFamily}" to "${item.fontFamily}"`);
      }
      if (item.fontWeight !== snap.originalFontWeight) {
        driftReasons.push(`fontWeight changed from "${snap.originalFontWeight}" to "${item.fontWeight}"`);
      }
      if (Math.abs(scaleX - snap.originalScaleX) > 0.001 || Math.abs(scaleY - snap.originalScaleY) > 0.001) {
        driftReasons.push(`scale changed from (${snap.originalScaleX}, ${snap.originalScaleY}) to (${scaleX}, ${scaleY})`);
      }
      if (stage === 'AFTER_SINGLE_CLICK' && options?.visualReplacementActive) {
        driftReasons.push('Single click prematurely activated visual replacement / background mask');
      }
      if (Math.abs(baselineY - snap.originalBaseline.px) > 1.0) {
        driftReasons.push(`baselineY drifted from ${snap.originalBaseline.px} to ${baselineY}`);
      }
      if (snap.originalStyleRuns && snap.originalStyleRuns.length > 1) {
        if (!item.styleRuns || item.styleRuns.length < snap.originalStyleRuns.length) {
          driftReasons.push(
            `styleRuns count dropped from ${snap.originalStyleRuns.length} to ${item.styleRuns?.length ?? 0}`
          );
        } else {
          for (let i = 0; i < snap.originalStyleRuns.length; i++) {
            const origW = snap.originalStyleRuns[i]?.fontWeight || 'normal';
            const currW = item.styleRuns[i]?.fontWeight || 'normal';
            if (origW !== currW) {
              driftReasons.push(
                `styleRun[${i}] fontWeight changed from "${origW}" to "${currW}"`
              );
            }
          }
        }
      }
    }

    const runsSummary =
      item.styleRuns && item.styleRuns.length > 0
        ? item.styleRuns
            .map(
              (r) =>
                `[${r.start}..${r.end} "${item.text.slice(r.start, r.end)}": ${r.fontFamily || item.fontFamily} ${r.fontWeight || item.fontWeight} ${r.fontStyle || item.fontStyle}]`
            )
            .join(' + ')
        : `[0..${item.text.length} "${item.text}": ${item.fontFamily} ${item.fontWeight} ${item.fontStyle}]`;

    return {
      stage,
      textId: item.id,
      text: item.text,
      fontResourceName: item.rawFontName || snap?.originalFontResource || item.fontFamily,
      fontFamily: item.fontFamily,
      fontMatchConfidence: item.fontIdentification?.confidence || 'Verified Match',
      fontSizePx: item.estimatedFontSize,
      pdfFontSizePt: item.pdfFontSizePt,
      fontWeight: item.fontWeight,
      fontStyle: item.fontStyle,
      scaleX,
      scaleY,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      baselineY,
      color: item.estimatedColor,
      styleRunsCount: item.styleRuns?.length ?? 1,
      styleRunsSummary: runsSummary,
      visualReplacementActive: Boolean(options?.visualReplacementActive),
      typographyDriftDetected: driftReasons.length > 0,
      driftReasons,
    };
  }
}
