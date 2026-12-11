/** A measurement over time. `null` values are gaps (measurement unavailable), never zeros. */
export interface Point {
  t: number;
  v: number | null;
}

export interface SeriesStats {
  count: number;
  gaps: number;
  current: number | null;
  min: number | null;
  max: number | null;
  avg: number | null;
  /** Least-squares slope in value units per second over the points with data; null with fewer than 3 points. */
  slopePerSec: number | null;
  trend: 'rising' | 'falling' | 'flat' | null;
}

export class Series {
  private points: Point[] = [];

  /**
   * @param maxPoints Cap for the session buffer. When exceeded, adjacent point pairs are merged (keeping the larger value so peaks
   *   survive) which halves the resolution of the oldest data.
   */
  constructor(private readonly maxPoints = 3600) {}

  get length(): number {
    return this.points.length;
  }

  push(t: number, v: number | null): void {
    this.points.push({ t, v: v !== null && Number.isFinite(v) ? v : null });
    if (this.points.length > this.maxPoints) this.decimate();
  }

  private decimate(): void {
    const out: Point[] = [];
    for (let i = 0; i + 1 < this.points.length; i += 2) {
      const a = this.points[i];
      const b = this.points[i + 1];
      const v = a.v === null ? b.v : b.v === null ? a.v : Math.max(a.v, b.v);
      out.push({ t: b.t, v });
    }
    if (this.points.length % 2) out.push(this.points[this.points.length - 1]);
    this.points = out;
  }

  all(): readonly Point[] {
    return this.points;
  }

  /** The most recent `n` points (a rolling window). */
  window(n: number): Point[] {
    return this.points.slice(-n);
  }

  clear(): void {
    this.points = [];
  }

  stats(n?: number): SeriesStats {
    return computeStats(n ? this.window(n) : this.points);
  }
}

export function computeStats(points: readonly Point[], flatTolerance = 0.02): SeriesStats {
  const vals = points.filter((p): p is { t: number; v: number } => p.v !== null);
  const empty: SeriesStats = { count: points.length, gaps: points.length - vals.length, current: null, min: null, max: null, avg: null, slopePerSec: null, trend: null };
  if (!vals.length) return empty;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const p of vals) {
    min = Math.min(min, p.v);
    max = Math.max(max, p.v);
    sum += p.v;
  }
  const stats: SeriesStats = { ...empty, current: vals[vals.length - 1].v, min, max, avg: sum / vals.length };
  if (vals.length >= 3) {
    const t0 = vals[0].t;
    const xs = vals.map((p) => (p.t - t0) / 1000);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = sum / vals.length;
    let num = 0;
    let den = 0;
    xs.forEach((x, i) => {
      num += (x - mx) * (vals[i].v - my);
      den += (x - mx) ** 2;
    });
    if (den > 0) {
      const slope = num / den;
      stats.slopePerSec = slope;
      const spanSec = xs[xs.length - 1] - xs[0];
      const scale = Math.max(Math.abs(my), 1e-9);
      const relChange = (slope * spanSec) / scale;
      stats.trend = Math.abs(relChange) <= flatTolerance ? 'flat' : relChange > 0 ? 'rising' : 'falling';
    }
  }
  return stats;
}
