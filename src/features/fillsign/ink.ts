/**
 * Handwriting ink for the signature pad: variable-width strokes smoothed with Catmull-Rom splines.
 * The same drawing code renders the live pad and the high-resolution PNG, so what you draw is what you get.
 */

/** A sampled pen position in pad CSS pixels; `w` is the stroke width at that point. */
export interface InkPoint {
  x: number;
  y: number;
  w: number;
}

export type InkStroke = InkPoint[];

/** Minimal 2D context surface used for drawing (CanvasRenderingContext2D satisfies it). */
export interface InkCtx {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  stroke(): void;
  fill(): void;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
}

/**
 * Width for a new sample.
 * - Pens use their real pressure.
 * - Mice and fingers simulate it from speed: slow → thicker, fast → thinner, like a real nib.
 * `velocity` is in CSS px per ms; `prev` (the previous width) smooths changes.
 */
export function inkWidth(base: number, pointerType: string, pressure: number, velocity: number, prev?: number): number {
  let target: number;
  if (pointerType === 'pen' && pressure > 0) target = base * (0.35 + 1.3 * Math.min(1, pressure));
  else target = base * Math.min(1.45, Math.max(0.5, 1.45 - 0.55 * velocity));
  if (prev === undefined || !Number.isFinite(prev)) return target;
  return prev * 0.65 + target * 0.35;
}

/** Bounding box of strokes including half the stroke width. Null when there is no ink. */
export function inkBounds(strokes: InkStroke[]): { x: number; y: number; w: number; h: number } | null {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const s of strokes) {
    for (const p of s) {
      const r = p.w / 2;
      x1 = Math.min(x1, p.x - r);
      y1 = Math.min(y1, p.y - r);
      x2 = Math.max(x2, p.x + r);
      y2 = Math.max(y2, p.y + r);
    }
  }
  if (!Number.isFinite(x1)) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function catmull(p0: number, p1: number, p2: number, p3: number, t: number) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Draw the curve between pts[i] and pts[i+1] (needs pts[i-1] and pts[i+2] when they exist). */
export function drawInkSegment(ctx: InkCtx, pts: InkStroke, i: number) {
  const p1 = pts[i], p2 = pts[i + 1];
  if (!p1 || !p2) return;
  const p0 = pts[i - 1] || p1, p3 = pts[i + 2] || p2;
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const n = Math.max(1, Math.min(64, Math.ceil(dist / 1.25)));
  let px = p1.x, py = p1.y, pw = p1.w;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const x = catmull(p0.x, p1.x, p2.x, p3.x, t);
    const y = catmull(p0.y, p1.y, p2.y, p3.y, t);
    const w = p1.w + (p2.w - p1.w) * t;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(x, y);
    ctx.lineWidth = Math.max(0.3, (pw + w) / 2);
    ctx.stroke();
    px = x;
    py = y;
    pw = w;
  }
}

/** A single tap: a round dot. */
export function drawInkDot(ctx: InkCtx, p: InkPoint) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, Math.max(0.3, p.w / 2), 0, Math.PI * 2);
  ctx.fill();
}

/** Draw whole strokes in one colour. */
export function drawInk(ctx: InkCtx, strokes: InkStroke[], color: string) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  for (const s of strokes) {
    if (s.length === 1) drawInkDot(ctx, s[0]);
    else for (let i = 0; i < s.length - 1; i++) drawInkSegment(ctx, s, i);
  }
}
