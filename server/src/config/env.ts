import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',

  limits: {
    maxImageUploadBytes: Number(process.env.MAX_IMAGE_UPLOAD_MB || 20) * 1024 * 1024,
    maxPdfUploadBytes: Number(process.env.MAX_PDF_UPLOAD_MB || 50) * 1024 * 1024,
    maxImageUploadMb: Number(process.env.MAX_IMAGE_UPLOAD_MB || 20),
    maxPdfUploadMb: Number(process.env.MAX_PDF_UPLOAD_MB || 50),
    maxPdfPages: Number(process.env.MAX_PDF_PAGES || 100),
    maxImageDimensionPx: Number(process.env.MAX_IMAGE_DIMENSION_PX || 12000),
    maxConcurrentRestorationJobs: Number(process.env.MAX_CONCURRENT_RESTORATION_JOBS || 2),
    tempFileTtlMinutes: Number(process.env.TEMP_FILE_TTL_MINUTES || 30),
  },

  nativePdfSdk: {
    preferredEngine: (process.env.NATIVE_PDF_ENGINE || 'content_stream') as
      | 'content_stream'
      | 'apryse'
      | 'nutrient',
    apryseLicenseKey: process.env.APRYSE_LICENSE_KEY || '',
    nutrientLicenseKey: process.env.NUTRIENT_LICENSE_KEY || '',
  },

  ocr: {
    provider: (process.env.OCR_PROVIDER || 'tesseract') as 'tesseract' | 'google_vision',
    defaultLang: process.env.OCR_DEFAULT_LANG || 'eng',
    googleCloudVisionApiKey: process.env.GOOGLE_CLOUD_VISION_API_KEY || '',
  },

  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  },

  inpaint: {
    defaultMode: (process.env.INPAINT_PROVIDER || 'auto') as 'auto' | 'solid' | 'textured' | 'external_ai',
    externalProvider: (process.env.EXTERNAL_INPAINT_PROVIDER || 'none') as 'none' | 'openai' | 'stability' | 'custom',
    externalApiUrl: process.env.EXTERNAL_INPAINT_API_URL || '',
    externalApiKey: process.env.EXTERNAL_INPAINT_API_KEY || '',
  },

  fontDiscovery: {
    whatFontIsApiKey: process.env.WHATFONTIS_API_KEY || '',
    whatFontIsApiUrl: process.env.WHATFONTIS_API_URL || 'https://www.whatfontis.com/api2/',
    googleFontsApiKey: process.env.GOOGLE_FONTS_API_KEY || '',
    fontsourceApiUrl: process.env.FONTSOURCE_API_URL || 'https://api.fontsource.org/v1/fonts',
  },
};
