import { definePreset } from '@primeuix/themes';
import Aura from '@primeuix/themes/aura';
import PrimeVue from 'primevue/config';
import type { App } from 'vue';

export const panelPreset = definePreset(Aura, {
  semantic: {
    primary: {
      50: '{blue.50}',
      100: '{blue.100}',
      200: '{blue.200}',
      300: '{blue.300}',
      400: '{blue.400}',
      500: '{blue.500}',
      600: '{blue.600}',
      700: '{blue.700}',
      800: '{blue.800}',
      900: '{blue.900}',
      950: '{blue.950}',
    },
    formField: { paddingX: '0.625rem', paddingY: '0.375rem' },
    colorScheme: {
      light: {
        primary: { color: '{primary.600}', hoverColor: '{primary.700}', activeColor: '{primary.800}' },
      },
    },
  },
  components: {
    tree: { root: { padding: '0.5rem' }, node: { padding: '0.25rem', gap: '0.375rem' } },
    datatable: {
      headerCell: { padding: '0.5rem 0.75rem' },
      bodyCell: { padding: '0.5rem 0.75rem' },
    },
    tabs: { tab: { padding: '0.75rem 1rem' } },
    card: { body: { padding: '1rem', gap: '0.5rem' } },
  },
});

export function installDesignSystem(app: App) {
  app.use(PrimeVue, {
    ripple: false,
    theme: {
      preset: panelPreset,
      options: { prefix: 'p', darkModeSelector: '[data-theme="dark"]' },
    },
  });
}
