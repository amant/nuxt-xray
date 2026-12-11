import { inject } from 'vue';
import type { SeriesKey } from '../diag/store';
import { WINDOW_POINTS } from '../diag/store';
import { diagKey } from '../viewerContext';

export function useDiag() {
  const d = inject(diagKey)!;
  /** Reading `tick` makes the call reactive, since the series buffers themselves are not. */
  const pts = (key: SeriesKey, n = WINDOW_POINTS) => {
    void d.state.tick;
    return d.series[key].window(n);
  };
  const markers = () => {
    void d.state.tick;
    return d.state.events.filter((e) => e.kind === 'marker' || e.kind === 'navigation' || e.kind === 'route').map((e) => ({ t: e.t, label: e.label }));
  };
  return { d, pts, markers };
}
