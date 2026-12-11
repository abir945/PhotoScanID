import sharp from 'sharp';

export interface LocalInpaintInput {
  cropBuffer: Buffer;
  maskBuffer: Uint8Array; // 1 = pixel to restore (masked text + dilated halo), 0 = known background pixel
  width: number;
  height: number;
  mode: 'solid' | 'textured';
}

export interface LocalInpaintOutput {
  repairedPngBuffer: Buffer;
  methodUsed: 'solid' | 'textured';
  providerName: string;
}

/**
 * Generates an adaptive binary mask of the text glyphs inside the crop region,
 * and morphologically dilates it to cover anti-aliased edges and JPEG artifacts.
 * Supports both opaque backgrounds (white, colored, dark, textured) and transparent PNGs (alpha < 128).
 */
export function buildAndDilateTextMask(
  rgba: Buffer,
  width: number,
  height: number,
  padPx: number,
  dilationRadius = 3
): { mask: Uint8Array; bgStats: { r: number; g: number; b: number; a: number; stdDev: number } } {
  const mask = new Uint8Array(width * height);

  // 1. Sample outer border ring (known background outside the text box)
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const borderA: number[] = [];
  const ringThickness = Math.max(2, padPx);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (
        x < ringThickness ||
        x >= width - ringThickness ||
        y < ringThickness ||
        y >= height - ringThickness
      ) {
        const idx = (y * width + x) * 4;
        borderR.push(rgba[idx]);
        borderG.push(rgba[idx + 1]);
        borderB.push(rgba[idx + 2]);
        borderA.push(rgba[idx + 3]);
      }
    }
  }

  const median = (arr: number[], fallback = 255) => {
    if (arr.length === 0) return fallback;
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  const bgR = median(borderR, 255);
  const bgG = median(borderG, 255);
  const bgB = median(borderB, 255);
  const bgA = median(borderA, 255);
  const isTransparentBg = bgA < 128;

  // Measure background texture variance (standard deviation in border ring)
  let varianceSum = 0;
  for (let i = 0; i < borderR.length; i++) {
    const dr = borderR[i] - bgR;
    const dg = borderG[i] - bgG;
    const db = borderB[i] - bgB;
    varianceSum += (dr * dr + dg * dg + db * db) / 3;
  }
  const stdDev = isTransparentBg
    ? 0
    : borderR.length > 0
      ? Math.sqrt(varianceSum / borderR.length)
      : 0;

  // Adaptive threshold based on background variance
  const colorThresholdSq = Math.max(400, Math.pow(Math.max(18, stdDev * 2.2), 2));

  // 2. Mark interior pixels that deviate from local background as text mask (1)
  let maskedCount = 0;
  const innerLeft = Math.max(1, ringThickness - 1);
  const innerTop = Math.max(1, ringThickness - 1);
  const innerRight = Math.min(width - 1, width - ringThickness + 1);
  const innerBottom = Math.min(height - 1, height - ringThickness + 1);

  for (let y = innerTop; y < innerBottom; y++) {
    for (let x = innerLeft; x < innerRight; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (isTransparentBg) {
        // On a transparent background, any pixel with non-trivial alpha is part of the text/anti-aliasing halo
        if (a > bgA + 15) {
          mask[y * width + x] = 1;
          maskedCount++;
        }
      } else {
        const dr = rgba[idx] - bgR;
        const dg = rgba[idx + 1] - bgG;
        const db = rgba[idx + 2] - bgB;
        const distSq = dr * dr + dg * dg + db * db;
        if (distSq >= colorThresholdSq) {
          mask[y * width + x] = 1;
          maskedCount++;
        }
      }
    }
  }

  // Fallback: if text contrast was extremely subtle, mask the entire inner text bounding box
  const innerArea = Math.max(1, (innerRight - innerLeft) * (innerBottom - innerTop));
  if (maskedCount < innerArea * 0.015) {
    for (let y = innerTop; y < innerBottom; y++) {
      for (let x = innerLeft; x < innerRight; x++) {
        mask[y * width + x] = 1;
      }
    }
  }

  // 3. Expand and refine mask via morphological dilation (radius = dilationRadius)
  const dilated = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] === 1) {
        for (let dy = -dilationRadius; dy <= dilationRadius; dy++) {
          for (let dx = -dilationRadius; dx <= dilationRadius; dx++) {
            if (dx * dx + dy * dy <= dilationRadius * dilationRadius + 1) {
              const nx = Math.min(width - 2, Math.max(1, x + dx));
              const ny = Math.min(height - 2, Math.max(1, y + dy));
              dilated[ny * width + nx] = 1;
            }
          }
        }
      }
    }
  }

  return {
    mask: dilated,
    bgStats: { r: bgR, g: bgG, b: bgB, a: bgA, stdDev },
  };
}

