import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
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

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
