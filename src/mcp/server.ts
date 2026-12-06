import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { addGoogleFont } from "../core/fonts.js";
import { runPreflight } from "../core/preflight.js";
import { checkProject, resolveProjectDir } from "../core/project.js";
import { renderProject } from "../core/renderer.js";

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
    "Render a Hypercanvas project to PNG, JPEG, WebP, or PDF",
    {
      projectDir: z.string().optional().describe("Path to the Hypercanvas project directory"),
      outPath: z.string().describe("Output file path (.png, .jpg, .webp, .pdf)"),
      artboardId: z.string().optional().describe("Optional artboard ID"),
      scale: z.number().positive().optional().describe("Device scale factor (e.g. 2 or 3 for print/retina)"),
    },
    async ({ projectDir, outPath, artboardId, scale }) => {
      const dir = resolveProjectDir(projectDir ?? defaultProjectDir);
      const files = await renderProject({
        projectDir: dir,
        outPath,
        artboardId,
        scale,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ rendered: files }, null, 2),
          },
        ],
      };
    }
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
