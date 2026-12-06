/** Parse a CSS `unicode-range` descriptor and test whether it covers a code point. */
export function rangeCovers(range: string | undefined, cp: number): boolean {
  if (!range) return true; // no descriptor = covers everything
  return range.split(",").some((token) => {
    const t = token.trim().replace(/^U\+/i, "");
    if (!t) return false;
    if (t.includes("?")) {
      const lo = parseInt(t.replace(/\?/g, "0"), 16);
      const hi = parseInt(t.replace(/\?/g, "F"), 16);
      return cp >= lo && cp <= hi;
    }
    const [a, b] = t.split("-");
    const lo = parseInt(a, 16);
    const hi = b ? parseInt(b, 16) : lo;
    return cp >= lo && cp <= hi;
  });
}