/**
 * Executes either Solid background restoration (clean bilinear + median fill with feathered seam,
 * preserving alpha transparency on transparent PNGs) or Textured background restoration
 * (Fast-Marching inward boundary propagation + harmonic diffusion + micro-grain texture synthesis).
 */
export async function runLocalInpainting(
  rgbaBuffer: Buffer,
  mask: Uint8Array,
  width: number,
  height: number,
  mode: 'solid' | 'textured',
  bgStats: { r: number; g: number; b: number; a?: number; stdDev: number }
): Promise<LocalInpaintOutput> {
  const out = Buffer.from(rgbaBuffer);
  const targetAlpha = bgStats.a ?? 255;

  if (mode === 'solid' || targetAlpha < 128) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (mask[y * width + x] === 1) {
          const idx = (y * width + x) * 4;
          out[idx] = bgStats.r;
          out[idx + 1] = bgStats.g;
          out[idx + 2] = bgStats.b;
          out[idx + 3] = targetAlpha;
        }
      }
    }

    if (targetAlpha >= 128) {
      // Light 1-pass border smoothing on opaque mask transitions
      smoothMaskTransitions(out, mask, width, height);
    }

    const png = await sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer();
    return {
      repairedPngBuffer: png,
      methodUsed: 'solid',
      providerName: 'Sharp Solid Color & Alpha-Preserving Feather Engine',
    };
  }

  // TEXTURED MODE:
  const known = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    known[i] = mask[i] === 0 ? 1 : 0;
  }

  const grainSamples: Array<[number, number, number]> = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (known[i] === 1) {
        const idx = i * 4;
        const nIdx = ((y - 1) * width + x) * 4;
        const sIdx = ((y + 1) * width + x) * 4;
        const wIdx = (y * width + (x - 1)) * 4;
        const eIdx = (y * width + (x + 1)) * 4;
        const avgR = (out[nIdx] + out[sIdx] + out[wIdx] + out[eIdx]) * 0.25;
        const avgG = (out[nIdx + 1] + out[sIdx + 1] + out[wIdx + 1] + out[eIdx + 1]) * 0.25;
        const avgB = (out[nIdx + 2] + out[sIdx + 2] + out[wIdx + 2] + out[eIdx + 2]) * 0.25;
        grainSamples.push([
          out[idx] - avgR,
          out[idx + 1] - avgG,
          out[idx + 2] - avgB,
        ]);
      }
    }
  }

  const radius = 3;
  let remaining = 0;
  for (let i = 0; i < mask.length; i++) {
    if (known[i] === 0) remaining++;
  }

  let safetyPasses = 0;
  const maxPeelPasses = Math.max(width, height) + 10;

  while (remaining > 0 && safetyPasses < maxPeelPasses) {
    safetyPasses++;
    const boundaryIndices: number[] = [];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (known[i] === 1) continue;
        const hasKnownNeighbor =
          (x > 0 && known[i - 1] === 1) ||
          (x < width - 1 && known[i + 1] === 1) ||
          (y > 0 && known[i - width] === 1) ||
          (y < height - 1 && known[i + width] === 1);
        if (hasKnownNeighbor) {
          boundaryIndices.push(i);
        }
      }
    }

    if (boundaryIndices.length === 0) {
      for (let i = 0; i < mask.length; i++) {
        if (known[i] === 0) {
          const idx = i * 4;
          out[idx] = bgStats.r;
          out[idx + 1] = bgStats.g;
          out[idx + 2] = bgStats.b;
          out[idx + 3] = targetAlpha;
          known[i] = 1;
        }
      }
      break;
    }

    for (const i of boundaryIndices) {
      const y = Math.floor(i / width);
      const x = i % width;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let weightSum = 0;

      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const ni = ny * width + nx;
          if (known[ni] === 1) {
            const distSq = dx * dx + dy * dy;
            const w = 1 / Math.max(1, distSq * Math.sqrt(distSq));
            const nIdx = ni * 4;
            sumR += out[nIdx] * w;
            sumG += out[nIdx + 1] * w;
            sumB += out[nIdx + 2] * w;
            weightSum += w;
          }
        }
      }

      const idx = i * 4;
      if (weightSum > 0) {
        out[idx] = Math.round(sumR / weightSum);
        out[idx + 1] = Math.round(sumG / weightSum);
        out[idx + 2] = Math.round(sumB / weightSum);
        out[idx + 3] = targetAlpha;
      } else {
        out[idx] = bgStats.r;
        out[idx + 1] = bgStats.g;
        out[idx + 2] = bgStats.b;
        out[idx + 3] = targetAlpha;
      }
    }

    for (const i of boundaryIndices) {
      known[i] = 1;
      remaining--;
    }
  }

  const temp = Buffer.from(out);
  const relaxationIterations = 18;
  for (let iter = 0; iter < relaxationIterations; iter++) {
    const src = iter % 2 === 0 ? out : temp;
    const dst = iter % 2 === 0 ? temp : out;

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        if (mask[i] === 0) continue;

        const idx = i * 4;
        const n = ((y - 1) * width + x) * 4;
        const s = ((y + 1) * width + x) * 4;
        const w = (y * width + (x - 1)) * 4;
        const e = (y * width + (x + 1)) * 4;
        const nw = ((y - 1) * width + (x - 1)) * 4;
        const ne = ((y - 1) * width + (x + 1)) * 4;
        const sw = ((y + 1) * width + (x - 1)) * 4;
        const se = ((y + 1) * width + (x + 1)) * 4;

        for (let c = 0; c < 3; c++) {
          const cardinal = (src[n + c] + src[s + c] + src[w + c] + src[e + c]) * 0.2;
          const diagonal = (src[nw + c] + src[ne + c] + src[sw + c] + src[se + c]) * 0.05;
          dst[idx + c] = Math.round(cardinal + diagonal);
        }
      }
    }
  }

  if (relaxationIterations % 2 === 1) {
    temp.copy(out);
  }

  if (grainSamples.length > 0 && bgStats.stdDev > 1.5) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        if (mask[i] === 0) continue;
        const sampleIdx = ((x * 73856093) ^ (y * 19349663)) >>> 0;
        const [gr, gg, gb] = grainSamples[sampleIdx % grainSamples.length];
        const idx = i * 4;
        out[idx] = Math.max(0, Math.min(255, Math.round(out[idx] + gr * 0.75)));
        out[idx + 1] = Math.max(0, Math.min(255, Math.round(out[idx + 1] + gg * 0.75)));
        out[idx + 2] = Math.max(0, Math.min(255, Math.round(out[idx + 2] + gb * 0.75)));
      }
    }
  }

  const png = await sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return {
    repairedPngBuffer: png,
    methodUsed: 'textured',
    providerName: 'Telea Fast-Marching & Harmonic Texture Inpainter',
  };
}

function smoothMaskTransitions(rgba: Buffer, mask: Uint8Array, width: number, height: number) {
  const copy = Buffer.from(rgba);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (mask[i] === 0) continue;
      if (
        mask[i - 1] === 0 ||
        mask[i + 1] === 0 ||
        mask[i - width] === 0 ||
        mask[i + width] === 0
      ) {
        const idx = i * 4;
        for (let c = 0; c < 3; c++) {
          const avg =
            (copy[((y - 1) * width + x) * 4 + c] +
              copy[((y + 1) * width + x) * 4 + c] +
              copy[(y * width + (x - 1)) * 4 + c] +
              copy[(y * width + (x + 1)) * 4 + c] +
              copy[idx + c]) /
            5;
          rgba[idx + c] = Math.round(avg);
        }
      }
    }
  }
}
