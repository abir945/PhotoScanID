import { DetectedTextItem } from '../../types/index.js';
import { config } from '../../config/env.js';
import { TesseractOcrProvider } from './tesseractProvider.js';
import { GoogleVisionOcrProvider } from './googleVisionProvider.js';

export interface OcrOptions {
  language?: string;
  pageNumber?: number;
  providerOverride?: 'tesseract' | 'google_vision';
}

export interface OcrResult {
  provider: 'tesseract' | 'google_vision';
  language: string;
  pageNumber: number;
  imageWidth: number;
  imageHeight: number;
  textItems: DetectedTextItem[];
}

export interface IOcrProvider {
  readonly name: 'tesseract' | 'google_vision';
  detectText(imageBuffer: Buffer, options: OcrOptions): Promise<OcrResult>;
}

const tesseractInstance = new TesseractOcrProvider();
const googleVisionInstance = new GoogleVisionOcrProvider();

export function getOcrProvider(override?: 'tesseract' | 'google_vision'): IOcrProvider {
  const chosen = override || config.ocr.provider;
  if (chosen === 'google_vision') {
    return googleVisionInstance;
  }
  return tesseractInstance;
}

