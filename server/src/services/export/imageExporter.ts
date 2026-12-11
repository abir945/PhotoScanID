import sharp from 'sharp';
import JSZip from 'jszip';
import { DetectedTextItem, RestorationPatch } from '../../types/index.js';
import { config } from '../../config/env.js';
import { HttpError } from '../../middleware/upload.js';
import { executeBackgroundRestoration } from '../restoration/restorationPipeline.js';
import { FABRIC_BASELINE_OFFSET_RATIO } from '../../utils/coordinates.js';
import { OnlineFontDiscoveryService } from '../typography/typographyEngine.js';

export interface PageCompositeInput {
  pageNumber: number;
  baseImageBuffer: Buffer;
  docWidth: number;
  docHeight: number;
  restorationPatches: RestorationPatch[];
  textItems: DetectedTextItem[];
  initialNativeItems?: DetectedTextItem[];
  precompositedDataUrl?: string;
}

export interface ImageExportOptions {
  format: 'png' | 'jpg' | 'webp';
  quality?: number;         // 1..100 for JPG/WEBP
  scaleMultiplier?: number; // e.g., 1, 1.5, 2, 3
  preserveTransparency?: boolean;
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function dataUrlToBuffer(dataUrl: string): Buffer {
  const idx = dataUrl.indexOf('base64,');
  if (idx !== -1) {
    return Buffer.from(dataUrl.slice(idx + 7), 'base64');
  }
  return Buffer.from(dataUrl, 'base64');
}

/**
 * Builds an SVG overlay representing Layer 3 (all visible edited or newly added text items)
 * scaled to the target export dimensions, preserving mixed character-level `styleRuns`
 * (e.g., "Date:" bold + "October 24, 2026" normal).
 */
async function buildTextOverlaySvg(
  textItems: DetectedTextItem[],
  exportW: number,
  exportH: number,
  scaleX: number,
  scaleY: number
): Promise<Buffer | null> {
  const activeItems = textItems.filter(
    (item) =>
      item.text.trim().length > 0 &&
      (item.source === 'user' || item.isEdited || item.isRestored)
  );

  if (activeItems.length === 0) return null;

  // Discover and embed @font-face rules for any non-system online fonts used by active items
  const fontFaceRules: string[] = [];
  const requestedFontKeys = new Set<string>();
  for (const item of activeItems) {
    const families = new Set<string>([item.fontFamily || 'Arial']);
    const weights = new Set<'normal' | 'bold'>([item.fontWeight || 'normal']);
    const styles = new Set<'normal' | 'italic'>([item.fontStyle || 'normal']);
    if (item.styleRuns) {
      for (const r of item.styleRuns) {
        if (r.fontFamily) families.add(r.fontFamily);
        if (r.fontWeight) weights.add(r.fontWeight);
        if (r.fontStyle) styles.add(r.fontStyle);
      }
    }
    for (const fam of families) {
      for (const w of weights) {
        for (const s of styles) {
          const k = `${fam}:${w}:${s}`;
          if (requestedFontKeys.has(k)) continue;
          requestedFontKeys.add(k);
          try {
            const rec = await OnlineFontDiscoveryService.discoverAndCacheFont(fam, w, s, 1500);
            if (rec.cachedDataUrl && rec.format) {
              fontFaceRules.push(
                `@font-face { font-family: '${escapeXml(fam)}'; font-weight: ${w}; font-style: ${s}; src: url('${rec.cachedDataUrl}') format('${rec.format}'); }`
              );
            }
          } catch {
            // Continue with system fallback if offline
          }
        }
      }
    }
  }

  const elements: string[] = [];

  for (const item of activeItems) {
    const x = item.x * scaleX;
    const y = item.y * scaleY;
    const w = item.width * scaleX;
    const h = item.height * scaleY;
    const fontSize = Math.max(6, item.estimatedFontSize * scaleY);
    const lineHeightPx = fontSize * (item.lineHeight || 1.15);
    const letterSpacingPx = (item.letterSpacing || 0) * scaleX;
    const opacity = Math.max(0, Math.min(1, item.opacity ?? 1));
    const rotation = item.rotation || 0;

    const firstLineEnd = item.text.indexOf('\n') === -1 ? item.text.length : item.text.indexOf('\n');
    let maxFirstLineDocFontSize = item.estimatedFontSize;
    if (item.styleRuns && item.styleRuns.length > 0) {
      for (const r of item.styleRuns) {
        if (r.start < firstLineEnd && r.end > 0 && r.fontSize && r.fontSize > maxFirstLineDocFontSize) {
          maxFirstLineDocFontSize = r.fontSize;
        }
      }
    }
    const maxFirstLineExportFontSize = Math.max(6, maxFirstLineDocFontSize * scaleY);

    // Use exact baselineY when vertical position has not been manually dragged away from its baseline anchor
    const expectedTopY =
      item.baselineY !== undefined
        ? item.baselineY - maxFirstLineDocFontSize * FABRIC_BASELINE_OFFSET_RATIO
        : item.y;
    const expectedBaseTopY =
      item.baselineY !== undefined
        ? item.baselineY - item.estimatedFontSize * FABRIC_BASELINE_OFFSET_RATIO
        : item.y;
    const firstLineBaselineY =
      item.baselineY !== undefined &&
      (Math.abs(item.y - expectedTopY) <= 1.5 || Math.abs(item.y - expectedBaseTopY) <= 1.5)
        ? item.baselineY * scaleY
        : y + maxFirstLineExportFontSize * FABRIC_BASELINE_OFFSET_RATIO;

    let anchor: 'start' | 'middle' | 'end' = 'start';
    let textX = x;
    if (item.textAlign === 'center') {
      anchor = 'middle';
      textX = x + w / 2;
    } else if (item.textAlign === 'right') {
      anchor = 'end';
      textX = x + w;
    }

    let tspans = '';
    if (item.styleRuns && item.styleRuns.length > 0) {
      const lines = item.text.split('\n');
      let lineStartOffset = 0;
      const lineBlocks: string[] = [];

      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const rawLine = lines[lineIdx].replace(/\r$/, '');
        const lineEndOffset = lineStartOffset + rawLine.length;
        const lineY = firstLineBaselineY + lineIdx * lineHeightPx;

        let firstSpanOnLine = true;
        for (const run of item.styleRuns) {
          const segStart = Math.max(lineStartOffset, run.start);
          const segEnd = Math.min(lineEndOffset, run.end);
          if (segEnd <= segStart) continue;
          const slice = item.text.slice(segStart, segEnd).replace(/\r$/, '');
          if (!slice) continue;

          const weightAttr = ` font-weight="${(run.fontWeight || item.fontWeight) === 'bold' ? 'bold' : 'normal'}"`;
          const styleAttr = ` font-style="${(run.fontStyle || item.fontStyle) === 'italic' ? 'italic' : 'normal'}"`;
          const familyAttr =
            run.fontFamily && run.fontFamily !== item.fontFamily
              ? ` font-family="${escapeXml(run.fontFamily)}"`
              : '';
          const sizeAttr =
            run.fontSize && Math.abs(run.fontSize - item.estimatedFontSize) > 0.25
              ? ` font-size="${(run.fontSize * scaleY).toFixed(2)}"`
              : '';
          const fillAttr = run.color ? ` fill="${escapeXml(run.color)}"` : '';
          const decoAttr = run.underline ? ' text-decoration="underline"' : '';
          const posAttr = firstSpanOnLine
            ? ` x="${textX.toFixed(2)}" y="${lineY.toFixed(2)}"`
            : '';
          firstSpanOnLine = false;
          lineBlocks.push(
            `<tspan xml:space="preserve"${posAttr}${familyAttr}${sizeAttr}${weightAttr}${styleAttr}${fillAttr}${decoAttr}>${escapeXml(slice)}</tspan>`
          );
        }

        lineStartOffset += lines[lineIdx].length + 1;
      }

      tspans = lineBlocks.join('');
    } else {
      const lines = item.text.split(/\r?\n/);
      tspans = lines
        .map((line, idx) => {
          const lineY = firstLineBaselineY + idx * lineHeightPx;
          return `<tspan xml:space="preserve" x="${textX.toFixed(2)}" y="${lineY.toFixed(2)}">${escapeXml(line)}</tspan>`;
        })
        .join('');
    }

    const cx = x + w / 2;
    const cy = y + h / 2;
    const transformAttr =
      Math.abs(rotation) > 0.01
        ? ` transform="rotate(${rotation.toFixed(2)} ${cx.toFixed(2)} ${cy.toFixed(2)})"`
        : '';

    const textDeco = item.underline ? ' text-decoration="underline"' : '';
    const fallbackGeneric = /times|georgia|garamond|cambria|palatino|merriweather|serif/i.test(
      item.fontFamily || ''
    )
      ? 'serif'
      : /courier|mono|consol/i.test(item.fontFamily || '')
        ? 'monospace'
        : 'sans-serif';

    elements.push(
      `<g opacity="${opacity.toFixed(3)}"${transformAttr}>` +
        `<text xml:space="preserve" font-family="${escapeXml(item.fontFamily || 'Times New Roman')}, ${fallbackGeneric}" ` +
        `font-size="${fontSize.toFixed(2)}" ` +
        `font-weight="${item.fontWeight === 'bold' ? 'bold' : 'normal'}" ` +
        `font-style="${item.fontStyle === 'italic' ? 'italic' : 'normal'}" ` +
        `fill="${escapeXml(item.estimatedColor || '#000000')}" ` +
        `letter-spacing="${letterSpacingPx.toFixed(2)}"` +
        `${textDeco} ` +
        `text-anchor="${anchor}">${tspans}</text>` +
        `</g>`
    );
  }

