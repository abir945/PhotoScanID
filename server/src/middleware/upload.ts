import multer from 'multer';
import path from 'path';
import fs from 'fs/promises';
import { fileTypeFromBuffer } from 'file-type';
import { getTempDir, generateFileId, sanitizeFilename } from '../services/tempStorage.js';
import { config } from '../config/env.js';
import { SupportedInputFormat } from '../types/index.js';

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getTempDir());
  },
  filename: (_req, file, cb) => {
    const id = generateFileId();
    const ext = path.extname( sanitizeFilename(file.originalname) ).toLowerCase();
    cb(null, `${id}${ext}`);
  },
});

export const uploadMiddleware = multer({
  storage,
  limits: {
    // Use the larger of image and PDF max bytes; fine-grained per-type check happens immediately after upload
    fileSize: Math.max(config.limits.maxImageUploadBytes, config.limits.maxPdfUploadBytes),
    files: 1,
  },
});

export interface ValidatedFileInfo {
  format: SupportedInputFormat;
  mimeType: string;
}

const ALLOWED_MIMES: Record<string, SupportedInputFormat> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

export async function validateUploadedFileContent(
  filePath: string,
  originalName: string,
  sizeBytes: number
): Promise<ValidatedFileInfo> {
  if (sizeBytes === 0) {
    throw new HttpError(400, 'Uploaded file is empty.', 'EMPTY_FILE');
  }

  // Read first 4100 bytes for magic-byte inspection
  const handle = await fs.open(filePath, 'r');
  let headerBuffer: Buffer;
  try {
    headerBuffer = Buffer.alloc(Math.min(4100, sizeBytes));
    await handle.read(headerBuffer, 0, headerBuffer.length, 0);
  } finally {
    await handle.close();
  }

  const detected = await fileTypeFromBuffer(headerBuffer);
  let mimeType = detected?.mime || '';

  // Also check explicit %PDF- magic header if file-type did not match
  if (!mimeType && headerBuffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    mimeType = 'application/pdf';
  }

  const mappedFormat = ALLOWED_MIMES[mimeType];
  if (!mappedFormat) {
    throw new HttpError(
      400,
      `Unsupported or invalid file content (detected: ${mimeType || 'unknown'}). Allowed formats: JPG, JPEG, PNG, WEBP, PDF.`,
      'INVALID_FILE_TYPE'
    );
  }

  const ext = path.extname(originalName).toLowerCase().replace('.', '');
  const format: SupportedInputFormat =
    mappedFormat === 'jpg' && ext === 'jpeg' ? 'jpeg' : mappedFormat;

  // Enforce specific size limit for Images vs PDFs
  if (format === 'pdf') {
    if (sizeBytes > config.limits.maxPdfUploadBytes) {
      throw new HttpError(
        413,
        `PDF exceeds maximum allowed size of ${config.limits.maxPdfUploadMb} MB.`,
        'PDF_TOO_LARGE'
      );
    }
  } else {
    if (sizeBytes > config.limits.maxImageUploadBytes) {
      throw new HttpError(
        413,
        `Image exceeds maximum allowed size of ${config.limits.maxImageUploadMb} MB.`,
        'IMAGE_TOO_LARGE'
      );
    }
  }

  return { format, mimeType };
}

export class HttpError extends Error {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(statusCode: number, message: string, code = 'ERROR', details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

