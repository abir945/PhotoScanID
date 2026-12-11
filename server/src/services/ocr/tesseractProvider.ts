import { createWorker, Worker } from 'tesseract.js';
import sharp from 'sharp';
import crypto from 'crypto';
import { IOcrProvider, OcrOptions, OcrResult } from './ocrProvider.js';
import { DetectedTextItem } from '../../types/index.js';
import {
  analyzeRegionStyleLocal,
  detectLineWordStyleRunsLocal,
  harmonizePageScannedTypography,
} from '../style/styleAnalyzer.js';
import { TypographyPreservationService } from '../typography/typographyEngine.js';
import { config } from '../../config/env.js';

const MAX_OCR_WORKING_DIM = 2800;
const MIN_OCR_WORKING_DIM = 700;

/**
 * Inspects whether an image buffer has a transparent background and, if so,
 * returns the optimal contrasting background hex color ('#ffffff' for dark text, '#111827' for light text)
 * so Tesseract OCR can read text on transparent PNG/WEBP images without altering the original imageBuffer.
 */
async function detectTransparentOcrFlattenBg(imageBuffer: Buffer): Promise<string | null> {
  try {
    const { data, info } = await sharp(imageBuffer)
      .resize(Math.min(200, 200), Math.min(200, 200), { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    let transparentCount = 0;
    let opaqueLumSum = 0;
    let opaqueCount = 0;
    const total = info.width * info.height;

    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      const a = data[idx + 3];
      if (a < 128) {
        transparentCount++;
      } else {
        const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        opaqueLumSum += lum;
        opaqueCount++;
      }
    }

    if (transparentCount > total * 0.15) {
      const avgLum = opaqueCount > 0 ? opaqueLumSum / opaqueCount : 30;
      return avgLum > 160 ? '#111827' : '#ffffff';
    }
  } catch {
    // Ignore
  }
  return null;
}

export class TesseractOcrProvider implements IOcrProvider {
  readonly name = 'tesseract' as const;
  private workerPromise: Promise<Worker> | null = null;
  private currentLang = 'eng';

  private async getWorker(lang: string): Promise<Worker> {
    if (!this.workerPromise || this.currentLang !== lang) {
      if (this.workerPromise) {
        try {
          const oldWorker = await this.workerPromise;
          await oldWorker.terminate();
        } catch {
          // Ignore
        }
      }
      this.currentLang = lang;
      this.workerPromise = createWorker(lang);
    }
    return this.workerPromise;
  }

  async detectText(imageBuffer: Buffer, options: OcrOptions): Promise<OcrResult> {
    const lang = options.language || config.ocr.defaultLang || 'eng';
    const pageNumber = options.pageNumber || 1;

    const meta = await sharp(imageBuffer).metadata();
    const origWidth = meta.width || 800;
    const origHeight = meta.height || 600;

    let scaleBack = 1.0;
    const maxDim = Math.max(origWidth, origHeight);

    if (maxDim > MAX_OCR_WORKING_DIM) {
      scaleBack = maxDim / MAX_OCR_WORKING_DIM;
    } else if (maxDim < MIN_OCR_WORKING_DIM) {
      // Upscale low-resolution images 2x for crisp OCR recognition while mapping coordinates back to 1x
      scaleBack = 0.5;
    }

    const flattenBg = await detectTransparentOcrFlattenBg(imageBuffer);
    let workingPipeline = sharp(imageBuffer);
    if (flattenBg) {
      workingPipeline = workingPipeline.flatten({ background: flattenBg });
    }
    if (scaleBack !== 1.0) {
      const resizedW = Math.max(16, Math.round(origWidth / scaleBack));
      const resizedH = Math.max(16, Math.round(origHeight / scaleBack));
      workingPipeline = workingPipeline.resize(resizedW, resizedH, {
        fit: 'fill',
        kernel: sharp.kernel.lanczos3,
      });
    }
    const workingBuffer = await workingPipeline.png().toBuffer();

    const worker = await this.getWorker(lang);
    const ret = await worker.recognize(workingBuffer);
    const data = ret.data;

    const rawLines = data.lines || [];
    const textItems: DetectedTextItem[] = [];

    for (const line of rawLines) {
      const cleanedText = (line.text || '').replace(/\r?\n/g, ' ').trim();
      if (!cleanedText) continue;

      const confidence =
        typeof line.confidence === 'number'
          ? Math.round(line.confidence * 10) / 10
          : 85;
      if (confidence < 25 && cleanedText.length < 2) continue;

      const nonEmptyWords = (line.words || []).filter(
        (w) => (w.text || '').trim().length > 0
      );
      const rawX0 =
        nonEmptyWords.length > 0
          ? Math.max(line.bbox.x0, nonEmptyWords[0].bbox.x0)
          : line.bbox.x0;
      const rawX1 =
        nonEmptyWords.length > 0
          ? Math.min(line.bbox.x1, nonEmptyWords[nonEmptyWords.length - 1].bbox.x1)
          : line.bbox.x1;

      const x0 = Math.max(0, Math.round(rawX0 * scaleBack * 10) / 10);
      const y0 = Math.max(0, Math.round(line.bbox.y0 * scaleBack * 10) / 10);
      const x1 = Math.min(origWidth, Math.round(rawX1 * scaleBack * 10) / 10);
      const y1 = Math.min(origHeight, Math.round(line.bbox.y1 * scaleBack * 10) / 10);

      const width = Math.max(4, Math.round((x1 - x0) * 10) / 10);
      const height = Math.max(8, Math.round((y1 - y0) * 10) / 10);

      const bbox = { x: x0, y: y0, width, height };

      // 1. Extract word-level mixed formatting first (e.g., "Date:" bold + " October 23, 2026" normal)
      const rawWords = (line.words || []).map((w) => ({
        text: w.text || '',
        bbox: w.bbox,
        isBold: (w as unknown as { is_bold?: boolean }).is_bold === true ? true : undefined,
      }));
      const wordRuns = await detectLineWordStyleRunsLocal(
        imageBuffer,
        cleanedText,
        rawWords,
        scaleBack
      );

      // 2. Analyze region glyph morphology, capHeight, baselineY, and font family calibration
      const style = await analyzeRegionStyleLocal(
        imageBuffer,
        bbox,
        1,
        cleanedText,
        rawWords,
        scaleBack,
        wordRuns.styleRuns
      );

      const finalWeight: 'normal' | 'bold' = wordRuns.styleRuns
        ? wordRuns.dominantWeight
        : wordRuns.allBold !== undefined
          ? wordRuns.allBold
            ? 'bold'
            : 'normal'
          : style.fontWeight;

      const enrichedRuns = wordRuns.styleRuns?.map((r) => ({
        ...r,
        fontFamily: style.fontFamily,
        fontSize: style.estimatedFontSize,
        color: style.estimatedColor,
      }));

      const topY = TypographyPreservationService.computeTopYFromBaseline(
        style.baselineY,
        style.estimatedFontSize
      );

      const item: DetectedTextItem = {
        id: `ocr-${pageNumber}-${crypto.randomUUID().slice(0, 8)}`,
        originalText: cleanedText,
        text: cleanedText,
        bbox,
        x: style.inkLeftX,
        y: topY,
        width: style.inkWidthPx,
        height,
        confidence,
        pageNumber,
        estimatedFontSize: style.estimatedFontSize,
        originalFontSize: style.estimatedFontSize,
        baselineY: style.baselineY,
        capHeightPx: style.capHeightPx,
        estimatedColor: style.estimatedColor,
        estimatedBackgroundColor: style.estimatedBackgroundColor,
        fontFamily: style.fontFamily,
        similarFonts: style.similarFonts,
        fontIdentification: style.fontIdentification,
        fontWeight: finalWeight,
        fontStyle: style.fontStyle,
        styleRuns: enrichedRuns,
        textAlign: 'left',
        letterSpacing: 0,
        lineHeight: 1.15,
        opacity: 1,
        rotation: 0,
        source: 'ocr',
        isEdited: false,
        isRestored: false,
      };
      item.originalTypography = TypographyPreservationService.createSnapshot(item);

      textItems.push(item);
    }

    // Harmonize body line font family and fontSize within (category, capHeight) clusters
    harmonizePageScannedTypography(textItems);

    return {
      provider: 'tesseract',
      language: lang,
      pageNumber,
      imageWidth: origWidth,
      imageHeight: origHeight,
      textItems,
    };
  }
}
