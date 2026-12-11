import sharp from 'sharp';
import { config } from '../../config/env.js';
import { HttpError } from '../../middleware/upload.js';

export interface ExternalAiInpaintResult {
  repairedPngBuffer: Buffer;
  providerName: string;
}

export function isExternalAiInpaintConfigured(): boolean {
  return Boolean(
    config.inpaint.externalProvider !== 'none' &&
      config.inpaint.externalApiKey &&
      (config.inpaint.externalApiUrl ||
        config.inpaint.externalProvider === 'openai' ||
        config.inpaint.externalProvider === 'stability')
  );
}

/**
 * Calls an external AI Inpainting provider (Stability AI Inpaint, OpenAI Image Edit, or Custom REST endpoint)
 * with the cropped image and binary mask PNG.
 */
export async function runExternalAiInpainting(
  cropPngBuffer: Buffer,
  maskUint8: Uint8Array,
  width: number,
  height: number
): Promise<ExternalAiInpaintResult> {
  if (!isExternalAiInpaintConfigured()) {
    throw new HttpError(
      400,
      'External AI Inpainting provider is not configured. Set EXTERNAL_INPAINT_PROVIDER, EXTERNAL_INPAINT_API_KEY (and optional EXTERNAL_INPAINT_API_URL) in server .env, or use "auto" / "textured" / "solid" restoration modes.',
      'EXTERNAL_INPAINT_NOT_CONFIGURED'
    );
  }

  // Build white-on-black mask PNG for Stability/Custom or transparent-hole PNG for OpenAI
  const maskRgba = Buffer.alloc(width * height * 4);
  const openAiHoleRgba = Buffer.from(
    await sharp(cropPngBuffer).ensureAlpha().raw().toBuffer()
  );

  for (let i = 0; i < width * height; i++) {
    const isMasked = maskUint8[i] === 1;
    const idx = i * 4;
    const val = isMasked ? 255 : 0;
    maskRgba[idx] = val;
    maskRgba[idx + 1] = val;
    maskRgba[idx + 2] = val;
    maskRgba[idx + 3] = 255;

    if (isMasked) {
      openAiHoleRgba[idx + 3] = 0; // Transparent alpha where OpenAI should inpaint
    }
  }

  const maskPngBuffer = await sharp(maskRgba, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();

  if (config.inpaint.externalProvider === 'stability') {
    const endpoint =
      config.inpaint.externalApiUrl ||
      'https://api.stability.ai/v2beta/stable-image/edit/inpaint';

    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(cropPngBuffer)], { type: 'image/png' }), 'image.png');
    form.append('mask', new Blob([new Uint8Array(maskPngBuffer)], { type: 'image/png' }), 'mask.png');
    form.append('prompt', 'clean seamless background texture without any text or letters');
    form.append('output_format', 'png');

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.inpaint.externalApiKey}`,
        Accept: 'image/*',
      },
      body: form,
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new HttpError(
        502,
        `Stability AI Inpainting failed (${response.status}): ${errText}`,
        'EXTERNAL_INPAINT_API_ERROR'
      );
    }

    const arrayBuf = await response.arrayBuffer();
    const resizedBack = await sharp(Buffer.from(arrayBuf))
      .resize(width, height, { fit: 'fill' })
      .png()
      .toBuffer();

    return {
      repairedPngBuffer: resizedBack,
      providerName: 'Stability AI Inpaint API',
    };
  }

  if (config.inpaint.externalProvider === 'openai') {
    const endpoint =
      config.inpaint.externalApiUrl || 'https://api.openai.com/v1/images/edits';
    const holePng = await sharp(openAiHoleRgba, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer();

    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(holePng)], { type: 'image/png' }), 'image.png');
    form.append('prompt', 'Restore the background seamlessly with no text');
    form.append('n', '1');
    form.append('response_format', 'b64_json');

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.inpaint.externalApiKey}`,
      },
      body: form,
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new HttpError(
        502,
        `OpenAI Image Edit API failed (${response.status}): ${errText}`,
        'EXTERNAL_INPAINT_API_ERROR'
      );
    }

    const json = (await response.json()) as { data?: Array<{ b64_json?: string }> };
    const b64 = json.data?.[0]?.b64_json;
    if (!b64) {
      throw new HttpError(502, 'OpenAI Image Edit returned empty image payload.', 'EXTERNAL_INPAINT_EMPTY');
    }

    const resizedBack = await sharp(Buffer.from(b64, 'base64'))
      .resize(width, height, { fit: 'fill' })
      .png()
      .toBuffer();

    return {
      repairedPngBuffer: resizedBack,
      providerName: 'OpenAI Images Edits API',
    };
  }

  // Custom JSON endpoint
  const response = await fetch(config.inpaint.externalApiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.inpaint.externalApiKey}`,
    },
    body: JSON.stringify({
      imageBase64: cropPngBuffer.toString('base64'),
      maskBase64: maskPngBuffer.toString('base64'),
      width,
      height,
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new HttpError(
      502,
      `External Inpaint API failed (${response.status}): ${errText}`,
      'EXTERNAL_INPAINT_API_ERROR'
    );
  }

  const json = (await response.json()) as { imageBase64?: string };
  if (!json.imageBase64) {
    throw new HttpError(502, 'External Inpaint API did not return imageBase64.', 'EXTERNAL_INPAINT_INVALID_RESPONSE');
  }

  const resizedBack = await sharp(Buffer.from(json.imageBase64, 'base64'))
    .resize(width, height, { fit: 'fill' })
    .png()
    .toBuffer();

  return {
    repairedPngBuffer: resizedBack,
    providerName: 'Custom External AI Inpainting Provider',
  };
}
