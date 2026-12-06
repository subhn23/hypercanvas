import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { alignElements, distributeElements } from "../core/align.js";
import { cropImage, flipImage, parseFocus, rotateImage } from "../core/image.js";
import { gradeImage } from "../core/grade.js";
import { resizeAll } from "../core/resize.js";
import { cutoutImage } from "../core/cutout.js";
import { detectFaces, focusOnFaces } from "../core/faces.js";
import { FILTER_TYPES, generateFilter } from "../core/filters.js";
import { upscaleImage } from "../core/upscale.js";
import { BARCODE_TYPES, barcodeSvg, qrSvg, writeCode } from "../core/codes.js";
import { runBatch } from "../core/batch.js";
import { checkSwatches, loadBrand, resolveSwatches, swatchCss } from "../core/swatches.js";
import { checkTextStyles, loadStyles, stylesCss } from "../core/textstyles.js";
import { checkGrid, configuredGrid } from "../core/grid.js";
import { addBlock, listBlocks } from "../core/registry.js";
import { buildDocument } from "../core/document.js";
import { convertToCmyk, inspectPdfColor } from "../core/cmyk.js";
import { diffImages } from "../core/diff.js";
import { listFonts, removeFont, subsetFonts } from "../core/fontmgmt.js";
import { editElement, getElementStyles, locateElement, setArtboardSize, updateCssVariable } from "../core/edit.js";
import { compressImages } from "../core/compress.js";
import { measurePath, runPathOperation } from "../core/pathops.js";
import { SHAPE_TYPES, generateShape } from "../core/shapes.js";
import { optimizeSvgFiles } from "../core/svgopt.js";
import { traceImage } from "../core/trace.js";
import { textToOutlines } from "../core/text-outline.js";
import { addGoogleFont } from "../core/fonts.js";
import { listPresets } from "../core/presets.js";
import { runPreflight } from "../core/preflight.js";
import { checkProject, loadProjectConfig, resolveProjectDir } from "../core/project.js";
import { parseLength, renderProject } from "../core/renderer.js";

