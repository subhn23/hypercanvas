<p align="center">
  <img src="./assets/logo.svg" alt="Hypercanvas Logo" width="96" height="96" />
</p>

# Hypercanvas

**Code-first static, vector, and print design studio for AI agents and humans.**

Hypercanvas is a 100% local, offline-capable replacement for Photoshop, Illustrator, and InDesign—modeled on the Hyperframes architecture. Every design is plain-text **HTML5 + CSS3 + SVG**, rendered pixel-accurately via **Playwright (Chromium)**, previewed in a live-reloading **Web Studio UI**, and exposed to AI coding agents (`agy`, `claude`, `opencode`) via a **mandatory MCP server** and CLI.

---

## Features (v0.1.0)

- **Plain-Text Source of Truth:** Projects live as `index.html`, `styles.css`, `hypercanvas.json`, and `assets/`.
- **Multi-Artboard Support:** Define one or many artboards in a single document using `class="artboard"`, `data-artboard="<id>"`, `data-width="<px>"`, `data-height="<px>"`.
- **High-Res Export:** Render to **PNG**, **JPEG**, **WebP**, or **PDF** (one PDF per artboard) with configurable `--scale` (e.g., `--scale 2` for retina or print).
- **Mandatory MCP Server (`hypercanvas mcp`):** Stdio MCP server exposing `list_artboards`, `check_project`, `snapshot_artboard`, `render_output`, `add_font`, `preflight`, `list_presets`, `compress_images`, `optimize_svg`, `text_to_outlines`, `path_operation`, `generate_shape`, `trace_image`, `align_elements`, and `distribute_elements`, `crop_image`, `rotate_image`, `flip_image`, `grade_image`, `resize_all`, `cutout_image`, `detect_faces`, `generate_filter`, `upscale_image`, `generate_qr`, `generate_barcode`, `batch_render`, `list_swatches`, `check_swatches`, `sync_swatches`, `sync_text_styles`, `check_text_styles`, `check_grid`, `list_blocks`, `add_block`, `build_document`, `convert_pdf_cmyk`, `diff_images`, `list_fonts`, `remove_font`, `subset_fonts`, `get_element_styles`, `update_css_variable`, `set_artboard_size`, `edit_element`, and `locate_element`.
- **Local Web Studio UI (`hypercanvas preview`):** Pan/zoom canvas viewer with live WebSocket hot-reload on file save.
- **Presets & Batch Export:** `render --preset instagram-post` (a preset's `dpi` tags PNG/JPEG output, default 72), `--all` for every artboard, `--quality`, `--transparent`, plus `compress` to optimize images.
- **Vector Tools:** text-to-outlines (Hindi-aware), path boolean ops / offset / stroke / dash, shape generators, bitmap tracing, SVG optimize, SVG export, and align/distribute — see [Vector Recipes](./docs/VECTOR-RECIPES.md).
- **Raster Tools:** crop (rect/aspect/size/face-aware), rotate, flip, color grade (+ `.cube` LUTs), `resize-all` for every social ratio, offline background removal and face detection — see [Raster tools](#raster-tools).
- **Print & Layout:** bleed + crop marks, CMYK / PDF/X export, brand swatches, text styles, column & baseline grids, QR/barcodes, multi-page documents, data-driven `batch`, and a template/component catalog — see [Print & layout](#print--layout).
- **Studio & workflow:** visual `diff`, studio rulers/guides/grid/safe-area overlays, element inspector with live write-back to your HTML, font `list`/`remove`/`subset`, and agent tools to read styles and edit the source — see [Studio & workflow](#studio--workflow).
- **Local Fonts (`hypercanvas fonts add`):** Bundle any Google Font into the project for offline, repeatable renders — including Hindi/Devanagari fonts like Mukta.
- **Preflight (`hypercanvas preflight`):** Browser-based quality checks — image resolution/DPI, missing fonts, Devanagari font coverage, text contrast, overflow, clipped text, and safe-area margins.
- **Project Validation (`hypercanvas check`):** Verifies artboards and catches broken local asset references before rendering.

---

## Installation

```bash
git clone git@github.com:subhn23/hypercanvas.git
cd hypercanvas
npm install
npx playwright install chromium
npm run build
npm link
```

---

## Quick Start

```bash
# 1. Scaffold a new project
hypercanvas init my-post

# 2. Validate artboards & assets
hypercanvas check my-post

# 3. Start the live Web Studio UI
hypercanvas preview my-post
# Open http://localhost:4400/__studio

# 4. Take a snapshot for visual inspection
hypercanvas snapshot my-post

# 5. (Optional) Bundle a local font, e.g. Mukta for Hindi
hypercanvas fonts add "Mukta" my-post --weights 400,700

# 6. Render final PNG, WebP, or PDF
hypercanvas render my-post -o out.png --scale 2
hypercanvas render my-post -o out.webp
hypercanvas render my-post -o out.pdf
```

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `hypercanvas init [dir]` | Scaffold a new project (`index.html`, `styles.css`, `hypercanvas.json`, `assets/`) |
| `hypercanvas check [dir]` | Validate artboards and local asset references |
| `hypercanvas outline-text <text> [dir]` | Text → SVG outlines with correct Hindi shaping (`--font <file>` or `--family <name>`, `--size`, `--fill`, `-o`) |
| `hypercanvas path <op> <a> [b]` | `union`/`subtract`/`intersect`/`exclude`/`simplify`/`offset`/`stroke`/`dash` on path data or `@file.svg` |
| `hypercanvas shape <type>` | Generate `star`, `polygon`, `rounded-rect`, `chamfer-rect`, `arrow`, `circle`, `ellipse` |
| `hypercanvas trace <image> -o <svg>` | Bitmap → vector (Potrace): `--threshold`, `--invert`, `--posterize`, `--alpha`, `--despeckle` |
| `hypercanvas svg-optimize <path>` | Optimize SVGs with SVGO (`-r`, `--dry-run`, `--minify-ids`) |
| `hypercanvas align <selectors...>` | Align elements to the artboard/selection/first by rewriting inline positions (`--h`, `--v`, `--to`, `--dry-run`) |
| `hypercanvas distribute <selectors...>` | Even spacing along `--axis` x or y (`--gap`) |
| `hypercanvas preflight [dir]` | Quality checks in a real browser (`--scale <n>`, `--json`, `--strict`). Exits 1 on errors (or any issue with `--strict`) |
| `hypercanvas snapshot [dir]` | Render PNG snapshot(s) to `.hypercanvas/snapshot.png` |
| `hypercanvas render [dir] -o <out>` | Render artboard(s) to PNG, JPEG, WebP, PDF, or SVG (`--svg-mode`, `--at <id>`, `--all`, `--format`, `--preset <name>`, `--scale <n>`, `--quality <1-100>`, `--transparent`) |
| `hypercanvas presets [dir]` | List built-in and project render presets |
| `hypercanvas compress <path>` | Optimize PNG/JPEG/WebP (`--quality`, `--lossy`, `--recursive`, `--out-dir`, `--dry-run`, `--json`) |
| `hypercanvas fonts add <family> [dir]` | Download a Google Font into `assets/fonts/`, write `fonts.css`, and link it in the entry HTML (`--weights 400,700`, `--italic`) |
| `hypercanvas preview [dir]` | Start local Web Studio UI (`--port 4400`) with live reload |
| `hypercanvas mcp [dir]` | Start mandatory stdio MCP server for AI agents |

---

## MCP Integration

Add `hypercanvas` to your agent's MCP configuration (e.g., `~/.gemini/config/mcp_config.json`):

```json
{
  "mcpServers": {
    "hypercanvas": {
      "command": "hypercanvas",
      "args": ["mcp"]
    }
  }
}
```

### Exposed MCP Tools
- `list_artboards` — List all artboards and their dimensions
- `check_project` — Validate project for missing assets or errors
- `snapshot_artboard` — Render a PNG snapshot for visual inspection
- `render_output` — Render final PNG, JPEG, WebP, PDF, or SVG (presets, quality, transparency, `all`, `svgMode`)
- `list_presets` — List render presets
- `compress_images` — Optimize PNG/JPEG/WebP and report savings
- `optimize_svg` — Optimize SVG files with SVGO
- `text_to_outlines` — Convert text to SVG outlines (Hindi/Devanagari shaping)
- `path_operation` — Boolean ops, offset, stroke-to-path, dash, simplify
- `generate_shape` — Star, polygon, rounded/chamfered rect, arrow, circle, ellipse
- `trace_image` — Bitmap → vector SVG
- `align_elements` / `distribute_elements` — Rewrite positions in the HTML source
- `preflight` — Run browser-based quality checks and return a JSON report
- `add_font` — Download a Google Font into the project (`family`, `weights`, `italic`)

---

## Fonts & Hindi (Devanagari)

`hypercanvas check` only allows **local** assets, so bundle fonts into the project instead of linking to Google Fonts:

```bash
hypercanvas fonts add "Mukta" my-post --weights 400,700
```

This downloads the font files into `assets/fonts/` (one per weight and subset, e.g. `Mukta-700-devanagari.woff2`), writes a local `fonts.css` with `@font-face` rules and `unicode-range`, and adds `<link rel="stylesheet" href="fonts.css">` to your HTML. Re-running it replaces that family's rules. Then use the font normally:

```html
<h1 style="font-family: Mukta, sans-serif; font-weight: 700">प्रथमेश अस्पताल</h1>
```

Hindi renders correctly in PNG, WebP, and PDF output. Without a bundled font, Devanagari falls back to system fonts, which depends on the machine. Other Devanagari families work the same way, e.g. `"Noto Sans Devanagari"`.

---

## Vector Tools

See **[docs/VECTOR-RECIPES.md](./docs/VECTOR-RECIPES.md)** for SVG recipes and a runnable example ([`examples/vector-recipes`](./examples/vector-recipes)).

```bash
# Text -> outlines (print-safe logos; Hindi conjuncts shaped correctly)
hypercanvas outline-text "क्षत्रिय ज्ञान" --family Mukta --size 72 -o title.svg

# Shapes and path operations (results render correctly under nonzero AND evenodd)
hypercanvas shape star --points 5 --outer 100 --inner 42 -o star.svg
hypercanvas shape circle --outer 60 -o hole.svg
hypercanvas path subtract @star.svg @hole.svg -o star-cut.svg
hypercanvas path offset @star.svg --distance 12 -o star-grown.svg
hypercanvas path stroke "M10 10 C 80 10 80 110 150 110" --width 14 --cap round

# Bitmap -> vector, and optimize SVGs
hypercanvas trace logo.png -o logo.svg --threshold 128
hypercanvas svg-optimize assets -r --dry-run

# Export an artboard as SVG (native vector if it is a single inline <svg>, else <foreignObject>)
hypercanvas render my-post -o out.svg

# Edit layout in the source: align / distribute (elements must be positioned)
hypercanvas align "#badge" --h center --v middle -d my-post
hypercanvas distribute ".card" --axis x -d my-post
```

`check` also validates SVG references: `<use href="#id">` and `url(#id)` that point nowhere are errors, and duplicate ids warn.

---

## Raster tools

Prepare photos before they go into an artboard. All commands honor EXIF orientation and write PNG/JPEG/WebP/AVIF by output extension.

```bash
hypercanvas crop photo.jpg --aspect 4:5 --focus faces -o post.jpg   # face-aware crop (macOS Vision, offline)
hypercanvas crop photo.jpg --rect 100,40,800,600
hypercanvas rotate photo.jpg 12 --background "#ffffff"
hypercanvas flip photo.jpg --horizontal
hypercanvas grade photo.jpg --preset cinematic            # warm|cool|vivid|cinematic|faded|bw
hypercanvas grade photo.jpg --exposure 0.5 --contrast 10 --temperature 20 --sharpen 30
hypercanvas grade photo.jpg --lut film.cube --lut-strength 0.7
hypercanvas resize-all hero.jpg --focus faces -d out      # 1:1, 4:5, 9:16, 16:9
hypercanvas cutout portrait.jpg -o portrait-cutout.png    # offline background removal (needs the hyperframes CLI)
hypercanvas faces photo.jpg                               # face boxes as fractions of the image
hypercanvas upscale small.jpg --scale 4 -o big.jpg        # local AI upscaling (Swin2SR x2, Apache-2.0)
hypercanvas upscale small.jpg --no-model                  # plain Lanczos, no download

# CSS/SVG filter snippets to paste into an artboard (duotone, noise, blur, vignette, sepia, glow)
hypercanvas filter duotone --shadow "#254065" --highlight "#f4f7fb"
hypercanvas filter noise --amount 0.3 --seed 7            # deterministic film grain
hypercanvas filter vignette --amount 0.6
```

`upscale` downloads a 54 MB model once to `~/.cache/hypercanvas/models` (checksum-verified), then runs fully offline on the CPU (about 1.4 s per 112 px tile, so a 640×640 result takes ~30 s; CoreML was measured 4× slower). In a test it landed at RMSE 3.3 against the original vs 7.8 for Lanczos. Filter snippets use unique ids (`--id`), because SVG ids are global to the page.

`resize-all` strategies: `attention` (default), `entropy`, `center`, `focus`, `blur` (whole photo on a blurred copy) and `contain`. It warns when a ratio forces an upscale. Face detection compiles a tiny Swift helper on first use (macOS only).

---

## Print & layout

```bash
# Bleed, crop marks and proofs (PDF)
hypercanvas render my-card -o card.pdf --bleed 3mm --crop-marks
hypercanvas render my-card -o proof.png --safe-guide 24 --grid     # dashed safe area + the project grid, proofs only

# CMYK / PDF/X for the press (needs Ghostscript: brew install ghostscript)
hypercanvas cmyk card.pdf --pdfx 1a --profile FOGRA39.icc -o card-print.pdf

# Brand colors from brand.json -> CSS variables, a swatch sheet, and an off-palette check
hypercanvas swatches sync            # writes swatches.css  (--color-navy ...)
hypercanvas swatches sheet           # a ready-made swatch artboard (hex / RGB / CMYK / Pantone)
hypercanvas swatches check           # hard-coded colors that are not in the palette

# Text styles from styles.json (extends, $swatch colors) -> .ts-heading, .ts-body ...
hypercanvas styles sync
hypercanvas styles check             # text that does not use a style

# Grids: add "grid": {"columns": 4, "gutter": 20, "margin": 20, "baseline": 20} to hypercanvas.json
hypercanvas grid-check               # text off the baseline grid or column starts

# QR codes and barcodes as clean vector SVG
hypercanvas qr "https://example.org/book" --level H --fg "#254065" -o qr.svg
hypercanvas barcode 5901234123457 --type ean13 -o code.svg

# One output per data row: {{field}} placeholders in a template project (HTML-escaped; {{{raw}}}; {{field|fallback}})
hypercanvas batch --template my-card --data people.csv -d out --name "{{id}}-{{name}}"

# Multi-page PDF with page numbers and a master page
hypercanvas document my-book -o book.pdf --numbers "Page {n} of {total}" --skip-numbers 1 --master master.html

# Catalog of templates and components
hypercanvas catalog
hypercanvas add instagram-quote my-quotes          # a ready-made project (works with `batch`)
hypercanvas add badge my-card --insert card        # copies the CSS and inserts the HTML into an artboard
```

Notes:
- `--bleed` extends a solid artboard background into the bleed; images and gradients must overflow the artboard themselves (content is clipped at the bleed edge). Crop marks sit outside the bleed. Bleed and marks are PDF-only.
- `cmyk` without `--profile` uses Ghostscript's generic CMYK profile and prints a reminder: for press-accurate color pass your printer's ICC. The conversion is checked at the operator level (CMYK fills, no RGB left), and PDF/X-1a/3/4 files carry an output intent.
- `swatches` derives CMYK from the hex when `cmyk` is not set (marked with `*`); that conversion has no color profile, so set real values for print.
- The studio has a **Bleed** overlay (with crop marks), brand swatch chips and a text-style picker in the inspector; see [Studio & workflow](#studio--workflow).

---

## Studio & workflow

```bash
hypercanvas preview my-post        # http://localhost:4400/__studio
```

Studio toolbar:
- **Rulers** (px from the page origin). Drag from a ruler to drop a guide; drag it back onto the ruler to delete it; Shift-click a ruler to clear all. Guides persist in the browser.
- **Grid** draws the project's `grid` (columns, gutters, margins, baseline) on every artboard; **Safe** draws a dashed safe-area inset (set the px next to it). **Bleed** draws the print bleed box and crop marks outside it (set the bleed in px next to it; 3 mm = 11.34 px), matching `render --bleed --crop-marks`.
- **Inspect**: hover to outline an element, click to select it. The panel shows its selector, size and position inside the artboard, font, and the **source `file:line`**. Edit its text (text-only elements), colour, background and font size, then **Apply to source**: the change is written into your HTML (inline style) and the canvas live-reloads. Only a whitelist of style properties can be written, values are sanitised, and writes are accepted only from the studio page itself (same-origin JSON), not from other sites.
  - With a `brand.json`, the panel shows **brand swatches**: click one to set the text colour, Shift-click to set the background, then Apply.
  - With a `styles.json`, a **Text style** picker applies a `ts-*` class to the element (replacing any previous `ts-*` class; "(none)" removes it). Run `hypercanvas styles sync` so the classes exist in your CSS.

Elements are matched to the source by document order, so elements created by JavaScript can be inspected but not edited (you get a clear message).

```bash
# Compare renders: percent changed, where, and a red-highlight image (exit 1 above --max-changed)
hypercanvas diff before.png after.png -o diff.png --side-by-side --max-changed 0.5

# Fonts
hypercanvas fonts list                       # families, weights, sizes, used/unused
hypercanvas fonts remove Mukta --weight 700  # rules + files (files shared with other rules are kept)
hypercanvas fonts subset                     # keep only the characters your project uses; originals go to assets/fonts/original/
```

`fonts subset` keeps OpenType shaping (Devanagari conjuncts render pixel-identically, verified), adds printable ASCII so small edits don't break (`--no-ascii` to drop), and warns when the page has scripts, since text they create can't be seen (`--text "..."` keeps extra characters).

Agent tools (MCP): `get_element_styles` (computed styles and artboard-relative rect for a selector), `update_css_variable` (changes a declared `--var` everywhere), `set_artboard_size`, `edit_element` (text, inline style and/or `classes: {add, remove}`), `locate_element`.

---

## Presets, Batch Export & Compression

### Presets
A preset sets the target **output pixel size**, format and quality. The scale is derived per artboard, so a 540px-wide artboard rendered with `instagram-post` is automatically scaled 2x to 1080px:

```bash
hypercanvas presets                                     # list them
hypercanvas render my-post -o post.png --preset instagram-post
hypercanvas render my-post -o hero --preset web-hero    # no extension -> the preset's format (WebP)
```

| Preset | Output |
| :--- | :--- |
| `instagram-post` | 1080×1080 PNG |
| `instagram-story` | 1080×1920 PNG |
| `a4-print` / `a3-print` | A4 / A3 portrait at 300 DPI (2480×3508 / 3508×4961) PNG |
| `web-hero` | 1920×1080 WebP, quality 85 |

If an artboard's aspect ratio doesn't match the preset you get a warning with the actual output size. Add your own (or override a built-in) in `hypercanvas.json`:

```json
{ "presets": { "thumb": { "width": 400, "format": "jpeg", "quality": 70 } } }
```

Preset fields: `format`, `width`, `height`, `scale`, `quality`, `transparent`, `description`. Precedence: explicit flags (`--scale`, `--format`, `--quality`) > file extension > preset > defaults.

### Render every artboard
```bash
hypercanvas render my-post -o exports --all --format jpeg --quality 85
# exports/my-post-<artboard-id>.jpg for each artboard
```

### Transparent background
```bash
hypercanvas render my-post -o logo.png --transparent    # PNG, WebP and PDF; JPEG is rejected
```
The page/body background is made transparent, so rounded corners and shapes keep their alpha.

### Compress images
```bash
hypercanvas compress exports --dry-run          # preview the savings
hypercanvas compress exports -r                 # in place, only when the result is smaller
hypercanvas compress photo.png --lossy          # palette quantization, much smaller
hypercanvas compress exports -q 75 -o optimized # JPEG/WebP quality, write elsewhere
```
PNG is recompressed **losslessly** (pixel-identical) unless `--lossy`; JPEG uses mozjpeg (default quality 82); WebP defaults to quality 85.

---

## Preflight

`hypercanvas check` is a fast static check (files, IDs, external URLs). `hypercanvas preflight` loads the project in Chromium and checks what will actually be rendered:

| Rule | Level | What it catches |
| :--- | :--- | :--- |
| `image-dpi` | warning | Image would be upscaled at the output `--scale`, or is below `preflight.minDpi` |
| `image-broken` | error | `<img>` or CSS background image that fails to load |
| `font-load-error` | error | `@font-face` declared but its file failed to load |
| `font-missing` | warning | `font-family` neither declared nor installed (silent fallback) |
| `font-devanagari` | warning | Hindi/Devanagari text with no declared font covering it |
| `contrast` | warning | Text below WCAG contrast (4.5:1, or 3:1 for large text). Gradient/image backgrounds are skipped |
| `overflow` | warning | Element extends past the artboard and is cropped |
| `text-clipped` | warning | Content cut off by `overflow: hidden` |
| `safe-area` | warning | Text closer than `safeMargin` px to the artboard edge |

Optional settings in `hypercanvas.json`:

```json
{ "preflight": { "minDpi": 150, "safeMargin": 24, "minContrast": 4.5 } }
```

`safeMargin` defaults to 16 (`0` disables it); `minDpi` is off by default (effective DPI assumes 96 CSS px per inch).

---

## Roadmap

See [ROADMAP.md](./ROADMAP.md) for the full v1.0–v5.0 plan (Registry & Templates, Interactive Web Studio, Print Prepress/CMYK/Typst, and Local Photo Editing).
