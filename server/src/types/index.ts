import { PdfFontResourceInfo } from '../services/fontEngine.js';

export type SupportedInputFormat = 'jpg' | 'jpeg' | 'png' | 'webp' | 'pdf';
export type SupportedOutputFormat = 'png' | 'jpg' | 'pdf';
export type PdfPageContentType = 'native' | 'scanned' | 'hybrid';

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
  confidenceScore: number; // 0.0 - 1.0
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

export interface StoredDocumentSession {
  fileId: string;
  originalFilename: string;
  sanitizedFilename: string;
  mimeType: string;
  format: SupportedInputFormat;
  filePath: string;
  sizeBytes: number;
  createdAt: number;
  lastAccessedAt: number;
  width?: number;
  height?: number;
  pageCount: number;
  pagesMeta?: PdfPageMetadata[];
  initialNativeTextsByPage?: Record<number, DetectedTextItem[]>;
}

export interface PdfPageMetadata {
  pageNumber: number;         // 1-indexed
  pageType: PdfPageContentType; // 'native' | 'scanned' | 'hybrid'
  width: number;              // in PDF points (at rotation-adjusted viewport)
  height: number;             // in PDF points (at rotation-adjusted viewport)
  originalWidth: number;      // Raw MediaBox width in PDF points
  originalHeight: number;     // Raw MediaBox height in PDF points
  rotation: number;           // 0, 90, 180, 270
  hasNativeText: boolean;
  hasRasterImages: boolean;
  nativeTextCount: number;
  imageObjectCount: number;
  fonts: PdfFontResourceInfo[];
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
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

export interface PageEditState {
  pageNumber: number;
  docWidth: number;
  docHeight: number;
  rotation: number;
  baseImageUrl?: string;
  restorationPatches: RestorationPatch[];
  textItems: DetectedTextItem[];
}