export async function startMcpServer(defaultProjectDir?: string): Promise<void> {
  const server = new McpServer({
    name: "hypercanvas",
    version: "0.1.0",
  });

  server.tool(
    "list_artboards",
    "List all artboards and their dimensions in a Hypercanvas project",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
    },
    async ({ projectDir }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      const result = checkProject(dir);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ projectDir: dir, artboards: result.artboards }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    "check_project",
    "Validate a Hypercanvas project for missing assets, artboards, and errors",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
    },
    async ({ projectDir }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      const result = checkProject(dir);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    "snapshot_artboard",
    "Render a quick PNG snapshot of an artboard for visual inspection",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      artboardId: z.string().optional().describe("Artboard ID to snapshot (defaults to all)"),
      outPath: z.string().optional().describe("Output PNG path"),
    },
    async ({ projectDir, artboardId, outPath }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      const targetOut = outPath ?? path.join(dir, ".hypercanvas", "snapshot.png");
      const files = await renderProject({
        projectDir: dir,
        outPath: targetOut,
        artboardId,
        format: "png",
        scale: 1,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ snapshots: files }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    "render_output",
    "Render a Hypercanvas project to PNG, JPEG, WebP, PDF, or SVG. Supports presets (instagram-post, instagram-story, a4-print, a3-print, web-hero or custom), quality, transparency, and rendering all artboards into a folder",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      outPath: z.string().describe("Output file path (.png, .jpg, .webp, .pdf); a directory when all is true"),
      artboardId: z.string().optional().describe("Optional artboard ID"),
      all: z.boolean().optional().describe("Render every artboard into the outPath directory as <project>-<id>.<ext>"),
      format: z.enum(["png", "jpeg", "webp", "pdf", "svg"]).optional().describe("Output format (default: from extension or preset)"),
      preset: z.string().optional().describe("Named render preset"),
      scale: z.number().positive().optional().describe("Device scale factor (e.g. 2 or 3 for print/retina); overrides the preset"),
      quality: z.number().int().min(1).max(100).optional().describe("JPEG/WebP quality"),
      transparent: z.boolean().optional().describe("Transparent background (PNG, WebP, PDF)"),
      bleed: z.string().optional().describe("PDF only: print bleed, e.g. 3mm, 0.125in or 12px"),
      cropMarks: z.boolean().optional().describe("PDF only: draw crop marks outside the bleed (needs bleed)"),
      safeGuide: z.string().optional().describe("Draw a dashed safe-area guide this far inside the artboard (proofs only)"),
      svgMode: z.enum(["auto", "native", "foreignobject"]).optional().describe("SVG output mode: native extracts an inline <svg> (editable in vector editors); foreignobject wraps HTML (browser-only)"),
    },
    async ({ projectDir, outPath, artboardId, all, format, preset, scale, quality, transparent, svgMode, bleed, cropMarks, safeGuide }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      const warnings: string[] = [];
      try {
        const files = await renderProject({
          projectDir: dir,
          outPath,
          artboardId,
          all,
          format,
          preset,
          scale,
          quality,
          transparent,
          svgMode,
      bleed: bleed === undefined ? undefined : parseLength(bleed),
      cropMarks,
      safeGuide: safeGuide === undefined ? undefined : parseLength(safeGuide),
          onWarning: (m) => warnings.push(m),
        });
        return {
          content: [{ type: "text", text: JSON.stringify({ rendered: files, warnings }, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.tool(
    "list_presets",
    "List built-in and project-specific render presets",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
    },
    async ({ projectDir }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      const presets = listPresets(loadProjectConfig(dir));
      return { content: [{ type: "text", text: JSON.stringify(presets, null, 2) }] };
    }
  );

  server.tool(
    "path_operation",
    "Vector path operations on SVG path data: union, subtract (a minus b), intersect, exclude (XOR), simplify, offset (grow/shrink), stroke (stroke-to-path), dash. Output renders correctly under both nonzero and evenodd fill rules. Inputs are path data or SVG markup",
    {
      op: z.enum(["union", "subtract", "intersect", "exclude", "simplify", "offset", "stroke", "dash"]),
      a: z.string().describe("Path data (d attribute) or SVG markup"),
      b: z.string().optional().describe("Second path for union/subtract/intersect/exclude"),
      distance: z.number().optional().describe("offset: positive grows, negative shrinks"),
      width: z.number().positive().optional().describe("stroke: stroke width"),
      join: z.enum(["miter", "round", "bevel"]).optional(),
      cap: z.enum(["butt", "round", "square"]).optional(),
      miterLimit: z.number().positive().optional(),
      on: z.number().positive().optional().describe("dash: dash length"),
      off: z.number().min(0).optional().describe("dash: gap length (default: same as on)"),
      phase: z.number().optional().describe("dash: start offset"),
      fillRule: z.enum(["nonzero", "evenodd"]).optional().describe("How the input is interpreted"),
      precision: z.number().int().min(0).max(8).optional(),
    },
    async (req) => {
      try {
        const r = await runPathOperation(req);
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "generate_shape",
    `Generate SVG path data for a shape: ${SHAPE_TYPES.join(", ")}. Returns the path data and its bounds`,
    {
      type: z.enum(SHAPE_TYPES as [string, ...string[]]),
      cx: z.number().optional(),
      cy: z.number().optional(),
      points: z.number().int().optional().describe("star: number of points"),
      outer: z.number().positive().optional().describe("star outer radius, or polygon/circle radius"),
      inner: z.number().positive().optional().describe("star inner radius"),
      sides: z.number().int().optional().describe("polygon sides"),
      angle: z.number().optional().describe("rotation in degrees"),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      rx: z.number().min(0).optional(),
      ry: z.number().min(0).optional(),
      chamfer: z.number().min(0).optional(),
      length: z.number().positive().optional(),
      headLength: z.number().positive().optional(),
      headWidth: z.number().positive().optional(),
      shaftWidth: z.number().positive().optional(),
      precision: z.number().int().min(0).max(8).optional(),
    },
    async (spec) => {
      try {
        const d = generateShape(spec as Parameters<typeof generateShape>[0]);
        const bounds = await measurePath(d, spec.precision ?? 3);
        return { content: [{ type: "text", text: JSON.stringify({ d, bounds }, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "align_elements",
    "Align elements (CSS selectors) to the artboard, to each other's bounding box, or to the first element, by rewriting their inline left/top (or right/bottom) in the HTML source. The elements must be positioned (absolute/relative) unless force is set",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      selectors: z.array(z.string().min(1)).min(1).describe("CSS selectors; every match is an item"),
      to: z.enum(["artboard", "selection", "first"]).optional().describe("Align relative to the artboard (default), the selection's bounding box, or the first element"),
      horizontal: z.enum(["left", "center", "right"]).optional(),
      vertical: z.enum(["top", "middle", "bottom"]).optional(),
      force: z.boolean().optional().describe("Make static elements position:relative instead of failing"),
      dryRun: z.boolean().optional(),
    },
    async ({ projectDir, ...opts }) => {
      try {
        const r = await alignElements({ projectDir: resolveProjectDir(projectDir ?? defaultProjectDir), ...opts });
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "distribute_elements",
    "Space elements evenly along the x or y axis (equal gaps between the outermost elements, or a fixed gap) by rewriting their inline positions in the HTML source",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      selectors: z.array(z.string().min(1)).min(1),
      axis: z.enum(["x", "y"]),
      gap: z.number().optional().describe("Fixed gap in px; omit for equal spacing (needs 3+ elements)"),
      force: z.boolean().optional(),
      dryRun: z.boolean().optional(),
    },
    async ({ projectDir, ...opts }) => {
      try {
        const r = await distributeElements({ projectDir: resolveProjectDir(projectDir ?? defaultProjectDir), ...opts });
        return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "trace_image",
    "Trace a bitmap image (PNG/JPEG/WebP) into a vector SVG with Potrace. Supports threshold, invert, despeckle, colors, multi-level posterize, and tracing the alpha channel of transparent logos",
    {
      input: z.string().describe("Image file path"),
      outPath: z.string().describe("Where to write the SVG"),
      threshold: z.number().min(0).max(255).optional(),
      invert: z.boolean().optional(),
      despeckle: z.number().min(0).optional(),
      cornerThreshold: z.number().min(0).max(1.334).optional(),
      curveTolerance: z.number().positive().optional(),
      color: z.string().optional(),
      background: z.string().optional(),
      posterize: z.number().int().min(2).max(8).optional(),
      alpha: z.boolean().optional(),
      maxSize: z.number().int().positive().optional(),
      optimize: z.boolean().optional(),
    },
    async ({ outPath, ...opts }) => {
      try {
        const r = await traceImage(opts);
        fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
        fs.writeFileSync(path.resolve(outPath), r.svg);
        const { svg: _svg, ...info } = r;
        return { content: [{ type: "text", text: JSON.stringify({ ...info, wrote: path.resolve(outPath), bytes: Buffer.byteLength(r.svg) }, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "optimize_svg",
    "Optimize SVG files with SVGO (keeps viewBox and IDs by default) and report the savings",
    {
      path: z.string().describe("SVG file or directory"),
      outDir: z.string().optional().describe("Write results here instead of replacing files"),
      recursive: z.boolean().optional(),
      minifyIds: z.boolean().optional().describe("Allow SVGO to shorten/remove IDs"),
      precision: z.number().int().min(0).max(8).optional().describe("Decimal places (default 3)"),
      dryRun: z.boolean().optional(),
    },
    async ({ path: target, outDir, recursive, minifyIds, precision, dryRun }) => {
      try {
        const report = optimizeSvgFiles({ input: target, outDir, recursive, minifyIds, precision, dryRun });
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "text_to_outlines",
    "Convert text to SVG path outlines using a font file or a project-bundled family (see add_font). Shapes Hindi/Devanagari conjuncts correctly. Returns path data and a standalone SVG; optionally writes it to a file",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      text: z.string().min(1),
      fontFile: z.string().optional().describe("TTF/OTF/WOFF/WOFF2/TTC font file"),
      family: z.string().optional().describe("Font family bundled in the project via add_font"),
      weight: z.number().int().min(1).max(1000).optional(),
      italic: z.boolean().optional(),
      size: z.number().positive().optional().describe("Font size in px (default 64)"),
      fill: z.string().optional(),
      letterSpacing: z.number().optional(),
      x: z.number().optional().describe("Baseline origin x"),
      y: z.number().optional().describe("Baseline origin y"),
      outPath: z.string().optional().describe("Write the SVG here"),
    },
    async ({ projectDir, outPath, ...rest }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      try {
        const result = textToOutlines({ ...rest, projectDir: dir });
        if (outPath) {
          const target = path.resolve(dir, outPath);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, result.svg);
        }
        return { content: [{ type: "text", text: JSON.stringify({ ...result, wrote: outPath ? path.resolve(dir, outPath) : null }, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
      }
    }
  );

  server.tool(
    "compress_images",
    "Optimize PNG/JPEG/WebP files (lossless PNG by default, mozjpeg for JPEG) and report the savings",
    {
      path: z.string().describe("Image file or directory"),
      outDir: z.string().optional().describe("Write results here instead of replacing files"),
      quality: z.number().int().min(1).max(100).optional().describe("JPEG/WebP quality"),
      lossy: z.boolean().optional().describe("Lossy PNG (palette quantization)"),
      recursive: z.boolean().optional().describe("Include subdirectories"),
      dryRun: z.boolean().optional().describe("Report savings without writing"),
    },
    async ({ path: target, outDir, quality, lossy, recursive, dryRun }) => {
      try {
        const report = await compressImages({ input: target, outDir, quality, lossy, recursive, dryRun });
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  const wrap = (fn: () => Promise<unknown>) => async () => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await fn(), null, 2) }] };
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
    }
  };

  server.tool(
    "crop_image",
    "Crop an image by pixel rectangle, aspect ratio or size; focus can be 'x,y' fractions or 'faces' (macOS)",
    {
      image: z.string(), output: z.string().optional(),
      rect: z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int(), height: z.number().int() }).optional(),
      aspect: z.string().optional().describe("e.g. 4:5"),
      size: z.object({ width: z.number().int(), height: z.number().int() }).optional(),
      focus: z.string().optional().describe("'0.5,0.3' or 'faces'"),
      quality: z.number().int().min(1).max(100).optional(),
    },
    ({ image, output, rect, aspect, size, focus, quality }) =>
      wrap(async () => {
        const f = focus === "faces" ? (await focusOnFaces(image)).focus : focus ? parseFocus(focus) : undefined;
        const spec = rect ? { rect } : size ? { size, focus: f } : aspect ? { aspect, focus: f } : undefined;
        if (!spec) throw new Error("Provide rect, aspect or size.");
        return cropImage(image, spec, output, { quality });
      })()
  );

  server.tool(
    "rotate_image", "Rotate an image by any angle (clockwise degrees)",
    { image: z.string(), degrees: z.number(), output: z.string().optional(), background: z.string().optional() },
    ({ image, degrees, output, background }) => wrap(() => rotateImage(image, degrees, output, { background }))()
  );

  server.tool(
    "flip_image", "Mirror an image horizontally and/or vertically",
    { image: z.string(), horizontal: z.boolean().optional(), vertical: z.boolean().optional(), output: z.string().optional() },
    ({ image, horizontal, vertical, output }) => wrap(() => flipImage(image, { horizontal, vertical }, output))()
  );

  server.tool(
    "grade_image", "Color grade an image: preset, exposure, contrast, saturation, temperature, tint, sharpen, .cube LUT",
    {
      image: z.string(), output: z.string().optional(), preset: z.string().optional(),
      exposure: z.number().optional(), contrast: z.number().optional(), saturation: z.number().optional(),
      temperature: z.number().optional(), tint: z.number().optional(), sharpen: z.number().optional(),
      lut: z.string().optional(), lutStrength: z.number().optional(), quality: z.number().int().optional(),
    },
    ({ image, output, quality, ...g }) => wrap(() => gradeImage(image, g, output, { quality }))()
  );

  server.tool(
    "resize_all", "One master image -> every social ratio (default 1:1, 4:5, 9:16, 16:9) with smart cropping",
    {
      image: z.string(), outDir: z.string().optional(), ratios: z.array(z.string()).optional(),
      size: z.number().int().optional(), strategy: z.enum(["attention", "entropy", "center", "focus", "blur", "contain"]).optional(),
      focus: z.string().optional().describe("'0.5,0.3' or 'faces'"), background: z.string().optional(),
      format: z.enum(["png", "jpg", "webp"]).optional(), quality: z.number().int().optional(),
    },
    ({ image, outDir, focus, ...rest }) =>
      wrap(async () => {
        const warnings: string[] = [];
        const results = await resizeAll({
          input: image, outDir: outDir ?? path.dirname(path.resolve(image)), ...rest,
          focus: focus === "faces" ? "faces" : focus ? parseFocus(focus) : undefined,
          onWarning: (m) => warnings.push(m),
        });
        return { results, warnings };
      })()
  );

  server.tool(
    "cutout_image", "Remove an image background locally (offline) -> transparent PNG",
    { image: z.string(), output: z.string().optional() },
    ({ image, output }) => wrap(() => cutoutImage(image, output))()
  );

  server.tool(
    "detect_faces", "Detect faces (macOS Vision, offline); boxes are fractions of the image",
    { image: z.string() },
    ({ image }) => wrap(() => detectFaces(image))()
  );

  server.tool(
    "generate_filter",
    "Generate a CSS/SVG filter snippet (duotone, noise/grain, blur, vignette, sepia, glow) to paste into an artboard",
    {
      type: z.enum(FILTER_TYPES), id: z.string().optional(), shadow: z.string().optional(), highlight: z.string().optional(),
      amount: z.number().optional(), size: z.number().optional(), seed: z.number().int().optional(),
    },
    ({ type, ...o }) => wrap(async () => generateFilter(type, o))()
  );

  server.tool(
    "upscale_image",
    "Upscale an image 2x/4x (or 1-8x) with a local AI model; falls back to Lanczos with model:false. Slow on CPU (about 1.4s per 112px tile).",
    { image: z.string(), output: z.string().optional(), scale: z.number().optional(), model: z.boolean().optional(), quality: z.number().int().optional() },
    ({ image, output, scale, model, quality }) => wrap(() => upscaleImage(image, { scale, model }, output, { quality }))()
  );

  server.tool(
    "generate_qr",
    "Generate a QR code as clean vector SVG. Returns the SVG (and writes it if output is given) plus scan-safety warnings",
    {
      text: z.string(), output: z.string().optional(), level: z.enum(["L", "M", "Q", "H"]).optional(),
      margin: z.number().int().optional(), fg: z.string().optional(), bg: z.string().optional(), size: z.number().optional(),
    },
    ({ text, output, ...o }) => wrap(async () => {
      const r = qrSvg(text, o);
      return { ...r, output: output ? writeCode(r.svg, output) : undefined };
    })()
  );

  server.tool(
    "generate_barcode",
    "Generate a barcode (code128, ean13, ean8, upca, upce, code39, itf14, interleaved2of5, pdf417, datamatrix) as SVG",
    {
      value: z.string(), type: z.enum(BARCODE_TYPES).optional(), output: z.string().optional(), text: z.boolean().optional(),
      fg: z.string().optional(), bg: z.string().optional(), height: z.number().optional(), width: z.number().optional(),
    },
    ({ value, output, ...o }) => wrap(async () => {
      const r = barcodeSvg(value, o);
      return { ...r, output: output ? writeCode(r.svg, output) : undefined };
    })()
  );

  server.tool(
    "batch_render",
    "Render one output per row of a CSV/JSON data file by filling {{field}} placeholders in a template project",
    {
      template: z.string(), data: z.string(), outDir: z.string(), name: z.string().optional(), artboardId: z.string().optional(),
      format: z.enum(["png", "jpeg", "webp", "pdf", "svg"]).optional(), preset: z.string().optional(), scale: z.number().optional(),
      quality: z.number().int().optional(), transparent: z.boolean().optional(), failFast: z.boolean().optional(),
    },
    (a) => wrap(() => runBatch(a))()
  );

  server.tool(
    "list_swatches",
    "List brand swatches from brand.json with hex, RGB, CMYK and Pantone",
    { projectDir: z.string().optional() },
    ({ projectDir }) => wrap(async () => resolveSwatches(loadBrand(resolveProjectDir(projectDir ?? defaultProjectDir)).brand))()
  );

  server.tool(
    "check_swatches",
    "Find hard-coded colors in a project that are not in the brand palette (suggests the nearest swatch)",
    { projectDir: z.string().optional(), tolerance: z.number().optional().describe("Forgive colors within this RGB distance") },
    ({ projectDir, tolerance }) => wrap(async () => checkSwatches(resolveProjectDir(projectDir ?? defaultProjectDir), tolerance ?? 0))()
  );

  server.tool(
    "sync_swatches",
    "Write swatches.css with CSS variables (--color-<name>) from brand.json; returns the CSS",
    { projectDir: z.string().optional(), prefix: z.string().optional() },
    ({ projectDir, prefix }) => wrap(async () => {
      const d = resolveProjectDir(projectDir ?? defaultProjectDir);
      const css = swatchCss(resolveSwatches(loadBrand(d).brand), prefix ?? "color");
      const file = path.join(d, "swatches.css");
      fs.writeFileSync(file, css);
      return { file, css };
    })()
  );

  server.tool(
    "sync_text_styles",
    "Write text-styles.css (.ts-<name> classes) from styles.json (supports extends and $swatch colors); returns the CSS",
    { projectDir: z.string().optional() },
    ({ projectDir }) => wrap(async () => {
      const d = resolveProjectDir(projectDir ?? defaultProjectDir);
      const css = stylesCss(loadStyles(d));
      const file = path.join(d, "text-styles.css");
      fs.writeFileSync(file, css);
      return { file, css };
    })()
  );

  server.tool(
    "check_text_styles",
    "Report text elements that do not use a named text style, plus style usage counts",
    { projectDir: z.string().optional() },
    ({ projectDir }) => wrap(() => checkTextStyles(resolveProjectDir(projectDir ?? defaultProjectDir)))()
  );

  server.tool(
    "check_grid",
    "Check text against the column and baseline grid (from hypercanvas.json \"grid\" or the given values); reports off-baseline and off-column text",
    {
      projectDir: z.string().optional(), columns: z.number().int().optional(), gutter: z.number().optional(), margin: z.number().optional(),
      baseline: z.number().optional(), baselineOffset: z.number().optional(), tolerance: z.number().optional(),
    },
    ({ projectDir, tolerance, ...g }) => wrap(async () => {
      const d = resolveProjectDir(projectDir ?? defaultProjectDir);
      const grid = Object.values(g).some((v) => v !== undefined) ? g : configuredGrid(d);
      if (!grid) throw new Error('No grid: add "grid" to hypercanvas.json or pass columns/baseline.');
      return checkGrid(d, grid, tolerance ?? 1);
    })()
  );

  server.tool(
    "list_blocks", "List the built-in templates and components (catalog)", {},
    () => wrap(async () => listBlocks().map(({ dir, ...b }) => b))()
  );

  server.tool(
    "add_block",
    "Add a template (creates a project in dir) or a component (copies its CSS; insertInto puts it into an artboard of the project)",
    { block: z.string(), dir: z.string().optional(), insertInto: z.string().optional(), force: z.boolean().optional() },
    ({ block, dir, insertInto, force }) => wrap(async () => addBlock(block, resolveProjectDir(dir ?? defaultProjectDir), { insertInto, force }))()
  );

  server.tool(
    "build_document",
    "Combine artboards into one multi-page PDF with optional page numbers (template with {n}/{total}) and a master HTML overlay ({{page}}/{{total}}/{{id}})",
    {
      projectDir: z.string().optional(), outPath: z.string(), pages: z.array(z.string()).optional(), numbers: z.string().optional(),
      numberPosition: z.enum(["bottom-center", "bottom-left", "bottom-right", "top-center", "top-left", "top-right"]).optional(),
      skipNumbers: z.number().int().optional(), master: z.string().optional(), title: z.string().optional(), author: z.string().optional(),
    },
    ({ projectDir, ...o }) => wrap(() => buildDocument({ projectDir: resolveProjectDir(projectDir ?? defaultProjectDir), ...o }))()
  );

  server.tool(
    "convert_pdf_cmyk",
    "Convert a PDF to CMYK for print using Ghostscript, optionally as PDF/X-1a/3/4 with an ICC output intent",
    {
      input: z.string(), output: z.string().optional(), pdfx: z.enum(["1a", "3", "4"]).optional(), profile: z.string().optional(),
      title: z.string().optional(), condition: z.string().optional(),
    },
    (a) => wrap(async () => { const r = convertToCmyk(a); return { ...r, color: inspectPdfColor(r.output) }; })()
  );

  server.tool(
    "diff_images",
    "Compare two images (e.g. before/after a change): percent changed, bounding box, a coarse 8x8 map of where, and an optional red-highlight diff image",
    {
      before: z.string(), after: z.string(), output: z.string().optional(), threshold: z.number().optional(),
      maxChangedPercent: z.number().optional(), sideBySide: z.boolean().optional(),
    },
    (a) => wrap(() => diffImages(a))()
  );

  server.tool("list_fonts", "List @font-face rules in the project with sizes and whether each family is used", { projectDir: z.string().optional() },
    ({ projectDir }) => wrap(async () => listFonts(resolveProjectDir(projectDir ?? defaultProjectDir)))());

  server.tool(
    "remove_font", "Remove a font family (or one weight/style) from the project: its @font-face rules and files",
    { family: z.string(), projectDir: z.string().optional(), weight: z.string().optional(), style: z.string().optional(), keepFiles: z.boolean().optional() },
    ({ family, projectDir, ...o }) => wrap(async () => removeFont(resolveProjectDir(projectDir ?? defaultProjectDir), family, o))()
  );

  server.tool(
    "subset_fonts", "Shrink font files to the characters the project uses (keeps OpenType shaping, incl. Devanagari); originals are backed up",
    { projectDir: z.string().optional(), family: z.string().optional(), extraText: z.string().optional(), keepAscii: z.boolean().optional(), backup: z.boolean().optional(), dryRun: z.boolean().optional() },
    ({ projectDir, ...o }) => wrap(() => subsetFonts({ projectDir: resolveProjectDir(projectDir ?? defaultProjectDir), ...o }))()
  );

  server.tool(
    "get_element_styles",
    "Computed styles, size and position (also relative to its artboard) of the first element matching a CSS selector, measured in a real browser",
    { selector: z.string(), projectDir: z.string().optional(), props: z.array(z.string()).optional() },
    ({ selector, projectDir, props }) => wrap(() => getElementStyles(resolveProjectDir(projectDir ?? defaultProjectDir), selector, props))()
  );

  server.tool(
    "update_css_variable",
    "Set a CSS custom property (e.g. --color-navy) everywhere it is declared in the project CSS; errors if it is not declared",
    { name: z.string(), value: z.string(), projectDir: z.string().optional() },
    ({ name, value, projectDir }) => wrap(async () => updateCssVariable(resolveProjectDir(projectDir ?? defaultProjectDir), name, value))()
  );

  server.tool(
    "set_artboard_size",
    "Resize an artboard in the HTML source (data-width/data-height and inline width/height)",
    { artboardId: z.string(), width: z.number().int(), height: z.number().int(), projectDir: z.string().optional() },
    ({ artboardId, width, height, projectDir }) => wrap(async () => setArtboardSize(resolveProjectDir(projectDir ?? defaultProjectDir), artboardId, width, height))()
  );

  server.tool(
    "edit_element",
    "Edit one element in the HTML source by its document-order index (as shown by the studio inspector): replace its text, set inline style properties and/or add/remove classes (text styles)",
    {
      docIndex: z.number().int().min(0), tag: z.string().optional(), text: z.string().optional(),
      style: z.record(z.string()).optional().describe("e.g. {\"color\": \"#c62828\", \"font-size\": \"48px\"}; empty string removes"),
      classes: z.object({ add: z.array(z.string()).optional(), remove: z.array(z.string()).optional() }).optional().describe("CSS classes to add/remove, e.g. a text style {\"add\": [\"ts-heading\"], \"remove\": [\"ts-body\"]}"),
      projectDir: z.string().optional(),
    },
    ({ projectDir, ...req }) => wrap(async () => editElement(resolveProjectDir(projectDir ?? defaultProjectDir), req))()
  );

  server.tool(
    "locate_element", "Source file and line of an element given its document-order index", { docIndex: z.number().int().min(0), tag: z.string().optional(), projectDir: z.string().optional() },
    ({ projectDir, ...ref }) => wrap(async () => locateElement(resolveProjectDir(projectDir ?? defaultProjectDir), ref))()
  );

  server.tool(
    "preflight",
    "Run quality checks in a real browser: image resolution/DPI, missing fonts, Devanagari font coverage, text contrast, overflow, clipped text and safe-area margins",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      scale: z.number().positive().optional().describe("Output scale to check image resolution against"),
    },
    async ({ projectDir, scale }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      try {
        const report = await runPreflight({ projectDir: dir, scale });
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.tool(
    "add_font",
    "Download a Google Font (e.g. Mukta for Hindi/Devanagari) into the project's assets/fonts, write a local fonts.css and link it in the entry HTML",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      family: z.string().min(1).describe('Google Fonts family name, e.g. "Mukta" or "Noto Sans Devanagari"'),
      weights: z
        .array(z.number().int().min(1).max(1000))
        .optional()
        .describe("Font weights to download (default [400, 700])"),
      italic: z.boolean().optional().describe("Also download italic styles"),
    },
    async ({ projectDir, family, weights, italic }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      try {
        const result = await addGoogleFont({ projectDir: dir, family, weights, italic });
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
