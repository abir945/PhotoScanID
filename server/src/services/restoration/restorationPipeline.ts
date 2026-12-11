import sharp from 'sharp';
import crypto from 'crypto';
import { BoundingBox, RestorationPatch } from '../../types/index.js';
import { buildAndDilateTextMask, runLocalInpainting } from './localInpaintProvider.js';
import { isExternalAiInpaintConfigured, runExternalAiInpainting } from './externalAiInpaintProvider.js';

export interface RestorationPipelineOptions {
  imageBuffer: Buffer;
  bbox: BoundingBox;
  pageNumber?: number;
  textId?: string;
  mode?: 'auto' | 'solid' | 'textured' | 'external_ai';
  expandPx?: number;
  dilationRadius?: number;
}

/**
 * Full 7-Step Non-Destructive Background Restoration Pipeline:
 * 1. Select original text region (bbox).
 * 2. Extract padded context window and generate adaptive foreground mask.
 * 3. Expand and refine mask via morphological dilation.
 * 4. Route to requested or auto-selected restoration provider.
 * 5. Generate repaired background patch.
 * 6. Composite only masked pixels onto context window so unmasked borders remain 100% pixel-identical.
 * 7. Return non-destructive RestorationPatch metadata + data URL.
 */
export async function executeBackgroundRestoration(
  options: RestorationPipelineOptions
): Promise<RestorationPatch> {
  const {
    imageBuffer,
    bbox,
    pageNumber = 1,
    textId,
    mode = 'auto',
    expandPx = 8,
    dilationRadius = 3,
  } = options;

  const meta = await sharp(imageBuffer).metadata();
  const imgW = meta.width || 800;
  const imgH = meta.height || 600;

  // Step 1 & 2: Compute expanded region with context padding clamped to image bounds
  const pad = Math.max(4, Math.min(32, expandPx));
  const left = Math.max(0, Math.floor(bbox.x - pad));
  const top = Math.max(0, Math.floor(bbox.y - pad));
  const right = Math.min(imgW, Math.ceil(bbox.x + bbox.width + pad));
  const bottom = Math.min(imgH, Math.ceil(bbox.y + bbox.height + pad));
  const width = Math.max(4, right - left);
  const height = Math.max(4, bottom - top);

  const expandedBbox: BoundingBox = { x: left, y: top, width, height };

  const { data: rawRgba } = await sharp(imageBuffer)
    .extract({ left, top, width, height })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Step 2 & 3: Generate and dilate mask around the original text glyphs
  const { mask, bgStats } = buildAndDilateTextMask(
    rawRgba,
    width,
    height,
    pad,
    dilationRadius
  );

  // Step 4: Determine restoration strategy
  let targetMode: 'solid' | 'textured' | 'external_ai';
  if (mode === 'auto') {
    if (isExternalAiInpaintConfigured() && bgStats.stdDev > 18) {
      targetMode = 'external_ai';
    } else if (bgStats.stdDev > 3.5) {
      targetMode = 'textured';
    } else {
      targetMode = 'solid';
    }
  } else {
    targetMode = mode;
  }

  // Step 5: Generate repaired background
  let repairedPngBuffer: Buffer;
  let methodUsed: 'solid' | 'textured' | 'external_ai';
  let providerName: string;

  if (targetMode === 'external_ai') {
    const cropPngBuffer = await sharp(rawRgba, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer();

    const extRes = await runExternalAiInpainting(cropPngBuffer, mask, width, height);
    // Composite only masked region from external AI result onto original unmasked pixels
    const extRaw = await sharp(extRes.repairedPngBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer();

    const merged = Buffer.from(rawRgba);
    for (let i = 0; i < width * height; i++) {
      if (mask[i] === 1) {
        const idx = i * 4;
        merged[idx] = extRaw[idx];
        merged[idx + 1] = extRaw[idx + 1];
        merged[idx + 2] = extRaw[idx + 2];
        merged[idx + 3] = 255;
      }
    }

    repairedPngBuffer = await sharp(merged, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer();
    methodUsed = 'external_ai';
    providerName = extRes.providerName;
  } else {
    const localRes = await runLocalInpainting(
      rawRgba,
      mask,
      width,
      height,
      targetMode,
      bgStats
    );
    repairedPngBuffer = localRes.repairedPngBuffer;
    methodUsed = localRes.methodUsed;
    providerName = localRes.providerName;
  }

  // Step 6 & 7: Return non-destructive patch
  const patchDataUrl = `data:image/png;base64,${repairedPngBuffer.toString('base64')}`;

  return {
    id: `restore-${pageNumber}-${crypto.randomUUID().slice(0, 8)}`,
    pageNumber,
    textId,
    bbox,
    expandedBbox,
    patchDataUrl,
    methodUsed,
    providerName,
    createdAt: Date.now(),
  };
}

