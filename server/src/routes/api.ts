import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { z } from 'zod';
import {
  uploadMiddleware,
  validateUploadedFileContent,
  HttpError,
} from '../middleware/upload.js';
import { restorationConcurrencyGuard } from '../middleware/rateLimiter.js';
import {
  registerSession,
  getSession,
  sanitizeFilename,
  getTempDir,
} from '../services/tempStorage.js';
import { inspectPdfFile, extractNativePdfPageText } from '../services/pdfService.js';
import { getOcrProvider } from '../services/ocr/ocrProvider.js';
import { analyzeTextStyle, analyzeRegionStyleLocal } from '../services/style/styleAnalyzer.js';
import { executeBackgroundRestoration } from '../services/restoration/restorationPipeline.js';
import { isExternalAiInpaintConfigured } from '../services/restoration/externalAiInpaintProvider.js';
import {
  renderPageToImageBuffer,
  renderMultiPageImageZip,
  PageCompositeInput,
} from '../services/export/imageExporter.js';
import { exportDocumentToPdf, PdfExportPageSpec } from '../services/export/pdfExporter.js';
import { config } from '../config/env.js';
import { BoundingBox, DetectedTextItem, RestorationPatch } from '../types/index.js';
import { ocrPixelsToSourcePixels } from '../utils/coordinates.js';
import { LICENSED_FONT_CATALOG } from '../services/fontEngine.js';
import {
  DiagnosticStage,
  OnlineFontDiscoveryService,
  TypographyPreservationService,
  TypographyValidationService,
} from '../services/typography/typographyEngine.js';

export const apiRouter = Router();

/** Reusable Zod type for a validated UUID-formatted session fileId */
const fileIdSchema = z.string().uuid('fileId must be a valid UUID.');

function dataUrlToBuffer(dataUrl: string): Buffer {
  // Guard against pathologically large inline data URLs (> 100 MB encoded)
  if (dataUrl.length > 140_000_000) {
    throw new HttpError(413, 'Inline image data URL exceeds maximum allowed size.', 'DATA_URL_TOO_LARGE');
  }
  const idx = dataUrl.indexOf('base64,');
  if (idx !== -1) {
    return Buffer.from(dataUrl.slice(idx + 7), 'base64');
  }
  return Buffer.from(dataUrl, 'base64');
}

function boxesOverlapSignificantly(a: BoundingBox, b: BoundingBox): boolean {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const intersection = xOverlap * yOverlap;
  if (intersection <= 0) return false;
  const minArea = Math.max(1, Math.min(a.width * a.height, b.width * b.height));
  return intersection / minArea > 0.3;
}

async function resolvePageImageBuffer(
  fileId: string,
  pageNumber: number,
  pageImageDataUrl?: string
): Promise<Buffer> {
  const session = getSession(fileId);
  if (!session) {
    throw new HttpError(
      404,
      'Document session not found or expired. Please re-upload the file.',
      'SESSION_NOT_FOUND'
    );
  }

  if (pageImageDataUrl) {
    const buf = dataUrlToBuffer(pageImageDataUrl);
    if (session.format === 'pdf') {
      const cachePath = path.join(getTempDir(), `${fileId}_page_${pageNumber}.png`);
      await fs.writeFile(cachePath, buf).catch(() => {});
    }
    return buf;
  }

  if (session.format !== 'pdf') {
    try {
      return await fs.readFile(session.filePath);
    } catch {
      throw new HttpError(
        404,
        'Source image file not found. The session may have expired; please re-upload.',
        'SOURCE_FILE_NOT_FOUND'
      );
    }
  }

  const cachePath = path.join(getTempDir(), `${fileId}_page_${pageNumber}.png`);
  try {
    return await fs.readFile(cachePath);
  } catch {
    throw new HttpError(
      400,
      `Full-page rendered image for PDF page ${pageNumber} is required for pixel-level OCR or background restoration.`,
      'PDF_PAGE_IMAGE_REQUIRED'
    );
  }
}

// GET /api/config — Public non-sensitive configuration, SDK status & font catalog
apiRouter.get('/config', (_req: Request, res: Response) => {
  res.json({
    limits: {
      maxImageUploadMb: config.limits.maxImageUploadMb,
      maxPdfUploadMb: config.limits.maxPdfUploadMb,
      maxPdfPages: config.limits.maxPdfPages,
      maxImageDimensionPx: config.limits.maxImageDimensionPx,
      maxConcurrentRestorationJobs: config.limits.maxConcurrentRestorationJobs,
    },
    nativePdfSdk: {
      preferredEngine: config.nativePdfSdk.preferredEngine,
      apryseConfigured: Boolean(config.nativePdfSdk.apryseLicenseKey),
      nutrientConfigured: Boolean(config.nativePdfSdk.nutrientLicenseKey),
      activeEngine:
        config.nativePdfSdk.preferredEngine === 'apryse' && config.nativePdfSdk.apryseLicenseKey
          ? 'apryse'
          : config.nativePdfSdk.preferredEngine === 'nutrient' && config.nativePdfSdk.nutrientLicenseKey
            ? 'nutrient'
            : 'content_stream',
    },
    providers: {
      ocrDefault: config.ocr.provider,
      googleVisionAvailable: Boolean(config.ocr.googleCloudVisionApiKey),
      geminiStyleAvailable: Boolean(config.gemini.apiKey),
      inpaintDefault: config.inpaint.defaultMode,
      externalAiInpaintAvailable: isExternalAiInpaintConfigured(),
      externalAiInpaintProvider: config.inpaint.externalProvider,
      whatFontIsAvailable: Boolean(config.fontDiscovery.whatFontIsApiKey),
      googleFontsApiAvailable: Boolean(config.fontDiscovery.googleFontsApiKey),
      fontsourceAvailable: true,
    },
    fonts: LICENSED_FONT_CATALOG.map((f) => ({
      family: f.family,
      category: f.category,
    })),
  });
});

