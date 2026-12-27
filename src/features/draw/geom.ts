/**
 * Pure 2D geometry for the draw feature. No DOM, no pdf.js, no app: unit-tested.
 *
 * Coordinates are page display coordinates (points, y down) unless noted. Paths are kept as
 * small command lists (`Cmd[]`) so the editor (SVG) and the saved file (PDF content stream)
 * are generated from exactly the same geometry.
 */

/** A point; extra entries (e.g. pressure) may follow x and y. */
export type P = number[];

export type Cmd =
  | ['M', number, number]
  | ['L', number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z'];

export interface Extent {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const EPS = 1e-9;

/** Round to 0.01 (stored geometry precision). */
export const r2 = (v: number) => Math.round(v * 100) / 100;

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function dist(ax: number, ay: number, bx: number, by: number) {
  return Math.hypot(bx - ax, by - ay);
}

/** Distance from point p to segment ab. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > EPS ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** True when segments ab and cd cross or touch. */
export function segmentsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const d1 = orient(cx, cy, dx, dy, ax, ay);
  const d2 = orient(cx, cy, dx, dy, bx, by);
  const d3 = orient(ax, ay, bx, by, cx, cy);
  const d4 = orient(ax, ay, bx, by, dx, dy);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return false;
}

/** Shortest distance between segments ab and cd. */
export function segSegDist(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    distToSegment(ax, ay, cx, cy, dx, dy),
    distToSegment(bx, by, cx, cy, dx, dy),
    distToSegment(cx, cy, ax, ay, bx, by),
    distToSegment(dx, dy, ax, ay, bx, by),
  );
}

/** Distance from a point to a polyline (a single point counts as a degenerate polyline). */
export function distToPolyline(pts: P[], x: number, y: number, closed = false): number {
  if (!pts.length) return Infinity;
  if (pts.length === 1) return dist(x, y, pts[0][0], pts[0][1]);
  let best = Infinity;
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) best = Math.min(best, distToSegment(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
  if (closed) best = Math.min(best, distToSegment(x, y, pts[n - 1][0], pts[n - 1][1], pts[0][0], pts[0][1]));
  return best;
}

/** Shortest distance between segment ab and a polyline. */
export function segToPolylineDist(ax: number, ay: number, bx: number, by: number, pts: P[], closed = false): number {
  if (!pts.length) return Infinity;
  if (pts.length === 1) return distToSegment(pts[0][0], pts[0][1], ax, ay, bx, by);
  let best = Infinity;
  const n = pts.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    best = Math.min(best, segSegDist(ax, ay, bx, by, p[0], p[1], q[0], q[1]));
    if (best === 0) return 0;
  }
  return best;
}

/** Even-odd point in polygon test. */
export function pointInPolygon(pts: P[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 0) + xi) inside = !inside;
  }
  return inside;
}

