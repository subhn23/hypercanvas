import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import chokidar from "chokidar";
import { WebSocketServer } from "ws";
import { loadProjectConfig } from "../core/project.js";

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

export function startPreviewServer(projectDir: string, port = 4400): void {
  const resolvedRoot = path.resolve(projectDir);
  const config = loadProjectConfig(resolvedRoot);

  const server = http.createServer((req, res) => {
    const rawUrl = (req.url ?? "/").split("?")[0];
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

  const shutdown = () => {
    void watcher.close();
    wss.close();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  server.listen(port, () => {
    console.log(`Hypercanvas Studio running at http://localhost:${port}/__studio`);
    console.log(`Raw composition at       http://localhost:${port}/`);
  });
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
    </div>
  </header>
  <main id="viewport" title="Drag to pan · Scroll to zoom">
    <div id="stage">
      <iframe id="canvas" src="/"></iframe>
    </div>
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
</body>
</html>`;
}