// POST /api/upload — Upload & validate JPG, JPEG, PNG, WEBP, or PDF
apiRouter.post(
  '/upload',
  uploadMiddleware.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'No file uploaded. Please provide a valid image or PDF.', 'NO_FILE');
      }

      const filePath = req.file.path;
      const originalFilename = req.file.originalname || 'document';
      const sanitized = sanitizeFilename(originalFilename);
      const sizeBytes = req.file.size;

      let validated;
      try {
        validated = await validateUploadedFileContent(filePath, originalFilename, sizeBytes);
      } catch (err) {
        await fs.unlink(filePath).catch(() => {});
        throw err;
      }

      const fileId = path.basename(filePath, path.extname(filePath));

      if (validated.format === 'pdf') {
        let pdfInfo;
        try {
          pdfInfo = await inspectPdfFile(filePath);
        } catch (err) {
          await fs.unlink(filePath).catch(() => {});
          throw err;
        }

        const firstPage = pdfInfo.pages[0];
        registerSession({
          fileId,
          originalFilename,
          sanitizedFilename: sanitized,
          mimeType: validated.mimeType,
          format: 'pdf',
          filePath,
          sizeBytes,
          createdAt: Date.now(),
          lastAccessedAt: Date.now(),
          width: firstPage?.width || 612,
          height: firstPage?.height || 792,
          pageCount: pdfInfo.pageCount,
          pagesMeta: pdfInfo.pages,
          initialNativeTextsByPage: {},
        });

        res.json({
          fileId,
          originalFilename,
          sanitizedFilename: sanitized,
          format: 'pdf',
          documentType: pdfInfo.documentType,
          mimeType: validated.mimeType,
          sizeBytes,
          pageCount: pdfInfo.pageCount,
          title: pdfInfo.title,
          author: pdfInfo.author,
          pages: pdfInfo.pages,
          fileUrl: `/files/${fileId}`,
        });
        return;
      }

      let meta;
      try {
        meta = await sharp(filePath).metadata();
      } catch (err) {
        await fs.unlink(filePath).catch(() => {});
        throw new HttpError(400, 'Corrupted or unreadable image file.', 'CORRUPTED_IMAGE', err);
      }

      const width = meta.width || 0;
      const height = meta.height || 0;

      if (width <= 0 || height <= 0) {
        await fs.unlink(filePath).catch(() => {});
        throw new HttpError(400, 'Invalid image dimensions.', 'INVALID_IMAGE_DIMENSIONS');
      }

      if (
        width > config.limits.maxImageDimensionPx ||
        height > config.limits.maxImageDimensionPx
      ) {
        await fs.unlink(filePath).catch(() => {});
        throw new HttpError(
          400,
          `Image dimensions (${width}x${height}px) exceed maximum allowed limit of ${config.limits.maxImageDimensionPx}px.`,
          'IMAGE_DIMENSION_LIMIT_EXCEEDED'
        );
      }

      registerSession({
        fileId,
        originalFilename,
        sanitizedFilename: sanitized,
        mimeType: validated.mimeType,
        format: validated.format,
        filePath,
        sizeBytes,
        createdAt: Date.now(),
        lastAccessedAt: Date.now(),
        width,
        height,
        pageCount: 1,
        initialNativeTextsByPage: {},
      });

      res.json({
        fileId,
        originalFilename,
        sanitizedFilename: sanitized,
        format: validated.format,
        documentType: 'scanned',
        mimeType: validated.mimeType,
        sizeBytes,
        width,
        height,
        pageCount: 1,
        fileUrl: `/files/${fileId}`,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/document/analyze — Classify document & per-page content types (native, scanned, hybrid) and fonts
const analyzeDocSchema = z.object({
  fileId: fileIdSchema,
});

apiRouter.post('/document/analyze', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileId } = analyzeDocSchema.parse(req.body);
    const session = getSession(fileId);
    if (!session) {
      throw new HttpError(404, 'Document session not found.', 'SESSION_NOT_FOUND');
    }

    if (session.format !== 'pdf') {
      res.json({
        fileId,
        format: session.format,
        documentType: 'scanned',
        pageCount: 1,
        pages: [
          {
            pageNumber: 1,
            pageType: 'scanned',
            width: session.width || 800,
            height: session.height || 600,
            originalWidth: session.width || 800,
            originalHeight: session.height || 600,
            rotation: 0,
            hasNativeText: false,
            hasRasterImages: true,
            nativeTextCount: 0,
            imageObjectCount: 1,
            fonts: [],
          },
        ],
      });
      return;
    }

    const info = await inspectPdfFile(session.filePath);
    session.pagesMeta = info.pages;

    res.json({
      fileId,
      format: 'pdf',
      documentType: info.documentType,
      pageCount: info.pageCount,
      title: info.title,
      author: info.author,
      creator: info.creator,
      pages: info.pages,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/pdf/info — Extract PDF metadata, page count, dimensions, rotation & per-page classification
const pdfInfoSchema = z.object({
  fileId: fileIdSchema,
});

apiRouter.post('/pdf/info', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileId } = pdfInfoSchema.parse(req.body);
    const session = getSession(fileId);
    if (!session || session.format !== 'pdf') {
      throw new HttpError(404, 'PDF session not found.', 'PDF_SESSION_NOT_FOUND');
    }

    const info = await inspectPdfFile(session.filePath);
    session.pagesMeta = info.pages;

    res.json({
      fileId,
      originalFilename: session.originalFilename,
      documentType: info.documentType,
      pageCount: info.pageCount,
      title: info.title,
      author: info.author,
      creator: info.creator,
      pages: info.pages,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/pdf/extract-text — Dedicated Native PDF Text & Embedded Font Extractor
const pdfExtractTextSchema = z.object({
  fileId: fileIdSchema,
  pageNumber: z.number().int().min(1).optional().default(1),
  scale: z.number().min(0.2).max(5).optional().default(1.5),
});

apiRouter.post('/pdf/extract-text', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileId, pageNumber, scale } = pdfExtractTextSchema.parse(req.body);
    const session = getSession(fileId);
    if (!session || session.format !== 'pdf') {
      throw new HttpError(404, 'PDF session not found.', 'PDF_SESSION_NOT_FOUND');
    }

    const extracted = await extractNativePdfPageText(session.filePath, pageNumber, scale);
    if (!session.initialNativeTextsByPage) {
      session.initialNativeTextsByPage = {};
    }
    session.initialNativeTextsByPage[pageNumber] = extracted.textItems;

    res.json({
      fileId,
      pageNumber,
      docWidth: extracted.docWidth,
      docHeight: extracted.docHeight,
      pdfPointWidth: extracted.pdfPointWidth,
      pdfPointHeight: extracted.pdfPointHeight,
      rotation: extracted.rotation,
      fonts: extracted.fonts,
      textItems: extracted.textItems,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/pdf/render — Register/cache a full-page rendered PDF page & extract native PDF text
const pdfRenderSchema = z.object({
  fileId: fileIdSchema,
  pageNumber: z.number().int().min(1),
  scale: z.number().min(0.2).max(5).optional().default(1.5),
  renderedImageDataUrl: z.string().optional(),
});

apiRouter.post('/pdf/render', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileId, pageNumber, scale, renderedImageDataUrl } = pdfRenderSchema.parse(req.body);
    const session = getSession(fileId);
    if (!session || session.format !== 'pdf') {
      throw new HttpError(404, 'PDF session not found.', 'PDF_SESSION_NOT_FOUND');
    }

    if (renderedImageDataUrl) {
      const buf = dataUrlToBuffer(renderedImageDataUrl);
      const cachePath = path.join(getTempDir(), `${fileId}_page_${pageNumber}.png`);
      await fs.writeFile(cachePath, buf);
    }

    const nativeExtraction = await extractNativePdfPageText(
      session.filePath,
      pageNumber,
      scale
    );

    if (!session.initialNativeTextsByPage) {
      session.initialNativeTextsByPage = {};
    }
    session.initialNativeTextsByPage[pageNumber] = nativeExtraction.textItems;

    res.json({
      fileId,
      pageNumber,
      docWidth: nativeExtraction.docWidth,
      docHeight: nativeExtraction.docHeight,
      pdfPointWidth: nativeExtraction.pdfPointWidth,
      pdfPointHeight: nativeExtraction.pdfPointHeight,
      rotation: nativeExtraction.rotation,
      fonts: nativeExtraction.fonts,
      hasNativeText: nativeExtraction.textItems.length > 0,
      nativeTextItems: nativeExtraction.textItems,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/ocr — Unified Full-Page OCR, Native PDF Extraction & Hybrid Page Processor
const ocrSchema = z.object({
  fileId: fileIdSchema,
  pageNumber: z.number().int().min(1).optional().default(1),
  language: z.string().optional().default('eng'),
  provider: z.enum(['tesseract', 'google_vision']).optional(),
  forceOcr: z.boolean().optional().default(false),
  scale: z.number().min(0.25).max(4).optional(),
  docWidth: z.number().positive().optional(),
  docHeight: z.number().positive().optional(),
  pageImageDataUrl: z.string().optional(),
});

apiRouter.post('/ocr', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      fileId,
      pageNumber,
      language,
      provider,
      forceOcr,
      scale,
      docWidth,
      docHeight,
      pageImageDataUrl,
    } = ocrSchema.parse(req.body);

    const session = getSession(fileId);
    if (!session) {
      throw new HttpError(404, 'Document session not found.', 'SESSION_NOT_FOUND');
    }

    const pageMeta = session.pagesMeta?.find((p) => p.pageNumber === pageNumber);
    const pageType = pageMeta?.pageType || (session.format === 'pdf' ? 'native' : 'scanned');

    // Compute exact render scale for PDF pages so coordinates match the full page 100%
    let effectiveScale = scale || 1.5;
    if (session.format === 'pdf' && pageMeta && docWidth) {
      effectiveScale = docWidth / Math.max(1, pageMeta.width);
    } else if (session.format === 'pdf' && !scale) {
      effectiveScale = 1.0;
    }

    // CASE A: PDF with Native or Hybrid Text (when forceOcr is false)
    if (session.format === 'pdf' && !forceOcr) {
      const nativeResult = await extractNativePdfPageText(
        session.filePath,
        pageNumber,
        effectiveScale
      );

      if (!session.initialNativeTextsByPage) {
        session.initialNativeTextsByPage = {};
      }
      session.initialNativeTextsByPage[pageNumber] = nativeResult.textItems.map((t) => ({
        ...t,
        bbox: { ...t.bbox },
      }));

      if (nativeResult.textItems.length > 0) {
        let pageBuf: Buffer | null = null;
        if (pageImageDataUrl) {
          try {
            pageBuf = await resolvePageImageBuffer(fileId, pageNumber, pageImageDataUrl);
          } catch {
            pageBuf = null;
          }
        }

        // Enrich native text items with pixel-sampled foreground/background colors if rendered page image is available
        if (pageBuf) {
          try {
            const meta = await sharp(pageBuf).metadata();
            const imgScaleX = (meta.width || nativeResult.docWidth) / nativeResult.docWidth;
            const imgScaleY = (meta.height || nativeResult.docHeight) / nativeResult.docHeight;

            for (const item of nativeResult.textItems) {
              const scaledBbox = {
                x: item.x * imgScaleX,
                y: item.y * imgScaleY,
                width: item.width * imgScaleX,
                height: item.height * imgScaleY,
              };
              const style = await analyzeRegionStyleLocal(pageBuf, scaledBbox, 1);
              item.estimatedBackgroundColor = style.estimatedBackgroundColor;
              // Preserve exact PDF stream color (#000000 or explicit rg/g operator); only adopt pixel-sampled
              // foreground color if the PDF stream was default black AND pixel sample has significant chromatic saturation
              if (item.estimatedColor === '#000000' && style.estimatedColor !== '#111827') {
                const hex = style.estimatedColor.replace('#', '');
                const r = parseInt(hex.slice(0, 2), 16);
                const g = parseInt(hex.slice(2, 4), 16);
                const b = parseInt(hex.slice(4, 6), 16);
                const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                if (chroma > 35 || Math.min(r, g, b) > 110) {
                  item.estimatedColor = style.estimatedColor;
                  if (item.originalTypography) {
                    item.originalTypography.originalColor = style.estimatedColor;
                  }
                }
              }
            }
          } catch {
            // Keep default colors
          }
        }

        // If page is classified as HYBRID and we have the page image, also run OCR to detect text inside embedded images!
        if (pageType === 'hybrid' && pageBuf) {
          try {
            const ocrEngine = getOcrProvider(provider);
            const ocrResult = await ocrEngine.detectText(pageBuf, {
              language,
              pageNumber,
              providerOverride: provider,
            });

            const additionalOcrItems: DetectedTextItem[] = [];
            for (const ocrItem of ocrResult.textItems) {
              const mappedBox = ocrPixelsToSourcePixels(
                ocrItem.bbox,
                ocrResult.imageWidth,
                ocrResult.imageHeight,
                nativeResult.docWidth,
                nativeResult.docHeight
              );
              const normX = nativeResult.docWidth / Math.max(1, ocrResult.imageWidth);
              const normY = nativeResult.docHeight / Math.max(1, ocrResult.imageHeight);
              const scaledFontSize = Math.max(8, Math.round(ocrItem.estimatedFontSize * normY));
              const scaledBaselineY =
                ocrItem.baselineY !== undefined
                  ? Math.round(ocrItem.baselineY * normY * 10) / 10
                  : undefined;
              const scaledTopY =
                scaledBaselineY !== undefined
                  ? TypographyPreservationService.computeTopYFromBaseline(
                      scaledBaselineY,
                      scaledFontSize
                    )
                  : mappedBox.y;

              const candidate: DetectedTextItem = {
                ...ocrItem,
                bbox: mappedBox,
                x: Math.round(ocrItem.x * normX * 100) / 100,
                y: scaledTopY,
                width: Math.max(4, Math.round(ocrItem.width * normX * 100) / 100),
                height: mappedBox.height,
                estimatedFontSize: scaledFontSize,
                originalFontSize: scaledFontSize,
                baselineY: scaledBaselineY,
                capHeightPx:
                  ocrItem.capHeightPx !== undefined
                    ? Math.round(ocrItem.capHeightPx * normY * 10) / 10
                    : undefined,
                styleRuns: ocrItem.styleRuns?.map((r) => ({
                  ...r,
                  fontSize: r.fontSize
                    ? Math.max(8, Math.round(r.fontSize * normY))
                    : scaledFontSize,
                })),
              };
              candidate.originalTypography = TypographyPreservationService.createSnapshot(candidate);

              // Only keep OCR detections that do NOT overlap with existing native PDF text objects
              const overlapsNative = nativeResult.textItems.some((nat) =>
                boxesOverlapSignificantly(nat.bbox, candidate.bbox)
              );
              if (!overlapsNative) {
                additionalOcrItems.push(candidate);
              }
            }

            res.json({
              fileId,
              pageNumber,
              pageType: 'hybrid',
              mode: 'pdf-native',
              provider: `pdfjs-native+${ocrResult.provider}`,
              language,
              docWidth: nativeResult.docWidth,
              docHeight: nativeResult.docHeight,
              fonts: nativeResult.fonts,
              textItems: [...nativeResult.textItems, ...additionalOcrItems],
            });
            return;
          } catch {
            // Fall through to returning native items if hybrid OCR pass fails
          }
        }

        res.json({
          fileId,
          pageNumber,
          pageType: pageType === 'hybrid' ? 'hybrid' : 'native',
          mode: 'pdf-native',
          provider: 'pdfjs-native',
          language,
          docWidth: nativeResult.docWidth,
          docHeight: nativeResult.docHeight,
          fonts: nativeResult.fonts,
          textItems: nativeResult.textItems,
        });
        return;
      }
    }

    // CASE B: Scanned PDF Page or Image Document (Full-Page OCR)
    const imageBuffer = await resolvePageImageBuffer(fileId, pageNumber, pageImageDataUrl);
    const ocrEngine = getOcrProvider(provider);
    const ocrResult = await ocrEngine.detectText(imageBuffer, {
      language,
      pageNumber,
      providerOverride: provider,
    });

    // Determine target canonical full-page document dimensions
    let targetDocW = docWidth || ocrResult.imageWidth;
    let targetDocH = docHeight || ocrResult.imageHeight;

    if (session.format === 'pdf' && pageMeta && scale && !docWidth) {
      targetDocW = Math.round(pageMeta.width * scale * 100) / 100;
      targetDocH = Math.round(pageMeta.height * scale * 100) / 100;
    }

    const normX = targetDocW / Math.max(1, ocrResult.imageWidth);
    const normY = targetDocH / Math.max(1, ocrResult.imageHeight);
    if (
      Math.abs(targetDocW - ocrResult.imageWidth) > 1 ||
      Math.abs(targetDocH - ocrResult.imageHeight) > 1
    ) {
      for (const item of ocrResult.textItems) {
        const mapped = ocrPixelsToSourcePixels(
          item.bbox,
          ocrResult.imageWidth,
          ocrResult.imageHeight,
          targetDocW,
          targetDocH
        );
        item.x = Math.round(item.x * normX * 100) / 100;
        item.width = Math.max(4, Math.round(item.width * normX * 100) / 100);
        item.height = mapped.height;
        item.bbox = mapped;
        item.estimatedFontSize = Math.max(8, Math.round(item.estimatedFontSize * normY));
        item.originalFontSize = item.estimatedFontSize;
        if (item.capHeightPx !== undefined) {
          item.capHeightPx = Math.round(item.capHeightPx * normY * 10) / 10;
        }
        if (item.styleRuns && item.styleRuns.length > 0) {
          item.styleRuns = item.styleRuns.map((r) => ({
            ...r,
            fontSize: r.fontSize
              ? Math.max(8, Math.round(r.fontSize * normY))
              : item.estimatedFontSize,
          }));
        }
        if (item.baselineY !== undefined) {
          item.baselineY = Math.round(item.baselineY * normY * 10) / 10;
          item.y = TypographyPreservationService.computeTopYFromBaseline(
            item.baselineY,
            item.estimatedFontSize
          );
        } else {
          item.y = mapped.y;
        }
        item.originalTypography = TypographyPreservationService.createSnapshot(item);
      }
    }

    res.json({
      fileId,
      pageNumber,
      pageType: 'scanned',
      mode: 'ocr',
      provider: ocrResult.provider,
      language: ocrResult.language,
      docWidth: targetDocW,
      docHeight: targetDocH,
      fonts: pageMeta?.fonts || [],
      textItems: ocrResult.textItems,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/analyze-style — Analyze visual typography & color style of a text region
const analyzeStyleSchema = z.object({
  fileId: fileIdSchema,
  pageNumber: z.number().int().min(1).optional().default(1),
  bbox: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number().min(2),
    height: z.number().min(2),
  }),
  docWidth: z.number().positive().optional(),
  docHeight: z.number().positive().optional(),
  pageImageDataUrl: z.string().optional(),
});

apiRouter.post('/analyze-style', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileId, pageNumber, bbox, docWidth, docHeight, pageImageDataUrl } =
      analyzeStyleSchema.parse(req.body);

    const imageBuffer = await resolvePageImageBuffer(fileId, pageNumber, pageImageDataUrl);
    const meta = await sharp(imageBuffer).metadata();
    const imgW = meta.width || docWidth || 800;
    const imgH = meta.height || docHeight || 600;

    const scaleX = docWidth ? imgW / docWidth : 1;
    const scaleY = docHeight ? imgH / docHeight : 1;

    const pixelBbox = {
      x: bbox.x * scaleX,
      y: bbox.y * scaleY,
      width: bbox.width * scaleX,
      height: bbox.height * scaleY,
    };

    const style = await analyzeTextStyle(imageBuffer, pixelBbox, 1);
    style.estimatedFontSize = Math.max(8, Math.round(style.estimatedFontSize / scaleY));

    res.json({
      fileId,
      pageNumber,
      bbox,
      style,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/restore-background — Non-Destructive Background Restoration Pipeline
const restoreSchema = z.object({
  fileId: fileIdSchema,
  pageNumber: z.number().int().min(1).optional().default(1),
  textId: z.string().optional(),
  bbox: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number().min(2),
    height: z.number().min(2),
  }),
  docWidth: z.number().positive().optional(),
  docHeight: z.number().positive().optional(),
  mode: z.enum(['auto', 'solid', 'textured', 'external_ai']).optional().default('auto'),
  expandPx: z.number().min(2).max(32).optional().default(8),
  dilationRadius: z.number().min(1).max(10).optional().default(3),
  pageImageDataUrl: z.string().optional(),
});

apiRouter.post(
  '/restore-background',
  restorationConcurrencyGuard,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const {
        fileId,
        pageNumber,
        textId,
        bbox,
        docWidth,
        docHeight,
        mode,
        expandPx,
        dilationRadius,
        pageImageDataUrl,
      } = restoreSchema.parse(req.body);

      const imageBuffer = await resolvePageImageBuffer(fileId, pageNumber, pageImageDataUrl);
      const meta = await sharp(imageBuffer).metadata();
      const imgW = meta.width || docWidth || 800;
      const imgH = meta.height || docHeight || 600;

      const scaleX = docWidth ? imgW / docWidth : 1;
      const scaleY = docHeight ? imgH / docHeight : 1;

      const pixelBbox = {
        x: bbox.x * scaleX,
        y: bbox.y * scaleY,
        width: bbox.width * scaleX,
        height: bbox.height * scaleY,
      };

      const patch = await executeBackgroundRestoration({
        imageBuffer,
        bbox: pixelBbox,
        pageNumber,
        textId,
        mode,
        expandPx: Math.round(expandPx * Math.max(1, (scaleX + scaleY) / 2)),
        dilationRadius,
      });

      patch.bbox = bbox;
      patch.expandedBbox = {
        x: Math.round((patch.expandedBbox.x / scaleX) * 100) / 100,
        y: Math.round((patch.expandedBbox.y / scaleY) * 100) / 100,
        width: Math.round((patch.expandedBbox.width / scaleX) * 100) / 100,
        height: Math.round((patch.expandedBbox.height / scaleY) * 100) / 100,
      };

      res.json({
        fileId,
        pageNumber,
        patch,
      });
    } catch (err) {
      next(err);
    }
  }
);

const pageExportDataSchema = z.object({
  pageNumber: z.number().int().min(1),
  pageType: z.enum(['native', 'scanned', 'hybrid']).optional(),
  docWidth: z.number().positive(),
  docHeight: z.number().positive(),
  pdfPointWidth: z.number().positive().optional(),
  pdfPointHeight: z.number().positive().optional(),
  rotation: z.number().optional(),
  pageImageDataUrl: z.string().optional(),
  restorationPatches: z.array(z.any()).optional().default([]),
  textItems: z.array(z.any()).optional().default([]),
});

// POST /api/export/image — Export single image (.png/.jpg/.webp) or multi-page ZIP (.zip)
const exportImageSchema = z.object({
  fileId: fileIdSchema,
  format: z.enum(['png', 'jpg', 'webp']),
  quality: z.number().min(10).max(100).optional().default(92),
  scaleMultiplier: z.number().min(0.5).max(4).optional().default(1),
  preserveTransparency: z.boolean().optional().default(true),
  pages: z.array(pageExportDataSchema).min(1),
});

apiRouter.post('/export/image', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      fileId,
      format,
      quality,
      scaleMultiplier,
      preserveTransparency,
      pages,
    } = exportImageSchema.parse(req.body);

    const session = getSession(fileId);
    if (!session) {
      throw new HttpError(404, 'Document session not found.', 'SESSION_NOT_FOUND');
    }

    const compositeInputs: PageCompositeInput[] = [];
    for (const p of pages) {
      const baseBuffer = await resolvePageImageBuffer(
        fileId,
        p.pageNumber,
        p.pageImageDataUrl
      );
      compositeInputs.push({
        pageNumber: p.pageNumber,
        baseImageBuffer: baseBuffer,
        docWidth: p.docWidth,
        docHeight: p.docHeight,
        restorationPatches: (p.restorationPatches || []) as RestorationPatch[],
        textItems: (p.textItems || []) as DetectedTextItem[],
        initialNativeItems: session.initialNativeTextsByPage?.[p.pageNumber] || [],
      });
    }

    const baseName = session.sanitizedFilename.replace(/\.[^/.]+$/, '') || 'edited-document';

    if (compositeInputs.length === 1) {
      const single = await renderPageToImageBuffer(compositeInputs[0], {
        format,
        quality,
        scaleMultiplier,
        preserveTransparency,
      });

      const downloadName = `${baseName}.${single.extension}`;
      res.setHeader('Content-Type', single.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('X-Export-Width', String(single.width));
      res.setHeader('X-Export-Height', String(single.height));
      res.send(single.buffer);
      return;
    }

    const zipResult = await renderMultiPageImageZip(
      compositeInputs,
      { format, quality, scaleMultiplier, preserveTransparency },
      baseName
    );

    const zipName = `${baseName}-${format}-pages.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
    res.setHeader('X-Export-Page-Count', String(zipResult.pageCount));
    res.send(zipResult.zipBuffer);
  } catch (err) {
    next(err);
  }
});

// POST /api/export/pdf — Smart Dual-Engine PDF Export (Native Vector / Hybrid / Scanned / Flattened)
const exportPdfSchema = z.object({
  fileId: fileIdSchema,
  mode: z.enum(['auto', 'native', 'flattened']).optional().default('auto'),
  scaleMultiplier: z.number().min(1).max(4).optional().default(2),
  imageFormat: z.enum(['png', 'jpg']).optional().default('png'),
  jpgQuality: z.number().min(10).max(100).optional().default(92),
  pages: z.array(pageExportDataSchema).min(1),
});

apiRouter.post('/export/pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileId, mode, scaleMultiplier, imageFormat, jpgQuality, pages } =
      exportPdfSchema.parse(req.body);

    const session = getSession(fileId);
    if (!session) {
      throw new HttpError(404, 'Document session not found.', 'SESSION_NOT_FOUND');
    }

    const pdfPageSpecs: PdfExportPageSpec[] = [];
    for (const p of pages) {
      const sessionPageMeta = session.pagesMeta?.find(
        (m) => m.pageNumber === p.pageNumber
      );
      const pageType =
        p.pageType ||
        sessionPageMeta?.pageType ||
        (session.format === 'pdf' ? 'native' : 'scanned');

      let baseBuffer: Buffer | undefined;
      if (
        session.format !== 'pdf' ||
        pageType === 'scanned' ||
        mode === 'flattened' ||
        p.pageImageDataUrl
      ) {
        try {
          baseBuffer = await resolvePageImageBuffer(
            fileId,
            p.pageNumber,
            p.pageImageDataUrl
          );
        } catch {
          baseBuffer = undefined;
        }
      }

      // If initialNativeTextsByPage was not yet populated for this page (e.g. direct export), extract now
      let initialNativeItems = session.initialNativeTextsByPage?.[p.pageNumber];
      if (
        session.format === 'pdf' &&
        !initialNativeItems &&
        (pageType === 'native' || pageType === 'hybrid')
      ) {
        try {
          const scaleForPage = p.docWidth / Math.max(1, sessionPageMeta?.width || p.docWidth);
          const extracted = await extractNativePdfPageText(
            session.filePath,
            p.pageNumber,
            scaleForPage
          );
          initialNativeItems = extracted.textItems;
          if (!session.initialNativeTextsByPage) {
            session.initialNativeTextsByPage = {};
          }
          session.initialNativeTextsByPage[p.pageNumber] = initialNativeItems;
        } catch {
          initialNativeItems = [];
        }
      }

      pdfPageSpecs.push({
        pageNumber: p.pageNumber,
        pageType,
        baseImageBuffer: baseBuffer as Buffer,
        docWidth: p.docWidth,
        docHeight: p.docHeight,
        pdfPointWidth: p.pdfPointWidth || sessionPageMeta?.width || p.docWidth,
        pdfPointHeight: p.pdfPointHeight || sessionPageMeta?.height || p.docHeight,
        rotation: p.rotation ?? sessionPageMeta?.rotation ?? 0,
        restorationPatches: (p.restorationPatches || []) as RestorationPatch[],
        textItems: (p.textItems || []) as DetectedTextItem[],
        initialNativeItems: initialNativeItems || [],
      });
    }

    const result = await exportDocumentToPdf(pdfPageSpecs, {
      mode,
      scaleMultiplier,
      imageFormat,
      jpgQuality,
      sourcePdfFilePath: session.format === 'pdf' ? session.filePath : undefined,
    });

    const baseName = session.sanitizedFilename.replace(/\.[^/.]+$/, '') || 'edited-document';
    const downloadName = `${baseName}-edited.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('X-Export-Page-Count', String(result.pageCount));
    res.setHeader('X-Export-Mode', result.exportModeUsed);
    res.send(result.pdfBuffer);
  } catch (err) {
    next(err);
  }
});

// POST /api/fonts/discover — Discover & cache open-licensed online fonts (Google Fonts / Fontsource)
const discoverFontSchema = z.object({
  fontFamily: z.string().min(1),
  fontWeight: z.enum(['normal', 'bold']).optional().default('normal'),
  fontStyle: z.enum(['normal', 'italic']).optional().default('normal'),
});

apiRouter.post('/fonts/discover', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = discoverFontSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid font discovery request.', 'VALIDATION_ERROR');
    }
    const { fontFamily, fontWeight, fontStyle } = parsed.data;
    const record = await OnlineFontDiscoveryService.discoverAndCacheFont(
      fontFamily,
      fontWeight,
      fontStyle
    );
    res.json(record);
  } catch (err) {
    next(err);
  }
});

// POST /api/fonts/variants — Discover & cache Regular, Bold, and Italic variants for a font family
const discoverVariantsSchema = z.object({
  fontFamily: z.string().min(1),
});

apiRouter.post('/fonts/variants', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = discoverVariantsSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid font variants request.', 'VALIDATION_ERROR');
    }
    const variants = await OnlineFontDiscoveryService.discoverAndCacheFontVariants(
      parsed.data.fontFamily
    );
    res.json(variants);
  } catch (err) {
    next(err);
  }
});

