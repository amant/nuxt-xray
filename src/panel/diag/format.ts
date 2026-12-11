export function fmtBytes(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
  const abs = Math.abs(n);
  if (abs < 1024) return `${Math.round(n)} B`;
  if (abs < 1024 ** 2) return `${(n / 1024).toFixed(digits)} KB`;
  if (abs < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(digits)} MB`;
  return `${(n / 1024 ** 3).toFixed(digits)} GB`;
}
export const fmtPct = (n: number | null | undefined): string => (n === null || n === undefined ? 'n/a' : `${n.toFixed(n < 10 ? 1 : 0)}%`);
export const fmtNum = (n: number | null | undefined): string => (n === null || n === undefined ? 'n/a' : Math.round(n).toLocaleString());
export const fmtMs = (n: number | null | undefined): string => (n === null || n === undefined ? 'n/a' : n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`);
/** Hook listeners usually take well under a millisecond, so keep decimals for small values. */
export const fmtDuration = (n: number | null | undefined): string => {
  if (n === null || n === undefined) return 'n/a';
  if (n === 0) return '0 ms';
  if (n < 0.1) return '<0.1 ms';
  if (n < 10) return `${n.toFixed(1)} ms`;
  return fmtMs(n);
};
export const fmtRate = (n: number | null | undefined): string => (n === null || n === undefined ? 'n/a' : `${n.toFixed(n < 10 ? 1 : 0)}/s`);
export const fmtTime = (t: number): string => new Date(t).toLocaleTimeString();
export const fmtSigned = (n: number, f: (v: number) => string = fmtNum): string => `${n > 0 ? '+' : n < 0 ? '-' : ''}${f(Math.abs(n))}`;
