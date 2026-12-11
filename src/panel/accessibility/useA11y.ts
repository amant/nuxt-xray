import { inject } from 'vue';
import { a11yKey } from '../viewerContext';

export function useA11y() {
  const a = inject(a11yKey);
  if (!a) throw new Error('Accessibility store not provided');
  return a;
}

export const time = (t: number | null | undefined): string => (t ? new Date(t).toLocaleTimeString() : '');