// POST /api/fonts/search — Search supported online font repositories (Google Fonts & Fontsource)
const searchFontsSchema = z.object({
  query: z.string().optional().default(''),
  category: z.enum(['sans-serif', 'serif', 'monospace', 'display']).optional(),
  limit: z.number().int().min(1).max(25).optional().default(12),
});

apiRouter.post('/fonts/search', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = searchFontsSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid font search request.', 'VALIDATION_ERROR');
    }
    const candidates = await OnlineFontDiscoveryService.searchOnlineFonts(parsed.data);
    res.json({
      query: parsed.data.query,
      category: parsed.data.category,
      count: candidates.length,
      candidates,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/fonts/identify-region — Identify fonts from a high-quality image crop via WhatFontIs API + Visual Morphology
const identifyRegionFontSchema = z.object({
  fileId: fileIdSchema,
  pageNumber: z.number().int().min(1).optional().default(1),
  bbox: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number().min(2),
    height: z.number().min(2),
  }),
  docWidth: z.number().positive().optional(),
  docHeight: z.number().positive().optional(),
  pageImageDataUrl: z.string().optional(),
  text: z.string().optional().default('Sample Text'),
  mode: z.enum(['fast', 'pro']).optional().default('fast'),
  userConsentGranted: z.boolean().optional().default(false),
});

