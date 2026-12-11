import {
  BoundingBox,
  DetectedTextItem,
  OnlineFontCandidate,
  OnlineFontDiscoveryRecord,
  PdfFontResourceInfo,
  PdfPageContentType,
  PdfPageMetadata,
  RestorationPatch,
  ServerConfig,
  SupportedInputFormat,
  WhatFontIsIdentificationResponse,
} from '../types/document';

export interface UploadResponse {
  fileId: string;
  originalFilename: string;
  sanitizedFilename: string;
  format: SupportedInputFormat;
  documentType?: PdfPageContentType;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  pageCount: number;
  title?: string;
  author?: string;
  pages?: PdfPageMetadata[];
  fileUrl: string;
}

async function handleJsonResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let errMessage = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) errMessage = data.error;
    } catch {
      // Ignore
    }
    throw new Error(errMessage);
  }
  return res.json() as Promise<T>;
}

export async function fetchServerConfig(): Promise<ServerConfig> {
  const res = await fetch('/api/config');
  return handleJsonResponse<ServerConfig>(res);
}

export async function uploadDocumentFile(file: File): Promise<UploadResponse> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/upload', {
    method: 'POST',
    body: form,
  });
  return handleJsonResponse<UploadResponse>(res);
}

export async function analyzeUploadedDocument(fileId: string): Promise<{
  fileId: string;
  format: SupportedInputFormat;
  documentType: PdfPageContentType;
  pageCount: number;
  pages: PdfPageMetadata[];
}> {
  const res = await fetch('/api/document/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId }),
  });
  return handleJsonResponse(res);
}

export async function fetchPdfInfo(fileId: string): Promise<{
  fileId: string;
  documentType: PdfPageContentType;
  pageCount: number;
  title?: string;
  author?: string;
  pages: PdfPageMetadata[];
}> {
  const res = await fetch('/api/pdf/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId }),
  });
  return handleJsonResponse(res);
}

export async function extractPdfNativeText(params: {
  fileId: string;
  pageNumber: number;
  scale?: number;
}): Promise<{
  fileId: string;
  pageNumber: number;
  docWidth: number;
  docHeight: number;
  pdfPointWidth: number;
  pdfPointHeight: number;
  rotation: number;
  fonts: PdfFontResourceInfo[];
  textItems: DetectedTextItem[];
}> {
  const res = await fetch('/api/pdf/extract-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse(res);
}

export async function runPageOcr(params: {
  fileId: string;
  pageNumber: number;
  language?: string;
  provider?: 'tesseract' | 'google_vision';
  forceOcr?: boolean;
  scale?: number;
  docWidth?: number;
  docHeight?: number;
  pageImageDataUrl?: string;
}): Promise<{
  fileId: string;
  pageNumber: number;
  pageType?: PdfPageContentType;
  mode: 'ocr' | 'pdf-native';
  provider: string;
  language: string;
  docWidth: number;
  docHeight: number;
  fonts?: PdfFontResourceInfo[];
  textItems: DetectedTextItem[];
}> {
  const res = await fetch('/api/ocr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse(res);
}

export async function analyzeTextRegionStyle(params: {
  fileId: string;
  pageNumber: number;
  bbox: BoundingBox;
  docWidth: number;
  docHeight: number;
  pageImageDataUrl?: string;
}): Promise<{
  style: {
    estimatedFontSize: number;
    estimatedColor: string;
    estimatedBackgroundColor: string;
    fontFamily: string;
    fontWeight: 'normal' | 'bold';
    fontStyle: 'normal' | 'italic';
    provider: 'sharp-local' | 'gemini-vision';
  };
}> {
  const res = await fetch('/api/analyze-style', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse(res);
}

export async function restoreTextBackground(params: {
  fileId: string;
  pageNumber: number;
  textId?: string;
  bbox: BoundingBox;
  docWidth: number;
  docHeight: number;
  mode?: 'auto' | 'solid' | 'textured' | 'external_ai';
  expandPx?: number;
  dilationRadius?: number;
  pageImageDataUrl?: string;
}): Promise<{
  fileId: string;
  pageNumber: number;
  patch: RestorationPatch;
}> {
  const res = await fetch('/api/restore-background', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse(res);
}

export interface ExportPagePayload {
  pageNumber: number;
  pageType?: PdfPageContentType;
  docWidth: number;
  docHeight: number;
  pdfPointWidth?: number;
  pdfPointHeight?: number;
  rotation?: number;
  pageImageDataUrl?: string;
  restorationPatches: RestorationPatch[];
  textItems: DetectedTextItem[];
}

export async function exportDocumentAsImage(params: {
  fileId: string;
  format: 'png' | 'jpg';
  quality?: number;
  scaleMultiplier?: number;
  preserveTransparency?: boolean;
  pages: ExportPagePayload[];
}): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch('/api/export/image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    let errMsg = `Image export failed (${res.status})`;
    try {
      const json = await res.json();
      if (json?.error) errMsg = json.error;
    } catch {
      // Ignore
    }
    throw new Error(errMsg);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename =
    match?.[1] ||
    (params.pages.length > 1
      ? `exported-pages.zip`
      : `exported-image.${params.format}`);
  const blob = await res.blob();
  return { blob, filename };
}

export async function exportDocumentAsPdf(params: {
  fileId: string;
  mode?: 'auto' | 'native' | 'flattened';
  scaleMultiplier?: number;
  imageFormat?: 'png' | 'jpg';
  jpgQuality?: number;
  pages: ExportPagePayload[];
}): Promise<{ blob: Blob; filename: string; exportModeUsed: string }> {
  const res = await fetch('/api/export/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    let errMsg = `PDF export failed (${res.status})`;
    try {
      const json = await res.json();
      if (json?.error) errMsg = json.error;
    } catch {
      // Ignore
    }
    throw new Error(errMsg);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] || 'exported-document.pdf';
  const exportModeUsed = res.headers.get('X-Export-Mode') || 'auto';
  const blob = await res.blob();
  return { blob, filename, exportModeUsed };
}

export async function discoverOnlineFont(params: {
  fontFamily: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
}): Promise<OnlineFontDiscoveryRecord> {
  const res = await fetch('/api/fonts/discover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse<OnlineFontDiscoveryRecord>(res);
}

export async function discoverOnlineFontVariants(fontFamily: string): Promise<{
  family: string;
  regular: OnlineFontDiscoveryRecord;
  bold: OnlineFontDiscoveryRecord;
  italic: OnlineFontDiscoveryRecord;
}> {
  const res = await fetch('/api/fonts/variants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fontFamily }),
  });
  return handleJsonResponse(res);
}

export async function searchOnlineFonts(params: {
  query?: string;
  category?: 'sans-serif' | 'serif' | 'monospace' | 'display';
  limit?: number;
}): Promise<{
  query: string;
  category?: string;
  count: number;
  candidates: OnlineFontCandidate[];
}> {
  const res = await fetch('/api/fonts/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse(res);
}

export async function identifyRegionFontOnline(params: {
  fileId: string;
  pageNumber: number;
  bbox: BoundingBox;
  docWidth?: number;
  docHeight?: number;
  pageImageDataUrl?: string;
  text?: string;
  mode?: 'fast' | 'pro';
  userConsentGranted: boolean;
}): Promise<WhatFontIsIdentificationResponse> {
  const res = await fetch('/api/fonts/identify-region', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return handleJsonResponse<WhatFontIsIdentificationResponse>(res);
}
