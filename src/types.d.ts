declare module "pathkit-wasm";
declare module "potrace";
declare module "subset-font" {
  export default function subsetFont(
    font: Uint8Array | Buffer,
    text: string,
    options?: { targetFormat?: "sfnt" | "woff" | "woff2"; variationAxes?: Record<string, unknown>; preserveNameIds?: number[] }
  ): Promise<Buffer>;
}