apiRouter.post(
  '/fonts/identify-region',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = identifyRegionFontSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid font identification request.', 'VALIDATION_ERROR');
      }
      const {
        fileId,
        pageNumber,
        bbox,
        docWidth,
        docHeight,
        pageImageDataUrl,
        text,
        mode,
        userConsentGranted,
      } = parsed.data;

      const imageBuffer = await resolvePageImageBuffer(fileId, pageNumber, pageImageDataUrl);
      const meta = await sharp(imageBuffer).metadata();
      const imgW = meta.width || docWidth || 800;
      const imgH = meta.height || docHeight || 600;

      const scaleX = docWidth ? imgW / docWidth : 1;
      const scaleY = docHeight ? imgH / docHeight : 1;

      const pixelBbox = {
        x: bbox.x * scaleX,
        y: bbox.y * scaleY,
        width: bbox.width * scaleX,
        height: bbox.height * scaleY,
      };

      const pad = 4;
      const cropLeft = Math.max(0, Math.min(imgW - 2, Math.floor(pixelBbox.x - pad)));
      const cropTop = Math.max(0, Math.min(imgH - 2, Math.floor(pixelBbox.y - pad)));
      const cropW = Math.max(4, Math.min(imgW - cropLeft, Math.ceil(pixelBbox.width + pad * 2)));
      const cropH = Math.max(4, Math.min(imgH - cropTop, Math.ceil(pixelBbox.height + pad * 2)));

      // Generate a high-quality upscaled PNG crop for accurate character shape recognition
      const upscaleFactor = cropH < 64 ? 2 : 1;
      const cropPngBuffer = await sharp(imageBuffer)
        .extract({ left: cropLeft, top: cropTop, width: cropW, height: cropH })
        .resize(cropW * upscaleFactor, cropH * upscaleFactor, { kernel: 'lanczos3' })
        .png()
        .toBuffer();

      const localStyle = await analyzeRegionStyleLocal(
        imageBuffer,
        pixelBbox,
        1,
        text,
        undefined,
        scaleY
      );

      const identification = await OnlineFontDiscoveryService.identifyFontFromImageCrop({
        cropPngBuffer,
        mode,
        userConsentGranted,
        metrics: localStyle.morphology,
        text,
      });

      res.json(identification);
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/typography/diagnostics — Generate structured before/after typography diagnostic report
const diagnosticsSchema = z.object({
  stage: z.enum([
    'BEFORE_SELECTION',
    'AFTER_SINGLE_CLICK',
    'AFTER_DESELECTION',
    'AFTER_DOUBLE_CLICK',
    'AFTER_TEXT_EDIT',
    'AFTER_EXPORT',
  ]),
  item: z.record(z.unknown()),
  scaleX: z.number().optional(),
  scaleY: z.number().optional(),
  visualReplacementActive: z.boolean().optional(),
});

apiRouter.post('/typography/diagnostics', (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = diagnosticsSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid diagnostics request.', 'VALIDATION_ERROR');
    }
    const { stage, item, scaleX, scaleY, visualReplacementActive } = parsed.data;
    const report = TypographyValidationService.buildStageReport(
      stage as DiagnosticStage,
      item as unknown as DetectedTextItem,
      { scaleX, scaleY, visualReplacementActive }
    );
    res.json(report);
  } catch (err) {
    next(err);
  }
});

