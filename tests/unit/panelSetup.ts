import { vi } from 'vitest';
import PrimeVue from 'primevue/config';
import type { App } from 'vue';

export function installTestDesignSystem(app: App) {
  // Theme styling and layout are checked in Chrome; jsdom exercises behavior.
  app.use(PrimeVue, { unstyled: true });
}

// jsdom has no layout engine; these observers are exercised in the browser checks.
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
vi.stubGlobal('matchMedia', (media: string) => ({
  matches: false,
  media,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
}));
