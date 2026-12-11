import type { ComputedRef, InjectionKey, Ref } from 'vue';
import type { SerializedValue } from '../shared/protocol';
import type { A11yStore } from './accessibility/store';
import type { DiagStore } from './diag/store';
import type { GtmStore } from './gtm/store';
import type { Store } from './store';

export interface ViewerContext {
  /** Changed path keys (payload live refresh highlighting). */
  changed: ComputedRef<Set<string>>;
  matches: ComputedRef<Set<string>>;
  ancestors: ComputedRef<Set<string>>;
  searching: ComputedRef<boolean>;
  autoExpandDepth: number;
  expansionRequest?: Ref<{ expanded: boolean } | null>;
  resolve(path: string[]): Promise<SerializedValue | null>;
  copy(text: string, what: string): void;
  formatPath(path: string[]): string;
}

export const viewerKey: InjectionKey<ViewerContext> = Symbol('viewer');

export function formatPath(prefix: string, path: string[]): string {
  let out = prefix;
  for (const seg of path) {
    if (/^\d+$/.test(seg)) out += `[${seg}]`;
    else if (/^[A-Za-z_$][\w$]*$/.test(seg)) out += `.${seg}`;
    else out += `[${JSON.stringify(seg)}]`;
  }
  return out;
}

export const storeKey: InjectionKey<Store> = Symbol('store');

export const diagKey: InjectionKey<DiagStore> = Symbol('diag');

export const a11yKey: InjectionKey<A11yStore> = Symbol('accessibility');

export const gtmKey: InjectionKey<GtmStore> = Symbol('gtm');
