import type { ProjectConfig } from "./project.js";

export type OutputFormat = "png" | "jpeg" | "webp" | "pdf" | "svg";

/**
 * A render preset. `width`/`height` are the target OUTPUT pixel size: the
 * renderer derives the scale from each artboard's CSS width, so a 540px-wide
 * artboard rendered with `instagram-post` (1080 wide) is scaled 2x.
 */
export interface RenderPreset {
  description?: string;
  format?: OutputFormat;
  width?: number;
  height?: number;
  scale?: number;
  quality?: number;
  /** DPI written into PNG/JPEG output (default 72). Does not change pixel size. */
  dpi?: number;
  transparent?: boolean;
}

export const BUILTIN_PRESETS: Record<string, RenderPreset> = {
  "instagram-post": {
    description: "Instagram square post, 1080×1080 PNG",
    format: "png",
    width: 1080,
    height: 1080,
  },
  "instagram-story": {
    description: "Instagram story/reel, 1080×1920 PNG",
    format: "png",
    width: 1080,
    height: 1920,
  },
  "a4-print": {
    description: "A4 portrait at 300 DPI, 2480×3508 PNG",
    format: "png",
    width: 2480,
    height: 3508,
    dpi: 300,
  },
  "a3-print": {
    description: "A3 portrait at 300 DPI, 3508×4961 PNG",
    format: "png",
    width: 3508,
    height: 4961,
    dpi: 300,
  },
  "web-hero": {
    description: "Web hero banner, 1920×1080 WebP (quality 85)",
    format: "webp",
    width: 1920,
    height: 1080,
    quality: 85,
  },
};

export function listPresets(config?: ProjectConfig): Record<string, RenderPreset> {
  return { ...BUILTIN_PRESETS, ...(config?.presets ?? {}) };
}

export function resolvePreset(config: ProjectConfig, name: string): RenderPreset {
  const presets = listPresets(config);
  const preset = presets[name];
  if (!preset) {
    throw new Error(
      `Unknown preset "${name}". Available: ${Object.keys(presets).join(", ")}.`
    );
  }
  validatePreset(name, preset);
  return preset;
}

function validatePreset(name: string, p: RenderPreset): void {
  const bad = (field: string, why: string) => {
    throw new Error(`Invalid preset "${name}": ${field} ${why}.`);
  };
  if (p.format !== undefined && !["png", "jpeg", "webp", "pdf", "svg"].includes(p.format)) {
    bad("format", 'must be one of "png", "jpeg", "webp", "pdf", "svg"');
  }
  for (const key of ["width", "height", "scale"] as const) {
    const v = p[key];
    if (v !== undefined && (!Number.isFinite(v) || v <= 0)) bad(key, "must be a positive number");
  }
  if (p.dpi !== undefined && (!Number.isInteger(p.dpi) || p.dpi < 1 || p.dpi > 65535)) {
    bad("dpi", "must be an integer between 1 and 65535");
  }
  if (p.quality !== undefined && (!Number.isInteger(p.quality) || p.quality < 1 || p.quality > 100)) {
    bad("quality", "must be an integer between 1 and 100");
  }
}
