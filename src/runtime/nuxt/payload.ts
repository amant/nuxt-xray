import type { DiscoveredApp } from '../vue/discovery';
import { unflatten } from './devalue';

export interface LivePayload {
  payload: any;
  nuxtApp: any;
  strategy: string;
}

export interface SnapshotPayload {
  payload: Record<string, unknown>;
  strategy: string;
  notes: string[];
}

function tryGet<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function isNuxtApp(v: any): boolean {
  return !!v && typeof v === 'object' && tryGet(() => !!v.payload && typeof v.payload === 'object') === true;
}

/**
 * Locate the live `useNuxtApp()` context in order of preference:
 * 1. `$nuxt` on a discovered Vue application
 * 2. a safely callable Nuxt accessor (`window.useNuxtApp`, unctx `nuxt-app` context)
 */
export function findLiveNuxt(apps: DiscoveredApp[]): LivePayload | null {
  for (const a of apps) {
    const viaGlobalProps = tryGet(() => a.app?.config?.globalProperties?.$nuxt);
    if (isNuxtApp(viaGlobalProps)) {
      return { nuxtApp: viaGlobalProps, payload: viaGlobalProps.payload, strategy: 'app.config.globalProperties.$nuxt' };
    }
    const viaApp = tryGet(() => a.app?.$nuxt);
    if (isNuxtApp(viaApp)) return { nuxtApp: viaApp, payload: viaApp.payload, strategy: 'app.$nuxt' };
    const viaRoot = tryGet(() => a.rootInstance?.appContext?.config?.globalProperties?.$nuxt);
    if (isNuxtApp(viaRoot)) {
      return { nuxtApp: viaRoot, payload: viaRoot.payload, strategy: 'rootInstance.appContext.$nuxt' };
    }
  }

  const w = window as any;
  const fromGlobal = tryGet(() => (typeof w.useNuxtApp === 'function' ? w.useNuxtApp() : undefined));
  if (isNuxtApp(fromGlobal)) return { nuxtApp: fromGlobal, payload: fromGlobal.payload, strategy: 'window.useNuxtApp()' };

  const fromUnctx = tryGet(() => w.__unctx__?.get?.('nuxt-app')?.tryUse?.());
  if (isNuxtApp(fromUnctx)) return { nuxtApp: fromUnctx, payload: fromUnctx.payload, strategy: 'unctx "nuxt-app" context' };

  return null;
}

export function hasHydrationData(): boolean {
  return !!tryGet(() => (window as any).__NUXT__) || !!document.querySelector(NUXT_DATA_SELECTOR);
}

const NUXT_DATA_SELECTOR = 'script#__NUXT_DATA__, script[type="application/json"][data-nuxt-data]';

/** Fall back to the serialized SSR payload (`window.__NUXT__` / `#__NUXT_DATA__`). */
export function readSnapshot(): SnapshotPayload | null {
  const notes: string[] = [];
  const sources: string[] = [];
  let base: Record<string, unknown> = {};

  const script = document.querySelector(NUXT_DATA_SELECTOR);
  if (script?.textContent) {
    try {
      const parsed = unflatten(JSON.parse(script.textContent));
      if (parsed && typeof parsed === 'object') {
        base = { ...(parsed as Record<string, unknown>) };
        sources.push('#__NUXT_DATA__');
      }
    } catch (e) {
      notes.push(`Could not parse #__NUXT_DATA__: ${(e as Error).message}`);
    }
  }

  const g = tryGet(() => (window as any).__NUXT__);
  if (g && typeof g === 'object') {
    sources.push('window.__NUXT__');
    for (const k of Object.keys(g)) if (!(k in base)) base[k] = g[k];
  }

  if (!sources.length) return null;
  return { payload: base, strategy: sources.join(' + '), notes };
}