  const defsBlock =
    fontFaceRules.length > 0 ? `<defs><style>${fontFaceRules.join('\n')}</style></defs>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${exportW}" height="${exportH}" viewBox="0 0 ${exportW} ${exportH}">${defsBlock}${elements.join('')}</svg>`;
  return Buffer.from(svg, 'utf-8');
}

/**
 * Renders a single page composite (Layer 1 Immutable Base + Layer 2 Restoration Patches + Layer 3 Editable Text)
 * into a high-resolution PNG or JPG buffer.
 */
export async function renderPageToImageBuffer(
  pageInput: PageCompositeInput,
  options: ImageExportOptions
): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  mimeType: string;
  extension: 'png' | 'jpg' | 'webp';
}> {
  const scale = Math.max(0.25, Math.min(4, options.scaleMultiplier || 1));
  const quality = Math.max(10, Math.min(100, Math.round(options.quality || 92)));

  const baseBuffer = pageInput.baseImageBuffer;
  const meta = await sharp(baseBuffer).metadata();
  const nativeW = meta.width || Math.round(pageInput.docWidth) || 800;
  const nativeH = meta.height || Math.round(pageInput.docHeight) || 600;

  const targetW = Math.min(
    config.limits.maxImageDimensionPx,
    Math.max(16, Math.round(nativeW * scale))
  );
  const targetH = Math.min(
    config.limits.maxImageDimensionPx,
    Math.max(16, Math.round(nativeH * scale))
  );

  const docW = pageInput.docWidth || nativeW;
  const docH = pageInput.docHeight || nativeH;
  const scaleX = targetW / docW;
  const scaleY = targetH / docH;
  const baseScaleX = nativeW / docW;
  const baseScaleY = nativeH / docH;

  const allPatches: RestorationPatch[] = [...(pageInput.restorationPatches || [])];
  const patchedTextIds = new Set(allPatches.map((p) => p.textId).filter(Boolean));

  for (const item of pageInput.textItems || []) {
    if (item.source !== 'user' && item.isEdited && !patchedTextIds.has(item.id)) {
      try {
        const autoPatch = await executeBackgroundRestoration({
          imageBuffer: baseBuffer,
          bbox: {
            x: item.bbox.x * baseScaleX,
            y: item.bbox.y * baseScaleY,
            width: item.bbox.width * baseScaleX,
            height: item.bbox.height * baseScaleY,
          },
          pageNumber: pageInput.pageNumber,
          textId: item.id,
          mode: 'auto',
          expandPx: 6,
          dilationRadius: 3,
        });
        autoPatch.expandedBbox = {
          x: autoPatch.expandedBbox.x / baseScaleX,
          y: autoPatch.expandedBbox.y / baseScaleY,
          width: autoPatch.expandedBbox.width / baseScaleX,
          height: autoPatch.expandedBbox.height / baseScaleY,
        };
        allPatches.push(autoPatch);
        patchedTextIds.add(item.id);
      } catch {
        // Ignore if out of bounds
      }
    }
  }

  if (pageInput.initialNativeItems?.length) {
    const currentIds = new Set((pageInput.textItems || []).map((t) => t.id));
    for (const orig of pageInput.initialNativeItems) {
      if (!currentIds.has(orig.id) && !patchedTextIds.has(orig.id)) {
        try {
          const autoPatch = await executeBackgroundRestoration({
            imageBuffer: baseBuffer,
            bbox: {
              x: orig.bbox.x * baseScaleX,
              y: orig.bbox.y * baseScaleY,
              width: orig.bbox.width * baseScaleX,
              height: orig.bbox.height * baseScaleY,
            },
            pageNumber: pageInput.pageNumber,
            textId: orig.id,
            mode: 'auto',
            expandPx: 6,
            dilationRadius: 3,
          });
          autoPatch.expandedBbox = {
            x: autoPatch.expandedBbox.x / baseScaleX,
            y: autoPatch.expandedBbox.y / baseScaleY,
            width: autoPatch.expandedBbox.width / baseScaleX,
            height: autoPatch.expandedBbox.height / baseScaleY,
          };
          allPatches.push(autoPatch);
          patchedTextIds.add(orig.id);
        } catch {
          // Ignore
        }
      }
    }
  }

  // Apply background restoration patches directly into the raw RGBA buffer so both opaque backgrounds
  // and transparent PNG backgrounds (where masked text pixels are restored to alpha=0) are cleanly replaced!
  const resizedRaw = await sharp(baseBuffer)
    .resize(targetW, targetH, {
      fit: 'fill',
      kernel: sharp.kernel.lanczos3,
    })
    .ensureAlpha()
    .raw()
    .toBuffer();

  const workingRgba = Buffer.from(resizedRaw);

  for (const patch of allPatches) {
    if (!patch.patchDataUrl) continue;
    const box = patch.expandedBbox || patch.bbox;
    const patchLeft = Math.max(0, Math.min(targetW - 1, Math.round(box.x * scaleX)));
    const patchTop = Math.max(0, Math.min(targetH - 1, Math.round(box.y * scaleY)));
    const patchW = Math.max(1, Math.min(targetW - patchLeft, Math.round(box.width * scaleX)));
    const patchH = Math.max(1, Math.min(targetH - patchTop, Math.round(box.height * scaleY)));

    const patchRaw = await sharp(dataUrlToBuffer(patch.patchDataUrl))
      .resize(patchW, patchH, { fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer();

    for (let py = 0; py < patchH; py++) {
      const dstY = patchTop + py;
      if (dstY < 0 || dstY >= targetH) continue;
      const srcRowStart = py * patchW * 4;
      const dstRowStart = (dstY * targetW + patchLeft) * 4;
      const copyBytes = Math.min(patchW, targetW - patchLeft) * 4;
      patchRaw.copy(workingRgba, dstRowStart, srcRowStart, srcRowStart + copyBytes);
    }
  }

  let pipeline = sharp(workingRgba, {
    raw: { width: targetW, height: targetH, channels: 4 },
  });

  const textSvg = await buildTextOverlaySvg(
    pageInput.textItems || [],
    targetW,
    targetH,
    scaleX,
    scaleY
  );
  if (textSvg) {
    pipeline = pipeline.composite([
      {
        input: textSvg,
        left: 0,
        top: 0,
      },
    ]);
  }

  if (options.format === 'jpg') {
    const buffer = await pipeline
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();

    return {
      buffer,
      width: targetW,
      height: targetH,
      mimeType: 'image/jpeg',
      extension: 'jpg',
    };
  }

  if (options.format === 'webp') {
    const buffer = await pipeline.webp({ quality }).toBuffer();
    return {
      buffer,
      width: targetW,
      height: targetH,
      mimeType: 'image/webp',
      extension: 'webp',
    };
  }

  if (options.preserveTransparency === false) {
    pipeline = pipeline.flatten({ background: '#ffffff' });
  }

  const buffer = await pipeline.png({ compressionLevel: 6 }).toBuffer();
  return {
    buffer,
    width: targetW,
    height: targetH,
    mimeType: 'image/png',
    extension: 'png',
  };
}

/**
 * Packages multiple exported page images into a ZIP archive with deterministic page-ordered filenames.
 */
export async function renderMultiPageImageZip(
  pages: PageCompositeInput[],
  options: ImageExportOptions,
  baseFilename = 'document'
): Promise<{ zipBuffer: Buffer; pageCount: number }> {
  if (pages.length === 0) {
    throw new HttpError(400, 'No pages provided for image export.', 'EMPTY_EXPORT_PAGES');
  }

  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const zip = new JSZip();
  const cleanBase =
    baseFilename.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'document';

  for (const page of sorted) {
    const rendered = await renderPageToImageBuffer(page, options);
    const paddedPage = String(page.pageNumber).padStart(3, '0');
    const filename = `${cleanBase}-page-${paddedPage}.${rendered.extension}`;
    zip.file(filename, rendered.buffer);
  }

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    zipBuffer,
    pageCount: sorted.length,
  };
}
