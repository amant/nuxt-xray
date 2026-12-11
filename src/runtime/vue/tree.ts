import type { TreeNode, TreeResult } from '../../shared/protocol';
import { resolveName, toTreeFlags } from './component';
import type { DiscoveredApp } from './discovery';
import { buildOwnerMap, findOwnerIn } from './owner';
import { planQuery, queryElements, type QueryKind } from './query';
import type { Registry } from './registry';
import { childComponents, forEachInstance } from './walk';

export const TREE_NODE_LIMIT = 5000;

export interface TreeOptions {
  expanded: Set<string>;
  defaultDepth: number;
  query?: string;
  /** With a query: `true` (default) prunes unrelated branches; `false` keeps the full tree and expands to the matches. */
  filter?: boolean;
}

/**
 * Build the visible part of the component tree. Nodes are only expanded when they are within
 * `defaultDepth` or explicitly listed in `expanded`, which keeps large trees cheap (lazy expansion).
 */
export function buildTree(reg: Registry, apps: DiscoveredApp[], opts: TreeOptions): Omit<TreeResult, 'fingerprint'> {
  let count = 0;
  let truncated = false;
  const seen = new WeakSet<object>();
  const query = opts.query?.trim().toLowerCase() || '';
  const filter = opts.filter !== false;
  const matchRefs: string[] = [];
  let queryError: string | undefined;
  let usedKinds: QueryKind[] = [];

  const nameMatch = (needle: string) => (inst: any, name: string): boolean =>
    name.toLowerCase().includes(needle) || String(inst.uid) === needle || `#${inst.uid}` === needle;

  let matches: (inst: any, name: string) => boolean = nameMatch(query);

  /** Builds the component predicate for the given strategies. */
  const buildMatcher = (kinds: QueryKind[], value: string): ((inst: any, name: string) => boolean) => {
    const wantName = kinds.includes('name');
    const domKinds = kinds.filter((k): k is Exclude<QueryKind, 'name'> => k !== 'name');
    const owned = new Set<any>();
    if (domKinds.length) {
      const { map } = buildOwnerMap(apps);
      for (const kind of domKinds) {
        const found = queryElements(kind, value);
        if (found.error) queryError ??= found.error;
        for (const el of found.elements) {
          const owner = findOwnerIn(map, el);
          if (owner) owned.add(owner.instance);
        }
      }
    }
    const byName = nameMatch(value.trim().toLowerCase().replace(/^<|>$/g, ''));
    return (inst, name) => (wantName && byName(inst, name)) || owned.has(inst);
  };

  // Instances that match or contain a match; drives pruning and auto-expansion.
  const keep = new Map<any, boolean>();
  const mark = (inst: any, name: string, guard: Set<any>): boolean => {
    const known = keep.get(inst);
    if (known !== undefined) return known;
    if (guard.has(inst)) return false;
    guard.add(inst);
    let hit = matches(inst, name);
    for (const k of childComponents(inst)) if (mark(k.instance, resolveName(k.instance).name, guard)) hit = true;
    keep.set(inst, hit);
    return hit;
  };
  const markAll = (): boolean => {
    keep.clear();
    const guard = new Set<any>();
    let any = false;
    for (const app of apps) if (app.rootInstance && mark(app.rootInstance, resolveName(app.rootInstance).name, guard)) any = true;
    return any;
  };
  if (query) {
    const plan = planQuery(opts.query!);
    usedKinds = plan.kinds;
    matches = buildMatcher(plan.kinds, plan.value);
    if (queryError && !plan.strict) queryError = undefined; // e.g. "Hello, world" is not a selector
    if (!markAll() && !plan.strict && !plan.kinds.includes('text')) {
      // Nothing matched: the text is probably page copy.
      usedKinds = ['text'];
      matches = buildMatcher(['text'], plan.value);
      markAll();
    }
  }

  const build = (inst: any, depth: number, entry?: ReturnType<typeof childComponents>[number]): TreeNode | null => {
    if (seen.has(inst)) return null; // cycle guard
    if (count >= TREE_NODE_LIMIT) {
      truncated = true;
      return null;
    }
    seen.add(inst);
    count++;

    const info = resolveName(inst);
    const ref = reg.refFor(inst);
    const kids = childComponents(inst);
    const node: TreeNode = {
      ref,
      uid: inst.uid,
      appId: reg.appIdOf(inst),
      name: info.name,
      nameSource: info.source,
      anonymous: info.anonymous,
      children: null,
      childCount: kids.length,
      flags: toTreeFlags(reg, inst, entry),
    };

    if (query) {
      const self = matches(inst, info.name);
      if (self) matchRefs.push(ref);
      const expand = filter || keep.get(inst) === true || depth < opts.defaultDepth || opts.expanded.has(ref);
      if (!keep.get(inst) && filter) {
        count--;
        return null;
      }
      if (expand) {
        node.children = kids
          .map((k) => build(k.instance, depth + 1, k))
          .filter((n): n is TreeNode => !!n);
      }
      if (self) node.matched = true;
      return node;
    }

    if (depth < opts.defaultDepth || opts.expanded.has(ref)) {
      node.children = kids.map((k) => build(k.instance, depth + 1, k)).filter((n): n is TreeNode => !!n);
    }
    return node;
  };

  const roots: TreeNode[] = [];
  for (const app of apps) {
    if (!app.rootInstance) continue;
    const n = build(app.rootInstance, 0);
    if (n) roots.push(n);
  }
  return { roots, nodeCount: count, truncated, ...(query ? { matchRefs, searchKinds: usedKinds, ...(queryError ? { queryError } : {}) } : {}) };
}

/** Cheap structural fingerprint (route + mounted component identity); used for change detection. */
export function fingerprint(apps: DiscoveredApp[]): string {
  let hash = 2166136261;
  let total = 0;
  for (const app of apps) {
    if (!app.rootInstance) continue;
    const { visited } = forEachInstance(
      app.rootInstance,
      (inst) => {
        hash = Math.imul(hash ^ (inst.uid + 1), 16777619);
      },
      20000,
    );
    total += visited;
  }
  return `${apps.length}:${total}:${(hash >>> 0).toString(36)}`;
}
