export function clock(t: number): string {
  return new Date(t).toISOString().slice(11, 23);
}

/** `1234` → `+1.234 s`, `42` → `+42 ms`. */
export function offset(ms: number): string {
  const abs = Math.abs(ms);
  return `${ms < 0 ? '-' : '+'}${abs >= 1000 ? `${(abs / 1000).toFixed(abs >= 10_000 ? 1 : 2)} s` : `${Math.round(abs)} ms`}`;
}
