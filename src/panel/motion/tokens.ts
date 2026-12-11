// Mirrors the --motion-* custom properties in styles.css; keep the two in sync.
export const DURATION = { fast: 0.12, base: 0.18, slow: 0.24 } as const;
export const EASE_OUT = [0.2, 0.8, 0.2, 1] as const;
export const EASE_IN_OUT = [0.4, 0, 0.2, 1] as const;
/** Vertical travel of an entrance, in px. Exits travel about 60% of it. */
export const OFFSET = 6;
export const STAGGER = 0.025;
/** Items past this index appear with the group instead of extending the sequence. */
export const STAGGER_CAP = 12;
/** With prefers-reduced-motion only short opacity fades remain. */
export const REDUCED_MAX_DURATION = 0.08;
export const COUNT_DURATION = 0.4;
