/**
 * Print document layout (pure, unit-tested): one named @page per distinct page size with no
 * margins, so every sheet matches its PDF page (landscape sheets for wide or rotated pages).
 */

/** CSS for the print document: one named @page per distinct page size, no margins. */
export function printCss(sizes: { w: number; h: number }[]): { css: string; classOf: (w: number, h: number) => string } {
  const key = (w: number, h: number) => `${Math.round(w * 10) / 10}x${Math.round(h * 10) / 10}`;
  const names = new Map<string, string>();
  const rules: string[] = [];
  for (const s of sizes) {
    const k = key(s.w, s.h);
    if (names.has(k)) continue;
    const n = `s${names.size}`;
    names.set(k, n);
    const w = Math.round(s.w * 100) / 100;
    const hh = Math.round(s.h * 100) / 100;
    rules.push(`@page ${n} { size: ${w}pt ${hh}pt; margin: 0; }`);
    // A hair smaller than the sheet so rounding never spills onto an extra page or triggers shrink-to-fit.
    rules.push(`.${n} { page: ${n}; width: ${Math.max(1, w - 0.5)}pt; height: ${Math.max(1, hh - 0.75)}pt; }`);
  }
  const first = sizes[0] || { w: 612, h: 792 };
  const css = [
    `@page { size: ${Math.round(first.w * 100) / 100}pt ${Math.round(first.h * 100) / 100}pt; margin: 0; }`,
    ...rules,
    'html, body { margin: 0; padding: 0; background: #fff; }',
    '.pg { display: block; overflow: hidden; break-after: page; page-break-after: always; break-inside: avoid; position: relative; }',
    '.pg:last-child { break-after: auto; page-break-after: auto; }',
    '.pg img { display: block; width: 100%; height: 100%; object-fit: contain; }',
  ].join('\n');
  return { css, classOf: (w, h) => names.get(key(w, h)) || 's0' };
}
