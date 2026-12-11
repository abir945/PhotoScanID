import express from 'express';
import cors from 'cors';
import fs from 'fs';
import { config } from './config/env.js';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import { errorHandler } from './middleware/errorHandler.js';
import { apiRouter } from './routes/api.js';
import { getSession } from './services/tempStorage.js';

export const app = express();

app.use(
  cors({
    // In production, restrict to the configured client origin.
    // In development, allow all origins for DX convenience.
    origin:
      config.nodeEnv === 'production'
        ? config.clientOrigin
        : true,
    exposedHeaders: [
      'Content-Disposition',
      'X-Export-Width',
      'X-Export-Height',
      'X-Export-Page-Count',
      'X-Export-Mode',
    ],
  })
);

// Allow large JSON payloads for high-resolution rendered PDF page transfers during OCR/Export
app.use(express.json({ limit: '80mb' }));
app.use(express.urlencoded({ extended: true, limit: '80mb' }));

// Rate limiting on API routes
app.use('/api', apiRateLimiter, apiRouter);

// Serve immutable uploaded source files by fileId for PDF.js & Canvas preview
app.get('/files/:fileId', (req, res) => {
  const session = getSession(req.params.fileId);
  if (!session || !fs.existsSync(session.filePath)) {
    res.status(404).json({ error: 'File not found or session expired.' });
    return;
  }
  res.setHeader('Content-Type', session.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=1800');
  const stream = fs.createReadStream(session.filePath);
  stream.pipe(res);
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use(errorHandler);

const isTestExecution =
  process.env.NODE_ENV === 'test' ||
  process.argv.some((arg) => arg.includes('e2e-verification'));

if (!isTestExecution) {
  app.listen(config.port, () => {
    console.log(`[PhoText AI Server] Listening on http://localhost:${config.port}`);
  });
}

