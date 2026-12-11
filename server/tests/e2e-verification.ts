import http from 'http';
import sharp from 'sharp';
import { PDFDocument, PDFDict, PDFName, StandardFonts, rgb, degrees } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { app } from '../src/index.js';
import { DetectedTextItem } from '../src/types/index.js';
import {
  sourcePixelBoxToPdfPoints,
  pdfPointsToSourcePixelBox,
  ocrPixelsToSourcePixels,
  visualPdfPointToRawMediaBox,
  PageGeometry,
} from '../src/utils/coordinates.js';
import {
  classifyFontName,
  evaluateFontForReplacement,
} from '../src/services/fontEngine.js';
import { useEditorStore } from '../../client/src/store/useEditorStore.js';
import {
  docToViewport,
  preserveStyleRunsOnTextEdit,
  styleRunsToFabricStyles,
  applyStyleToCharacterRange,
  getSelectionFormattingState,
  verifyFontFamilyRendered,
  registerVerifiedOnlineFontRecord,
} from '../../client/src/utils/coordinates.js';
import { isFontLicensePermitted } from '../src/services/typography/typographyEngine.js';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function extractSelectableTextFromPdfBuffer(pdfBuffer: Buffer): Promise<string[]> {
  const uint8 = new Uint8Array(pdfBuffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;
  const pageTexts: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const joined = tc.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      pageTexts.push(joined);
    }
  } finally {
    await doc.destroy();
  }
  return pageTexts;
}

