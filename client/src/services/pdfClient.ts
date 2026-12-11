import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';

// Configure PDF.js worker using Vite's static asset URL resolver
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

let activePdfProxy: { fileId: string; doc: PDFDocumentProxy } | null = null;

export const PDF_DOCUMENT_RENDER_SCALE = 1.5;
export const PDF_THUMBNAIL_RENDER_SCALE = 0.24;

export async function loadPdfDocumentProxy(
  fileId: string,
  fileUrl: string
): Promise<PDFDocumentProxy> {
  if (activePdfProxy && activePdfProxy.fileId === fileId) {
    return activePdfProxy.doc;
  }

  if (activePdfProxy) {
    try {
      await activePdfProxy.doc.destroy();
    } catch {
      // Ignore
    }
    activePdfProxy = null;
  }

  const loadingTask = pdfjsLib.getDocument({
    url: fileUrl,
    // The CDN URL pinned to the same pdfjs-dist version installed in package.json.
    // Falls back gracefully if offline (CMaps are optional for Latin text).
    cMapUrl: 'https://unpkg.com/pdfjs-dist@4.10.38/cmaps/',
    cMapPacked: true,
  });

  const doc = await loadingTask.promise;
  activePdfProxy = { fileId, doc };
  return doc;
}

export async function destroyActivePdfProxy(): Promise<void> {
  if (activePdfProxy) {
    try {
      await activePdfProxy.doc.destroy();
    } catch {
      // Ignore
    }
    activePdfProxy = null;
  }
}

export async function renderPdfPageToDataUrl(
  doc: PDFDocumentProxy,
  pageNumber: number,
  scale: number
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
  rotation: number;
}> {
  const page = await doc.getPage(pageNumber);
  const logicalViewport = page.getViewport({ scale });

  // Render full-page previews at high-DPI backing resolution (minimum 2x supersampling on top of scale)
  // while returning the logical document coordinate dimensions so preview text & graphics stay razor-sharp.
  const isThumbnail = scale < 0.5;
  const dpr =
    typeof window !== 'undefined' && window.devicePixelRatio
      ? Math.max(2, Math.min(3, window.devicePixelRatio))
      : 2;
  const backingMultiplier = isThumbnail ? 1 : dpr;
  const renderViewport = page.getViewport({ scale: scale * backingMultiplier });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(renderViewport.width));
  canvas.height = Math.max(1, Math.round(renderViewport.height));

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for PDF rendering.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport: renderViewport,
  }).promise;

  const dataUrl = canvas.toDataURL('image/png');

  // Clean up temporary canvas dimensions to free browser GPU/RAM immediately
  const width = Math.max(1, Math.round(logicalViewport.width));
  const height = Math.max(1, Math.round(logicalViewport.height));
  canvas.width = 0;
  canvas.height = 0;

  return {
    dataUrl,
    width,
    height,
    rotation: logicalViewport.rotation,
  };
}

