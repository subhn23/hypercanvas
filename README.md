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
- **Mandatory MCP Server (`hypercanvas mcp`):** Stdio MCP server exposing `list_artboards`, `check_project`, `snapshot_artboard`, `render_output`, and `add_font`.
- **Local Web Studio UI (`hypercanvas preview`):** Pan/zoom canvas viewer with live WebSocket hot-reload on file save.
- **Local Fonts (`hypercanvas fonts add`):** Bundle any Google Font into the project for offline, repeatable renders — including Hindi/Devanagari fonts like Mukta.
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
| `hypercanvas snapshot [dir]` | Render PNG snapshot(s) to `.hypercanvas/snapshot.png` |
| `hypercanvas render [dir] -o <out>` | Render artboard(s) to PNG, JPEG, WebP, or PDF (`--at <id>`, `--scale <n>`) |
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
- `render_output` — Render final PNG, JPEG, WebP, or PDF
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

## Roadmap

See [ROADMAP.md](./ROADMAP.md) for the full v1.0–v5.0 plan (Registry & Templates, Interactive Web Studio, Print Prepress/CMYK/Typst, and Local Photo Editing).