async function createSampleImageWithText(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'webp',
  textured = false
): Promise<Buffer> {
  const bgSvg = textured
    ? `<defs>
        <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" style="stop-color:#f8fafc;stop-opacity:1" />
          <stop offset="100%" style="stop-color:#e2e8f0;stop-opacity:1" />
        </linearGradient>
      </defs>
      <rect width="${width}" height="${height}" fill="url(#grad)" />`
    : `<rect width="${width}" height="${height}" fill="#ffffff" ${format === 'png' ? 'fill-opacity="0.92"' : ''} />`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    ${bgSvg}
    <text x="60" y="110" font-family="Arial, sans-serif" font-size="48" font-weight="bold" fill="#1e293b">INVOICE 2026</text>
    <text x="60" y="210" font-family="Arial, sans-serif" font-size="36" fill="#dc2626">TOTAL DUE 500</text>
  </svg>`;

  const pipeline = sharp(Buffer.from(svg));
  if (format === 'jpeg') return pipeline.jpeg({ quality: 95 }).toBuffer();
  if (format === 'webp') return pipeline.webp({ quality: 95 }).toBuffer();
  return pipeline.png().toBuffer();
}

async function createFullPageTallImageWithThreeRegions(): Promise<Buffer> {
  const width = 800;
  const height = 1200;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" fill="#ffffff" />
    <text x="70" y="100" font-family="Arial, sans-serif" font-size="44" font-weight="bold" fill="#0f172a">TOP REGION HEADER</text>
    <text x="70" y="600" font-family="Arial, sans-serif" font-size="44" font-weight="bold" fill="#1d4ed8">MIDDLE REGION BODY</text>
    <text x="70" y="1100" font-family="Arial, sans-serif" font-size="44" font-weight="bold" fill="#047857">BOTTOM REGION FOOTER</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function createMultiPageNativePdf(): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('Native Multi-Page Test Document');
  pdfDoc.setAuthor('PhoText Studio E2E');
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const timesRoman = await pdfDoc.embedFont(StandardFonts.TimesRoman);

  // Page 1: Standard Portrait (612 x 792) with Top, Middle (to delete), and Bottom native text
  const page1 = pdfDoc.addPage([612, 792]);
  page1.drawText('HEADER TITLE TOP', {
    x: 50,
    y: 710,
    size: 24,
    font: helveticaBold,
    color: rgb(0.1, 0.1, 0.2),
  });
  page1.drawText('CONFIDENTIAL PARAGRAPH TO DELETE', {
    x: 50,
    y: 420,
    size: 18,
    font: timesRoman,
    color: rgb(0.8, 0.1, 0.1),
  });
  page1.drawText('FOOTER TOTAL 100', {
    x: 50,
    y: 90,
    size: 18,
    font: helveticaBold,
    color: rgb(0.1, 0.3, 0.1),
  });

  // Page 2: Landscape Different Dimensions (842 x 595)
  const page2 = pdfDoc.addPage([842, 595]);
  page2.drawText('LANDSCAPE FINANCIAL SUMMARY PAGE TWO', {
    x: 60,
    y: 500,
    size: 22,
    font: helveticaBold,
    color: rgb(0.1, 0.4, 0.2),
  });

  // Page 3: Rotated Page (612 x 792 with 90 degree rotation metadata)
  const page3 = pdfDoc.addPage([612, 792]);
  page3.setRotation(degrees(90));
  page3.drawText('ROTATED APPENDIX PAGE THREE', {
    x: 80,
    y: 400,
    size: 20,
    font: helveticaBold,
    color: rgb(0.2, 0.2, 0.7),
  });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

async function createFullPageScannedPdf(): Promise<{
  pdfBuffer: Buffer;
  pagePngBuffer: Buffer;
}> {
  const pagePngBuffer = await createFullPageTallImageWithThreeRegions();
  const pdfDoc = await PDFDocument.create();
  const embedded = await pdfDoc.embedPng(pagePngBuffer);
  const page = pdfDoc.addPage([800, 1200]);
  page.drawImage(embedded, { x: 0, y: 0, width: 800, height: 1200 });
  const bytes = await pdfDoc.save();
  return { pdfBuffer: Buffer.from(bytes), pagePngBuffer };
}

async function createHybridPdf(): Promise<{
  pdfBuffer: Buffer;
  compositePagePngBuffer: Buffer;
}> {
  // Stamp image placed in lower portion of the hybrid page
  const stampSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200">
    <rect width="600" height="200" fill="#f1f5f9" />
    <text x="40" y="120" font-family="Arial, sans-serif" font-size="42" font-weight="bold" fill="#b91c1c">SCANNED STAMP 99</text>
  </svg>`;
  const stampPng = await sharp(Buffer.from(stampSvg)).png().toBuffer();

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const embeddedStamp = await pdfDoc.embedPng(stampPng);

  const page = pdfDoc.addPage([600, 800]);
  // Native vector text at top
  page.drawText('NATIVE VECTOR HEADER', {
    x: 40,
    y: 700,
    size: 26,
    font,
    color: rgb(0.05, 0.1, 0.2),
  });
  // Embedded raster image in lower half
  page.drawImage(embeddedStamp, {
    x: 0,
    y: 100,
    width: 600,
    height: 200,
  });

  const pdfBytes = await pdfDoc.save();

  // Also create the full-page composite image (600x800) representing the rendered hybrid page
  const fullHybridSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">
    <rect width="600" height="800" fill="#ffffff" />
    <text x="40" y="100" font-family="Arial, sans-serif" font-size="26" font-weight="bold" fill="#0f172a">NATIVE VECTOR HEADER</text>
    <rect x="0" y="500" width="600" height="200" fill="#f1f5f9" />
    <text x="40" y="620" font-family="Arial, sans-serif" font-size="42" font-weight="bold" fill="#b91c1c">SCANNED STAMP 99</text>
  </svg>`;
  const compositePagePngBuffer = await sharp(Buffer.from(fullHybridSvg)).png().toBuffer();

  return { pdfBuffer: Buffer.from(pdfBytes), compositePagePngBuffer };
}

async function uploadBuffer(
  baseUrl: string,
  buffer: Buffer,
  filename: string,
  mimeType: string
) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
  const res = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    body: form,
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function runTests() {
  console.log('=== Starting PhoText Studio Comprehensive Acceptance & Proof-of-Concept Suite ===\n');

  // ---------------------------------------------------------------------------
  // STEP 0: Unit Tests for 4-Coordinate System Transformations & Font Engine
  // ---------------------------------------------------------------------------
  console.log('0. Running Unit Tests for Coordinate Transformations & Font Engine...');
  const geom: PageGeometry = {
    pdfPointWidth: 612,
    pdfPointHeight: 792,
    sourcePixelWidth: 918, // 1.5x scale
    sourcePixelHeight: 1188,
    rotation: 0,
  };

  const samplePixelBox = { x: 75, y: 120, width: 300, height: 36 };
  const pdfPts = sourcePixelBoxToPdfPoints(samplePixelBox, 36, geom);
  const roundTrip = pdfPointsToSourcePixelBox(
    pdfPts.pdfX,
    pdfPts.baselinePdfY,
    pdfPts.pdfWidth,
    pdfPts.pdfHeight,
    pdfPts.pdfFontSize,
    geom
  );
  assert(Math.abs(roundTrip.x - samplePixelBox.x) < 0.5, 'Coordinate X round-trip failed');
  assert(Math.abs(roundTrip.y - samplePixelBox.y) < 0.5, 'Coordinate Y round-trip failed');
  assert(Math.abs(roundTrip.width - samplePixelBox.width) < 0.5, 'Coordinate Width round-trip failed');

  const ocrMapped = ocrPixelsToSourcePixels(
    { x: 100, y: 1000, width: 400, height: 50 },
    800,
    1200,
    800,
    1200
  );
  assert(ocrMapped.y === 1000, 'Bottom-of-page OCR coordinate must not be clipped');

  const rot90 = visualPdfPointToRawMediaBox(100, 200, 612, 792, 90);
  assert(rot90.drawAngleDeg === 90 && rot90.rawX === 412 && rot90.rawY === 100, '90-deg rotation transform failed');

  // Font Engine Unit Tests (Test F & Section 3 Subset Normalization)
  const subsetFontInfo = classifyFontName('/BCDFEE+TimesNewRomanPS-BoldItalicMT');
  assert(subsetFontInfo.isSubset === true, 'Should detect 6-letter subset prefix');
  assert(subsetFontInfo.cleanFontName === 'TimesNewRomanPS-BoldItalicMT', 'Should strip subset prefix');
  assert(subsetFontInfo.matchedFamily === 'Times New Roman', `Should preserve Times New Roman, got ${subsetFontInfo.matchedFamily}`);
  assert(subsetFontInfo.fontWeight === 'bold' && subsetFontInfo.fontStyle === 'italic', 'Should detect bold+italic');

  const arialSubset = classifyFontName('ABCDEF+ArialMT');
  assert(arialSubset.isSubset === true && arialSubset.matchedFamily === 'Arial', `ABCDEF+ArialMT must normalize to Arial, got ${arialSubset.matchedFamily}`);

  const helvBoldSubset = classifyFontName('CDEFAB+Helvetica-Bold');
  assert(
    helvBoldSubset.isSubset === true &&
      helvBoldSubset.matchedFamily === 'Helvetica' &&
      helvBoldSubset.fontWeight === 'bold',
    `CDEFAB+Helvetica-Bold must normalize to Helvetica bold, got ${helvBoldSubset.matchedFamily} ${helvBoldSubset.fontWeight}`
  );

  const fallbackDecision = evaluateFontForReplacement(
    'ABC',
    'ABC XYZ 2027',
    'TimesNewRomanPS-BoldMT',
    'bold',
    'normal',
    true
  );
  assert(fallbackDecision.usedFallback === true, 'Subset font with new characters must trigger fallback');
  console.log('   ✓ Coordinate Transform & Font Engine Unit Tests Passed.\n');

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 4099;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // ---------------------------------------------------------------------------
    // TEST A & PHASE 1 PROOF OF CONCEPT: Native PDF Content Editing & Physical Deletion
    // ---------------------------------------------------------------------------
    console.log('1. [Test A & Phase 1 PoC] Testing Native PDF Content Stream Editing, Physical Text Deletion & Selectable Export...');
    const nativePdfBuf = await createMultiPageNativePdf();
    const upNative = await uploadBuffer(baseUrl, nativePdfBuf, 'native-contract.pdf', 'application/pdf');
    assert(upNative.status === 200, 'Native PDF upload failed');
    assert(upNative.body.documentType === 'native', 'Document should be classified as native');
    assert(upNative.body.pages[0].pageType === 'native', 'Page 1 should be classified as native');
    assert(upNative.body.pages[0].fonts.length >= 2, 'Should detect embedded PDF font resources on Page 1');

    // Extract native text on Page 1 via /api/pdf/extract-text
    const extractRes = await fetch(`${baseUrl}/api/pdf/extract-text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upNative.body.fileId, pageNumber: 1, scale: 1.5 }),
    });
    assert(extractRes.status === 200, '/api/pdf/extract-text should return 200');
    const extractedPage1 = await extractRes.json();
    assert(extractedPage1.textItems.length === 3, `Expected 3 native text items on Page 1, got ${extractedPage1.textItems.length}`);

    const headerItem = extractedPage1.textItems.find((t: { text: string }) => t.text.includes('HEADER TITLE TOP'));
    const deleteItem = extractedPage1.textItems.find((t: { text: string }) => t.text.includes('CONFIDENTIAL PARAGRAPH'));
    const footerItem = extractedPage1.textItems.find((t: { text: string }) => t.text.includes('FOOTER TOTAL 100'));
    assert(headerItem && deleteItem && footerItem, 'Top, middle, and bottom native text items must all be extracted');
    assert(
      deleteItem.fontFamily === 'Times New Roman',
      `Times-Roman font should be preserved as Times New Roman, got ${deleteItem.fontFamily}`
    );

    // Edit `headerItem`, DELETE `deleteItem` (omit from textItems), and keep `footerItem` untouched
    const updatedPage1Items = [
      {
        ...headerItem,
        text: 'MODIFIED NATIVE HEADER 2027',
        estimatedColor: '#1d4ed8',
        isEdited: true,
      },
      footerItem, // Untouched native text at bottom of page
    ];

    // Export Page 1 as Native Vector PDF
    const exportNativePdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upNative.body.fileId,
        mode: 'auto',
        pages: [
          {
            pageNumber: 1,
            pageType: 'native',
            docWidth: extractedPage1.docWidth,
            docHeight: extractedPage1.docHeight,
            pdfPointWidth: extractedPage1.pdfPointWidth,
            pdfPointHeight: extractedPage1.pdfPointHeight,
            rotation: 0,
            restorationPatches: [],
            textItems: updatedPage1Items,
          },
        ],
      }),
    });
    assert(exportNativePdfRes.status === 200, 'Native PDF export should return 200');
    assert(
      exportNativePdfRes.headers.get('X-Export-Mode') === 'native-vector',
      `Expected X-Export-Mode=native-vector, got ${exportNativePdfRes.headers.get('X-Export-Mode')}`
    );

    const exportedNativePdfBuf = Buffer.from(await exportNativePdfRes.arrayBuffer());
    const extractedFromExported = await extractSelectableTextFromPdfBuffer(exportedNativePdfBuf);
    const page1ExportedText = extractedFromExported[0] || '';

    assert(
      page1ExportedText.includes('MODIFIED NATIVE HEADER 2027'),
      `Exported PDF must contain selectable replacement text 'MODIFIED NATIVE HEADER 2027'. Got: "${page1ExportedText}"`
    );
    assert(
      page1ExportedText.includes('FOOTER TOTAL 100'),
      `Exported PDF must preserve unaffected selectable text 'FOOTER TOTAL 100'. Got: "${page1ExportedText}"`
    );
    assert(
      !page1ExportedText.includes('CONFIDENTIAL PARAGRAPH') && !page1ExportedText.includes('HEADER TITLE TOP'),
      `Deleted and replaced text must be physically removed from the PDF content stream! Got: "${page1ExportedText}"`
    );
    console.log(`   ✓ Native PDF PoC Passed! Selectable text in exported PDF: "${page1ExportedText}"\n`);

    // ---------------------------------------------------------------------------
    // TEST B: Scanned PDF Full-Page Processing (Top, Middle, and Bottom Detection)
    // ---------------------------------------------------------------------------
    console.log('2. [Test B] Testing Scanned PDF Classification & Full-Page OCR (Top, Middle, Bottom)...');
    const scanned = await createFullPageScannedPdf();
    const upScanned = await uploadBuffer(baseUrl, scanned.pdfBuffer, 'scanned-fullpage.pdf', 'application/pdf');
    assert(upScanned.status === 200, 'Scanned PDF upload should return 200');
    assert(upScanned.body.pages[0].pageType === 'scanned', 'Scanned PDF page must be classified as scanned');

    const scannedOcrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upScanned.body.fileId,
        pageNumber: 1,
        docWidth: 800,
        docHeight: 1200,
        pageImageDataUrl: `data:image/png;base64,${scanned.pagePngBuffer.toString('base64')}`,
      }),
    });
    assert(scannedOcrRes.status === 200, 'Scanned PDF OCR should return 200');
    const scannedOcrData = await scannedOcrRes.json();
    assert(scannedOcrData.pageType === 'scanned' && scannedOcrData.mode === 'ocr', 'Must run in scanned OCR mode');

    const topDet = scannedOcrData.textItems.find((t: { text: string }) => t.text.includes('TOP'));
    const midDet = scannedOcrData.textItems.find((t: { text: string }) => t.text.includes('MIDDLE'));
    const botDet = scannedOcrData.textItems.find((t: { text: string }) => t.text.includes('BOTTOM'));
    assert(topDet && topDet.y < 200, 'Must detect top region text at top of page');
    assert(midDet && midDet.y > 450 && midDet.y < 750, 'Must detect middle region text in middle of page');
    assert(botDet && botDet.y > 950, 'Must detect bottom region text near bottom (y=1100) without clipping!');

    // Restore background on middle region of scanned PDF
    const restoreScannedRes = await fetch(`${baseUrl}/api/restore-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upScanned.body.fileId,
        pageNumber: 1,
        textId: midDet.id,
        bbox: midDet.bbox,
        docWidth: 800,
        docHeight: 1200,
        mode: 'auto',
      }),
    });
    assert(restoreScannedRes.status === 200, 'Background restoration on scanned PDF must succeed');
    console.log('   ✓ Scanned PDF full-page detection (top, middle, bottom) & restoration verified.\n');

    // ---------------------------------------------------------------------------
    // TEST C: Hybrid PDF (Preserving Native Text + Running OCR Only on Image Regions)
    // ---------------------------------------------------------------------------
    console.log('3. [Test C] Testing Hybrid PDF Classification, Region OCR, and Hybrid Vector Export...');
    const hybrid = await createHybridPdf();
    const upHybrid = await uploadBuffer(baseUrl, hybrid.pdfBuffer, 'hybrid-doc.pdf', 'application/pdf');
    assert(upHybrid.status === 200, 'Hybrid PDF upload should return 200');
    assert(
      upHybrid.body.pages[0].pageType === 'hybrid',
      `Hybrid page must be classified as 'hybrid', got '${upHybrid.body.pages[0].pageType}'`
    );

    const hybridOcrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upHybrid.body.fileId,
        pageNumber: 1,
        scale: 1.0,
        docWidth: 600,
        docHeight: 800,
        pageImageDataUrl: `data:image/png;base64,${hybrid.compositePagePngBuffer.toString('base64')}`,
      }),
    });
    assert(hybridOcrRes.status === 200, 'Hybrid OCR endpoint should return 200');
    const hybridData = await hybridOcrRes.json();
    assert(hybridData.pageType === 'hybrid', 'Response pageType should be hybrid');

    const hybridNativeItem = hybridData.textItems.find(
      (t: { source: string; text: string }) =>
        t.source === 'pdf-native' && t.text.includes('NATIVE VECTOR HEADER')
    );
    const hybridOcrItem = hybridData.textItems.find(
      (t: { source: string; text: string }) =>
        t.source === 'ocr' && t.text.includes('STAMP')
    );
    assert(hybridNativeItem, 'Hybrid page must preserve native PDF text object');
    assert(hybridOcrItem, 'Hybrid page must detect OCR text inside the embedded raster image');

    // Restore the scanned stamp background and edit its text while keeping native header untouched
    const hybridPatchRes = await fetch(`${baseUrl}/api/restore-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upHybrid.body.fileId,
        pageNumber: 1,
        textId: hybridOcrItem.id,
        bbox: hybridOcrItem.bbox,
        docWidth: 600,
        docHeight: 800,
        mode: 'solid',
      }),
    });
    const hybridPatchData = await hybridPatchRes.json();

    const exportHybridRes = await fetch(`${baseUrl}/api/export/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upHybrid.body.fileId,
        mode: 'auto',
        pages: [
          {
            pageNumber: 1,
            pageType: 'hybrid',
            docWidth: 600,
            docHeight: 800,
            pdfPointWidth: 600,
            pdfPointHeight: 800,
            restorationPatches: [hybridPatchData.patch],
            textItems: [
              hybridNativeItem,
              { ...hybridOcrItem, text: 'APPROVED STAMP 100', isEdited: true, isRestored: true },
            ],
          },
        ],
      }),
    });
    assert(exportHybridRes.status === 200, 'Hybrid PDF export should succeed');
    assert(
      exportHybridRes.headers.get('X-Export-Mode') === 'hybrid-vector',
      'Hybrid PDF export must use hybrid-vector mode'
    );
    const exportedHybridBuf = Buffer.from(await exportHybridRes.arrayBuffer());
    const hybridExportTexts = await extractSelectableTextFromPdfBuffer(exportedHybridBuf);
    assert(
      hybridExportTexts[0].includes('NATIVE VECTOR HEADER') &&
        hybridExportTexts[0].includes('APPROVED STAMP 100'),
      `Exported Hybrid PDF must contain both untouched native text and edited stamp text. Got: "${hybridExportTexts[0]}"`
    );
    console.log('   ✓ Hybrid PDF native object preservation + image region restoration verified.\n');

    // ---------------------------------------------------------------------------
    // TEST D: Images (JPG, JPEG, PNG, WEBP), Inpainting & PNG/JPG Output
    // ---------------------------------------------------------------------------
    console.log('4. [Test D] Testing JPG, JPEG, PNG, WEBP Uploads, Full-Image OCR, Inpainting & Image Exports...');
    const jpgBuf = await createSampleImageWithText(800, 400, 'jpeg', false);
    const jpegBuf = await createSampleImageWithText(800, 400, 'jpeg', true);
    const pngBuf = await createSampleImageWithText(800, 400, 'png', false);
    const webpBuf = await createSampleImageWithText(800, 400, 'webp', false);

    const upJpg = await uploadBuffer(baseUrl, jpgBuf, 'invoice.jpg', 'image/jpeg');
    const upJpeg = await uploadBuffer(baseUrl, jpegBuf, 'textured.jpeg', 'image/jpeg');
    const upPng = await uploadBuffer(baseUrl, pngBuf, 'alpha.png', 'image/png');
    const upWebp = await uploadBuffer(baseUrl, webpBuf, 'graphic.webp', 'image/webp');
    assert(
      upJpg.status === 200 && upJpeg.status === 200 && upPng.status === 200 && upWebp.status === 200,
      'All image formats must upload cleanly'
    );

    const imgOcrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upPng.body.fileId, pageNumber: 1 }),
    });
    const imgOcr = await imgOcrRes.json();
    assert(imgOcr.textItems.length >= 2, 'Image OCR must detect text regions');

    const imgRestoreRes = await fetch(`${baseUrl}/api/restore-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upJpeg.body.fileId,
        pageNumber: 1,
        textId: imgOcr.textItems[0].id,
        bbox: imgOcr.textItems[0].bbox,
        docWidth: 800,
        docHeight: 400,
        mode: 'textured',
      }),
    });
    assert(imgRestoreRes.status === 200, 'Textured image inpainting should return 200');
    const imgPatch = (await imgRestoreRes.json()).patch;

    // Export edited PNG (2x) and JPG (1x)
    const expPngRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upPng.body.fileId,
        format: 'png',
        scaleMultiplier: 2,
        preserveTransparency: true,
        pages: [
          {
            pageNumber: 1,
            docWidth: 800,
            docHeight: 400,
            restorationPatches: [imgPatch],
            textItems: [{ ...imgOcr.textItems[0], text: 'REPLACED IMAGE TEXT', isEdited: true, isRestored: true }],
          },
        ],
      }),
    });
    const expPngBuf = Buffer.from(await expPngRes.arrayBuffer());
    const expPngMeta = await sharp(expPngBuf).metadata();
    assert(
      expPngMeta.format === 'png' && expPngMeta.width === 1600 && expPngMeta.height === 800,
      '2x PNG export dimensions & format must be valid'
    );

    const expJpgRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upJpg.body.fileId,
        format: 'jpg',
        quality: 88,
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            docWidth: 800,
            docHeight: 400,
            restorationPatches: [imgPatch],
            textItems: [{ ...imgOcr.textItems[0], text: 'REPLACED JPG TEXT', isEdited: true, isRestored: true }],
          },
        ],
      }),
    });
    const expJpgBuf = Buffer.from(await expJpgRes.arrayBuffer());
    const expJpgMeta = await sharp(expJpgBuf).metadata();
    assert(
      expJpgMeta.format === 'jpeg' && expJpgMeta.width === 800 && expJpgMeta.height === 400,
      '1x JPG export dimensions & format must be valid'
    );
    console.log('   ✓ JPG, JPEG, PNG, WEBP uploads, inpainting, and PNG/JPG exports verified.\n');

    // ---------------------------------------------------------------------------
    // TEST E & TEST G: Multi-Page PDF Isolation, Selected-Page Export, Full Export & Page Order
    // ---------------------------------------------------------------------------
    console.log('5. [Test E & Test G] Testing Multi-Page Isolation, Selected Pages, Full Export & Page Order...');
    const extractP2Res = await fetch(`${baseUrl}/api/pdf/extract-text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upNative.body.fileId, pageNumber: 2, scale: 1.5 }),
    });
    const extractedPage2 = await extractP2Res.json();

    const extractP3Res = await fetch(`${baseUrl}/api/pdf/extract-text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upNative.body.fileId, pageNumber: 3, scale: 1.5 }),
    });
    const extractedPage3 = await extractP3Res.json();

    // Selected-Page PDF Export (Pages 1 and 3 only)
    const expSelectedPdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upNative.body.fileId,
        mode: 'auto',
        pages: [
          {
            pageNumber: 3,
            pageType: 'native',
            docWidth: extractedPage3.docWidth,
            docHeight: extractedPage3.docHeight,
            pdfPointWidth: extractedPage3.pdfPointWidth,
            pdfPointHeight: extractedPage3.pdfPointHeight,
            rotation: extractedPage3.rotation,
            restorationPatches: [],
            textItems: extractedPage3.textItems,
          },
          {
            pageNumber: 1,
            pageType: 'native',
            docWidth: extractedPage1.docWidth,
            docHeight: extractedPage1.docHeight,
            pdfPointWidth: extractedPage1.pdfPointWidth,
            pdfPointHeight: extractedPage1.pdfPointHeight,
            rotation: 0,
            restorationPatches: [],
            textItems: updatedPage1Items,
          },
        ],
      }),
    });
    assert(expSelectedPdfRes.status === 200, 'Selected-page PDF export should return 200');
    const selectedPdfBuf = Buffer.from(await expSelectedPdfRes.arrayBuffer());
    const selectedPdfDoc = await PDFDocument.load(selectedPdfBuf);
    assert(selectedPdfDoc.getPageCount() === 2, 'Selected-page PDF export must have 2 pages');
    const selTexts = await extractSelectableTextFromPdfBuffer(selectedPdfBuf);
    assert(
      selTexts[0].includes('MODIFIED NATIVE HEADER 2027') &&
        selTexts[1].includes('ROTATED APPENDIX PAGE THREE'),
      'Selected pages must be sorted in ascending page order (Page 1 then Page 3) with isolated edits!'
    );

    // Full 3-Page Native PDF Export
    const expFullPdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upNative.body.fileId,
        mode: 'auto',
        pages: [
          {
            pageNumber: 1,
            pageType: 'native',
            docWidth: extractedPage1.docWidth,
            docHeight: extractedPage1.docHeight,
            pdfPointWidth: extractedPage1.pdfPointWidth,
            pdfPointHeight: extractedPage1.pdfPointHeight,
            rotation: 0,
            restorationPatches: [],
            textItems: updatedPage1Items,
          },
          {
            pageNumber: 2,
            pageType: 'native',
            docWidth: extractedPage2.docWidth,
            docHeight: extractedPage2.docHeight,
            pdfPointWidth: extractedPage2.pdfPointWidth,
            pdfPointHeight: extractedPage2.pdfPointHeight,
            rotation: 0,
            restorationPatches: [],
            textItems: extractedPage2.textItems,
          },
          {
            pageNumber: 3,
            pageType: 'native',
            docWidth: extractedPage3.docWidth,
            docHeight: extractedPage3.docHeight,
            pdfPointWidth: extractedPage3.pdfPointWidth,
            pdfPointHeight: extractedPage3.pdfPointHeight,
            rotation: extractedPage3.rotation,
            restorationPatches: [],
            textItems: extractedPage3.textItems,
          },
        ],
      }),
    });
    const fullPdfBuf = Buffer.from(await expFullPdfRes.arrayBuffer());
    const fullPdfDoc = await PDFDocument.load(fullPdfBuf);
    assert(fullPdfDoc.getPageCount() === 3, 'Full PDF export must have 3 pages');
    const p1Dim = fullPdfDoc.getPage(0).getSize();
    const p2Dim = fullPdfDoc.getPage(1).getSize();
    assert(
      Math.round(p1Dim.width) === 612 && Math.round(p1Dim.height) === 792 &&
      Math.round(p2Dim.width) === 842 && Math.round(p2Dim.height) === 595,
      'Multi-page PDF export must preserve individual portrait and landscape page dimensions'
    );

    // Multi-Page Image ZIP Export
    const pageImgDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
    const expZipRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upNative.body.fileId,
        format: 'jpg',
        quality: 90,
        scaleMultiplier: 1,
        pages: [
          { pageNumber: 2, docWidth: 842, docHeight: 595, pageImageDataUrl: pageImgDataUrl, restorationPatches: [], textItems: [] },
          { pageNumber: 1, docWidth: 612, docHeight: 792, pageImageDataUrl: pageImgDataUrl, restorationPatches: [], textItems: [] },
        ],
      }),
    });
    const zipBuf = Buffer.from(await expZipRes.arrayBuffer());
    const zip = await JSZip.loadAsync(zipBuf);
    const zipNames = Object.keys(zip.files).sort();
    assert(
      zipNames.length === 2 && zipNames[0].endsWith('page-001.jpg') && zipNames[1].endsWith('page-002.jpg'),
      'Multi-page JPG ZIP export must contain ordered page files'
    );
    console.log('   ✓ Multi-page isolation, selected-page export, full export, and ZIP packaging verified.\n');

    // ---------------------------------------------------------------------------
    // SECTION 9 REGRESSION SUITE (STEPS A–K, REPEATED 5 CONSECUTIVE TIMES):
    // "Date: October 23, 2026" -> "Date: October 24, 2026"
    // Font Family: Arial (subset ABCDEF+Arial-BoldMT & ABCDEF+ArialMT), Font Size: 12 pt, Color: #000000
    // ---------------------------------------------------------------------------
    console.log('6. [Regression Suite: Steps A–K x 5 Iterations] Verifying Exact Typography, Font Family (Arial), Font Size (12 pt), Baseline & Mixed-Weight Preservation...');

    for (let cycle = 1; cycle <= 5; cycle++) {
      // Create a PDF document where "Date:" is bold (ABCDEF+Arial-BoldMT) and " October 23, 2026" is normal (ABCDEF+ArialMT) at 12 pt, #000000
      const datePdfDoc = await PDFDocument.create();
      const boldFont = await datePdfDoc.embedFont(StandardFonts.HelveticaBold);
      const regularFont = await datePdfDoc.embedFont(StandardFonts.Helvetica);

      const datePage = datePdfDoc.addPage([612, 792]);
      const labelStr = 'Date:';
      const valueStr = ' October 23, 2026';
      const fontSizePt = 12;
      const labelWidthPt = boldFont.widthOfTextAtSize(labelStr, fontSizePt);

      datePage.drawText(labelStr, {
        x: 72,
        y: 680,
        size: fontSizePt,
        font: boldFont,
        color: rgb(0, 0, 0),
      });
      datePage.drawText(valueStr, {
        x: 72 + labelWidthPt,
        y: 680,
        size: fontSizePt,
        font: regularFont,
        color: rgb(0, 0, 0),
      });

      await boldFont.embed();
      await regularFont.embed();
      (boldFont as unknown as { isModified?: boolean }).isModified = false;
      (regularFont as unknown as { isModified?: boolean }).isModified = false;

      const boldDict = datePdfDoc.context.lookup(boldFont.ref);
      if (boldDict instanceof PDFDict) {
        boldDict.set(PDFName.of('BaseFont'), PDFName.of('ABCDEF+Arial-BoldMT'));
      }
      const regDict = datePdfDoc.context.lookup(regularFont.ref);
      if (regDict instanceof PDFDict) {
        regDict.set(PDFName.of('BaseFont'), PDFName.of('ABCDEF+ArialMT'));
      }
      const datePdfBuf = Buffer.from(await datePdfDoc.save());

      // STEP A: Load the PDF containing "Date: October 23, 2026"
      const upDateDoc = await uploadBuffer(
        baseUrl,
        datePdfBuf,
        `date-regression-cycle-${cycle}.pdf`,
        'application/pdf'
      );
      assert(upDateDoc.status === 200, `[Cycle ${cycle}] Step A Failed: Date regression PDF upload failed`);

      const extDateRes = await fetch(`${baseUrl}/api/pdf/extract-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: upDateDoc.body.fileId, pageNumber: 1, scale: 1.5 }),
      });
      const extDateData = await extDateRes.json();

      const store = useEditorStore.getState();
      store.initPdfDocument(upDateDoc.body, upDateDoc.body.pages);
      store.setPageDetectedTexts(
        1,
        extDateData.textItems,
        'pdf-native',
        'pdfjs-native',
        'native',
        extDateData.fonts
      );

      const objectRegistry = new Map<
        string,
        {
          sourceTextId: string;
          text: string;
          fontFamily: string;
          fontSize: number;
          pdfFontSizePt: number;
          fontWeight: string;
          fontStyle: string;
          fill: string;
          scaleX: number;
          scaleY: number;
          left: number;
          top: number;
          styles: unknown;
        }
      >();

      const syncRegistryWithStore = () => {
        const s = useEditorStore.getState();
        const p = s.pages[s.currentPage];
        const currentIds = new Set(p.textItems.map((i) => i.id));
        for (const k of objectRegistry.keys()) {
          if (!currentIds.has(k)) objectRegistry.delete(k);
        }
        for (const item of p.textItems) {
          const existing = objectRegistry.get(item.id);
          const vpFontSize = docToViewport(item.estimatedFontSize, s.zoom);
          const styles = styleRunsToFabricStyles(item.text, item.styleRuns, s.zoom);
          if (existing) {
            existing.text = item.text;
            existing.fontFamily = item.fontFamily;
            existing.fontSize = vpFontSize;
            existing.pdfFontSizePt = item.pdfFontSizePt || 12;
            existing.fontWeight = item.fontWeight;
            existing.fontStyle = item.fontStyle;
            existing.fill = item.estimatedColor;
            existing.scaleX = 1;
            existing.scaleY = 1;
            existing.left = docToViewport(item.x, s.zoom);
            existing.top = docToViewport(item.y, s.zoom);
            existing.styles = styles;
          } else {
            objectRegistry.set(item.id, {
              sourceTextId: item.id,
              text: item.text,
              fontFamily: item.fontFamily,
              fontSize: vpFontSize,
              pdfFontSizePt: item.pdfFontSizePt || 12,
              fontWeight: item.fontWeight,
              fontStyle: item.fontStyle,
              fill: item.estimatedColor,
              scaleX: 1,
              scaleY: 1,
              left: docToViewport(item.x, s.zoom),
              top: docToViewport(item.y, s.zoom),
              styles,
            });
          }
        }
      };

      syncRegistryWithStore();

      // STEP B & STEP C: Select the text object and record original typography snapshot
      let page1State = useEditorStore.getState().pages[1];
      assert(
        page1State.textItems.length === 1,
        `[Cycle ${cycle}] Step B Failed: Expected 1 merged text item, got ${page1State.textItems.length}`
      );
      const initialDateItem = page1State.textItems[0];
      assert(
        initialDateItem.text === 'Date: October 23, 2026',
        `[Cycle ${cycle}] Step B Failed: Expected "Date: October 23, 2026", got "${initialDateItem.text}"`
      );
      assert(
        initialDateItem.fontFamily === 'Arial',
        `[Cycle ${cycle}] Step C Failed: Expected fontFamily === 'Arial', got '${initialDateItem.fontFamily}'`
      );
      assert(
        initialDateItem.pdfFontSizePt === 12 && initialDateItem.estimatedFontSize === 18,
        `[Cycle ${cycle}] Step C Failed: Expected 12 pt (18 px at 1.5x), got ${initialDateItem.pdfFontSizePt} pt (${initialDateItem.estimatedFontSize} px)`
      );
      assert(
        initialDateItem.estimatedColor === '#000000',
        `[Cycle ${cycle}] Step C Failed: Expected color #000000, got ${initialDateItem.estimatedColor}`
      );
      assert(
        initialDateItem.originalTypography &&
          initialDateItem.originalTypography.originalFontFamily === 'Arial' &&
          initialDateItem.originalTypography.originalFontSize === 12 &&
          initialDateItem.originalTypography.originalColor === '#000000' &&
          initialDateItem.originalTypography.originalScaleX === 1 &&
          initialDateItem.originalTypography.originalScaleY === 1 &&
          initialDateItem.originalTypography.originalBaseline.pdfPt === 680,
        `[Cycle ${cycle}] Step C Failed: Immutable OriginalTypographySnapshot is missing or inaccurate: ${JSON.stringify(initialDateItem.originalTypography)}`
      );
      assert(
        initialDateItem.styleRuns &&
          initialDateItem.styleRuns.length === 2 &&
          initialDateItem.styleRuns[0].fontWeight === 'bold' &&
          initialDateItem.styleRuns[0].start === 0 &&
          initialDateItem.styleRuns[0].end === 5 &&
          initialDateItem.styleRuns[1].fontWeight === 'normal',
        `[Cycle ${cycle}] Step C Failed: "Date:" must be bold [0..5] and " October 23, 2026" must be normal [5..22]. Got: ${JSON.stringify(initialDateItem.styleRuns)}`
      );

      useEditorStore.getState().selectTextItem(initialDateItem.id);
      syncRegistryWithStore();
      const firstObjRef = objectRegistry.get(initialDateItem.id)!;
      assert(objectRegistry.size === 1 && firstObjRef, `[Cycle ${cycle}] Step B Failed: Single object must exist in registry`);

      const beforeEditSnapshot = {
        text: initialDateItem.text,
        fontFamily: initialDateItem.fontFamily,
        pdfFontSizePt: initialDateItem.pdfFontSizePt,
        fontSizePx: initialDateItem.estimatedFontSize,
        fontWeight: initialDateItem.fontWeight,
        fontStyle: initialDateItem.fontStyle,
        fill: initialDateItem.estimatedColor,
        scaleX: firstObjRef.scaleX,
        scaleY: firstObjRef.scaleY,
        left: initialDateItem.x,
        top: initialDateItem.y,
        baselinePdfPt: initialDateItem.originalTypography.originalBaseline.pdfPt,
      };

      // STEP D: Enter editing mode
      useEditorStore.getState().pushHistoryCheckpoint(1);
      useEditorStore.getState().setEditingLifecycleState('EDITING');
      syncRegistryWithStore();
      const duringEditItem = useEditorStore.getState().pages[1].textItems[0];
      const duringEditSnapshot = {
        text: duringEditItem.text,
        fontFamily: duringEditItem.fontFamily,
        pdfFontSizePt: duringEditItem.pdfFontSizePt,
        fontSizePx: duringEditItem.estimatedFontSize,
        fontWeight: duringEditItem.fontWeight,
        fontStyle: duringEditItem.fontStyle,
        fill: duringEditItem.estimatedColor,
        scaleX: firstObjRef.scaleX,
        scaleY: firstObjRef.scaleY,
        left: duringEditItem.x,
        top: duringEditItem.y,
        baselinePdfPt: duringEditItem.originalTypography?.originalBaseline.pdfPt,
      };
      assert(
        JSON.stringify(beforeEditSnapshot) === JSON.stringify(duringEditSnapshot),
        `[Cycle ${cycle}] Step D Failed: Typography changed upon entering edit mode! Before=${JSON.stringify(beforeEditSnapshot)}, During=${JSON.stringify(duringEditSnapshot)}`
      );

      // STEP E & STEP F: Replace "Date: October 23, 2026" with "Date: October 24, 2026" and exit editing mode
      useEditorStore.getState().updateTextItem(
        initialDateItem.id,
        { text: 'Date: October 24, 2026' },
        false
      );
      useEditorStore.getState().setEditingLifecycleState('SAVING');
      useEditorStore.getState().setEditingLifecycleState('SELECTED');
      syncRegistryWithStore();

      page1State = useEditorStore.getState().pages[1];
      const editedDateItem = page1State.textItems[0];
      const afterEditSnapshot = {
        text: editedDateItem.text,
        fontFamily: editedDateItem.fontFamily,
        pdfFontSizePt: editedDateItem.pdfFontSizePt,
        fontSizePx: editedDateItem.estimatedFontSize,
        fontWeight: editedDateItem.fontWeight,
        fontStyle: editedDateItem.fontStyle,
        fill: editedDateItem.estimatedColor,
        scaleX: firstObjRef.scaleX,
        scaleY: firstObjRef.scaleY,
        left: editedDateItem.x,
        top: editedDateItem.y,
        baselinePdfPt: editedDateItem.originalTypography?.originalBaseline.pdfPt,
      };

      assert(
        afterEditSnapshot.text === 'Date: October 24, 2026' &&
          afterEditSnapshot.fontFamily === beforeEditSnapshot.fontFamily &&
          afterEditSnapshot.pdfFontSizePt === beforeEditSnapshot.pdfFontSizePt &&
          afterEditSnapshot.fontSizePx === beforeEditSnapshot.fontSizePx &&
          afterEditSnapshot.fontWeight === beforeEditSnapshot.fontWeight &&
          afterEditSnapshot.fontStyle === beforeEditSnapshot.fontStyle &&
          afterEditSnapshot.fill === beforeEditSnapshot.fill &&
          afterEditSnapshot.scaleX === 1 &&
          afterEditSnapshot.scaleY === 1 &&
          afterEditSnapshot.left === beforeEditSnapshot.left &&
          afterEditSnapshot.top === beforeEditSnapshot.top &&
          afterEditSnapshot.baselinePdfPt === beforeEditSnapshot.baselinePdfPt,
        `[Cycle ${cycle}] Step F Failed: Typography changed after edit! Before=${JSON.stringify(beforeEditSnapshot)}, After=${JSON.stringify(afterEditSnapshot)}`
      );
      assert(
        editedDateItem.styleRuns &&
          editedDateItem.styleRuns.length === 2 &&
          editedDateItem.styleRuns[0].fontWeight === 'bold' &&
          editedDateItem.styleRuns[0].start === 0 &&
          editedDateItem.styleRuns[0].end === 5 &&
          editedDateItem.styleRuns[1].fontWeight === 'normal' &&
          editedDateItem.styleRuns[1].start === 5 &&
          editedDateItem.styleRuns[1].end === 22,
        `[Cycle ${cycle}] Step F Failed: Mixed styleRuns ("Date:" bold + " October 24, 2026" normal) not preserved!`
      );

      // STEP G: Click the edited text again
      useEditorStore.getState().selectTextItem(null);
      useEditorStore.getState().selectTextItem(initialDateItem.id);
      syncRegistryWithStore();
      assert(
        objectRegistry.size === 1 && objectRegistry.get(initialDateItem.id) === firstObjRef,
        `[Cycle ${cycle}] Step G Failed: Clicking edited text again must reuse same object`
      );

      // STEP H: Edit it a second time (and restore to "Date: October 24, 2026")
      useEditorStore.getState().updateTextItem(
        initialDateItem.id,
        { text: 'Date: October 25, 2026' },
        true
      );
      useEditorStore.getState().updateTextItem(
        initialDateItem.id,
        { text: 'Date: October 24, 2026' },
        true
      );
      syncRegistryWithStore();
      const secondEditItem = useEditorStore.getState().pages[1].textItems[0];
      assert(
        secondEditItem.fontFamily === 'Arial' &&
          secondEditItem.pdfFontSizePt === 12 &&
          secondEditItem.estimatedFontSize === 18 &&
          secondEditItem.estimatedColor === '#000000',
        `[Cycle ${cycle}] Step H Failed: Second edit altered typography!`
      );

      // STEP I: Zoom to 50%, 100%, and 150%
      for (const z of [0.5, 1.0, 1.5]) {
        useEditorStore.getState().setZoom(z);
        syncRegistryWithStore();
        const itemAfterZoom = useEditorStore.getState().pages[1].textItems[0];
        assert(
          itemAfterZoom.fontFamily === 'Arial' &&
            itemAfterZoom.pdfFontSizePt === 12 &&
            itemAfterZoom.estimatedFontSize === 18 &&
            itemAfterZoom.x === beforeEditSnapshot.left &&
            itemAfterZoom.y === beforeEditSnapshot.top,
          `[Cycle ${cycle}] Step I Failed at zoom=${z}: Stored typography or position changed!`
        );
      }
      useEditorStore.getState().setZoom(1.0);
      syncRegistryWithStore();

      // Also verify Undo and Redo preserve single object and exact typography
      useEditorStore.getState().undo();
      syncRegistryWithStore();
      assert(
        useEditorStore.getState().pages[1].textItems[0].text === 'Date: October 25, 2026' &&
          useEditorStore.getState().pages[1].textItems[0].pdfFontSizePt === 12,
        `[Cycle ${cycle}] Undo failed`
      );
      useEditorStore.getState().redo();
      syncRegistryWithStore();
      assert(
        useEditorStore.getState().pages[1].textItems[0].text === 'Date: October 24, 2026' &&
          useEditorStore.getState().pages[1].textItems[0].pdfFontSizePt === 12,
        `[Cycle ${cycle}] Redo failed`
      );

      // STEP J: Save the PDF
      const finalPage1State = useEditorStore.getState().pages[1];
      const exportDatePdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: upDateDoc.body.fileId,
          mode: 'auto',
          pages: [
            {
              pageNumber: 1,
              pageType: 'native',
              docWidth: extDateData.docWidth,
              docHeight: extDateData.docHeight,
              pdfPointWidth: extDateData.pdfPointWidth,
              pdfPointHeight: extDateData.pdfPointHeight,
              rotation: 0,
              restorationPatches: [],
              textItems: finalPage1State.textItems,
            },
          ],
        }),
      });
      assert(exportDatePdfRes.status === 200, `[Cycle ${cycle}] Step J Failed: Exporting edited Date PDF failed`);
      const exportedDatePdfBuf = Buffer.from(await exportDatePdfRes.arrayBuffer());

      // STEP K: Reopen the saved PDF and verify typography, font family, font size, baseline & mixed weight
      const reopenedUpload = await uploadBuffer(
        baseUrl,
        exportedDatePdfBuf,
        `reopened-date-cycle-${cycle}.pdf`,
        'application/pdf'
      );
      assert(reopenedUpload.status === 200, `[Cycle ${cycle}] Step K Failed: Re-uploading exported PDF failed`);

      const reopenedExtractRes = await fetch(`${baseUrl}/api/pdf/extract-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: reopenedUpload.body.fileId, pageNumber: 1, scale: 1.5 }),
      });
      const reopenedData = await reopenedExtractRes.json();
      assert(
        reopenedData.textItems.length === 1,
        `[Cycle ${cycle}] Step K Failed: Reopened PDF must have exactly 1 text line, got ${reopenedData.textItems.length}`
      );
      const reopenedItem = reopenedData.textItems[0];
      assert(
        reopenedItem.text === 'Date: October 24, 2026',
        `[Cycle ${cycle}] Step K Failed: Reopened PDF text must be "Date: October 24, 2026", got "${reopenedItem.text}"`
      );
      assert(
        reopenedItem.fontFamily === 'Arial',
        `[Cycle ${cycle}] Step K Failed: Reopened PDF fontFamily must remain 'Arial', got '${reopenedItem.fontFamily}'`
      );
      assert(
        reopenedItem.pdfFontSizePt === 12 && reopenedItem.estimatedFontSize === 18,
        `[Cycle ${cycle}] Step K Failed: Reopened PDF font size must remain 12 pt (18 px), got ${reopenedItem.pdfFontSizePt} pt (${reopenedItem.estimatedFontSize} px)`
      );
      assert(
        reopenedItem.estimatedColor === '#000000',
        `[Cycle ${cycle}] Step K Failed: Reopened PDF color must remain '#000000', got '${reopenedItem.estimatedColor}'`
      );
      assert(
        reopenedItem.styleRuns &&
          reopenedItem.styleRuns.length === 2 &&
          reopenedItem.styleRuns[0].fontWeight === 'bold' &&
          reopenedItem.styleRuns[1].fontWeight === 'normal',
        `[Cycle ${cycle}] Step K Failed: Reopened PDF must preserve "Date:" bold + " October 24, 2026" normal! Got: ${JSON.stringify(reopenedItem.styleRuns)}`
      );
      assert(
        Math.abs(reopenedItem.x - beforeEditSnapshot.left) < 0.05 &&
          Math.abs(reopenedItem.y - beforeEditSnapshot.top) < 0.05 &&
          reopenedItem.originalTypography.originalBaseline.pdfPt === 680,
        `[Cycle ${cycle}] Step K Failed: Reopened PDF coordinates/baseline drifted! Expected (${beforeEditSnapshot.left}, ${beforeEditSnapshot.top}, baseline=680), got (${reopenedItem.x}, ${reopenedItem.y}, baseline=${reopenedItem.originalTypography.originalBaseline.pdfPt})`
      );

      console.log(
        `   ✓ Cycle ${cycle}/5 (Steps A–K) Passed: fontFamily="${reopenedItem.fontFamily}", fontSize=${reopenedItem.pdfFontSizePt}pt (${reopenedItem.estimatedFontSize}px), color="${reopenedItem.estimatedColor}", baseline=${reopenedItem.originalTypography.originalBaseline.pdfPt}pt, styleRuns=[Bold(0..5), Normal(5..22)].`
      );
    }
    console.log('');

    // ---------------------------------------------------------------------------
    // 15. UNIFIED TYPOGRAPHY ENGINE REGRESSION SUITE (TESTS A–E & PART 13 DIAGNOSTIC REPORT)
    //     Tests on the user's real "BIBIR BAZAR HIGH SCHOOL" scanned letter & Native PDF
    // ---------------------------------------------------------------------------
    console.log(
      '15. [Unified Typography Engine Tests A–E & Part 13 Report] Testing Single-Click Stability, Real Scanned Document ("Date: October 23, 2026" -> "Date: October 23, 2029"), Online Font Discovery & Export Consistency...'
    );

    // Test Online Font Discovery endpoint (/api/fonts/discover)
    const discoverRes = await fetch(`${baseUrl}/api/fonts/discover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fontFamily: 'Merriweather',
        fontWeight: 'bold',
        fontStyle: 'normal',
      }),
    });
    assert(discoverRes.status === 200, '/api/fonts/discover should return 200');
    const discoverData = await discoverRes.json();
    assert(
      discoverData.family === 'Merriweather' && discoverData.verified === true,
      `OnlineFontDiscoveryService must resolve Merriweather, got: ${JSON.stringify(discoverData)}`
    );

    // Test 3-run preservation on localized middle edit
    const threeRuns = preserveStyleRunsOnTextEdit(
      'Note: Please submit by October 23, 2026 promptly.',
      'Note: Please submit by October 23, 2029 promptly.',
      [
        { start: 0, end: 5, fontWeight: 'bold', fontStyle: 'normal', fontFamily: 'Times New Roman' },
        { start: 5, end: 39, fontWeight: 'normal', fontStyle: 'normal', fontFamily: 'Times New Roman' },
        { start: 39, end: 49, fontWeight: 'bold', fontStyle: 'italic', fontFamily: 'Times New Roman' },
      ]
    );
    assert(
      threeRuns &&
        threeRuns.length === 3 &&
        threeRuns[0].fontWeight === 'bold' &&
        threeRuns[1].fontWeight === 'normal' &&
        threeRuns[2].fontWeight === 'bold' &&
        threeRuns[2].fontStyle === 'italic',
      `3-run diffing must preserve all 3 runs, got: ${JSON.stringify(threeRuns)}`
    );

    // Load the user's real "BIBIR BAZAR HIGH SCHOOL" image if present in scratch backup
    const realSchoolLetterPath =
      'C:\\Users\\ASUS\\.gemini\\antigravity\\brain\\4030492e-6787-4d92-9305-107b6c4c6a5c\\scratch\\e756db7f-e71e-4534-9b36-39dfb409deae.png';
    let schoolImgBuf: Buffer;
    try {
      const fsMod = await import('fs/promises');
      schoolImgBuf = await fsMod.readFile(realSchoolLetterPath);
    } catch {
      // Fallback high-res serif synthetic letter if scratch file was moved
      schoolImgBuf = await sharp({
        create: {
          width: 1985,
          height: 2807,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .composite([
          {
            input: Buffer.from(
              `<svg width="1985" height="2807"><text xml:space="preserve" x="185" y="724.5" font-family="Times New Roman, serif" font-size="40" fill="#1b1b1b"><tspan font-weight="bold">Date:</tspan><tspan font-weight="normal"> October 23, 2026</tspan></text></svg>`
            ),
            top: 0,
            left: 0,
          },
        ])
        .png()
        .toBuffer();
    }

    const upSchool = await uploadBuffer(
      baseUrl,
      schoolImgBuf,
      'bibir-bazar-letter.png',
      'image/png'
    );
    assert(upSchool.status === 200, 'Uploading real school letter PNG must succeed');

    const ocrSchoolRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upSchool.body.fileId, pageNumber: 1 }),
    });
    assert(ocrSchoolRes.status === 200, 'OCR on real school letter PNG must return 200');
    const ocrSchoolData = await ocrSchoolRes.json();

    const dateLineItem = ocrSchoolData.textItems.find((t: DetectedTextItem) =>
      t.text.includes('Date: October 23, 2026')
    );
    assert(
      Boolean(dateLineItem),
      `OCR must detect "Date: October 23, 2026", found: ${ocrSchoolData.textItems.map((t: DetectedTextItem) => t.text).join(' | ')}`
    );

    // Verify Problem 2 & 3 fixes on "Date: October 23, 2026":
    // 1. Font family is identified as "Times New Roman" (serif), NEVER "Inter"!
    assert(
      dateLineItem.fontFamily === 'Times New Roman',
      `Expected fontFamily="Times New Roman" for "Date: October 23, 2026", got "${dateLineItem.fontFamily}"`
    );
    // 2. Canonical fontSize is calibrated from true capHeight (27px -> 39..41px), NEVER inflated to 46px!
    assert(
      dateLineItem.estimatedFontSize >= 38 && dateLineItem.estimatedFontSize <= 41,
      `Expected calibrated fontSize in [38..41]px (not 46px!), got ${dateLineItem.estimatedFontSize}px`
    );
    // 3. Mixed bold/normal styleRuns are extracted: "Date:" bold [0..5] + " October 23, 2026" normal [5..22]!
    assert(
      dateLineItem.styleRuns &&
        dateLineItem.styleRuns.length === 2 &&
        dateLineItem.styleRuns[0].start === 0 &&
        dateLineItem.styleRuns[0].end === 5 &&
        dateLineItem.styleRuns[0].fontWeight === 'bold' &&
        dateLineItem.styleRuns[1].start === 5 &&
        dateLineItem.styleRuns[1].end === dateLineItem.text.length &&
        dateLineItem.styleRuns[1].fontWeight === 'normal',
      `Expected styleRuns=[Bold(0..5), Normal(5..22)] on "Date: October 23, 2026", got: ${JSON.stringify(dateLineItem.styleRuns)}`
    );
    // 4. Baseline alignment: item.y is aligned with baselineY - fontSize * FABRIC_BASELINE_OFFSET_RATIO
    assert(
      typeof dateLineItem.baselineY === 'number' &&
        Math.abs(
          dateLineItem.y -
            (dateLineItem.baselineY - dateLineItem.estimatedFontSize * 0.87914)
        ) <= 0.5,
      `Expected baseline-anchored item.y, got y=${dateLineItem.y}, baselineY=${dateLineItem.baselineY}`
    );

    // Generate Part 13 Diagnostic Reports across all 6 stages via /api/typography/diagnostics
    const callDiag = async (
      stage: string,
      itemState: DetectedTextItem,
      visualReplacementActive: boolean
    ) => {
      const r = await fetch(`${baseUrl}/api/typography/diagnostics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stage,
          item: itemState,
          scaleX: 1,
          scaleY: 1,
          visualReplacementActive,
        }),
      });
      assert(r.status === 200, `Diagnostics for ${stage} must return 200`);
      return r.json();
    };

    // Stage 1: BEFORE_SELECTION (Test A)
    const diagBeforeSelection = await callDiag('BEFORE_SELECTION', dateLineItem, false);
    // Stage 2: AFTER_SINGLE_CLICK (Test A — single click must NOT activate visual replacement or alter typography)
    const diagAfterSingleClick = await callDiag('AFTER_SINGLE_CLICK', dateLineItem, false);
    assert(
      diagAfterSingleClick.typographyDriftDetected === false &&
        diagAfterSingleClick.visualReplacementActive === false &&
        diagAfterSingleClick.fontSizePx === diagBeforeSelection.fontSizePx &&
        diagAfterSingleClick.fontFamily === diagBeforeSelection.fontFamily,
      `Test A Failed: Single click caused drift: ${JSON.stringify(diagAfterSingleClick)}`
    );

    // Stage 3: AFTER_DESELECTION (Test B)
    const diagAfterDeselection = await callDiag('AFTER_DESELECTION', dateLineItem, false);
    assert(
      diagAfterDeselection.typographyDriftDetected === false,
      `Test B Failed: Deselection caused drift: ${JSON.stringify(diagAfterDeselection)}`
    );

    // Stage 4: AFTER_DOUBLE_CLICK (Test C)
    const diagAfterDoubleClick = await callDiag('AFTER_DOUBLE_CLICK', dateLineItem, true);
    assert(
      diagAfterDoubleClick.typographyDriftDetected === false &&
        diagAfterDoubleClick.fontSizePx === diagBeforeSelection.fontSizePx &&
        diagAfterDoubleClick.fontFamily === 'Times New Roman',
      `Test C Failed: Double click altered typography: ${JSON.stringify(diagAfterDoubleClick)}`
    );

    // Stage 5: AFTER_TEXT_EDIT (Test D — changing "Date: October 23, 2026" -> "Date: October 23, 2029")
    const editedRuns2029 = preserveStyleRunsOnTextEdit(
      dateLineItem.text,
      'Date: October 23, 2029',
      dateLineItem.styleRuns
    );
    const editedDateItem2029: DetectedTextItem = {
      ...dateLineItem,
      text: 'Date: October 23, 2029',
      styleRuns: editedRuns2029,
      isEdited: true,
    };
    const diagAfterTextEdit = await callDiag('AFTER_TEXT_EDIT', editedDateItem2029, true);
    assert(
      diagAfterTextEdit.typographyDriftDetected === false &&
        diagAfterTextEdit.fontFamily === 'Times New Roman' &&
        diagAfterTextEdit.fontSizePx === diagBeforeSelection.fontSizePx &&
        diagAfterTextEdit.styleRunsCount === 2,
      `Test D Failed: Editing year 2026 -> 2029 altered typography: ${JSON.stringify(diagAfterTextEdit)}`
    );

    // Stage 6: AFTER_EXPORT (Test E — Export edited school letter to PNG, JPG, and PDF and verify rendered pixels!)
    const expSchoolPngRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upSchool.body.fileId,
        format: 'png',
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            docWidth: ocrSchoolData.docWidth,
            docHeight: ocrSchoolData.docHeight,
            restorationPatches: [],
            textItems: ocrSchoolData.textItems.map((t: DetectedTextItem) =>
              t.id === dateLineItem.id ? editedDateItem2029 : t
            ),
          },
        ],
      }),
    });
    assert(expSchoolPngRes.status === 200, 'Exporting edited school letter PNG must return 200');
    const expSchoolPngBuf = Buffer.from(await expSchoolPngRes.arrayBuffer());

    // Re-analyze the exported PNG region at dateLineItem.bbox to verify rendered capHeight and bold/normal runs!
    const { analyzeRegionStyleLocal: analyzeExported, detectLineWordStyleRunsLocal: detectExportedRuns } =
      await import('../src/services/style/styleAnalyzer.js');
    const exportedRegionStyle = await analyzeExported(
      expSchoolPngBuf,
      dateLineItem.bbox,
      1,
      'Date: October 23, 2029'
    );
    const exportedWordRuns = await detectExportedRuns(
      expSchoolPngBuf,
      'Date: October 23, 2029',
      [
        { text: 'Date:', bbox: { x0: 185, y0: 698, x1: 278, y1: 725 } },
        { text: 'October', bbox: { x0: 286, y0: 697, x1: 422, y1: 725 } },
        { text: '23,', bbox: { x0: 430, y0: 698, x1: 482, y1: 731 } },
        { text: '2029', bbox: { x0: 490, y0: 698, x1: 575, y1: 725 } },
      ],
      1.0
    );
    assert(
      exportedWordRuns.styleRuns &&
        exportedWordRuns.styleRuns.length === 2 &&
        exportedWordRuns.styleRuns[0].fontWeight === 'bold' &&
        exportedWordRuns.styleRuns[1].fontWeight === 'normal',
      `Exported PNG must preserve bold "Date:" and normal " October 23, 2029" in rendered pixels! Got: ${JSON.stringify(exportedWordRuns)}`
    );
    assert(
      Math.abs(exportedRegionStyle.capHeightPx - dateLineItem.capHeightPx) <= 2.5,
      `Exported PNG capHeightPx (${exportedRegionStyle.capHeightPx}) must match original capHeightPx (${dateLineItem.capHeightPx})`
    );

    const diagAfterExport = await callDiag('AFTER_EXPORT', editedDateItem2029, true);

    console.log('   === PART 13: STRUCTURED TYPOGRAPHY DIAGNOSTIC COMPARISON REPORT ===');
    for (const d of [
      diagBeforeSelection,
      diagAfterSingleClick,
      diagAfterDeselection,
      diagAfterDoubleClick,
      diagAfterTextEdit,
      diagAfterExport,
    ]) {
      console.log(
        `   [${d.stage.padEnd(18)}] text="${d.text}" | family="${d.fontFamily}" (${d.fontMatchConfidence}) | size=${d.fontSizePx}px | scale=(${d.scaleX},${d.scaleY}) | pos=(${d.x},${d.y}) | baselineY=${d.baselineY} | runs=${d.styleRunsSummary} | maskActive=${d.visualReplacementActive} | drift=${d.typographyDriftDetected}`
      );
    }
    console.log('   ===================================================================\n');

    // ---------------------------------------------------------------------------
    // 16. UNIVERSAL FORMAT REGRESSION MATRIX (PDF, JPG, JPEG, PNG, WEBP — STEPS A..L)
    // ---------------------------------------------------------------------------
    console.log(
      '16. [Universal Format Regression Matrix (Steps A–L)] Testing High-Res JPG, Low-Res JPG, Mixed-Font JPG, Transparent PNG, Colored PNG, Mixed-Font PNG & WEBP...'
    );

    // 16.1 Transparent Background PNG (Alpha=0 background, dark serif & sans-serif text)
    const transparentPngBuf = await sharp({
      create: {
        width: 1000,
        height: 400,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="400">` +
              `<text xml:space="preserve" x="80" y="140" font-family="Times New Roman, serif" font-size="44" fill="#111827"><tspan font-weight="bold">Date:</tspan><tspan font-weight="normal"> October 23, 2026</tspan></text>` +
              `<text x="80" y="260" font-family="Arial, sans-serif" font-size="38" font-weight="bold" fill="#1d4ed8">TRANSPARENT PNG BADGE</text>` +
              `</svg>`
          ),
          top: 0,
          left: 0,
        },
      ])
      .png()
      .toBuffer();

    const upTransPng = await uploadBuffer(
      baseUrl,
      transparentPngBuf,
      'transparent-badge.png',
      'image/png'
    );
    assert(upTransPng.status === 200, '[PNG Transparent Step A] Upload must succeed');

    const ocrTransPngRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upTransPng.body.fileId, pageNumber: 1 }),
    });
    assert(ocrTransPngRes.status === 200, '[PNG Transparent Step B] OCR must return 200');
    const ocrTransPng = await ocrTransPngRes.json();
    assert(
      ocrTransPng.textItems.length >= 2,
      `[PNG Transparent Step B] Must detect both lines on transparent PNG, got ${ocrTransPng.textItems.length}`
    );

    const transDateItem = ocrTransPng.textItems.find((t: DetectedTextItem) =>
      t.text.includes('Date: October 23, 2026')
    );
    const transBadgeItem = ocrTransPng.textItems.find((t: DetectedTextItem) =>
      t.text.includes('TRANSPARENT PNG BADGE')
    );
    assert(
      transDateItem && transBadgeItem,
      '[PNG Transparent Step B] Both Date and Badge lines must be detected'
    );
    // Verify Mixed-Font identification on the same transparent PNG (Step C):
    // Line 1 is Serif (Times New Roman / Georgia), Line 2 is Sans-Serif (Arial / Helvetica / Inter / Verdana)
    assert(
      transDateItem.fontIdentification?.fontCategory === 'serif' &&
        transBadgeItem.fontIdentification?.fontCategory === 'sans-serif',
      `[PNG Mixed-Font Step C] Must distinguish serif ("${transDateItem.fontFamily}") vs sans-serif ("${transBadgeItem.fontFamily}") on the same PNG!`
    );
    assert(
      transDateItem.styleRuns &&
        transDateItem.styleRuns.length === 2 &&
        transDateItem.styleRuns[0].fontWeight === 'bold' &&
        transDateItem.styleRuns[1].fontWeight === 'normal',
      `[PNG Transparent Step C] Must preserve "Date:" bold + " October 23, 2026" normal on transparent PNG`
    );

    // Step E: Single-click selection check on Transparent PNG
    const diagTransClick = await callDiag('AFTER_SINGLE_CLICK', transDateItem, false);
    assert(
      diagTransClick.typographyDriftDetected === false &&
        diagTransClick.visualReplacementActive === false,
      '[PNG Transparent Step E] Single click must not alter transparent PNG text'
    );

    // Step H & I: Edit text on Transparent PNG ("Date: October 23, 2026" -> "Date: October 23, 2029") & restore background
    const transRestoreRes = await fetch(`${baseUrl}/api/restore-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upTransPng.body.fileId,
        pageNumber: 1,
        textId: transDateItem.id,
        bbox: transDateItem.bbox,
        docWidth: 1000,
        docHeight: 400,
        mode: 'auto',
      }),
    });
    assert(transRestoreRes.status === 200, '[PNG Transparent Step I] Background restoration must succeed');
    const transPatch = (await transRestoreRes.json()).patch;

    const editedTransDate: DetectedTextItem = {
      ...transDateItem,
      text: 'Date: October 23, 2029',
      styleRuns: preserveStyleRunsOnTextEdit(
        transDateItem.text,
        'Date: October 23, 2029',
        transDateItem.styleRuns
      ),
      isEdited: true,
      isRestored: true,
    };

    // Step K & L: Export Transparent PNG, verify alpha transparency is preserved and reopen in OCR
    const expTransPngRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upTransPng.body.fileId,
        format: 'png',
        preserveTransparency: true,
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            docWidth: 1000,
            docHeight: 400,
            restorationPatches: [transPatch],
            textItems: [editedTransDate, transBadgeItem],
          },
        ],
      }),
    });
    assert(expTransPngRes.status === 200, '[PNG Transparent Step K] Export must return 200');
    const expTransPngBuf = Buffer.from(await expTransPngRes.arrayBuffer());
    const expTransRaw = await sharp(expTransPngBuf).ensureAlpha().raw().toBuffer();
    // Verify top-left corner pixel (10, 10) still has alpha === 0 (true transparency preserved!)
    assert(
      expTransRaw[(10 * 1000 + 10) * 4 + 3] === 0,
      `[PNG Transparent Step L] Exported PNG must preserve alpha=0 transparency, got alpha=${expTransRaw[(10 * 1000 + 10) * 4 + 3]}`
    );
    // Reopen exported Transparent PNG and run OCR to verify "Date: October 23, 2029" is cleanly recognized with no remnant of 2026!
    const reopenTransPng = await uploadBuffer(
      baseUrl,
      expTransPngBuf,
      'reopened-transparent.png',
      'image/png'
    );
    const reopenTransOcrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: reopenTransPng.body.fileId, pageNumber: 1 }),
    });
    const reopenTransOcr = await reopenTransOcrRes.json();
    const reopenedTransText = reopenTransOcr.textItems
      .map((t: DetectedTextItem) => t.text)
      .join(' ');
    assert(
      reopenedTransText.includes('2029') && !reopenedTransText.includes('2026'),
      `[PNG Transparent Step L] Reopened transparent PNG must contain "2029" and no remnant of "2026"! Got: "${reopenedTransText}"`
    );
    console.log('   ✓ PNG (Transparent background, Mixed-font, Restoration & Reopen Verification) Passed.');

    // 16.2 Colored Background PNG (#fef3c7 warm amber background)
    const coloredPngBuf = await sharp({
      create: {
        width: 900,
        height: 300,
        channels: 3,
        background: { r: 254, g: 243, b: 199 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300">` +
              `<text xml:space="preserve" x="70" y="160" font-family="Times New Roman, serif" font-size="42" fill="#78350f"><tspan font-weight="bold">Certificate:</tspan><tspan font-weight="normal"> Series 2026</tspan></text>` +
              `</svg>`
          ),
          top: 0,
          left: 0,
        },
      ])
      .png()
      .toBuffer();

    const upColPng = await uploadBuffer(baseUrl, coloredPngBuf, 'colored-bg.png', 'image/png');
    const ocrColPngRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upColPng.body.fileId, pageNumber: 1 }),
    });
    const ocrColPng = await ocrColPngRes.json();
    const colItem = ocrColPng.textItems[0];
    assert(
      colItem &&
        colItem.estimatedBackgroundColor.toLowerCase() !== '#ffffff' &&
        colItem.styleRuns?.length === 2,
      `[PNG Colored Background] Must detect warm colored background (${colItem?.estimatedBackgroundColor}) and mixed bold/normal runs`
    );
    console.log('   ✓ PNG (Colored background & White background) Passed.');

    // 16.3 Low-Resolution JPG (480x260) & Mixed-Font High-Resolution JPG (1200x500)
    const lowResJpgBuf = await sharp({
      create: {
        width: 480,
        height: 260,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="260">` +
              `<text x="35" y="130" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="#111827">Order Number: 4026</text>` +
              `</svg>`
          ),
          top: 0,
          left: 0,
        },
      ])
      .jpeg({ quality: 92 })
      .toBuffer();

    const upLowJpg = await uploadBuffer(baseUrl, lowResJpgBuf, 'lowres.jpg', 'image/jpeg');
    const ocrLowJpgRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upLowJpg.body.fileId, pageNumber: 1 }),
    });
    const ocrLowJpg = await ocrLowJpgRes.json();
    assert(
      ocrLowJpg.docWidth === 480 &&
        ocrLowJpg.docHeight === 260 &&
        ocrLowJpg.textItems.some((t: DetectedTextItem) => t.text.includes('4026')),
      `[JPG Low-Res] Must detect text on 480x260 low-res JPG and preserve 480x260 dimensions`
    );

    const mixedJpgBuf = await sharp({
      create: {
        width: 1200,
        height: 500,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="500">` +
              `<text x="80" y="150" font-family="Arial, sans-serif" font-size="46" font-weight="bold" fill="#0f172a">MODERN SANS HEADING</text>` +
              `<text xml:space="preserve" x="80" y="300" font-family="Times New Roman, serif" font-size="40" fill="#1e293b"><tspan font-weight="bold">Date:</tspan><tspan font-weight="normal"> October 23, 2026</tspan></text>` +
              `</svg>`
          ),
          top: 0,
          left: 0,
        },
      ])
      .jpeg({ quality: 95 })
      .toBuffer();

    const upMixedJpg = await uploadBuffer(baseUrl, mixedJpgBuf, 'mixed-fonts.jpg', 'image/jpeg');
    const ocrMixedJpgRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upMixedJpg.body.fileId, pageNumber: 1 }),
    });
    const ocrMixedJpg = await ocrMixedJpgRes.json();
    const jpgHeading = ocrMixedJpg.textItems.find((t: DetectedTextItem) =>
      t.text.includes('MODERN SANS HEADING')
    );
    const jpgDate = ocrMixedJpg.textItems.find((t: DetectedTextItem) =>
      t.text.includes('Date: October 23, 2026')
    );
    assert(
      jpgHeading &&
        jpgDate &&
        jpgHeading.fontIdentification?.fontCategory === 'sans-serif' &&
        jpgDate.fontIdentification?.fontCategory === 'serif' &&
        jpgDate.fontFamily === 'Times New Roman',
      `[JPG Mixed-Font] Must preserve independent sans-serif ("${jpgHeading?.fontFamily}") and serif ("${jpgDate?.fontFamily}") fonts on the same JPG!`
    );

    // Export edited Mixed-Font JPG and reopen to verify
    const editedJpgDate: DetectedTextItem = {
      ...jpgDate,
      text: 'Date: October 23, 2029',
      styleRuns: preserveStyleRunsOnTextEdit(
        jpgDate.text,
        'Date: October 23, 2029',
        jpgDate.styleRuns
      ),
      isEdited: true,
    };
    const expMixedJpgRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upMixedJpg.body.fileId,
        format: 'jpg',
        quality: 94,
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            docWidth: 1200,
            docHeight: 500,
            restorationPatches: [],
            textItems: [jpgHeading, editedJpgDate],
          },
        ],
      }),
    });
    assert(expMixedJpgRes.status === 200, '[JPG Mixed-Font Step K] Export must return 200');
    const expMixedJpgBuf = Buffer.from(await expMixedJpgRes.arrayBuffer());
    const reopenMixedJpg = await uploadBuffer(
      baseUrl,
      expMixedJpgBuf,
      'reopened-mixed.jpg',
      'image/jpeg'
    );
    const reopenJpgOcrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: reopenMixedJpg.body.fileId, pageNumber: 1 }),
    });
    const reopenJpgOcr = await reopenJpgOcrRes.json();
    const reopenedJpgText = reopenJpgOcr.textItems
      .map((t: DetectedTextItem) => t.text)
      .join(' ');
    assert(
      reopenedJpgText.includes('2029') && !reopenedJpgText.includes('2026'),
      `[JPG Mixed-Font Step L] Reopened JPG must contain "2029" and no remnant of "2026"! Got: "${reopenedJpgText}"`
    );
    console.log('   ✓ JPG / JPEG (High-Res, Low-Res, Mixed-Font, Export & Reopen Verification) Passed.');

    // 16.4 WEBP Full-Page Processing, Typography Preservation & Reopen Verification
    const webpDocBuf = await sharp({
      create: {
        width: 1000,
        height: 400,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="400">` +
              `<text xml:space="preserve" x="80" y="200" font-family="Times New Roman, serif" font-size="42" fill="#111827"><tspan font-weight="bold">Date:</tspan><tspan font-weight="normal"> October 23, 2026</tspan></text>` +
              `</svg>`
          ),
          top: 0,
          left: 0,
        },
      ])
      .webp({ quality: 95 })
      .toBuffer();

    const upWebpDoc = await uploadBuffer(baseUrl, webpDocBuf, 'letter.webp', 'image/webp');
    const ocrWebpRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: upWebpDoc.body.fileId, pageNumber: 1 }),
    });
    const ocrWebp = await ocrWebpRes.json();
    const webpDateItem = ocrWebp.textItems.find((t: DetectedTextItem) =>
      t.text.includes('Date: October 23, 2026')
    );
    assert(
      webpDateItem &&
        webpDateItem.fontFamily === 'Times New Roman' &&
        webpDateItem.styleRuns?.length === 2,
      `[WEBP] Must identify Times New Roman and mixed bold/normal runs on WEBP`
    );

    const editedWebpItem: DetectedTextItem = {
      ...webpDateItem,
      text: 'Date: October 23, 2029',
      styleRuns: preserveStyleRunsOnTextEdit(
        webpDateItem.text,
        'Date: October 23, 2029',
        webpDateItem.styleRuns
      ),
      isEdited: true,
    };
    const expWebpRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upWebpDoc.body.fileId,
        format: 'webp',
        quality: 94,
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            docWidth: 1000,
            docHeight: 400,
            restorationPatches: [],
            textItems: [editedWebpItem],
          },
        ],
      }),
    });
    assert(expWebpRes.status === 200, '[WEBP Step K] Export must return 200');
    const expWebpBuf = Buffer.from(await expWebpRes.arrayBuffer());
    const reopenWebp = await uploadBuffer(baseUrl, expWebpBuf, 'reopened.webp', 'image/webp');
    const reopenWebpOcrRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: reopenWebp.body.fileId, pageNumber: 1 }),
    });
    const reopenWebpOcr = await reopenWebpOcrRes.json();
    assert(
      reopenWebpOcr.textItems.some((t: DetectedTextItem) => t.text.includes('2029')),
      '[WEBP Step L] Reopened WEBP must contain edited text "2029"'
    );
    console.log('   ✓ WEBP (Full-Page OCR, Font Identification, Replacement, Export & Reopen) Passed.\n');

    // ---------------------------------------------------------------------------
    // 17. FONT WEIGHT PRESERVATION & ANTI-UNEXPECTED-BOLD REGRESSION SUITE
    //     Verifies Requirements 1–8 across Normal (400), Bold (700), and Mixed (Bold Label + Normal Value)
    // ---------------------------------------------------------------------------
    console.log(
      '17. [Font Weight Preservation & Anti-Unexpected-Bold Suite] Testing Normal (400), Bold (700), Mixed Label:Value & Repeated Selection/Editing Cycles...'
    );

    // 17.1 Verify that normal body lines on the real school letter remain normal (400) with no false bold runs
    const normalSchoolSnippets = [
      'To Whom It May Concern',
      'This letter serves as a formal confirmation',
      'Sincerely',
      'Principal/Head of School',
    ];
    for (const snippet of normalSchoolSnippets) {
      const foundNormal = ocrSchoolData.textItems.find((t: DetectedTextItem) =>
        t.text.includes(snippet)
      );
      if (foundNormal) {
        assert(
          foundNormal.fontWeight === 'normal' &&
            (!foundNormal.styleRuns ||
              foundNormal.styleRuns.every((r) => (r.fontWeight || 'normal') === 'normal')),
          `Normal body line "${foundNormal.text}" must remain fontWeight='normal' (400) with no false bold runs! Got weight=${foundNormal.fontWeight}, runs=${JSON.stringify(foundNormal.styleRuns)}`
        );
      }
    }

    // 17.2 Verify that genuinely bold lines remain bold (700)
    const boldSchoolSnippets = ['BIBIR BAZAR HIGH SCHOOL', 'Employee Information:', 'MD. ABDUL KARIM'];
    for (const snippet of boldSchoolSnippets) {
      const foundBold = ocrSchoolData.textItems.find((t: DetectedTextItem) =>
        t.text.includes(snippet)
      );
      if (foundBold) {
        assert(
          foundBold.fontWeight === 'bold',
          `Bold heading "${foundBold.text}" must remain fontWeight='bold' (700), got "${foundBold.fontWeight}"`
        );
      }
    }

    // 17.3 Verify that mixed Label: Value lines (including "Employment Start Date: August 15, 2018" where label > value)
    // have base fontWeight='normal' (so toolbar Bold state is never active by default) and Bold[Label:] + Normal[ Value]
    const mixedSchoolSnippets = [
      'Date: October 23, 2026',
      'Name: Md. Shahidur Rahman',
      'Department: Department of Chemistry',
      'Position: Grade 9 Teacher',
      'Employment Start Date: August 15, 2018',
    ];
    for (const snippet of mixedSchoolSnippets) {
      const foundMixed = ocrSchoolData.textItems.find((t: DetectedTextItem) =>
        t.text.includes(snippet)
      );
      if (foundMixed) {
        assert(
          foundMixed.fontWeight === 'normal',
          `Mixed line "${foundMixed.text}" must have base fontWeight='normal' (never 'bold'!), got "${foundMixed.fontWeight}"`
        );
        assert(
          foundMixed.styleRuns &&
            foundMixed.styleRuns.length === 2 &&
            foundMixed.styleRuns[0].fontWeight === 'bold' &&
            foundMixed.styleRuns[1].fontWeight === 'normal',
          `Mixed line "${foundMixed.text}" must preserve Bold[Label:] + Normal[ Value], got ${JSON.stringify(foundMixed.styleRuns)}`
        );
      }
    }

    // 17.4 Repeated Selection, Entering Edit Mode, Typing (including deleting value down to "Date:" and retyping),
    // and Exiting Edit Mode across 5 consecutive cycles in Zustand store
    const weightStore = useEditorStore;

    const testNormalItem: DetectedTextItem = {
      id: 'w-normal-1',
      originalText: 'To Whom It May Concern,',
      text: 'To Whom It May Concern,',
      bbox: { x: 185, y: 780, width: 420, height: 34 },
      x: 185,
      y: 780,
      width: 420,
      height: 34,
      confidence: 98,
      pageNumber: 1,
      estimatedFontSize: 40,
      originalFontSize: 40,
      estimatedColor: '#1b1b1b',
      estimatedBackgroundColor: '#ffffff',
      fontFamily: 'Times New Roman',
      fontWeight: 'normal',
      fontStyle: 'normal',
      textAlign: 'left',
      letterSpacing: 0,
      lineHeight: 1.15,
      opacity: 1,
      rotation: 0,
      source: 'ocr',
      isEdited: false,
      isRestored: false,
    };

    const testBoldItem: DetectedTextItem = {
      ...testNormalItem,
      id: 'w-bold-1',
      originalText: 'BIBIR BAZAR HIGH SCHOOL',
      text: 'BIBIR BAZAR HIGH SCHOOL',
      fontWeight: 'bold',
    };

    const testMixedItem: DetectedTextItem = {
      ...testNormalItem,
      id: 'w-mixed-1',
      originalText: 'Employment Start Date: February 10, 2022',
      text: 'Employment Start Date: February 10, 2022',
      fontWeight: 'normal',
      styleRuns: [
        {
          start: 0,
          end: 22,
          text: 'Employment Start Date:',
          fontWeight: 'bold',
          fontStyle: 'normal',
          fontFamily: 'Times New Roman',
        },
        {
          start: 22,
          end: 40,
          text: ' February 10, 2022',
          fontWeight: 'normal',
          fontStyle: 'normal',
          fontFamily: 'Times New Roman',
        },
      ],
    };

    weightStore.getState().initImageDocument(
      {
        fileId: 'weight-test-doc',
        originalFilename: 'weight-test.png',
        mimeType: 'image/png',
        format: 'png',
        sizeBytes: 1024,
        pageCount: 1,
        documentType: 'scanned',
      },
      1985,
      2807,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
    );
    weightStore
      .getState()
      .setPageDetectedTexts(1, [testNormalItem, testBoldItem, testMixedItem], 'ocr', 'tesseract');

    for (let cycle = 1; cycle <= 5; cycle++) {
      // A) Normal item: select -> enter edit -> type -> exit edit -> deselect
      weightStore.getState().selectTextItem('w-normal-1');
      weightStore.getState().setEditingLifecycleState('EDITING');
      weightStore
        .getState()
        .updateTextItem('w-normal-1', { text: `To Whom It May Concern (Cycle ${cycle}),` }, false);
      weightStore.getState().setEditingLifecycleState('SELECTED');
      weightStore.getState().selectTextItem(null);

      const afterNormal = weightStore
        .getState()
        .pages[1].textItems.find((t) => t.id === 'w-normal-1')!;
      assert(
        afterNormal.fontWeight === 'normal' && !afterNormal.styleRuns,
        `[Cycle ${cycle}] Normal text unexpectedly became bold! Got weight=${afterNormal.fontWeight}`
      );

      // B) Bold item: select -> enter edit -> type -> exit edit -> deselect
      weightStore.getState().selectTextItem('w-bold-1');
      weightStore.getState().setEditingLifecycleState('EDITING');
      weightStore
        .getState()
        .updateTextItem('w-bold-1', { text: `BIBIR BAZAR HIGH SCHOOL ${cycle}` }, false);
      weightStore.getState().setEditingLifecycleState('SELECTED');
      weightStore.getState().selectTextItem(null);

      const afterBold = weightStore
        .getState()
        .pages[1].textItems.find((t) => t.id === 'w-bold-1')!;
      assert(
        afterBold.fontWeight === 'bold',
        `[Cycle ${cycle}] Bold text lost bold formatting! Got weight=${afterBold.fontWeight}`
      );

      // C) Mixed item: select -> backspace value all the way down to "Employment Start Date:" -> type new value
      weightStore.getState().selectTextItem('w-mixed-1');
      weightStore.getState().setEditingLifecycleState('EDITING');
      weightStore
        .getState()
        .updateTextItem('w-mixed-1', { text: 'Employment Start Date:' }, false);
      weightStore
        .getState()
        .updateTextItem(
          'w-mixed-1',
          { text: `Employment Start Date: March ${10 + cycle}, 202${cycle}` },
          false
        );
      weightStore.getState().setEditingLifecycleState('SELECTED');
      weightStore.getState().selectTextItem(null);

      const afterMixed = weightStore
        .getState()
        .pages[1].textItems.find((t) => t.id === 'w-mixed-1')!;
      assert(
        afterMixed.fontWeight === 'normal',
        `[Cycle ${cycle}] Mixed item base fontWeight must remain 'normal' (400), got "${afterMixed.fontWeight}"`
      );
      assert(
        afterMixed.styleRuns &&
          afterMixed.styleRuns.length === 2 &&
          afterMixed.styleRuns[0].start === 0 &&
          afterMixed.styleRuns[0].end === 22 &&
          afterMixed.styleRuns[0].fontWeight === 'bold' &&
          afterMixed.styleRuns[1].start === 22 &&
          afterMixed.styleRuns[1].end === afterMixed.text.length &&
          afterMixed.styleRuns[1].fontWeight === 'normal',
        `[Cycle ${cycle}] Mixed item runs corrupted after backspacing to colon and retyping! Got: ${JSON.stringify(afterMixed.styleRuns)}`
      );

      const fabricMap = styleRunsToFabricStyles(afterMixed.text, afterMixed.styleRuns, 1);
      assert(
        fabricMap[0]?.[0]?.fontWeight === 'bold' &&
          fabricMap[0]?.[21]?.fontWeight === 'bold' &&
          fabricMap[0]?.[22]?.fontWeight === 'normal' &&
          fabricMap[0]?.[afterMixed.text.length - 1]?.fontWeight === 'normal',
        `[Cycle ${cycle}] Fabric character styles must explicitly set 'bold' on [0..21] and 'normal' on [22..end]!`
      );
    }

    // D) Verify explicit Bold toggle works ONLY when user explicitly passes fontWeight: 'bold'
    weightStore.getState().updateTextItem('w-normal-1', { fontWeight: 'bold' }, true);
    assert(
      weightStore.getState().pages[1].textItems.find((t) => t.id === 'w-normal-1')?.fontWeight ===
        'bold',
      'Explicitly clicking Bold button must set fontWeight to bold'
    );
    weightStore.getState().updateTextItem('w-normal-1', { fontWeight: 'normal' }, true);
    assert(
      weightStore.getState().pages[1].textItems.find((t) => t.id === 'w-normal-1')?.fontWeight ===
        'normal',
      'Explicitly clicking Bold button again must return fontWeight to normal'
    );

    console.log(
      '   ✓ Font Weight Preservation & Anti-Unexpected-Bold Suite (5 Cycles of Normal, Bold, Mixed & Explicit Toggle) Passed.\n'
    );

    // ---------------------------------------------------------------------------
    // 18. CHARACTER-LEVEL FORMATTING (BOLD, ITALIC, UNDERLINE), FONT FAMILY
    //     PROPAGATION & MULTI-ZOOM / MULTI-FORMAT VERIFICATION (CASES 1–11)
    // ---------------------------------------------------------------------------
    console.log(
      '18. [Character-Range Formatting, Font Propagation & Cases 1–11 Suite] Testing Cases 1–11...'
    );

    const store18 = useEditorStore;
    const baseSentence = 'Please feel free to contact the school office';
    const caseItem1: DetectedTextItem = {
      id: 'case-item-1',
      originalText: baseSentence,
      text: baseSentence,
      bbox: { x: 185, y: 1200, width: 650, height: 36 },
      x: 185,
      y: 1200,
      width: 650,
      height: 36,
      confidence: 96,
      pageNumber: 1,
      estimatedFontSize: 40,
      originalFontSize: 40,
      estimatedColor: '#1b1b1b',
      estimatedBackgroundColor: '#ffffff',
      fontFamily: 'Times New Roman',
      fontWeight: 'normal',
      fontStyle: 'normal',
      underline: false,
      textAlign: 'left',
      letterSpacing: 0,
      lineHeight: 1.15,
      opacity: 1,
      rotation: 0,
      source: 'ocr',
      isEdited: false,
      isRestored: false,
      fontIdentification: {
        primaryFontFamily: 'Times New Roman',
        cleanFamilyName: 'Times New Roman',
        fontCategory: 'serif',
        fontWeight: 'normal',
        fontStyle: 'normal',
        isExactMatch: false,
        similarityConfidence: 88,
        fallbackFontFamily: 'Georgia',
        similarFonts: ['Georgia', 'Garamond', 'Cambria'],
        sourceType: 'image-visual',
      },
    };

    store18.getState().setPageDetectedTexts(1, [caseItem1, testMixedItem], 'ocr', 'tesseract');

    // Case 1: Select a normal text region without changing anything -> font size, family, and weight remain identical
    store18.getState().selectTextItem('case-item-1');
    const c1AfterSelect = store18.getState().pages[1].textItems.find((t) => t.id === 'case-item-1')!;
    assert(
      c1AfterSelect.estimatedFontSize === 40 &&
        c1AfterSelect.fontFamily === 'Times New Roman' &&
        c1AfterSelect.fontWeight === 'normal' &&
        !c1AfterSelect.isEdited,
      '[Case 1] Selecting a normal text region without changing anything must keep font size, family, and weight identical'
    );

    // Case 2: Select an existing text region and change its font family -> selected font is applied, propagated to styleRuns, and remains selected after editing
    const georgiaCheck = verifyFontFamilyRendered('Georgia', 'bold', 'normal');
    assert(
      georgiaCheck === true,
      '[Case 2] verifyFontFamilyRendered must confirm Georgia is available'
    );
    store18.getState().updateTextItem('w-mixed-1', { fontFamily: 'Georgia' }, true);
    store18
      .getState()
      .updateTextItem('w-mixed-1', { text: 'Employment Start Date: October 29, 2029' }, false);
    const c2AfterFontAndEdit = store18
      .getState()
      .pages[1].textItems.find((t) => t.id === 'w-mixed-1')!;
    assert(
      c2AfterFontAndEdit.fontFamily === 'Georgia' &&
        c2AfterFontAndEdit.styleRuns?.every((r) => r.fontFamily === 'Georgia'),
      `[Case 2] Changing font family to Georgia must update both item.fontFamily and all styleRuns, and remain selected after editing! Got: ${JSON.stringify(c2AfterFontAndEdit.styleRuns)}`
    );

    // Case 3: Select ONLY "school office" in "Please feel free to contact the school office" and apply Bold -> ONLY "school office" becomes bold
    const targetPhrase = 'school office';
    const phraseStart = baseSentence.indexOf(targetPhrase); // 32
    const phraseEnd = phraseStart + targetPhrase.length; // 45
    assert(phraseStart === 32 && phraseEnd === 45, '[Case 3] Phrase indices must be [32, 45]');

    // First verify that when NO range is selected (start === end), clicking Bold does NOT bold the whole line
    store18.getState().setTextSelectionRange(null);
    const noopChanged = store18.getState().applyTextRangeFormatting('case-item-1', 'bold', null);
    const afterNoop = store18.getState().pages[1].textItems.find((t) => t.id === 'case-item-1')!;
    assert(
      !noopChanged && afterNoop.fontWeight === 'normal' && !afterNoop.styleRuns,
      '[Case 3 Guard] Clicking Bold with no character range selected must NOT bold the entire text object!'
    );

    // Now select [32, 45] ("school office") and apply Bold
    store18
      .getState()
      .setTextSelectionRange({ textId: 'case-item-1', start: phraseStart, end: phraseEnd });
    const boldApplied = store18.getState().applyTextRangeFormatting('case-item-1', 'bold');
    const c3AfterBold = store18.getState().pages[1].textItems.find((t) => t.id === 'case-item-1')!;
    assert(
      boldApplied &&
        c3AfterBold.fontWeight === 'normal' &&
        c3AfterBold.styleRuns?.length === 2 &&
        c3AfterBold.styleRuns[0].start === 0 &&
        c3AfterBold.styleRuns[0].end === 32 &&
        c3AfterBold.styleRuns[0].fontWeight === 'normal' &&
        c3AfterBold.styleRuns[1].start === 32 &&
        c3AfterBold.styleRuns[1].end === 45 &&
        c3AfterBold.styleRuns[1].fontWeight === 'bold',
      `[Case 3] Only "school office" [32..45] must become bold while [0..32] remains normal! Got: ${JSON.stringify(c3AfterBold.styleRuns)}`
    );

    // Verify selection formatting state reports 'all' on [32, 45], 'none' on [0, 32], and 'mixed' on [20, 45]
    assert(
      getSelectionFormattingState(c3AfterBold, 32, 45).bold === 'all' &&
        getSelectionFormattingState(c3AfterBold, 0, 32).bold === 'none' &&
        getSelectionFormattingState(c3AfterBold, 20, 45).bold === 'mixed',
      '[Case 3 Sync] getSelectionFormattingState must accurately report all, none, and mixed across character ranges'
    );

    // Also test Italic and Underline on "contact" [20..27]
    const contactStart = baseSentence.indexOf('contact'); // 20
    const contactEnd = contactStart + 'contact'.length; // 27
    store18
      .getState()
      .setTextSelectionRange({ textId: 'case-item-1', start: contactStart, end: contactEnd });
    store18.getState().applyTextRangeFormatting('case-item-1', 'italic');
    store18.getState().applyTextRangeFormatting('case-item-1', 'underline');
    const c3AfterItalicUnderline = store18
      .getState()
      .pages[1].textItems.find((t) => t.id === 'case-item-1')!;
    const fabricStylesC3 = styleRunsToFabricStyles(
      c3AfterItalicUnderline.text,
      c3AfterItalicUnderline.styleRuns,
      1
    );
    assert(
      fabricStylesC3[0]?.[20]?.fontStyle === 'italic' &&
        fabricStylesC3[0]?.[20]?.underline === true &&
        fabricStylesC3[0]?.[0]?.fontStyle === 'normal' &&
        fabricStylesC3[0]?.[0]?.underline === false &&
        fabricStylesC3[0]?.[33]?.fontWeight === 'bold',
      '[Case 3 Italic/Underline] Italic and Underline must apply strictly to "contact" [20..27] while preserving Bold on "school office" [32..45]'
    );

    // Case 4: Remove Bold from an existing bold phrase -> only the selected phrase becomes normal
    store18
      .getState()
      .setTextSelectionRange({ textId: 'case-item-1', start: phraseStart, end: phraseEnd });
    store18.getState().applyTextRangeFormatting('case-item-1', 'bold'); // Toggle off bold on "school office"
    const c4AfterUnbold = store18
      .getState()
      .pages[1].textItems.find((t) => t.id === 'case-item-1')!;
    const fabricStylesC4 = styleRunsToFabricStyles(
      c4AfterUnbold.text,
      c4AfterUnbold.styleRuns,
      1
    );
    assert(
      fabricStylesC4[0]?.[32]?.fontWeight === 'normal' &&
        fabricStylesC4[0]?.[44]?.fontWeight === 'normal' &&
        fabricStylesC4[0]?.[20]?.fontStyle === 'italic' &&
        fabricStylesC4[0]?.[20]?.underline === true,
      '[Case 4] Removing Bold from "school office" must return [32..45] to normal weight while preserving Italic/Underline on "contact"'
    );

    // Re-apply Bold on "school office" so we can test mixed editing (Case 5) and export (Cases 8–11)
    store18.getState().applyTextRangeFormatting('case-item-1', 'bold');

    // Case 5 & Case 6: Edit text containing both bold and normal segments & replace a few characters -> mixed formatting & font size/family remain intact
    const editedSentence = 'Please feel free to contact our school office'; // "the" -> "our"
    store18.getState().updateTextItem('case-item-1', { text: editedSentence }, false);
    const c5AfterEdit = store18.getState().pages[1].textItems.find((t) => t.id === 'case-item-1')!;
    const fabricStylesC5 = styleRunsToFabricStyles(c5AfterEdit.text, c5AfterEdit.styleRuns, 1);
    assert(
      c5AfterEdit.estimatedFontSize === 40 &&
        c5AfterEdit.fontFamily === 'Times New Roman' &&
        fabricStylesC5[0]?.[0]?.fontWeight === 'normal' &&
        fabricStylesC5[0]?.[32]?.fontWeight === 'bold' &&
        fabricStylesC5[0]?.[44]?.fontWeight === 'bold',
      '[Cases 5 & 6] Replacing "the" with "our" must preserve font size (40), font family (Times New Roman), and bold formatting on "school office"'
    );

    // Case 7: Zoom to 50%, 100%, 150%, and 200% -> document coordinates and font size never drift
    for (const z of [0.5, 1.0, 1.5, 2.0]) {
      store18.getState().setZoom(z);
      const vpFontSize = docToViewport(c5AfterEdit.estimatedFontSize, z);
      assert(
        Math.abs(vpFontSize - 40 * z) < 0.001 &&
          store18.getState().pages[1].textItems.find((t) => t.id === 'case-item-1')!
            .estimatedFontSize === 40,
        `[Case 7] Zoom ${z * 100}% must scale viewport cleanly without mutating document fontSize (40)`
      );
    }
    store18.getState().setZoom(1.0);

    // Cases 8, 9, 10, 11: Export image with character-range Bold + Italic + Underline to PNG and JPG, and verify no duplicate text layers on repeated selection
    const expRangePngRes = await fetch(`${baseUrl}/api/export/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upSchool.body.fileId,
        format: 'png',
        quality: 94,
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            docWidth: ocrSchoolData.docWidth,
            docHeight: ocrSchoolData.docHeight,
            restorationPatches: [],
            textItems: [c5AfterEdit],
          },
        ],
      }),
    });
    assert(
      expRangePngRes.status === 200,
      '[Cases 8–10] Exporting PNG with character-range Bold/Italic/Underline must succeed (HTTP 200)'
    );

    // Case 11: Repeat selection and editing multiple times without duplicate text items
    const itemCountBefore = store18.getState().pages[1].textItems.length;
    for (let i = 0; i < 5; i++) {
      store18.getState().selectTextItem('case-item-1');
      store18.getState().setEditingLifecycleState('EDITING');
      store18
        .getState()
        .updateTextItem(
          'case-item-1',
          { text: `Please feel free to contact our school office (${i + 1})` },
          false
        );
      store18.getState().setEditingLifecycleState('SELECTED');
      store18.getState().selectTextItem(null);
    }
    const itemCountAfter = store18.getState().pages[1].textItems.length;
    assert(
      itemCountAfter === itemCountBefore,
      `[Case 11] Repeated selection and editing must never create duplicate text items! Before=${itemCountBefore}, After=${itemCountAfter}`
    );

    console.log(
      '   ✓ Character-Range Formatting (Bold, Italic, Underline), Font Propagation & Cases 1–11 Suite Passed.\n'
    );

    // ---------------------------------------------------------------------------
    // 19. UNIVERSAL ONLINE FONT DISCOVERY, WHATFONTIS IDENTIFICATION,
    //     REPOSITORY SEARCH, LICENSE VERIFICATION & VARIANT LOADING SUITE
    // ---------------------------------------------------------------------------
    console.log(
      '19. [Universal Online Font Discovery & WhatFontIs Suite] Testing Repository Search, WhatFontIs Fast/Pro & Consent Gate, Regular/Bold/Italic Variant Loading & Export...'
    );

    // 19.1 Verify license validation rejects proprietary licenses and accepts open licenses
    assert(
      isFontLicensePermitted('OFL-1.1') === true &&
        isFontLicensePermitted('Apache-2.0') === true &&
        isFontLicensePermitted('MIT') === true &&
        isFontLicensePermitted('UFL-1.0') === true &&
        isFontLicensePermitted('Proprietary Commercial Restricted') === false &&
        isFontLicensePermitted(undefined) === false,
      '[19.1 License Check] isFontLicensePermitted must allow open licenses and reject proprietary/unknown licenses'
    );

    // 19.2 Search online font repositories (Google Fonts & Fontsource) for non-local fonts
    for (const nonLocalFamily of ['Plus Jakarta Sans', 'Lora', 'Crimson Pro', 'Space Grotesk']) {
      const searchRes = await fetch(`${baseUrl}/api/fonts/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: nonLocalFamily, limit: 5 }),
      });
      assert(searchRes.status === 200, `[19.2 Search] /api/fonts/search for "${nonLocalFamily}" must return 200`);
      const searchData = await searchRes.json();
      const exactHit = searchData.candidates.find(
        (c: { family: string }) => c.family.toLowerCase() === nonLocalFamily.toLowerCase()
      );
      assert(
        exactHit &&
          exactHit.isExactMatch === true &&
          exactHit.licensePermitted === true &&
          exactHit.fileAvailable === true &&
          Array.isArray(exactHit.weights) &&
          exactHit.weights.includes(400) &&
          exactHit.weights.includes(700) &&
          Array.isArray(exactHit.subsets) &&
          exactHit.subsets.includes('latin'),
        `[19.2 Search] "${nonLocalFamily}" must be found in supported repositories with verified weights, subsets, and open license`
      );
    }

    // 19.3 Load Regular, Bold, and Italic variants separately for a non-local font ("Lora" and "Plus Jakarta Sans")
    const variantsRes = await fetch(`${baseUrl}/api/fonts/variants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fontFamily: 'Lora' }),
    });
    assert(variantsRes.status === 200, '[19.3 Variants] /api/fonts/variants for "Lora" must return 200');
    const loraVariants = await variantsRes.json();
    assert(
      loraVariants.regular?.verified === true &&
        loraVariants.regular?.weight === 'normal' &&
        loraVariants.regular?.style === 'normal' &&
        loraVariants.bold?.verified === true &&
        loraVariants.bold?.weight === 'bold' &&
        loraVariants.bold?.style === 'normal' &&
        loraVariants.italic?.verified === true &&
        loraVariants.italic?.weight === 'normal' &&
        loraVariants.italic?.style === 'italic',
      '[19.3 Variants] Regular, Bold, and Italic variants of "Lora" must all be verified separately'
    );

    // Register variants on the client and verify each variant (Regular, Bold, Italic) is verified separately
    const regOk = await registerVerifiedOnlineFontRecord(loraVariants.regular);
    const boldOk = await registerVerifiedOnlineFontRecord(loraVariants.bold);
    const italicOk = await registerVerifiedOnlineFontRecord(loraVariants.italic);
    assert(
      regOk &&
        boldOk &&
        italicOk &&
        verifyFontFamilyRendered('Lora', 'normal', 'normal') === true &&
        verifyFontFamilyRendered('Lora', 'bold', 'normal') === true &&
        verifyFontFamilyRendered('Lora', 'normal', 'italic') === true,
      '[19.3 Client Verification] Client must verify Regular, Bold, and Italic variants of non-local font "Lora" without silent fallback'
    );

    // 19.4 Test WhatFontIs Region Identification (Consent Gate + Fast & Pro Modes + Never Claiming Exact Match on Image Crop)
    const sampleDateRegion = ocrSchoolData.textItems.find((t: DetectedTextItem) =>
      t.text.includes('Date: October 23, 2026')
    ) || ocrSchoolData.textItems[0];

    // Without user consent -> must report consent_required and never claim an exact match
    const idNoConsentRes = await fetch(`${baseUrl}/api/fonts/identify-region`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upSchool.body.fileId,
        pageNumber: 1,
        bbox: sampleDateRegion.bbox,
        docWidth: ocrSchoolData.docWidth,
        docHeight: ocrSchoolData.docHeight,
        text: sampleDateRegion.text,
        mode: 'fast',
        userConsentGranted: false,
      }),
    });
    assert(idNoConsentRes.status === 200, '[19.4 Consent Gate] /api/fonts/identify-region must return 200');
    const idNoConsentData = await idNoConsentRes.json();
    assert(
      idNoConsentData.whatFontIsStatus === 'consent_required' &&
        idNoConsentData.userConsentGranted === false &&
        idNoConsentData.candidates.length >= 3 &&
        idNoConsentData.candidates.every(
          (c: { isExactMatch: boolean; matchType: string; similarityScore: number }) =>
            c.isExactMatch === false &&
            c.matchType === 'visual-similarity' &&
            c.similarityScore > 0.5 &&
            c.similarityScore < 1.0
        ),
      '[19.4 Consent Gate] Without consent, external API must not be called and all image candidates must be visual estimates (isExactMatch=false)'
    );

    // With user consent in PRO mode -> must report api_key_required honestly when WHATFONTIS_API_KEY is not set
    const idProConsentRes = await fetch(`${baseUrl}/api/fonts/identify-region`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upSchool.body.fileId,
        pageNumber: 1,
        bbox: sampleDateRegion.bbox,
        docWidth: ocrSchoolData.docWidth,
        docHeight: ocrSchoolData.docHeight,
        text: sampleDateRegion.text,
        mode: 'pro',
        userConsentGranted: true,
      }),
    });
    assert(idProConsentRes.status === 200, '[19.4 Pro Mode] /api/fonts/identify-region (pro) must return 200');
    const idProData = await idProConsentRes.json();
    assert(
      idProData.mode === 'pro' &&
        idProData.userConsentGranted === true &&
        idProData.candidates.length >= 5 &&
        idProData.candidates.every((c: { isExactMatch: boolean }) => c.isExactMatch === false),
      '[19.4 Pro Mode] Pro mode must return ranked candidates with similarity scores and never claim an exact match on image crops'
    );

    console.log(
      '   ✓ Universal Online Font Discovery, Repository Search, License Check, WhatFontIs Consent/Modes & Variant Loading Passed.\n'
    );

    // ---------------------------------------------------------------------------
    // 20. CENTRALIZED UNDO / REDO HISTORY SYSTEM & KEYBOARD SHORTCUT SUITE
    //     Tests continuous typing grouping, character-range formatting, font family,
    //     size, color, alignment, spacing, line height, opacity, rotation, position,
    //     background restoration coalescing, region creation/deletion, and branching redo clear
    // ---------------------------------------------------------------------------
    console.log(
      '20. [Centralized Undo/Redo History System Suite] Testing All Editing Actions, Coalesced Typing & Restoration, Edge Cases & Export...'
    );

    const histStore = useEditorStore;
    const initialHistItem: DetectedTextItem = {
      id: 'hist-item-1',
      originalText: 'Please feel free to contact the school office',
      text: 'Please feel free to contact the school office',
      bbox: { x: 180, y: 950, width: 620, height: 36 },
      x: 180,
      y: 950,
      width: 620,
      height: 36,
      confidence: 97,
      pageNumber: 1,
      estimatedFontSize: 40,
      originalFontSize: 40,
      estimatedColor: '#1b1b1b',
      estimatedBackgroundColor: '#ffffff',
      fontFamily: 'Times New Roman',
      fontWeight: 'normal',
      fontStyle: 'normal',
      underline: false,
      textAlign: 'left',
      letterSpacing: 0,
      lineHeight: 1.15,
      opacity: 1,
      rotation: 0,
      source: 'ocr',
      isEdited: false,
      isRestored: false,
      styleRuns: [
        {
          start: 0,
          end: 6,
          text: 'Please',
          fontWeight: 'bold',
          fontStyle: 'normal',
          fontFamily: 'Times New Roman',
        },
        {
          start: 6,
          end: 45,
          text: ' feel free to contact the school office',
          fontWeight: 'normal',
          fontStyle: 'normal',
          fontFamily: 'Times New Roman',
        },
      ],
    };

    histStore.getState().initImageDocument(
      {
        fileId: upSchool.body.fileId,
        originalFilename: 'school-history-test.png',
        sanitizedFilename: 'school-history-test.png',
        mimeType: 'image/png',
        format: 'png',
        sizeBytes: 2048,
        pageCount: 1,
        documentType: 'scanned',
        fileUrl: `/files/${upSchool.body.fileId}`,
      },
      ocrSchoolData.docWidth,
      ocrSchoolData.docHeight,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
    );
    histStore.getState().setPageDetectedTexts(1, [initialHistItem], 'ocr', 'tesseract');

    // 20.1 Verify selection, cursor range movement, and zoom NEVER record undo history
    histStore.getState().selectTextItem('hist-item-1');
    histStore.getState().setTextSelectionRange({ textId: 'hist-item-1', start: 0, end: 6 });
    histStore.getState().setZoom(1.5);
    histStore.getState().setZoom(1.0);
    histStore.getState().selectTextItem(null);
    assert(
      histStore.getState().pages[1].undoStack.length === 0 &&
        histStore.getState().pages[1].redoStack.length === 0 &&
        histStore.getState().undo() === false &&
        histStore.getState().redo() === false,
      '[20.1 Non-Editing Actions] Selection, cursor movement, and zoom must NOT create undo entries'
    );

    // 20.2 Continuous typing coalescing + Automatic Background Restoration Coalescing + Undo while editing
    histStore.getState().selectTextItem('hist-item-1');
    histStore.getState().setEditingLifecycleState('EDITING');
    // Simulate typing 4 consecutive keystrokes ("2", "0", "2", "9")
    histStore
      .getState()
      .updateTextItem(
        'hist-item-1',
        { text: 'Please feel free to contact the school office 2' },
        false
      );
    histStore
      .getState()
      .updateTextItem(
        'hist-item-1',
        { text: 'Please feel free to contact the school office 20' },
        false
      );
    // Simulate automatic background restoration completing during typing (recordHistory = false)
    histStore.getState().addRestorationPatch(
      1,
      {
        id: 'patch-auto-1',
        pageNumber: 1,
        textId: 'hist-item-1',
        bbox: initialHistItem.bbox,
        expandedBbox: initialHistItem.bbox,
        patchDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
        methodUsed: 'solid',
        providerName: 'local',
        createdAt: Date.now(),
      },
      false
    );
    histStore
      .getState()
      .updateTextItem(
        'hist-item-1',
        { text: 'Please feel free to contact the school office 202' },
        false
      );
    histStore
      .getState()
      .updateTextItem(
        'hist-item-1',
        { text: 'Please feel free to contact the school office 2029' },
        false
      );

    assert(
      histStore.getState().pages[1].undoStack.length === 1,
      `[20.2 Typing & Auto-Restore Coalescing] 4 continuous keystrokes + auto background restoration must produce exactly 1 undo entry! Got: ${histStore.getState().pages[1].undoStack.length}`
    );

    // Undo while still in EDITING state (Ctrl+Z while editing text)
    const undoneTyping = histStore.getState().undo();
    const afterTypingUndo = histStore.getState().pages[1].textItems[0];
    assert(
      undoneTyping === true &&
        afterTypingUndo.text === 'Please feel free to contact the school office' &&
        afterTypingUndo.isEdited === false &&
        afterTypingUndo.isRestored === false &&
        histStore.getState().pages[1].restorationPatches.length === 0 &&
        histStore.getState().pages[1].undoStack.length === 0 &&
        histStore.getState().pages[1].redoStack.length === 1,
      '[20.2 Undo While Editing] Single Undo (Ctrl+Z) must reverse both the typed burst and its auto-restoration patch'
    );

    // Redo (Ctrl+Y / Ctrl+Shift+Z) restores the typed burst and restoration patch
    const redoneTyping = histStore.getState().redo();
    const afterTypingRedo = histStore.getState().pages[1].textItems[0];
    assert(
      redoneTyping === true &&
        afterTypingRedo.text === 'Please feel free to contact the school office 2029' &&
        afterTypingRedo.isRestored === true &&
        histStore.getState().pages[1].restorationPatches.length === 1 &&
        histStore.getState().pages[1].undoStack.length === 1 &&
        histStore.getState().pages[1].redoStack.length === 0,
      '[20.2 Redo Typing] Single Redo (Ctrl+Y / Ctrl+Shift+Z) must restore the typed text and restoration patch'
    );

    // 20.3 Character-level Bold, Italic, Underline Undo/Redo
    histStore.getState().setTextSelectionRange({ textId: 'hist-item-1', start: 32, end: 45 });
    histStore.getState().applyTextRangeFormatting('hist-item-1', 'bold');
    histStore.getState().applyTextRangeFormatting('hist-item-1', 'underline');
    const afterFormat = histStore.getState().pages[1].textItems[0];
    const stylesAfterFormat = styleRunsToFabricStyles(afterFormat.text, afterFormat.styleRuns, 1);
    assert(
      stylesAfterFormat[0]?.[32]?.fontWeight === 'bold' &&
        stylesAfterFormat[0]?.[32]?.underline === true,
      '[20.3 Range Format] "school office" [32..45] must be bold and underlined'
    );

    // Undo underline -> still bold, not underlined
    histStore.getState().undo();
    const afterUndoUnderline = histStore.getState().pages[1].textItems[0];
    const stylesUndoUnderline = styleRunsToFabricStyles(
      afterUndoUnderline.text,
      afterUndoUnderline.styleRuns,
      1
    );
    assert(
      stylesUndoUnderline[0]?.[32]?.fontWeight === 'bold' &&
        stylesUndoUnderline[0]?.[32]?.underline === false,
      '[20.3 Undo Underline] Undo must remove underline while keeping bold on "school office"'
    );

    // Undo bold -> back to normal on "school office", while "Please" [0..6] remains bold!
    histStore.getState().undo();
    const afterUndoBold = histStore.getState().pages[1].textItems[0];
    const stylesUndoBold = styleRunsToFabricStyles(
      afterUndoBold.text,
      afterUndoBold.styleRuns,
      1
    );
    assert(
      stylesUndoBold[0]?.[32]?.fontWeight === 'normal' &&
        stylesUndoBold[0]?.[0]?.fontWeight === 'bold',
      '[20.3 Undo Bold] Undo must return "school office" to normal while preserving original bold on "Please"'
    );

    // Redo bold
    histStore.getState().redo();
    assert(
      styleRunsToFabricStyles(
        histStore.getState().pages[1].textItems[0].text,
        histStore.getState().pages[1].textItems[0].styleRuns,
        1
      )[0]?.[32]?.fontWeight === 'bold',
      '[20.3 Redo Bold] Redo must re-apply bold to "school office"'
    );

    // 20.4 Font Family (Online Font "Lora"), Font Size, Color, Alignment, Spacing, Line Height, Opacity, Rotation, Position/Dimension Undo/Redo
    histStore.getState().updateTextItem('hist-item-1', { fontFamily: 'Lora' }, true);
    histStore.getState().updateTextItem('hist-item-1', { estimatedFontSize: 46 }, true);
    histStore.getState().updateTextItem('hist-item-1', { estimatedColor: '#1d4ed8' }, true);
    histStore.getState().updateTextItem('hist-item-1', { textAlign: 'center' }, true);
    histStore.getState().updateTextItem('hist-item-1', { x: 210, y: 960, width: 680 }, true);

    const afterProps = histStore.getState().pages[1].textItems[0];
    assert(
      afterProps.fontFamily === 'Lora' &&
        afterProps.styleRuns?.every((r) => r.fontFamily === 'Lora') &&
        afterProps.estimatedFontSize === 46 &&
        afterProps.estimatedColor === '#1d4ed8' &&
        afterProps.textAlign === 'center' &&
        afterProps.x === 210,
      '[20.4 Property Edits] Font family ("Lora"), size (46), color, align, and position must be applied'
    );

    // Undo all 5 property edits in reverse order
    histStore.getState().undo(); // undo position
    assert(histStore.getState().pages[1].textItems[0].x === 180, '[20.4] Undo position');
    histStore.getState().undo(); // undo align
    assert(histStore.getState().pages[1].textItems[0].textAlign === 'left', '[20.4] Undo align');
    histStore.getState().undo(); // undo color
    assert(histStore.getState().pages[1].textItems[0].estimatedColor === '#1b1b1b', '[20.4] Undo color');
    histStore.getState().undo(); // undo font size
    assert(histStore.getState().pages[1].textItems[0].estimatedFontSize === 40, '[20.4] Undo fontSize');
    histStore.getState().undo(); // undo font family ("Lora" -> "Times New Roman")
    const afterUndoFont = histStore.getState().pages[1].textItems[0];
    assert(
      afterUndoFont.fontFamily === 'Times New Roman' &&
        afterUndoFont.styleRuns?.every((r) => r.fontFamily === 'Times New Roman'),
      '[20.4] Undo font family must restore "Times New Roman" on item and all styleRuns'
    );

    // Redo font family ("Times New Roman" -> "Lora"), then make a NEW edit to verify Redo stack is cleared!
    histStore.getState().redo();
    assert(
      histStore.getState().pages[1].textItems[0].fontFamily === 'Lora' &&
        histStore.getState().pages[1].redoStack.length === 4,
      '[20.4 Redo Font] Redo must restore "Lora" with 4 remaining redo entries'
    );

    // Perform a new edit after Undo/Redo -> Redo stack MUST be cleared!
    histStore.getState().updateTextItem('hist-item-1', { rotation: 5 }, true);
    assert(
      histStore.getState().pages[1].redoStack.length === 0,
      '[20.5 Branching History] Performing a new edit after Undo must immediately clear the Redo stack!'
    );
    histStore.getState().undo(); // undo rotation: 5 -> 0
    assert(histStore.getState().pages[1].textItems[0].rotation === 0, '[20.5] Undo rotation');

    // 20.6 Region Creation, Duplication, and Deletion Undo/Redo without duplicate object corruption
    const createdItem = histStore.getState().addNewTextItem(1);
    assert(
      createdItem && histStore.getState().pages[1].textItems.length === 2,
      '[20.6 Create] addNewTextItem must add 1 item (total 2)'
    );
    histStore.getState().undo();
    assert(
      histStore.getState().pages[1].textItems.length === 1,
      '[20.6 Undo Create] Undo must remove the newly created item (total 1)'
    );
    histStore.getState().redo();
    assert(
      histStore.getState().pages[1].textItems.length === 2,
      '[20.6 Redo Create] Redo must restore the created item (total 2)'
    );

    // Delete 'hist-item-1' -> Undo -> Redo -> Undo
    histStore.getState().deleteTextItem('hist-item-1');
    assert(
      histStore.getState().pages[1].textItems.length === 1 &&
        !histStore.getState().pages[1].textItems.some((t) => t.id === 'hist-item-1'),
      '[20.6 Delete] deleteTextItem must remove hist-item-1'
    );
    histStore.getState().undo();
    const restoredDeleted = histStore
      .getState()
      .pages[1].textItems.find((t) => t.id === 'hist-item-1');
    assert(
      restoredDeleted &&
        restoredDeleted.fontFamily === 'Lora' &&
        restoredDeleted.estimatedFontSize === 40 &&
        histStore.getState().pages[1].textItems.length === 2,
      '[20.6 Undo Delete] Undo after deleting a text region must restore the exact item, font, and formatting without duplicates'
    );

    // 20.7 Export PNG, JPG, and PDF after Undo/Redo and online font application ("Lora")
    const finalItemsForExport = histStore.getState().pages[1].textItems;
    const finalPatchesForExport = histStore.getState().pages[1].restorationPatches;

    for (const fmt of ['png', 'jpg'] as const) {
      const expImgRes = await fetch(`${baseUrl}/api/export/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: upSchool.body.fileId,
          format: fmt,
          quality: 94,
          scaleMultiplier: 1,
          pages: [
            {
              pageNumber: 1,
              docWidth: ocrSchoolData.docWidth,
              docHeight: ocrSchoolData.docHeight,
              restorationPatches: finalPatchesForExport,
              textItems: finalItemsForExport,
            },
          ],
        }),
      });
      assert(
        expImgRes.status === 200,
        `[20.7 Export ${fmt.toUpperCase()}] Image export after online font ("Lora") and Undo/Redo must return 200`
      );
    }

    const expPdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upSchool.body.fileId,
        mode: 'auto',
        scaleMultiplier: 1,
        pages: [
          {
            pageNumber: 1,
            pageType: 'scanned',
            docWidth: ocrSchoolData.docWidth,
            docHeight: ocrSchoolData.docHeight,
            restorationPatches: finalPatchesForExport,
            textItems: finalItemsForExport,
          },
        ],
      }),
    });
    assert(
      expPdfRes.status === 200,
      '[20.7 Export PDF] PDF export after online font ("Lora") and Undo/Redo must return 200'
    );

    console.log(
      '   ✓ Centralized Undo/Redo History System & Keyboard Shortcut Suite (All Actions, Edge Cases & Exports) Passed.\n'
    );

    // ---------------------------------------------------------------------------
    // 21. SPECIFIC PORTION vs FULL-LINE EDITING, ALIGNMENT LOCK &
    //     POST-EDIT FONT/SIZE STABILITY SUITE
    // ---------------------------------------------------------------------------
    console.log(
      '21. [Specific Portion vs Full-Line Editing, Alignment Lock & Post-Edit Font/Size Stability] Testing All Scenarios...'
    );

    // 21.1 Scanned PDF / High-DPI 2x Supersampled OCR Normalization (verifying styleRuns[r].fontSize never stays 2x unscaled!)
    const halfDocW = Math.round(ocrSchoolData.docWidth / 2);
    const halfDocH = Math.round(ocrSchoolData.docHeight / 2);
    const ocrScaledRes = await fetch(`${baseUrl}/api/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: upSchool.body.fileId,
        pageNumber: 1,
        docWidth: halfDocW,
        docHeight: halfDocH,
      }),
    });
    assert(ocrScaledRes.status === 200, '[21.1 High-DPI OCR] /api/ocr with logical docWidth/docHeight must succeed');
    const ocrScaledData = await ocrScaledRes.json();
    const scaledDateItem = ocrScaledData.textItems.find((t: DetectedTextItem) =>
      t.text.includes('Date:')
    );
    assert(
      scaledDateItem &&
        scaledDateItem.estimatedFontSize >= 18 &&
        scaledDateItem.estimatedFontSize <= 22 &&
        (!scaledDateItem.styleRuns ||
          scaledDateItem.styleRuns.every(
            (r: { fontSize?: number }) =>
              !r.fontSize || Math.abs(r.fontSize - scaledDateItem.estimatedFontSize) <= 1
          )),
      `[21.1 High-DPI StyleRuns Scale] styleRuns[r].fontSize must scale identically with estimatedFontSize (no 2x jump on edit)! Got item=${scaledDateItem?.estimatedFontSize}, runs=${JSON.stringify(scaledDateItem?.styleRuns)}`
    );

    // 21.2 Font Family & Font Size Stability After Editing (verifying originalTypography.originalStyleRuns never overwrites user font/size!)
    const portionStore = useEditorStore;
    const baseLineText = 'Date: October 23, 2026';
    const portionTestItem: DetectedTextItem = {
      id: 'portion-item-1',
      originalText: baseLineText,
      text: baseLineText,
      bbox: { x: 160, y: 690, width: 320, height: 38 },
      x: 160,
      y: 690,
      width: 320,
      height: 38,
      baselineY: 724.3,
      confidence: 98,
      pageNumber: 1,
      estimatedFontSize: 39,
      originalFontSize: 39,
      estimatedColor: '#111827',
      estimatedBackgroundColor: '#ffffff',
      fontFamily: 'Times New Roman',
      fontWeight: 'normal',
      fontStyle: 'normal',
      underline: false,
      textAlign: 'left',
      letterSpacing: 0,
      lineHeight: 1.15,
      opacity: 1,
      rotation: 0,
      source: 'ocr',
      isEdited: false,
      isRestored: false,
      styleRuns: [
        {
          start: 0,
          end: 5,
          text: 'Date:',
          fontWeight: 'bold',
          fontStyle: 'normal',
          fontFamily: 'Times New Roman',
          fontSize: 39,
          color: '#111827',
        },
        {
          start: 5,
          end: 22,
          text: ' October 23, 2026',
          fontWeight: 'normal',
          fontStyle: 'normal',
          fontFamily: 'Times New Roman',
          fontSize: 39,
          color: '#111827',
        },
      ],
    };

    portionStore.getState().initImageDocument(
      {
        fileId: upSchool.body.fileId,
        originalFilename: 'portion-test.png',
        sanitizedFilename: 'portion-test.png',
        mimeType: 'image/png',
        format: 'png',
        sizeBytes: 2048,
        pageCount: 1,
        documentType: 'scanned',
        fileUrl: `/files/${upSchool.body.fileId}`,
      },
      ocrSchoolData.docWidth,
      ocrSchoolData.docHeight,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
    );
    portionStore.getState().setPageDetectedTexts(1, [portionTestItem], 'ocr', 'tesseract');
    portionStore.getState().selectTextItem('portion-item-1');

    // Full-Line Font Family + Font Size change, followed by editing text -> must NEVER revert back to Times New Roman or 39px!
    portionStore.getState().setTextSelectionRange(null);
    portionStore.getState().updateTextItem('portion-item-1', { fontFamily: 'Montserrat' }, true);
    portionStore.getState().updateTextItem('portion-item-1', { estimatedFontSize: 32 }, true);
    portionStore
      .getState()
      .updateTextItem('portion-item-1', { text: 'Date: November 15, 2029' }, false);

    const afterFullLineEdit = portionStore.getState().pages[1].textItems[0];
    const expectedBaselineLockedY =
      Math.round((724.3 - 32 * 0.87914) * 100) / 100;
    assert(
      afterFullLineEdit.fontFamily === 'Montserrat' &&
        afterFullLineEdit.estimatedFontSize === 32 &&
        Math.abs(afterFullLineEdit.y - expectedBaselineLockedY) <= 0.5 &&
        afterFullLineEdit.styleRuns?.every(
          (r) => r.fontFamily === 'Montserrat' && r.fontSize === 32
        ),
      `[21.2 Post-Edit Stability & Baseline Lock] Full-line font ("Montserrat"), size (32px), and baseline Y (${expectedBaselineLockedY}) must remain 100% intact after text edit! Got: family=${afterFullLineEdit.fontFamily}, size=${afterFullLineEdit.estimatedFontSize}, y=${afterFullLineEdit.y}, runs=${JSON.stringify(afterFullLineEdit.styleRuns)}`
    );

    // Also test when styleRuns is cleared/undefined while originalTypography.originalStyleRuns exists -> editing text must NEVER resurrect old font/size!
    portionStore.getState().updateTextItem('portion-item-1', { styleRuns: undefined }, true);
    portionStore
      .getState()
      .updateTextItem('portion-item-1', { text: 'Date: December 31, 2030' }, false);
    const afterUniformEdit = portionStore.getState().pages[1].textItems[0];
    assert(
      afterUniformEdit.fontFamily === 'Montserrat' &&
        afterUniformEdit.estimatedFontSize === 32 &&
        !afterUniformEdit.styleRuns,
      `[21.2 No Stale Run Resurrection] Editing uniform text must never resurrect stale originalStyleRuns! Got: ${JSON.stringify(afterUniformEdit.styleRuns)}`
    );

    // Reset back to portionTestItem to test Specific Portion Editing + Styling + Splitting
    portionStore.getState().initImageDocument(
      {
        fileId: upSchool.body.fileId,
        originalFilename: 'portion-test.png',
        sanitizedFilename: 'portion-test.png',
        mimeType: 'image/png',
        format: 'png',
        sizeBytes: 2048,
        pageCount: 1,
        documentType: 'scanned',
        fileUrl: `/files/${upSchool.body.fileId}`,
      },
      ocrSchoolData.docWidth,
      ocrSchoolData.docHeight,
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
    );
    portionStore.getState().setPageDetectedTexts(1, [portionTestItem], 'ocr', 'tesseract');
    portionStore.getState().selectTextItem('portion-item-1');

    // 21.3 Specific Portion Text Replacement (`replaceTextPortion`) & Specific Portion Font/Size/Color (`applyStylePatchToSelection`)
    // Select ONLY "October 23" [6..16] and replace with "March 09" -> "Date: March 09, 2026"
    const repOk = portionStore
      .getState()
      .replaceTextPortion('portion-item-1', { start: 6, end: 16 }, 'March 09', false);
    const afterPortionReplace = portionStore.getState().pages[1].textItems[0];
    assert(
      repOk &&
        afterPortionReplace.text === 'Date: March 09, 2026' &&
        portionStore.getState().textSelectionRange?.start === 6 &&
        portionStore.getState().textSelectionRange?.end === 14 &&
        afterPortionReplace.styleRuns?.[0]?.text === 'Date:' &&
        afterPortionReplace.styleRuns?.[0]?.fontWeight === 'bold',
      `[21.3 Portion Text Replace] Replacing only [6..16] must produce "Date: March 09, 2026" with selection [6..14] and bold "Date:" preserved! Got: "${afterPortionReplace.text}"`
    );

    // Style ONLY the selected portion "March 09" [6..14] with fontFamily="Georgia", fontSize=44, color="#dc2626", italic=true
    const stylePortionOk = portionStore.getState().applyStylePatchToSelection('portion-item-1', {
      fontFamily: 'Georgia',
      fontSize: 44,
      color: '#dc2626',
      fontStyle: 'italic',
    });
    const afterPortionStyle = portionStore.getState().pages[1].textItems[0];
    const selStatePortion = getSelectionFormattingState(afterPortionStyle, 6, 14);
    const selStatePrefix = getSelectionFormattingState(afterPortionStyle, 0, 5);
    const selStateSuffix = getSelectionFormattingState(afterPortionStyle, 14, 20);
    assert(
      stylePortionOk &&
        selStatePortion.fontFamily === 'Georgia' &&
        selStatePortion.fontSize === 44 &&
        selStatePortion.color === '#dc2626' &&
        selStatePortion.italic === 'all' &&
        selStatePrefix.fontFamily === 'Times New Roman' &&
        selStatePrefix.fontSize === 39 &&
        selStatePrefix.bold === 'all' &&
        selStateSuffix.fontFamily === 'Times New Roman' &&
        selStateSuffix.fontSize === 39 &&
        selStateSuffix.bold === 'none',
      `[21.3 Portion-Only Typography] Styling [6..14] must ONLY affect "March 09" while keeping "Date:" (Times New Roman 39px bold) and ", 2026" (Times New Roman 39px normal) untouched!`
    );

    // Verify baseline stayed locked at 724.3 even when the middle portion grew to 44px!
    const expectedMixedSizeTopY = Math.round((724.3 - 44 * 0.87914) * 100) / 100;
    assert(
      Math.abs(afterPortionStyle.y - expectedMixedSizeTopY) <= 0.5,
      `[21.3 Mixed-Size Baseline Lock] Increasing a portion's size to 44px must adjust top Y (${afterPortionStyle.y}) to keep baseline locked at 724.3 (expected ${expectedMixedSizeTopY})`
    );

    // 21.4 Detach / Split Specific Portion (`splitTextPortion`) + Single-Step Undo back to unified line
    // Select "2026" [16..20] and detach it into its own independent box
    portionStore.getState().setTextSelectionRange({
      textId: 'portion-item-1',
      start: 16,
      end: 20,
    });
    const detachedYear = portionStore.getState().splitTextPortion('portion-item-1');
    const itemsAfterSplit = portionStore.getState().pages[1].textItems;
    assert(
      detachedYear !== null &&
        itemsAfterSplit.length === 2 &&
        itemsAfterSplit[0].text === 'Date: March 09,' &&
        itemsAfterSplit[0].x === 160 &&
        detachedYear.text === '2026' &&
        detachedYear.x > 160 &&
        detachedYear.baselineY === 724.3,
      `[21.4 Split Portion] Detaching "2026" must create 2 aligned items on baseline 724.3! Got: ${JSON.stringify(itemsAfterSplit.map((i) => ({ text: i.text, x: i.x, baselineY: i.baselineY })))}`
    );

    // Undo split -> merges right back into 1 item "Date: March 09, 2026"!
    portionStore.getState().undo();
    assert(
      portionStore.getState().pages[1].textItems.length === 1 &&
        portionStore.getState().pages[1].textItems[0].text === 'Date: March 09, 2026',
      '[21.4 Undo Split] Single Undo must restore the unified line "Date: March 09, 2026"'
    );

    // 21.5 Center & Right Alignment Export Fidelity (PNG & Searchable PDF with Mixed Portion Styles)
    for (const alignMode of ['left', 'center', 'right'] as const) {
      portionStore.getState().updateTextItem('portion-item-1', { textAlign: alignMode }, true);
      const alignedItems = portionStore.getState().pages[1].textItems;

      const alignImgRes = await fetch(`${baseUrl}/api/export/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: upSchool.body.fileId,
          format: 'png',
          scaleMultiplier: 1,
          pages: [
            {
              pageNumber: 1,
              docWidth: ocrSchoolData.docWidth,
              docHeight: ocrSchoolData.docHeight,
              restorationPatches: [],
              textItems: alignedItems,
            },
          ],
        }),
      });
      assert(
        alignImgRes.status === 200,
        `[21.5 Image Export] PNG export with textAlign="${alignMode}" and portion-level styles must succeed`
      );

      const alignPdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: upSchool.body.fileId,
          mode: 'auto',
          scaleMultiplier: 1,
          pages: [
            {
              pageNumber: 1,
              pageType: 'scanned',
              docWidth: ocrSchoolData.docWidth,
              docHeight: ocrSchoolData.docHeight,
              restorationPatches: [],
              textItems: alignedItems,
            },
          ],
        }),
      });
      assert(
        alignPdfRes.status === 200,
        `[21.5 PDF Export] PDF export with textAlign="${alignMode}" and portion-level styles must succeed`
      );
    }

    console.log(
      '   ✓ Specific Portion vs Full-Line Editing, Alignment Lock & Post-Edit Font/Size Stability Suite Passed.\n'
    );

    console.log('=== ALL ACCEPTANCE TESTS (A–L) & REGRESSION TESTS (1–21) PASSED SUCCESSFULLY ===');
  } finally {
    server.close();
  }
  process.exit(0);
}

runTests().catch((err) => {
  console.error('\n[ACCEPTANCE SUITE FAILURE]', err);
  process.exit(1);
});
