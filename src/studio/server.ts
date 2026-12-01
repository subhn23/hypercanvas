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
  ".woff2": "font/woff2",
};

export function startPreviewServer(projectDir: string, port = 4400): void {
  const config = loadProjectConfig(projectDir);

  const server = http.createServer((req, res) => {
    const reqUrl = (req.url ?? "/").split("?")[0];

    if (reqUrl === "/__studio") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(getStudioHtml(config.name));
      return;
    }

    const relPath = reqUrl === "/" ? config.entry : reqUrl.replace(/^\/+/, "");
    const filePath = path.resolve(projectDir, relPath);

    if (!filePath.startsWith(projectDir) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  const wss = new WebSocketServer({ server, path: "/__ws" });

  const watcher = chokidar.watch(projectDir, {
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

  server.listen(port, () => {
    console.log(`Hypercanvas Studio running at http://localhost:${port}/__studio`);
    console.log(`Raw composition at       http://localhost:${port}/`);
  });
}

function getStudioHtml(projectName: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Hypercanvas Studio — ${projectName}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #121418; color: #e6e8ec; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
    header { height: 48px; background: #1a1d24; border-bottom: 1px solid #2b303b; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; font-size: 13px; }
    .brand { font-weight: 600; letter-spacing: 0.02em; display: flex; align-items: center; gap: 8px; }
    .badge { background: #0a7690; color: #fff; font-size: 11px; padding: 2px 8px; border-radius: 999px; }
    .controls { display: flex; align-items: center; gap: 8px; }
    button { background: #262b36; color: #e6e8ec; border: 1px solid #363d4d; padding: 5px 10px; border-radius: 6px; cursor: pointer; font-size: 12px; }
    button:hover { background: #313846; }
    main { flex: 1; position: relative; overflow: auto; display: flex; align-items: center; justify-content: center; background-image: radial-gradient(#262b36 1px, transparent 1px); background-size: 20px 20px; }
    iframe { border: none; background: transparent; transform-origin: center center; transition: transform 0.1s ease-out; width: 90vw; height: 85vh; box-shadow: 0 24px 60px rgba(0,0,0,0.45); border-radius: 8px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>Hypercanvas Studio</span>
      <span class="badge">${projectName}</span>
    </div>
    <div class="controls">
      <button onclick="setZoom(0.5)">50%</button>
      <button onclick="setZoom(0.75)">75%</button>
      <button onclick="setZoom(1)">100%</button>
      <button onclick="reloadFrame()">Reload</button>
    </div>
  </header>
  <main>
    <iframe id="canvas" src="/"></iframe>
  </main>
  <script>
    const frame = document.getElementById('canvas');
    function setZoom(z) { frame.style.transform = 'scale(' + z + ')'; }
    function reloadFrame() { frame.contentWindow.location.reload(); }
    const ws = new WebSocket('ws://' + location.host + '/__ws');
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'reload') reloadFrame();
    };
  </script>
</body>
</html>`;
}
