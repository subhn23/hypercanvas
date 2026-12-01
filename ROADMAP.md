# Hypercanvas — Product Roadmap & Version Plan

**Hypercanvas** is a 100% local, code-first static, vector, and print design studio built for AI coding agents (`agy`, `claude`, `opencode`) and human designers—modeled on the Hyperframes architecture.

- **Source of truth:** Plain-text HTML5 + CSS3 + SVG + `hypercanvas.json`
- **Agent-native:** Mandatory MCP server + CLI (`init`, `check`, `snapshot`, `render`, `preview`, `mcp`) + `SKILL.md`
- **Human-native:** Localhost Web Studio UI with live hot-reload, pan/zoom artboards, and interactive inspection

---

## v1.0 — Minimal Viable Studio (Foundation)
**Goal:** End-to-end authoring, validation, live preview, MCP integration, and export for single/multi-artboard HTML/CSS/SVG compositions.

- **CLI (`hypercanvas`):**
  - `hypercanvas init [dir]` — scaffold a new project with `index.html`, `styles.css`, `hypercanvas.json`, and `assets/`
  - `hypercanvas check` — validate artboards, local asset paths, and basic overflow/dimension rules
  - `hypercanvas snapshot --at <artboard|all>` — render PNG snapshots for agent visual inspection
  - `hypercanvas render -o <out>` — export high-res PNG, WebP, JPEG, or PDF via Playwright (Chromium)
  - `hypercanvas preview [--port 4400]` — launch local Web Studio UI with live file-watching (`chokidar` + WebSocket)
  - `hypercanvas mcp` — **mandatory** stdio MCP server exposing:
    - `list_artboards`
    - `check_project`
    - `snapshot_artboard`
    - `render_output`
- **Web Studio UI (v1):**
  - Infinite-canvas pan/zoom viewport
  - Multi-artboard side-by-side view
  - Live hot-reload on file save
  - Artboard dimension & zoom controls

---

## v2.0 — Brand System, Templates & Registry
**Goal:** Instant brand consistency and reusable design blocks (like `hyperframes catalog` / `hyperframes add`).

- **Registry & Templates (`hypercanvas catalog`, `hypercanvas add <block>`):**
  - Pre-built templates: `1x1-social`, `4x5-portrait`, `9x16-story`, `16x9-banner`, `a4-flyer`, `a3-poster`, `carousel-5x`
  - Reusable components: badges, pricing tables, doctor/speaker cards, checklists, QR code blocks, header/footer bars
- **Brand Token Integration:**
  - Auto-load `brand-tokens.css` & `brand.json`
  - Brand token picker & live CSS variable inspector in the Web Studio UI
- **Batch Data-Driven Generation:**
  - `hypercanvas batch --data <file.json> --template <dir>` to generate dozens of social cards/carousels from JSON (e.g., `packages.json`, `blogs.json`)

---

## v3.0 — Interactive Web Studio & Direct Manipulation
**Goal:** Full Figma/Canva-like interactive editing in the browser that writes clean changes back to disk.

- **Interactive Canvas Inspector:**
  - Click any element on an artboard to highlight its HTML/CSS selector and source line
  - Live-edit text content, colors, font sizes, and spacing in the UI and sync back to `index.html` / `styles.css`
- **Design Overlays:**
  - Toggleable rulers, pixel/mm grids, safe-area guides, and print bleed/crop-mark overlays
- **Expanded MCP Tools:**
  - `get_element_styles`, `update_css_variable`, `set_artboard_size`

---

## v4.0 — Print Prepress, Typst & Vector Pipeline
**Goal:** Commercial print-ready workflows (InDesign + Illustrator replacement).

- **Print Prepress:**
  - CMYK PDF/X export via Ghostscript + ImageMagick
  - Automatic bleed (`3mm`), crop marks, and 300+ DPI verification in `hypercanvas check`
- **Multi-Page Print Engine:**
  - Optional **Typst** backend for long-form multi-page brochures, rate cards, and patient handbooks
- **Vector & SVG Tools:**
  - `hypercanvas svg-optimize` (SVGO) and Inkscape CLI export for crisp vector assets

---

## v5.0 — Local Photo Editing & AI Media Pipeline
**Goal:** Complete Photoshop-style image preparation offline on macOS.

- **Local Image Processing:**
  - `hypercanvas cutout <input>` — CoreML background removal
  - `hypercanvas grade <input>` — deterministic LUTs, exposure, contrast, and sharpening via ImageMagick/Sharp
  - `hypercanvas resize-all` — auto-crop/smart-resize one master visual across `1:1`, `4:5`, `9:16`, and `16:9`
- **Agent Skill & Multi-Agent Sync:**
  - Unified `SKILL.md` for `agy`, `claude`, and `opencode` with automated visual QA loops
