export type SupportedInputFormat = 'jpg' | 'jpeg' | 'png' | 'webp' | 'pdf';
export type SupportedOutputFormat = 'png' | 'jpg' | 'pdf';
export type PdfPageContentType = 'native' | 'scanned' | 'hybrid';
export type EditingLifecycleState = 'IDLE' | 'SELECTED' | 'EDITING' | 'SAVING';

export type FontMatchConfidence =
  | 'Exact Match'
  | 'Verified Match'
  | 'High Similarity'
  | 'Medium Similarity'
  | 'Low Confidence';

export type FontMatchPriority = 1 | 2 | 3 | 4 | 5;

export interface FontIdentificationResult {
  priority: FontMatchPriority;
  confidence: FontMatchConfidence;
  confidenceScore: number;
  detectedFontName: string;
  resolvedFontFamily: string;
  fontCategory: 'sans-serif' | 'serif' | 'monospace' | 'display';
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  source: 'embedded-pdf' | 'system-installed' | 'online-google-fonts' | 'online-fontsource' | 'metric-equivalent' | 'ai-visual-match' | 'fallback';
  isExactFamilyMatch: boolean;
  isEmbeddedResource: boolean;
  isSubsetResource: boolean;
  onlineFontUrl?: string;
  onlineCssUrl?: string;
  alternatives: string[];
  notes?: string;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextStyleRun {
  start: number; // inclusive character index
  end: number;   // exclusive character index
  text?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  fontFamily?: string;
  rawFontName?: string;
  fontResourceKey?: string;
  fontSize?: number;
  pdfFontSizePt?: number;
  color?: string;
  underline?: boolean;
  letterSpacing?: number;
  scaleX?: number;
  pdfX?: number;
  pdfBaselineY?: number;
  transform?: number[];
}

export interface PdfFontResourceInfo {
  resourceKey: string;
  rawBaseFont: string;
  cleanFontName: string;
  matchedFamily: string;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  isSubset: boolean;
  isEmbedded: boolean;
  subtype: string;
  similarFonts: string[];
}

export interface PdfPageMetadata {
  pageNumber: number;
  pageType: PdfPageContentType;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  rotation: number;
  hasNativeText: boolean;
  hasRasterImages: boolean;
  nativeTextCount: number;
  imageObjectCount: number;
  fonts: PdfFontResourceInfo[];
}

export interface OriginalTypographySnapshot {
  originalFontName: string;
  originalFontFamily: string;
  originalFontSize: number; // Canonical PDF font size in pt (for PDFs) or px (for images)
  originalFontWeight: 'normal' | 'bold';
  originalFontStyle: 'normal' | 'italic';
  originalColor: string;
  originalCharacterSpacing: number;
  originalLineHeight: number;
  originalTextAlignment: 'left' | 'center' | 'right';
  originalPosition: {
    x: number;
    y: number;
    pdfX?: number;
    pdfY?: number;
  };
  originalWidth: number;
  originalHeight: number;
  originalScaleX: number;
  originalScaleY: number;
  originalTransform: number[]; // 6-element PDF text matrix [a, b, c, d, e, f]
  originalBaseline: {
    px: number;
    pdfPt: number;
    ascentRatio: number;
  };
  originalFontResource: string;
  originalStyleRuns?: TextStyleRun[];
  fontIdentification?: FontIdentificationResult;
}

export interface DetectedTextItem {
  id: string;
  originalText: string;
  text: string;
  bbox: BoundingBox;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  pageNumber: number;
  estimatedFontSize: number;
  originalFontSize?: number;
  pdfFontSizePt?: number;
  renderScale?: number;
  baselineY?: number;
  capHeightPx?: number;
  estimatedColor: string;
  estimatedBackgroundColor: string;
  fontFamily: string;
  rawFontName?: string;
  fontResourceKey?: string;
  isSubsetFont?: boolean;
  isEmbeddedFont?: boolean;
  similarFonts?: string[];
  fontIdentification?: FontIdentificationResult;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  underline?: boolean;
  styleRuns?: TextStyleRun[];
  originalFragments?: string[];
  originalTypography?: OriginalTypographySnapshot;
  hasOverflowWarning?: boolean;
  textAlign: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
  opacity: number;
  rotation: number;
  source: 'ocr' | 'pdf-native' | 'user';
  isEdited: boolean;
  isRestored: boolean;
}

export interface RestorationPatch {
  id: string;
  pageNumber: number;
  textId?: string;
  bbox: BoundingBox;
  expandedBbox: BoundingBox;
  patchDataUrl: string;
  methodUsed: 'solid' | 'textured' | 'external_ai';
  providerName: string;
  createdAt: number;
}

export interface PageHistorySnapshot {
  textItems: DetectedTextItem[];
  restorationPatches: RestorationPatch[];
  rotation: number;
}

export interface PageState {
  pageNumber: number;
  pageType: PdfPageContentType;
  docWidth: number;
  docHeight: number;
  pdfPointWidth: number;
  pdfPointHeight: number;
  rotation: number;
  hasNativeText: boolean;
  hasRasterImages: boolean;
  fonts: PdfFontResourceInfo[];
  baseImageDataUrl: string | null;
  thumbnailDataUrl: string | null;
  initialNativeItems: DetectedTextItem[];
  textItems: DetectedTextItem[];
  restorationPatches: RestorationPatch[];
  undoStack: PageHistorySnapshot[];
  redoStack: PageHistorySnapshot[];
  ocrLoaded: boolean;
  ocrLoading: boolean;
  ocrMode?: 'ocr' | 'pdf-native';
  ocrProvider?: string;
}

export interface DocumentSession {
  fileId: string;
  originalFilename: string;
  sanitizedFilename: string;
  format: SupportedInputFormat;
  documentType: PdfPageContentType;
  mimeType: string;
  sizeBytes: number;
  pageCount: number;
  fileUrl: string;
  title?: string;
  author?: string;
}

export interface ServerConfig {
  limits: {
    maxImageUploadMb: number;
    maxPdfUploadMb: number;
    maxPdfPages: number;
    maxImageDimensionPx: number;
    maxConcurrentRestorationJobs: number;
  };
  nativePdfSdk?: {
    preferredEngine: 'content_stream' | 'apryse' | 'nutrient';
    apryseConfigured: boolean;
    nutrientConfigured: boolean;
    activeEngine: 'content_stream' | 'apryse' | 'nutrient';
  };
  providers: {
    ocrDefault: 'tesseract' | 'google_vision';
    googleVisionAvailable: boolean;
    geminiStyleAvailable: boolean;
    inpaintDefault: 'auto' | 'solid' | 'textured' | 'external_ai';
    externalAiInpaintAvailable: boolean;
    externalAiInpaintProvider: string;
    whatFontIsAvailable?: boolean;
    googleFontsApiAvailable?: boolean;
    fontsourceAvailable?: boolean;
  };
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

export interface OnlineFontCandidate {
  family: string;
  category: 'sans-serif' | 'serif' | 'monospace' | 'display';
  similarityScore: number;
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
