export const LAYOUTS = [
  { id: 'radial', label: 'Radial Tree' },
  { id: 'tidy', label: 'Tidy Tree' },
  { id: 'cluster', label: 'Cluster' },
  { id: 'force', label: 'Force Directed' },
] as const;
export type Layout = (typeof LAYOUTS)[number]['id'];
export type LayoutBounds = [x0: number, y0: number, x1: number, y1: number];
export type LayoutRequest =
  | { id: number; layout: Layout; parents: Int32Array; seed?: Float32Array; animate: boolean }
  | { id: number; drag: number; x: number; y: number }
  | { id: number; release: true }
  | { cancel: true };
export type LayoutReply =
  | { id: number; positions: Float32Array; settled: boolean; bounds?: LayoutBounds }
  | { id: number; error: string };