/** Shoelace signed area (sign depends on orientation; works in any axis convention). */
export function signedArea(pts: P[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Bounding box of points (x, y only). */
export function extentOf(pts: P[]): Extent | null {
  if (!pts.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) {
    if (p[0] < x1) x1 = p[0];
    if (p[0] > x2) x2 = p[0];
    if (p[1] < y1) y1 = p[1];
    if (p[1] > y2) y2 = p[1];
  }
  return { x1, y1, x2, y2 };
}

export function unionExtent(a: Extent | null, b: Extent | null): Extent | null {
  if (!a) return b;
  if (!b) return a;
  return { x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) };
}

/** How far the pressure (0 to 1) may be off before it shows in the thickness of a line. */
const PRESSURE_TOL = 0.08;

/**
 * Ramer-Douglas-Peucker simplification (iterative). Points flagged in `keep` are always kept,
 * and simplification never crosses them (used for straight segments drawn with Shift). A straight stretch
 * also keeps the points where the pressure changes, or a pen stroke would be as thin as at its ends.
 */
export function simplify(all: P[], tol: number, keep?: boolean[]): P[] {
  const pts = all.slice();
  const n = pts.length;
  if (n <= 2 || tol <= 0) return pts.map((p) => p.slice());
  const mark = new Uint8Array(n);
  mark[0] = mark[n - 1] = 1;
  if (keep) for (let i = 0; i < n; i++) if (keep[i]) mark[i] = 1;
  const anchors: number[] = [];
  for (let i = 0; i < n; i++) if (mark[i]) anchors.push(i);
  const stack: [number, number][] = [];
  let moved: P = [];
  for (let i = 0; i < anchors.length - 1; i++) stack.push([anchors[i], anchors[i + 1]]);
  while (stack.length) {
    const [a, b] = stack.pop()!;
    if (b - a < 2) continue;
    let best = -1, bestD = -1;
    const A = pts[a], B = pts[b];
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(pts[i][0], pts[i][1], A[0], A[1], B[0], B[1]);
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (bestD <= tol) {
      // Straight enough. Find where the pressure is furthest from an even change between the two ends.
      const dx = B[0] - A[0], dy = B[1] - A[1], len2 = dx * dx + dy * dy;
      best = -1;
      bestD = PRESSURE_TOL;
      for (let i = a + 1; i < b; i++) {
        const [x, y, p = 0.5] = pts[i];
        const t = len2 ? Math.max(0, Math.min(1, ((x - A[0]) * dx + (y - A[1]) * dy) / len2)) : (i - a) / (b - a);
        const d = Math.abs(p - ((A[2] ?? 0.5) * (1 - t) + (B[2] ?? 0.5) * t));
        if (d <= bestD) continue;
        bestD = d;
        best = i;
        moved = [A[0] + dx * t, A[1] + dy * t, p]; // on the line, so that it adds no corner
      }
      if (best > 0) pts[best] = moved;
    }
    if (best > 0) {
      mark[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: P[] = [];
  for (let i = 0; i < n; i++) if (mark[i]) out.push(pts[i].slice());
  return out;
}

/**
 * Snap the direction from (x0,y0) to (x,y) to multiples of `step` radians (default 45°),
 * projecting the pointer onto the snapped ray.
 */
export function constrainAngle(x0: number, y0: number, x: number, y: number, step = Math.PI / 4): [number, number] {
  const dx = x - x0, dy = y - y0;
  if (Math.hypot(dx, dy) < EPS) return [x, y];
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  let ux = Math.cos(a), uy = Math.sin(a);
  if (Math.abs(ux) < 1e-9) ux = 0;
  if (Math.abs(uy) < 1e-9) uy = 0;
  const len = Math.max(0, dx * ux + dy * uy);
  return [x0 + ux * len, y0 + uy * len];
}

/** Make the box from (x0,y0) to (x,y) square (keeps the drag direction). */
export function constrainSquare(x0: number, y0: number, x: number, y: number): [number, number] {
  const dx = x - x0, dy = y - y0;
  const s = Math.max(Math.abs(dx), Math.abs(dy));
  return [x0 + (dx < 0 ? -s : s), y0 + (dy < 0 ? -s : s)];
}

// ------------------------------------------------------------------ path builders

export function polylineCmds(pts: P[], closed = false): Cmd[] {
  if (!pts.length) return [];
  const out: Cmd[] = [['M', pts[0][0], pts[0][1]]];
  if (pts.length === 1) out.push(['L', pts[0][0] + 0.01, pts[0][1]]);
  for (let i = 1; i < pts.length; i++) out.push(['L', pts[i][0], pts[i][1]]);
  if (closed) out.push(['Z']);
  return out;
}

export function rectCmds(x: number, y: number, w: number, h: number): Cmd[] {
  return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
}

/** Ellipse inscribed in a rect, as four cubic Béziers (same curve in SVG and PDF). */
export function ellipseCmds(x: number, y: number, w: number, h: number): Cmd[] {
  const k = 0.5522847498;
  const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
  const ox = rx * k, oy = ry * k;
  return [
    ['M', cx - rx, cy],
    ['C', cx - rx, cy - oy, cx - ox, cy - ry, cx, cy - ry],
    ['C', cx + ox, cy - ry, cx + rx, cy - oy, cx + rx, cy],
    ['C', cx + rx, cy + oy, cx + ox, cy + ry, cx, cy + ry],
    ['C', cx - ox, cy + ry, cx - rx, cy + oy, cx - rx, cy],
    ['Z'],
  ];
}

/** Append Bézier arcs (≤ 90° each) around (cx,cy) from angle a0 to a1 (radians, either direction). */
export function arcTo(out: Cmd[], cx: number, cy: number, r: number, a0: number, a1: number) {
  const sweep = a1 - a0;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const d = sweep / n;
  const k = (4 / 3) * Math.tan(d / 4);
  for (let i = 0; i < n; i++) {
    const a = a0 + i * d, b = a + d;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    out.push(['C', cx + r * (ca - k * sa), cy + r * (sa + k * ca), cx + r * (cb + k * sb), cy + r * (sb - k * cb), cx + r * cb, cy + r * sb]);
  }
}

export function circleCmds(cx: number, cy: number, r: number): Cmd[] {
  const out: Cmd[] = [['M', cx + r, cy]];
  arcTo(out, cx, cy, r, 0, Math.PI * 2);
  out.push(['Z']);
  return out;
}

/** One cubic Bézier segment of a centripetal Catmull-Rom spline (p1 → p2). */
export interface CurveSeg {
  i: number;
  x1: number;
  y1: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x2: number;
  y2: number;
}

/**
 * Centripetal Catmull-Rom spline through the points, as cubic Béziers (Yuksel et al.).
 * Centripetal parametrisation never forms loops or cusps inside a segment, even with
 * very uneven point spacing (which RDP simplification produces).
 */
export function splineSegments(pts: P[]): CurveSeg[] {
  const n = pts.length;
  const out: CurveSeg[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = i > 0 ? pts[i - 1] : null, p1 = pts[i], p2 = pts[i + 1], p3 = i + 2 < n ? pts[i + 2] : null;
    const d2 = Math.sqrt(dist(p1[0], p1[1], p2[0], p2[1]));
    if (d2 < 1e-6) continue;
    const d1 = p0 ? Math.sqrt(dist(p0[0], p0[1], p1[0], p1[1])) : 0;
    const d3 = p3 ? Math.sqrt(dist(p2[0], p2[1], p3[0], p3[1])) : 0;
    let c1x: number, c1y: number, c2x: number, c2y: number;
    if (!p0 || d1 < 1e-6) {
      c1x = p1[0] + (p2[0] - p1[0]) / 3;
      c1y = p1[1] + (p2[1] - p1[1]) / 3;
    } else {
      const a = d1 * d1, b = d2 * d2, m = 2 * a + 3 * d1 * d2 + b, den = 3 * d1 * (d1 + d2);
      c1x = (a * p2[0] - b * p0[0] + m * p1[0]) / den;
      c1y = (a * p2[1] - b * p0[1] + m * p1[1]) / den;
    }
    if (!p3 || d3 < 1e-6) {
      c2x = p2[0] + (p1[0] - p2[0]) / 3;
      c2y = p2[1] + (p1[1] - p2[1]) / 3;
    } else {
      const a = d3 * d3, b = d2 * d2, m = 2 * a + 3 * d3 * d2 + b, den = 3 * d3 * (d3 + d2);
      c2x = (a * p1[0] - b * p3[0] + m * p2[0]) / den;
      c2y = (a * p1[1] - b * p3[1] + m * p2[1]) / den;
    }
    out.push({ i, x1: p1[0], y1: p1[1], c1x, c1y, c2x, c2y, x2: p2[0], y2: p2[1] });
  }
  return out;
}

/** Smooth path through freehand points. One point becomes a dot (tiny segment, round caps). */
export function smoothCmds(pts: P[]): Cmd[] {
  if (!pts.length) return [];
  const [x0, y0] = pts[0];
  if (pts.length === 1) return [['M', x0, y0], ['L', x0 + 0.01, y0]];
  const segs = splineSegments(pts);
  if (!segs.length) return [['M', x0, y0], ['L', x0 + 0.01, y0]];
  const out: Cmd[] = [['M', segs[0].x1, segs[0].y1]];
  for (const s of segs) out.push(['C', s.c1x, s.c1y, s.c2x, s.c2y, s.x2, s.y2]);
  return out;
}

function bez(t: number, a: number, b: number, c: number, d: number) {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}

/** Flatten a path into polylines (one per subpath; closed subpaths repeat their first point). */
export function flatten(cmds: Cmd[], steps = 12): { pts: P[]; closed: boolean }[] {
  const out: { pts: P[]; closed: boolean }[] = [];
  let cur: P[] | null = null;
  let x = 0, y = 0;
  for (const c of cmds) {
    if (c[0] === 'M') {
      cur = [[c[1], c[2]]];
      out.push({ pts: cur, closed: false });
      x = c[1];
      y = c[2];
    } else if (c[0] === 'L') {
      if (!cur) out.push({ pts: (cur = [[x, y]]), closed: false });
      cur.push([c[1], c[2]]);
      x = c[1];
      y = c[2];
    } else if (c[0] === 'C') {
      if (!cur) out.push({ pts: (cur = [[x, y]]), closed: false });
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        cur.push([bez(t, x, c[1], c[3], c[5]), bez(t, y, c[2], c[4], c[6])]);
      }
      x = c[5];
      y = c[6];
    } else if (cur) {
      out[out.length - 1].closed = true;
      cur.push(cur[0].slice());
      x = cur[0][0];
      y = cur[0][1];
      cur = null;
    }
  }
  return out;
}

/** Exact-enough extent of a path (curves flattened). */
export function cmdsExtent(cmds: Cmd[]): Extent | null {
  let e: Extent | null = null;
  for (const sp of flatten(cmds, 16)) e = unionExtent(e, extentOf(sp.pts));
  return e;
}

/** Compact number for SVG/PDF output (≤ 3 decimals, no exponent, no "-0"). */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 1000) / 1000;
  if (Object.is(r, -0) || r === 0) return '0';
  return Number.isInteger(r) ? String(r) : r.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

export function cmdsToSvg(cmds: Cmd[]): string {
  const out: string[] = [];
  for (const c of cmds) {
    if (c[0] === 'Z') out.push('Z');
    else out.push(c[0] + c.slice(1).map((v) => fmt(v as number)).join(' '));
  }
  return out.join('');
}

// ------------------------------------------------------------------ variable-width strokes

/** Pressure (0..1) → width multiplier. 0.5 (mouse) gives exactly the nominal width. */
export function pressureFactor(p: number | undefined): number {
  const v = p === undefined || !Number.isFinite(p) ? 0.5 : clamp(p, 0, 1);
  return 0.3 + 1.4 * v;
}
export const MAX_PRESSURE_FACTOR = pressureFactor(1);

/**
 * Sample the smooth spline through pressure points densely: returns [x, y, radius] for a stroke of
 * nominal `width`, interpolating pressure along each segment.
 */
export function sampleStroke(pts: P[], width: number): P[] {
  const rad = (p: P) => Math.max(0.12, (width * pressureFactor(p[2])) / 2);
  if (pts.length === 1) return [[pts[0][0], pts[0][1], rad(pts[0])]];
  const segs = splineSegments(pts);
  if (!segs.length) return [[pts[0][0], pts[0][1], rad(pts[0])]];
  const out: P[] = [[segs[0].x1, segs[0].y1, rad(pts[segs[0].i])]];
  for (const s of segs) {
    const r1 = rad(pts[s.i]), r2v = rad(pts[s.i + 1]);
    const approx = (dist(s.x1, s.y1, s.c1x, s.c1y) + dist(s.c1x, s.c1y, s.c2x, s.c2y) + dist(s.c2x, s.c2y, s.x2, s.y2) + dist(s.x1, s.y1, s.x2, s.y2)) / 2;
    const k = clamp(Math.ceil(approx / 1.5), 1, 32);
    for (let j = 1; j <= k; j++) {
      const t = j / k;
      out.push([bez(t, s.x1, s.c1x, s.c2x, s.x2), bez(t, s.y1, s.c1y, s.c2y, s.y2), r1 + (r2v - r1) * t]);
    }
  }
  return out;
}

/**
 * Outline polygon of a variable-width stroke (samples are [x, y, radius]) with round caps and
 * round outer joins. Filled with the non-zero rule it covers the stroke exactly once or more.
 */
export function strokeOutline(samples: P[]): P[] {
  const s: P[] = [];
  for (const p of samples) {
    const last = s[s.length - 1];
    if (!last || dist(last[0], last[1], p[0], p[1]) > 0.05) s.push(p);
    else last[2] = Math.max(last[2], p[2]);
  }
  if (!s.length) return [];
  const capSteps = 8;
  if (s.length === 1) {
    const [x, y, r] = s[0];
    const out: P[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      out.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
    }
    return out;
  }
  const m = s.length;
  const dirs: P[] = [];
  for (let i = 0; i < m - 1; i++) {
    const dx = s[i + 1][0] - s[i][0], dy = s[i + 1][1] - s[i][1];
    const l = Math.hypot(dx, dy) || 1;
    dirs.push([dx / l, dy / l]);
  }
  const perp = (d: P): P => [-d[1], d[0]];
  const left: P[] = [], right: P[] = [];
  const arc = (list: P[], x: number, y: number, r: number, a0: number, sweep: number) => {
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 8)));
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (sweep * k) / steps;
      list.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
    }
  };
  for (let i = 0; i < m; i++) {
    const [x, y, r] = s[i];
    if (i === 0 || i === m - 1) {
      const n = perp(dirs[i === 0 ? 0 : m - 2]);
      left.push([x + n[0] * r, y + n[1] * r]);
      right.push([x - n[0] * r, y - n[1] * r]);
      continue;
    }
    const a = dirs[i - 1], b = dirs[i];
    const na = perp(a), nb = perp(b);
    const cross = a[0] * b[1] - a[1] * b[0];
    const dot = a[0] * b[0] + a[1] * b[1];
    const phi = Math.atan2(cross, dot);
    let nmx = na[0] + nb[0], nmy = na[1] + nb[1];
    const nl = Math.hypot(nmx, nmy);
    if (nl < 1e-6) {
      nmx = na[0];
      nmy = na[1];
    } else {
      nmx /= nl;
      nmy /= nl;
    }
    if (Math.abs(phi) < 0.35) {
      const k = r / Math.max(0.5, Math.cos(phi / 2));
      left.push([x + nmx * k, y + nmy * k]);
      right.push([x - nmx * k, y - nmy * k]);
    } else if (cross > 0) {
      // Turning towards +n: the left side is inside the bend, the right side gets a round join.
      left.push([x + nmx * r, y + nmy * r]);
      arc(right, x, y, r, Math.atan2(-na[1], -na[0]), phi);
    } else {
      arc(left, x, y, r, Math.atan2(na[1], na[0]), phi);
      right.push([x - nmx * r, y - nmy * r]);
    }
  }
  const out: P[] = [...left];
  // End cap: from +n through +d to -n.
  {
    const [x, y, r] = s[m - 1];
    const n = perp(dirs[m - 2]);
    const a0 = Math.atan2(n[1], n[0]);
    for (let k = 1; k < capSteps; k++) {
      const a = a0 - (Math.PI * k) / capSteps;
      out.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
    }
  }
  for (let i = right.length - 1; i >= 0; i--) out.push(right[i]);
  // Start cap: from -n through -d to +n.
  {
    const [x, y, r] = s[0];
    const n = perp(dirs[0]);
    const a0 = Math.atan2(n[1], n[0]) + Math.PI;
    for (let k = 1; k < capSteps; k++) {
      const a = a0 - (Math.PI * k) / capSteps;
      out.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
    }
  }
  return out.map((p) => [r2(p[0]), r2(p[1])]);
}

