/**
 * Every metric shown or exported by the diagnostics carries a provenance so measured values are never
 * silently mixed with estimates, heuristics or missing data.
 */
export type Provenance = 'measured' | 'estimated' | 'inferred' | 'unavailable';
export type Confidence = 'high' | 'medium' | 'low';

export interface Measure<T = number> {
  /** `null` whenever the provenance is `unavailable`. */
  value: T | null;
  provenance: Provenance;
  /** Unit of `value` (`bytes`, `ms`, `%`, …). */
  unit?: string;
  /** What the value covers, e.g. "JS heap of the main frame" or "observation window only". */
  scope?: string;
  confidence?: Confidence;
  /** Why the value is unavailable, or how an estimate was calculated. */
  note?: string;
  /** API or method that produced the value. */
  source?: string;
}

export const measured = (value: number, unit: string, source: string, extra: Partial<Measure> = {}): Measure => ({
  value,
  provenance: 'measured',
  unit,
  source,
  ...extra,
});

export const estimated = (value: number, unit: string, note: string, extra: Partial<Measure> = {}): Measure => ({
  value,
  provenance: 'estimated',
  unit,
  note,
  ...extra,
});

export const inferred = (value: number, unit: string, note: string, extra: Partial<Measure> = {}): Measure => ({
  value,
  provenance: 'inferred',
  unit,
  note,
  ...extra,
});

export const unavailable = (note: string, extra: Partial<Measure> = {}): Measure => ({
  value: null,
  provenance: 'unavailable',
  note,
  ...extra,
});

export type RiskLevel = 'low' | 'medium' | 'high' | 'unknown';

export const PROVENANCE_LABEL: Record<Provenance, string> = {
  measured: 'Measured',
  estimated: 'Estimated',
  inferred: 'Inferred',
  unavailable: 'Unavailable',
};
