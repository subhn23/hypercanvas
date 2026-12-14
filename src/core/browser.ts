import { type Browser, chromium } from "playwright";

/** Largest side the GPU can draw. Beyond it, screenshots silently repeat earlier content. */
export const MAX_GPU_SIDE = 16384;

/**
 * Launch headless Chromium. Playwright's default headless shell draws in software
 * (SwiftShader); with `gpu`, the full browser runs in new headless mode instead.
 */
export function launchBrowser({ gpu = false } = {}): Promise<Browser> {
  return chromium.launch({ headless: true, ...(gpu && { channel: "chromium" }) });
}