// ------------------------------------------------------------------ cloudy borders

export function perimeter(pts: P[], closed = true): number {
  let l = 0;
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    l += dist(a[0], a[1], b[0], b[1]);
  }
  return l;
}

/** n points evenly spaced (by arc length) along a closed polyline. */
export function resampleClosed(pts: P[], n: number): P[] {
  const m = pts.length;
  if (m < 2 || n < 1) return pts.map((p) => p.slice());
  const total = perimeter(pts, true);
  if (total < EPS) return [pts[0].slice()];
  const out: P[] = [];
  let seg = 0, segStart = 0;
  let a = pts[0], b = pts[1 % m];
  let segLen = dist(a[0], a[1], b[0], b[1]);
  for (let k = 0; k < n; k++) {
    const target = (k * total) / n;
    while (segStart + segLen < target - EPS && seg < m - 1) {
      segStart += segLen;
      seg++;
      a = pts[seg];
      b = pts[(seg + 1) % m];
      segLen = dist(a[0], a[1], b[0], b[1]);
    }
    const t = segLen > EPS ? (target - segStart) / segLen : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

export function ellipsePolygon(x: number, y: number, w: number, h: number, n = 96): P[] {
  const out: P[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([x + w / 2 + (w / 2) * Math.cos(a), y + h / 2 + (h / 2) * Math.sin(a)]);
  }
  return out;
}

/**
 * Cloudy border around a closed polygon: semicircular scallops (chord ≤ `chord`) bulging outwards.
 * 'edges' keeps the corners (polygons, rectangles); 'even' spaces scallops evenly (ellipses).
 * Scallops never extend more than chord/2 outside the base polygon.
 */
export function cloudCmds(base: P[], chord: number, mode: 'edges' | 'even' = 'edges'): Cmd[] {
  const clean: P[] = [];
  for (const p of base) {
    const l = clean[clean.length - 1];
    if (!l || dist(l[0], l[1], p[0], p[1]) > 1e-6) clean.push(p);
  }
  if (clean.length > 1 && dist(clean[0][0], clean[0][1], clean[clean.length - 1][0], clean[clean.length - 1][1]) < 1e-6) clean.pop();
  if (clean.length < 2) return [];
  const c = Math.max(1, chord);
  let pts: P[];
  if (mode === 'even') {
    pts = resampleClosed(clean, Math.max(6, Math.ceil(perimeter(clean, true) / c)));
  } else {
    pts = [];
    for (let i = 0; i < clean.length; i++) {
      const a = clean[i], b = clean[(i + 1) % clean.length];
      const k = Math.max(1, Math.ceil(dist(a[0], a[1], b[0], b[1]) / c - 1e-9));
      for (let j = 0; j < k; j++) pts.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
    }
  }
  const sgn = signedArea(clean) >= 0 ? 1 : -1;
  const out: Cmd[] = [['M', pts[0][0], pts[0][1]]];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ox = (sgn > 0 ? dy : -dy) / len, oy = (sgn > 0 ? -dx : dx) / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const a0 = Math.atan2(a[1] - my, a[0] - mx);
    const mid = a0 + Math.PI / 2;
    const sweep = Math.cos(mid) * ox + Math.sin(mid) * oy >= 0 ? Math.PI : -Math.PI;
    arcTo(out, mx, my, len / 2, a0, a0 + sweep);
  }
  out.push(['Z']);
  return out;
}
