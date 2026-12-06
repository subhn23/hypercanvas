import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import chokidar from "chokidar";
import { WebSocketServer } from "ws";
import { editElement, locateElement } from "../core/edit.js";
import { configuredGrid, gridOverlayCss } from "../core/grid.js";
import { loadBrand, resolveSwatches } from "../core/swatches.js";
import { loadStyles, resolveStyles } from "../core/textstyles.js";
import { loadProjectConfig, parseArtboardsFromHtml } from "../core/project.js";
import { STUDIO_TOOLS_SCRIPT } from "./tools-script.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface StudioHandle {
  port: number;
  /** Resolves once the server is listening (and `port` is final). */
  ready: Promise<void>;
  close: () => Promise<void>;
}

function readJsonBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new Error("Request too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}")); } catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

/** Writes are only accepted from the studio page itself: a same-origin JSON POST. Other sites cannot forge that. */
function sameOriginWrite(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  try { if (new URL(origin).host !== host) return false; } catch { return false; }
  return (req.headers["content-type"] ?? "").startsWith("application/json");
}

export function startPreviewServer(projectDir: string, port = 4400, opts: { exitOnClose?: boolean; quiet?: boolean } = {}): StudioHandle {
  const exitOnClose = opts.exitOnClose ?? true;
  const resolvedRoot = path.resolve(projectDir);
  const config = loadProjectConfig(resolvedRoot);

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const rawUrl = (req.url ?? "/").split("?")[0];

    if (rawUrl === "/__api/project" && req.method === "GET") {
      try {
        const cfg = loadProjectConfig(resolvedRoot);
        const html = fs.readFileSync(path.join(resolvedRoot, cfg.entry), "utf-8");
        const grid = configuredGrid(resolvedRoot);
        json(res, 200, {
          name: cfg.name,
          entry: cfg.entry,
          grid: grid ?? null,
          artboards: parseArtboardsFromHtml(html).map((a) => ({ ...a, gridCss: grid ? gridOverlayCss(a.width, grid) : null })),
        });
      } catch (err) {
        json(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (rawUrl === "/__api/swatches" && req.method === "GET") {
      try {
        json(res, 200, { swatches: resolveSwatches(loadBrand(resolvedRoot).brand).map((s) => ({ name: s.name, hex: s.hex, cmyk: s.cmyk, pantone: s.pantone ?? null })) });
      } catch (err) {
        json(res, 200, { swatches: [], note: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (rawUrl === "/__api/styles" && req.method === "GET") {
      try {
        const sheet = loadStyles(resolvedRoot);
        json(res, 200, { prefix: sheet.prefix ?? "ts", styles: Object.keys(resolveStyles(sheet)) });
      } catch (err) {
        json(res, 200, { prefix: "ts", styles: [], note: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (rawUrl === "/__api/locate" && req.method === "GET") {
      const q = new URL(req.url ?? "", "http://x").searchParams;
      try {
        json(res, 200, locateElement(resolvedRoot, { docIndex: Number(q.get("i")), tag: q.get("tag") ?? undefined }));
      } catch (err) {
        json(res, 200, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (rawUrl === "/__api/edit") {
      if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
      if (!sameOriginWrite(req)) { json(res, 403, { error: "Forbidden: edits must come from the studio page." }); return; }
      readJsonBody(req).then(
        (body) => {
          try {
            const b = body as { docIndex?: unknown; tag?: unknown; text?: unknown; style?: unknown; classes?: unknown };
            if (!Number.isInteger(b.docIndex)) throw new Error("docIndex must be an integer.");
            json(res, 200, editElement(resolvedRoot, {
              docIndex: b.docIndex as number,
              tag: typeof b.tag === "string" ? b.tag : undefined,
              text: typeof b.text === "string" ? b.text : undefined,
              style: b.style && typeof b.style === "object" ? (b.style as Record<string, string>) : undefined,
              classes: b.classes && typeof b.classes === "object" ? (b.classes as { add?: string[]; remove?: string[] }) : undefined,
            }));
          } catch (err) {
            json(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
        },
        (err: Error) => json(res, 400, { error: err.message })
      );
      return;
    }

    let reqUrl: string;
    try {
      reqUrl = decodeURIComponent(rawUrl);
    } catch {
      res.writeHead(400);
      res.end("Bad request");
      return;
    }

    if (reqUrl === "/__studio") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(getStudioHtml(config.name));
      return;
    }

    const relPath = reqUrl === "/" ? config.entry : reqUrl.replace(/^\/+/, "");
    const filePath = path.resolve(resolvedRoot, relPath);
    const relFromRoot = path.relative(resolvedRoot, filePath);

    if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  const wss = new WebSocketServer({ server, path: "/__ws" });

  const watcher = chokidar.watch(resolvedRoot, {
    ignored: /(^|[\/\\])(\..|node_modules)/,
    ignoreInitial: true,
  });

  watcher.on("all", () => {
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(JSON.stringify({ type: "reload" }));
      }
    }
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    console.error(`Failed to start Hypercanvas Studio on port ${port}: ${err.message}`);
    process.exit(1);
  });

  const close = async (): Promise<void> => {
    await watcher.close();
    for (const c of wss.clients) c.terminate();
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => { markReady = resolve; });
  const handle: StudioHandle = { port, ready, close };
  if (exitOnClose) {
    const shutdown = () => { void close().then(() => process.exit(0)); };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }

  server.listen(port, () => {
    const actual = (server.address() as { port: number }).port;
    handle.port = actual;
    markReady();
    if (!opts.quiet) {
      console.log(`Hypercanvas Studio running at http://localhost:${actual}/__studio`);
      console.log(`Raw composition at       http://localhost:${actual}/`);
    }
  });
  return handle;
}

function getStudioHtml(projectName: string): string {
  const safeName = escapeHtml(projectName);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Hypercanvas Studio — ${safeName}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: #121418;
      color: #e6e8ec;
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      user-select: none;
    }
    header {
      height: 48px;
      background: #1a1d24;
      border-bottom: 1px solid #2b303b;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 16px;
      font-size: 13px;
      gap: 12px;
      z-index: 10;
    }
    .brand { font-weight: 600; letter-spacing: 0.02em; display: flex; align-items: center; gap: 8px; min-width: 0; }
    .badge { background: #0a7690; color: #fff; font-size: 11px; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
    .meta { color: #9aa3b2; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .controls { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .zoom-readout { min-width: 48px; text-align: center; font-variant-numeric: tabular-nums; font-size: 12px; color: #cbd2de; }
    button {
      background: #262b36;
      color: #e6e8ec;
      border: 1px solid #363d4d;
      padding: 5px 10px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 12px;
    }
    button:hover { background: #313846; }
    .ws-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; display: inline-block; }
    .ws-dot.connected { background: #22c55e; }
    main {
      flex: 1;
      position: relative;
      overflow: hidden;
      cursor: grab;
      background-color: #121418;
      background-image: radial-gradient(#262b36 1px, transparent 1px);
      background-size: 20px 20px;
    }
    main.panning { cursor: grabbing; }
    #stage {
      position: absolute;
      left: 0;
      top: 0;
      transform-origin: 0 0;
      will-change: transform;
    }
    iframe {
      border: none;
      display: block;
      background: transparent;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
      border-radius: 8px;
      pointer-events: none;
    }
    main.interact iframe { pointer-events: auto; }
    button.on { background: #0a7690; border-color: #0a7690; }
    #overlay { position: absolute; left: 0; top: 0; pointer-events: none; }
    #overlay .ab-grid { position: absolute; pointer-events: none; background-repeat: no-repeat; }
    #overlay .ab-safe { position: absolute; border: 1px dashed #ff00aa; pointer-events: none; box-sizing: border-box; }
    #overlay .ab-bleed { position: absolute; border: 1px dashed #ff3b30; pointer-events: none; box-sizing: border-box; }
    #overlay .ab-crop { position: absolute; background: #000; box-shadow: 0 0 0 0.5px #fff; pointer-events: none; }
    #panel .swatches { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0; }
    #panel .swatch { width: 20px; height: 20px; border-radius: 4px; border: 1px solid #363d4d; cursor: pointer; padding: 0; }
    #panel .swatch:hover { outline: 2px solid #fff; }
    #panel select { width: 150px; background: #121418; color: #e6e8ec; border: 1px solid #363d4d; border-radius: 4px; padding: 4px 6px; font-size: 12px; }
    #panel .hint { color: #6b7385; font-size: 11px; margin: 2px 0; }
    #overlay .guide { position: absolute; background: #00d4ff; pointer-events: none; }
    #overlay .guide.h { height: 0; border-top: 1px solid #00d4ff; background: none; }
    #overlay .guide.v { width: 0; border-left: 1px solid #00d4ff; background: none; }
    #hoverBox, #selBox { position: absolute; pointer-events: none; box-sizing: border-box; display: none; }
    #hoverBox { border: 1px solid #00d4ff; background: rgba(0, 212, 255, 0.08); }
    #selBox { border: 2px solid #ff3d81; }
    #rulerH, #rulerV { position: absolute; background: #1a1d24; z-index: 5; display: none; cursor: crosshair; }
    #rulerH { left: 20px; top: 0; right: 0; height: 20px; border-bottom: 1px solid #2b303b; }
    #rulerV { left: 0; top: 20px; bottom: 0; width: 20px; border-right: 1px solid #2b303b; }
    #rulerCorner { position: absolute; left: 0; top: 0; width: 20px; height: 20px; background: #1a1d24; z-index: 6; display: none; border-right: 1px solid #2b303b; border-bottom: 1px solid #2b303b; }
    main.rulers #rulerH, main.rulers #rulerV, main.rulers #rulerCorner { display: block; }
    #panel { position: absolute; right: 0; top: 0; bottom: 0; width: 280px; background: #1a1d24; border-left: 1px solid #2b303b; padding: 12px; font-size: 12px; overflow: auto; z-index: 8; display: none; user-select: text; cursor: default; }
    main.inspecting #panel { display: block; }
    #panel h3 { font-size: 12px; margin-bottom: 8px; color: #9aa3b2; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
    #panel .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 6px 0; }
    #panel .row label { color: #9aa3b2; }
    #panel input[type=text], #panel textarea { width: 150px; background: #121418; color: #e6e8ec; border: 1px solid #363d4d; border-radius: 4px; padding: 4px 6px; font-size: 12px; }
    #panel textarea { height: 56px; resize: vertical; }
    #panel input[type=color] { width: 36px; height: 24px; border: 1px solid #363d4d; background: none; padding: 0; }
    #panel .kv { color: #cbd2de; word-break: break-all; margin: 3px 0; }
    #panel .err { color: #ff6b6b; margin-top: 8px; }
    #panel .ok { color: #22c55e; margin-top: 8px; }
    #panel .src { color: #0a7690; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span class="ws-dot" id="wsDot" title="Live reload status"></span>
      <span>Hypercanvas Studio</span>
      <span class="badge">${safeName}</span>
      <span class="meta" id="artboardMeta">Loading artboards…</span>
    </div>
    <div class="controls">
      <button onclick="stepZoom(-0.1)">-</button>
      <span class="zoom-readout" id="zoomLabel">100%</span>
      <button onclick="stepZoom(0.1)">+</button>
      <button onclick="setZoomCentered(0.5)">50%</button>
      <button onclick="setZoomCentered(0.75)">75%</button>
      <button onclick="setZoomCentered(1)">100%</button>
      <button onclick="fitToView()">Fit</button>
      <button onclick="reloadFrame()">Reload</button>
      <span style="width:8px"></span>
      <button id="btnRulers" onclick="toggle('rulers')">Rulers</button>
      <button id="btnGrid" onclick="toggle('grid')">Grid</button>
      <button id="btnSafe" onclick="toggle('safe')">Safe</button>
      <input id="safeInput" type="number" min="1" value="24" style="width:52px;background:#121418;color:#e6e8ec;border:1px solid #363d4d;border-radius:4px;padding:4px" title="Safe margin in px" />
      <button id="btnBleed" onclick="toggle('bleed')" title="Print bleed and crop marks">Bleed</button>
      <input id="bleedInput" type="number" min="1" max="200" value="11" style="width:48px;background:#121418;color:#e6e8ec;border:1px solid #363d4d;border-radius:4px;padding:4px" title="Bleed in px (3mm = 11.34px)" />
      <button id="btnInspect" onclick="toggle('inspect')">Inspect</button>
    </div>
  </header>
  <main id="viewport" title="Drag to pan · Scroll to zoom">
    <canvas id="rulerH"></canvas><canvas id="rulerV"></canvas><div id="rulerCorner"></div>
    <div id="stage">
      <iframe id="canvas" src="/"></iframe>
      <div id="overlay"></div>
      <div id="hoverBox"></div><div id="selBox"></div>
    </div>
    <aside id="panel"><h3>Inspector</h3><div id="panelBody">Click an element to inspect it.</div></aside>
  </main>
  <script>
    const viewport = document.getElementById('viewport');
    const stage = document.getElementById('stage');
    const frame = document.getElementById('canvas');
    const zoomLabel = document.getElementById('zoomLabel');
    const artboardMeta = document.getElementById('artboardMeta');
    const wsDot = document.getElementById('wsDot');

    let zoom = 0.5;
    let panX = 40;
    let panY = 40;
    let initialized = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;

    function applyTransform() {
      stage.style.transform = 'translate(' + panX + 'px, ' + panY + 'px) scale(' + zoom + ')';
      zoomLabel.textContent = Math.round(zoom * 100) + '%';
    }

    function setZoomCentered(nextZoom) {
      const clamped = Math.min(4, Math.max(0.1, nextZoom));
      const rect = viewport.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const ratio = clamped / zoom;
      panX = cx - (cx - panX) * ratio;
      panY = cy - (cy - panY) * ratio;
      zoom = clamped;
      applyTransform();
    }

    function stepZoom(delta) {
      setZoomCentered(zoom + delta);
    }

    function fitToView() {
      const vw = viewport.clientWidth - 64;
      const vh = viewport.clientHeight - 64;
      const cw = frame.offsetWidth || 1080;
      const ch = frame.offsetHeight || 1080;
      zoom = Math.min(1, Math.max(0.1, Math.min(vw / cw, vh / ch)));
      panX = (viewport.clientWidth - cw * zoom) / 2;
      panY = (viewport.clientHeight - ch * zoom) / 2;
      applyTransform();
    }

    function syncCanvasSize() {
      try {
        const doc = frame.contentDocument;
        if (!doc) return;
        const w = Math.max(doc.documentElement.scrollWidth, doc.body ? doc.body.scrollWidth : 0, 400);
        const h = Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0, 400);
        frame.style.width = w + 'px';
        frame.style.height = h + 'px';

        const boards = Array.from(doc.querySelectorAll('.artboard'));
        if (boards.length === 0) {
          artboardMeta.textContent = 'No .artboard elements';
        } else {
          const summary = boards.map((el, i) => {
            const id = el.getAttribute('data-artboard') || el.id || ('artboard-' + (i + 1));
            const bw = el.getAttribute('data-width') || el.clientWidth;
            const bh = el.getAttribute('data-height') || el.clientHeight;
            return id + ' (' + bw + '×' + bh + ')';
          }).join(', ');
          artboardMeta.textContent = boards.length + ' artboard' + (boards.length > 1 ? 's' : '') + ': ' + summary;
        }

        if (!initialized) {
          initialized = true;
          fitToView();
        }
      } catch {
        // Ignore cross-origin edge cases
      }
    }

    frame.addEventListener('load', syncCanvasSize);

    function reloadFrame() {
      frame.contentWindow.location.reload();
    }

    viewport.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX - panX;
      startY = e.clientY - panY;
      viewport.classList.add('panning');
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panX = e.clientX - startX;
      panY = e.clientY - startY;
      applyTransform();
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
      viewport.classList.remove('panning');
    });

    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08;
      const nextZoom = Math.min(4, Math.max(0.1, zoom * factor));
      const ratio = nextZoom / zoom;
      panX = mx - (mx - panX) * ratio;
      panY = my - (my - panY) * ratio;
      zoom = nextZoom;
      applyTransform();
    }, { passive: false });

    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const ws = new WebSocket(proto + location.host + '/__ws');
    ws.onopen = () => wsDot.classList.add('connected');
    ws.onclose = () => wsDot.classList.remove('connected');
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'reload') reloadFrame();
    };
  </script>
  <script>${STUDIO_TOOLS_SCRIPT}</script>
</body>
</html>`;
}
