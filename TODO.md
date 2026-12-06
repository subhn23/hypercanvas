# Hypercanvas — Implementation TODO

Feature backlog inspired by Inkscape (vector), GIMP/Photoshop (raster) and Affinity/InDesign (layout & print).
Order = priority. Items link to [ROADMAP.md](./ROADMAP.md) versions where relevant.

Legend: `[x]` done · `[ ]` todo · *(MCP)* = also expose as an MCP tool · *(v#)* = roadmap version

---

## Already shipped
- [x] `init`, `check`, `snapshot`, `render`, `preview`, `mcp`
- [x] Render to PNG / JPEG / WebP / PDF, `--scale`, one PDF per artboard
- [x] Nested artboard isolation in PDF
- [x] Stricter `check` (duplicate IDs, bad dimensions, external URLs, CSS `@import`/`url()`)
- [x] `fonts add <family>` (Google Fonts → local, `--weights`, `--italic`) + `add_font` MCP tool
- [x] Italic-not-available warning
- [x] Hindi/Devanagari verified in PDF, PNG, WebP (Mukta, Noto Sans Devanagari)

---

## Phase 1 — Preflight & quality checks (highest value for agents)
Goal: `hypercanvas check` catches print/quality problems before render.

- [x] **1.1 Image DPI check** — compute effective DPI per `<img>` / CSS background (natural px ÷ rendered size) at the render scale
  - [x] Warn when the image would be upscaled at the render scale, or is below optional `preflight.minDpi`
  - [x] Report per-image: path, natural size, rendered size, effective DPI
  - [x] Config: `hypercanvas.json` → `preflight.minDpi` (also `safeMargin`, `minContrast`)
- [x] **1.2 Missing/undeclared font check**
  - [x] Warn when a `font-family` is used but no `@font-face` / system match
  - [x] Warn when an artboard contains Devanagari text but no Devanagari-capable font is declared
  - [x] Detect `@font-face` files that don't exist
- [x] **1.3 Text contrast check** (WCAG ratio, warn < 4.5, large text < 3)
- [x] **1.4 Overflow check** — elements overflowing their artboard bounds; clipped text
- [x] **1.5 Safe-area / margin check** — text closer than N px to the artboard edge
- [x] **1.6 `hypercanvas preflight` command** — runs all checks in a real browser, prints a grouped report (`--json`) *(MCP: `preflight`)*
- [x] **1.7 Tests** for every rule above (fixtures with passing + failing projects)

## Phase 2 — Export presets & image optimization
- [x] **2.1 `render --preset <name>`** (+ `presets` command, `list_presets` MCP tool)
  - [x] Built-ins: `instagram-post` (1080×1080), `instagram-story` (1080×1920), `a4-print`, `a3-print`, `web-hero`
  - [x] User presets in `hypercanvas.json`
- [x] **2.2 `hypercanvas compress <file|dir>`** (sharp: mozjpeg / lossless PNG / WebP, `--lossy`, `--dry-run`, size report before → after) *(MCP: `compress_images`)*
- [x] **2.3 `render --quality <1-100>`** for JPEG/WebP
- [x] **2.4 `render --all`** — every artboard to a folder with consistent naming
- [x] **2.5 Transparent background export** (`--transparent` for PNG/WebP)

## Phase 3 — Vector tools (Inkscape-style)
- [x] **3.1 Text → outlines** (`fontkit`: woff2 + correct Devanagari shaping, mixed-script runs via unicode-range) — print-safe logos with no font dependency *(MCP: `text_to_outlines`)*
- [x] **3.2 `render -o out.svg`** — export an artboard as standalone SVG (native extraction for inline `<svg>`, `<foreignObject>` with inlined CSS/fonts/images otherwise)
- [x] **3.3 `svg-optimize`** (SVGO) *(v4)* *(MCP: `optimize_svg`)*
- [x] **3.4 Boolean path ops** — `path union|subtract|intersect|exclude|simplify|offset|stroke|dash` (Skia PathKit, holes wound correctly) *(MCP: `path_operation`)*
- [x] **3.5 Path helpers** — `shape` generators (star, polygon, rounded/chamfered rect, arrow, circle, ellipse); offset + dash via `path` *(MCP: `generate_shape`)*
- [x] **3.6 `trace <bitmap>`** — bitmap → SVG (Potrace; threshold, invert, despeckle, posterize, alpha) *(MCP: `trace_image`)*
- [x] **3.7 Align & distribute** — `align` / `distribute`, rewrite inline positions in the HTML source *(MCP: `align_elements`, `distribute_elements`)*
- [x] **3.8 Reusable symbols** (`<use>`) + docs/examples for gradients, masks, clip-paths, filters (`docs/VECTOR-RECIPES.md`, `examples/vector-recipes`, `check` validates `<use>`/`url(#id)`)

## Phase 4 — Raster tools (GIMP/Photoshop-style) *(v5)*
- [x] **4.1 `crop` / `rotate` / `flip`** (Sharp; rect/aspect/size, EXIF-aware) *(MCP)*
- [x] **4.2 `grade`** — exposure (linear light), contrast, saturation, temperature, tint, sharpen, `.cube` LUT, presets *(MCP)*
- [x] **4.3 `cutout`** — local background removal via hyperframes CLI *(MCP)*
- [x] **4.4 `resize-all`** — one master → 1:1, 4:5, 9:16, 16:9, 6 strategies *(MCP)*
- [x] **4.5 CSS/SVG filter presets** (`filter`: duotone, noise, blur, vignette, sepia, glow; verified in Chromium) *(MCP: `generate_filter`)*
- [x] **4.6 Upscale** (`upscale`: Swin2SR x2 via onnxruntime-node, tiled, 2x/4x/any; CPU beat CoreML) *(MCP: `upscale_image`)*
- [x] **4.7 Face-aware crop** (Apple Vision, offline; `--focus faces`, `faces`) *(MCP)*

## Phase 5 — Layout & print (Affinity/InDesign-style) *(v2, v4)*
- [x] **5.1 Bleed, crop marks, safe-area overlays** in PDF (`render --bleed --crop-marks --safe-guide`; studio bleed/crop-mark overlay in the Studio toolbar)
- [x] **5.2 CMYK PDF/X export** (`cmyk --pdfx 1a|3|4 --profile`, Ghostscript) *(MCP: `convert_pdf_cmyk`)*
- [x] **5.3 Color swatches** — `brand.json`, CMYK/Pantone, `swatches list|sync|sheet|check` (swatch chips in the Studio inspector) *(MCP)*
- [x] **5.4 Text styles** — `styles.json` → `.ts-*` classes, `styles sync|check` (text-style picker in the Studio inspector) *(MCP)*
- [x] **5.5 Grids & baseline grid** — `render --grid` overlay + `grid-check` *(MCP: `check_grid`)*
- [x] **5.6 QR code / barcode** — `qr`, `barcode` (vector SVG; QR verified by decoding) *(MCP)*
- [x] **5.7 Multi-page documents** — `document` (artboards → one PDF, master overlay, page numbers) *(MCP: `build_document`)*
- [x] **5.8 `batch --data <csv|json> --template <dir>`** one output per row *(MCP: `batch_render`)*
- [x] **5.9 Registry** — `catalog` / `add <block>` (2 templates, 3 components) *(MCP: `list_blocks`, `add_block`)*

## Phase 6 — Studio & workflow
- [x] **6.1 Visual diff** — `diff before.png after.png` (threshold, bounds, 8×8 region map, red overlay, side-by-side) *(MCP: `diff_images`)*
- [x] **6.2 Ruler / grid / guide overlays** in the studio (rulers, draggable guides, project grid, safe area)
- [x] **6.3 Element inspector** (hover/click → selector, size, source `file:line`)
- [x] **6.4 Live edit text/colors, write back to source** (inspector panel → `/__api/edit`, same-origin only, whitelisted properties)
- [x] **6.5 Font subsetting** (`fonts subset`, HarfBuzz; shaping preserved) *(MCP: `subset_fonts`)*
- [x] **6.6 `fonts list` / `fonts remove`** *(MCP: `list_fonts`, `remove_font`)*
- [x] **6.7 MCP additions:** `get_element_styles`, `update_css_variable`, `set_artboard_size` (+ `edit_element`, `locate_element`)

## Out of scope
- Freehand brush / pen / pressure tools
- Pixel-level retouch (healing, clone stamp)
- On-screen CMYK soft-proofing

---

## Definition of done (every item)
- [ ] Builds clean (`npm run build`)
- [ ] Verified with a real render (and a visual check where output is visual)
- [ ] CLI command documented in README
- [ ] MCP tool added where marked
- [ ] Item ticked here
