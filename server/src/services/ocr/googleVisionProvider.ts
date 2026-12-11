import sharp from 'sharp';
import crypto from 'crypto';
import { IOcrProvider, OcrOptions, OcrResult } from './ocrProvider.js';
import { config } from '../../config/env.js';
import { HttpError } from '../../middleware/upload.js';
import { DetectedTextItem } from '../../types/index.js';
import {
  analyzeRegionStyleLocal,
  harmonizePageScannedTypography,
} from '../style/styleAnalyzer.js';
import { TypographyPreservationService } from '../typography/typographyEngine.js';

export class GoogleVisionOcrProvider implements IOcrProvider {
  readonly name = 'google_vision' as const;

  async detectText(imageBuffer: Buffer, options: OcrOptions): Promise<OcrResult> {
    if (!config.ocr.googleCloudVisionApiKey) {
      throw new HttpError(
        400,
        'Google Cloud Vision OCR provider is selected, but GOOGLE_CLOUD_VISION_API_KEY is not configured in server environment variables.',
        'MISSING_GOOGLE_VISION_KEY'
      );
    }

    const pageNumber = options.pageNumber || 1;
    const lang = options.language || config.ocr.defaultLang || 'en';
    const meta = await sharp(imageBuffer).metadata();
    const origWidth = meta.width || 800;
    const origHeight = meta.height || 600;

    const pngBuffer = await sharp(imageBuffer).png().toBuffer();
    const endpoint = `https://vision.googleapis.com/v1/images:annotate?key=${config.ocr.googleCloudVisionApiKey}`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            image: { content: pngBuffer.toString('base64') },
            features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
            imageContext: { languageHints: [lang] },
          },
        ],
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new HttpError(
        502,
        `Google Cloud Vision API error (${response.status}): ${errText}`,
        'GOOGLE_VISION_API_ERROR'
      );
    }

    const json = (await response.json()) as {
      responses?: Array<{
        fullTextAnnotation?: {
          pages?: Array<{
            blocks?: Array<{
              paragraphs?: Array<{
                confidence?: number;
                boundingBox?: { vertices?: Array<{ x?: number; y?: number }> };
                words?: Array<{
                  symbols?: Array<{ text?: string; property?: { detectedBreak?: { type?: string } } }>;
                }>;
              }>;
            }>;
          }>;
        };
      }>;
    };

    const textItems: DetectedTextItem[] = [];
    const pages = json.responses?.[0]?.fullTextAnnotation?.pages || [];

    for (const page of pages) {
      for (const block of page.blocks || []) {
        for (const para of block.paragraphs || []) {
          let paraText = '';
          for (const word of para.words || []) {
            for (const sym of word.symbols || []) {
              paraText += sym.text || '';
              const breakType = sym.property?.detectedBreak?.type;
              if (breakType === 'SPACE' || breakType === 'SURE_SPACE') {
                paraText += ' ';
              } else if (breakType === 'EOL_SURE_SPACE' || breakType === 'LINE_BREAK') {
                paraText += ' ';
              }
            }
          }
          const cleaned = paraText.trim();
          if (!cleaned) continue;

          const verts = para.boundingBox?.vertices || [];
          const xs = verts.map((v) => v.x ?? 0);
          const ys = verts.map((v) => v.y ?? 0);
          const x0 = Math.max(0, Math.min(...xs));
          const y0 = Math.max(0, Math.min(...ys));
          const x1 = Math.min(origWidth, Math.max(...xs));
          const y1 = Math.min(origHeight, Math.max(...ys));
          const width = Math.max(4, x1 - x0);
          const height = Math.max(8, y1 - y0);

          const bbox = { x: x0, y: y0, width, height };
          const style = await analyzeRegionStyleLocal(imageBuffer, bbox, 1, cleaned);
          const topY = TypographyPreservationService.computeTopYFromBaseline(
            style.baselineY,
            style.estimatedFontSize
          );

          const item: DetectedTextItem = {
            id: `gvision-${pageNumber}-${crypto.randomUUID().slice(0, 8)}`,
            originalText: cleaned,
            text: cleaned,
            bbox,
            x: x0,
            y: topY,
            width,
            height,
            confidence: Math.round((para.confidence ?? 0.95) * 1000) / 10,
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
            fontWeight: style.fontWeight,
            fontStyle: style.fontStyle,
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
      }
    }

    harmonizePageScannedTypography(textItems);

    return {
      provider: 'google_vision',
      language: lang,
      pageNumber,
      imageWidth: origWidth,
      imageHeight: origHeight,
      textItems,
    };
  }
}
