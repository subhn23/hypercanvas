import { type Locator, type Page } from "playwright";
import sharp from "sharp";
import { DEFAULT_VIEWPORT } from "./project.js";

export interface TileOptions {
  path: string;
  type: "png" | "jpeg";
  /** CSS size of the artboard. */
  width: number;
  height: number;
  scale: number;
  quality?: number;
  transparent?: boolean;
}

/** Smallest CSS step that lands on a whole device pixel at this scale. */
function pixelStep(scale: number): number {
  for (let step = 1; step <= 360; step++) {
    if (Math.abs(step * scale - Math.round(step * scale)) < 1e-6) return step;
  }
  throw new Error(`Scale ${scale} is too irregular for tiled rendering; use a multiple of 0.125 or 0.1.`);
}

/**
 * Screenshot an artboard too large to draw in one piece: scroll it through the
 * viewport one tile at a time and stitch the tiles. `position: fixed` content
 * would repeat in every tile.
 */
export async function screenshotInTiles(page: Page, locator: Locator, o: TileOptions): Promise<void> {
  const step = pixelStep(o.scale);
  const tileW = Math.min(o.width, Math.floor(DEFAULT_VIEWPORT.width / step) * step);
  const tileH = Math.min(o.height, Math.floor(DEFAULT_VIEWPORT.height / step) * step);
  const width = Math.round(o.width * o.scale);
  const height = Math.round(o.height * o.scale);
  const channels = o.transparent ? 4 : 3;
  const canvas = Buffer.alloc(width * height * channels);

  const noScrollbars = await page.addStyleTag({ content: "::-webkit-scrollbar { display: none !important; } html { scroll-behavior: auto !important; }" });
  try {
    for (let row = 0; row < o.height; row += tileH) {
      for (let col = 0; col < o.width; col += tileW) {
        // The last tile in each direction overlaps its neighbour instead of running past the edge.
        const x = Math.min(col, o.width - tileW);
        const y = Math.min(row, o.height - tileH);
        const clip = await locator.evaluate((el, [dx, dy]) => {
          const r = el.getBoundingClientRect();
          window.scrollTo(r.left + window.scrollX + dx, r.top + window.scrollY + dy);
          const at = el.getBoundingClientRect();
          return { x: at.left + dx, y: at.top + dy };
        }, [x, y]);
        if (clip.x < -0.5 || clip.y < -0.5 || clip.x + tileW > DEFAULT_VIEWPORT.width + 0.5 || clip.y + tileH > DEFAULT_VIEWPORT.height + 0.5) {
          throw new Error("Tiled rendering could not scroll the artboard into view (is it inside a fixed or clipping container?).");
        }
        const shot = await page.screenshot({
          clip: { x: Math.max(0, clip.x), y: Math.max(0, clip.y), width: tileW, height: tileH },
          omitBackground: o.transparent,
        });
        const image = sharp(shot);
        const { data, info } = await (o.transparent ? image.ensureAlpha() : image.removeAlpha()).raw().toBuffer({ resolveWithObject: true });
        const left = Math.round(x * o.scale);
        const top = Math.round(y * o.scale);
        const rowBytes = Math.min(info.width, width - left) * channels;
        for (let line = 0; line < Math.min(info.height, height - top); line++) {
          const from = line * info.width * channels;
          data.copy(canvas, ((top + line) * width + left) * channels, from, from + rowBytes);
        }
      }
    }
  } finally {
    await noScrollbars.evaluate((el) => (el as Element).remove());
  }

  const out = sharp(canvas, { raw: { width, height, channels }, limitInputPixels: false });
  await (o.type === "jpeg" ? out.jpeg({ quality: o.quality ?? 80 }) : out.png()).toFile(o.path);
}
