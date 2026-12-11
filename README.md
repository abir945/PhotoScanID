# PhoText Studio — AI-Powered Image and PDF Text Editor

A production-grade, dual-engine AI-powered Image and PDF Text Editing Application inspired by Sejda PDF Editor and PhoText.ai, built with **React**, **Vite**, **TypeScript**, **Tailwind CSS**, **Fabric.js**, **PDF.js**, **Express**, **Sharp**, **Tesseract.js**, and **pdf-lib**.

---

## Core Architecture: Two Editing Engines

PhoText Studio automatically inspects and classifies every uploaded page (`native`, `scanned`, or `hybrid`) and routes it to the appropriate editing engine:

### 1. Engine A: Native PDF Content Editor
- **True PDF Content Stream Editing**: Decompresses `/FlateDecode` PDF `/Contents` streams (ISO 32000-1), parses `BT...ET`, `Tf`, `Tm`, `Td`, `TD`, `Tj`, and `TJ` operators, and **physically strips deleted or modified text operators** from the PDF content stream—never masking text with fake white rectangles.
- **Selectable Vector PDF Output**: Writes replacement and newly added text directly into the PDF page as real selectable vector text objects using `pdf-lib`, preserving unaffected vector graphics and text.
- **Commercial SDK Configuration**: Supports configuring **Apryse WebViewer Content Editing SDK** (`APRYSE_LICENSE_KEY`) or **Nutrient Web SDK Content Editor** (`NUTRIENT_LICENSE_KEY`) via server-side environment variables, with honest license verification.

### 2. Engine B: Scanned PDF & Image Editor
- **Full-Page High-Resolution Processing**: Always operates on the full-resolution source image or rendered PDF page (never a cropped viewport screenshot), ensuring text in the top, middle, and bottom regions of portrait, landscape, rotated (`0°, 90°, 180°, 270°`), and custom-sized pages is accurately detected.
- **10-Step Non-Destructive Background Restoration**:
  - **Local Solid Fill (`solid`)**: Perimeter ring median color sampling + Gaussian feathered mask blending.
  - **Local Textured Fill (`textured`)**: Fast-Marching Telea boundary propagation + multi-pass harmonic diffusion + micro-grain synthesis.
  - **External AI Inpainting (`external_ai`)**: Configurable integration with OpenAI Images Edits, Stability AI Inpaint, or custom restoration endpoints.

### 3. Hybrid PDF Mode
- Preserves native PDF text streams while running full-page OCR and non-destructive background restoration **only on non-overlapping embedded image regions**.

---

## Font Detection & Matching Engine

- **PDF `/Resources -> /Font` & `/FontDescriptor` Inspection**: Inspects real PDF font dictionaries (`/BaseFont`, `/Subtype`, `/Encoding`) rather than internal PDF.js keys (`g_d0_f1`).
- **Subset Font Detection**: Automatically detects `6-letter+` subset prefixes (e.g. `BCDFEE+TimesNewRomanPS-BoldMT`), checks glyph availability for replacement strings, and seamlessly substitutes visually/metrically matched licensed fonts (`Inter`, `Roboto`, `Open Sans`, `Merriweather`, `Playfair Display`, `JetBrains Mono`) when subset glyphs are unavailable.

---

## Four Explicit Coordinate Spaces

Maintained in [`server/src/utils/coordinates.ts`](server/src/utils/coordinates.ts) and [`client/src/utils/coordinates.ts`](client/src/utils/coordinates.ts):
1. **`PdfPointSpace`**: 72 DPI PDF user units (`1 pt = 1/72 inch`), bottom-left origin `(0, 0)`, accounting for `/MediaBox`, `/CropBox`, and `/Rotate`.
2. **`SourcePixelSpace`**: Full-page source pixels (`1.5x` PDF render scale or `1.0x` native image resolution), top-left origin `(0, 0)`.
3. **`ViewportSpace`**: Interactive editor canvas coordinates scaled by user `zoom`.
4. **`ExportSpace`**: Native PDF points for vector exports, or `scaleMultiplier * SourcePixelSpace` for high-resolution PNG/JPG/Scanned PDF exports.

---

## Project Structure

```text
photosacan-ai/
├── package.json
├── .env.example
├── README.md
├── client/                     # React + Vite + TypeScript + Tailwind + Fabric.js + PDF.js
│   └── src/
│       ├── components/         # Homepage, EditorLayout, TopToolbar, LeftSidebar, CenterCanvas, RightSidebar, ExportDialog
│       ├── services/           # Typed API client & lazy PDF.js renderer
│       ├── store/              # Zustand multi-page state & per-page Undo/Redo history
│       ├── types/              # Shared TypeScript interfaces
│       └── utils/              # 4-space coordinate transforms & Fit-to-Page / Fit-to-Width helpers
└── server/                     # Node.js + Express + TypeScript + Sharp + Zod + pdf-lib + Tesseract.js
    ├── src/
    │   ├── config/             # Environment & configurable limits
    │   ├── middleware/         # Magic-byte validation, upload size limits, rate limiting, concurrency guard
    │   ├── routes/             # 10 REST API endpoints (/api/upload, /document/analyze, /pdf/*, /ocr, /analyze-style, /restore-background, /export/*)
    │   ├── services/           # pdfNativeEditor, fontEngine, pdfService, OCR, Style, Restoration, Exporters
    │   └── utils/              # 4-space coordinate transforms with rotation handling
    └── tests/
        └── e2e-verification.ts # Comprehensive Phase 1 PoC & Acceptance Test Suite (Tests A–G)
```

---

## Backend API Endpoints

- `POST /api/upload` — Upload and validate PDF, JPG, JPEG, PNG, or WEBP files by magic bytes.
- `POST /api/document/analyze` — Inspect and classify each page (`native`, `scanned`, `hybrid`), extract embedded PDF font dictionaries, and report engine capabilities.
- `POST /api/pdf/info` — Extract PDF metadata, page dimensions, rotations, and font diagnostics.
- `POST /api/pdf/render` — Validate full-page render geometry and scale parameters.
- `POST /api/pdf/extract-text` — Extract native PDF text items, bounding boxes, and resolved `/Font` metadata.
- `POST /api/ocr` — Run full-page OCR (or hybrid non-overlapping region OCR) with automatic coordinate normalization.
- `POST /api/analyze-style` — Estimate foreground color, background color, font family, and typography metrics.
- `POST /api/restore-background` — Execute the 10-step background restoration pipeline (`solid`, `textured`, or `external_ai`).
- `POST /api/export/image` — Export single page (`.png` / `.jpg`) or multiple PDF pages (`.zip` archive).
- `POST /api/export/pdf` — Export PDF using Strategy A (`native-vector`), Strategy C (`hybrid-vector`), Strategy B (`scanned-searchable`), or explicit `flattened` mode.

---

## Quick Start

### 1. Configure Environment Variables
```bash
cp .env.example .env
```

### 2. Install Dependencies
```bash
npm install
cd server && npm install
cd ../client && npm install
```

### 3. Run in Development Mode
Start both backend (`http://localhost:4000`) and frontend (`http://localhost:5173`):
```bash
npm run dev
```

### 4. Run Automated Acceptance & Proof-of-Concept Suite
```bash
cd server && npm run test:e2e
```
