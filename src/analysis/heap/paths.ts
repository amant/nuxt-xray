import type { PathStep, RetainingPath, RetentionHint } from './types';
import { HeapGraph, ROOT_NODE } from './graph';

export interface RetainerTree {
  /** BFS parent of every node: `-1` = not reachable through strong edges, `-2` = the root. */
  parent: Int32Array;
  /** Edge (owned by `parent[node]`) through which the node was first reached. */
  parentEdge: Uint32Array;
}

export interface PathOptions {
  /** Max steps kept in `steps` (head + tail are kept when the real path is longer). Default 40. */
  maxSteps?: number;
  /** Per-node flags: bit 1 (value 2) marks Vue reactive-effect-like objects. Used for the `vue-effect` hint. */
  effectFlags?: Uint8Array;
}

const DEFAULT_MAX_STEPS = 40;
const HEAD_STEPS = 8;
const NAME_LIMIT = 60;
export const EFFECT_FLAG = 2;

/** One breadth-first pass from the root over essential (strong) edges; every shortest path is then a parent walk. */
export function buildRetainerTree(graph: HeapGraph): RetainerTree {
  const n = graph.nodeCount;
  const { firstEdge, edgeType, edgeTo } = graph;
  const weak = graph.et.weak;
  const shortcut = graph.et.shortcut;
  const parent = new Int32Array(n).fill(-1);
  const parentEdge = new Uint32Array(n);
  const queue = new Uint32Array(n);
  let head = 0;
  let tail = 0;
  parent[ROOT_NODE] = -2;
  queue[tail++] = ROOT_NODE;
  while (head < tail) {
    const v = queue[head++];
    const end = firstEdge[v + 1];
    for (let e = firstEdge[v]; e < end; e++) {
      const t = edgeType[e];
      if (t === weak || (t === shortcut && v !== ROOT_NODE)) continue;
      const to = edgeTo[e];
      if (parent[to] !== -1) continue;
      parent[to] = v;
      parentEdge[to] = e;
      queue[tail++] = to;
    }
  }
  return { parent, parentEdge };
}

export function shortenName(name: string, limit = NAME_LIMIT): string {
  const flat = name.length > limit * 4 ? name.slice(0, limit * 4) : name;
  const single = flat.replace(/\s+/g, ' ');
  return single.length > limit ? `${single.slice(0, limit - 1)}…` : single;
}

/**
 * Shortest retaining path from the GC roots to `node`; `null` when the node is not strongly reachable.
 * Pass a prebuilt `tree` when computing several paths.
 */
export function shortestRetainingPath(
  graph: HeapGraph,
  node: number,
  tree: RetainerTree = buildRetainerTree(graph),
  opts: PathOptions = {},
): RetainingPath | null {
  if (tree.parent[node] === -1) return null;
  const maxSteps = Math.max(4, opts.maxSteps ?? DEFAULT_MAX_STEPS);

  // chain of (edge, node) pairs, target first
  const edges: number[] = [];
  const nodes: number[] = [];
  let cur = node;
  while (tree.parent[cur] !== -2) {
    edges.push(tree.parentEdge[cur]);
    nodes.push(cur);
    cur = tree.parent[cur];
  }
  edges.reverse();
  nodes.reverse();
  const total = nodes.length;

  const hints = deriveHints(graph, edges, nodes, opts.effectFlags);

  let keep: number[];
  let capped = false;
  if (total <= maxSteps) keep = nodes.map((_, i) => i);
  else {
    capped = true;
    keep = [];
    for (let i = 0; i < HEAD_STEPS; i++) keep.push(i);
    for (let i = total - (maxSteps - HEAD_STEPS); i < total; i++) keep.push(i);
  }
  const steps: PathStep[] = keep.map((i) => ({
    edge: shortenName(graph.edgeName(edges[i])),
    edgeType: graph.edgeTypeName(edges[i]),
    node: nodeLabel(graph, nodes[i]),
    nodeType: graph.nodeTypeName(nodes[i]),
  }));

  const { summary, collapsed } = renderSummary(steps, capped ? HEAD_STEPS : -1);
  return { steps, summary, truncated: capped || collapsed, hints };
}

export function nodeLabel(graph: HeapGraph, node: number): string {
  const name = graph.nodeNameString(node);
  if (graph.isStringNode(node)) return shortenName(JSON.stringify(name.length > 40 ? `${name.slice(0, 40)}…` : name), 48);
  if (name === '') return `(${graph.nodeTypeName(node)})`;
  return shortenName(name);
}

const NOISE_NODE_TYPES = new Set(['hidden', 'synthetic', 'object shape', 'code', 'number']);

function isNoiseStep(step: PathStep): boolean {
  if (step.edgeType !== 'internal' && step.edgeType !== 'hidden') return false;
  return NOISE_NODE_TYPES.has(step.nodeType) || step.node.startsWith('system /') || step.node.startsWith('(system');
}

const GENERIC_NODE_NAMES = new Set(['Object', 'Array', 'system / Context', '(object)', '(closure)']);

function edgeLabel(step: PathStep): string {
  switch (step.edgeType) {
    case 'element':
      return `[${step.edge}]`;
    case 'context':
      return `ctx:${step.edge}`;
    case 'internal':
    case 'hidden':
      return `(${step.edge})`;
    case 'shortcut':
      return `~${step.edge}`;
    default:
      return step.edge;
  }
}

/** Collapse runs of internal/system steps into `…`; the first step shows only the node (the root's child). */
function renderSummary(steps: PathStep[], gapAfter: number): { summary: string; collapsed: boolean } {
  const parts: string[] = [];
  let collapsed = false;
  let inNoise = false;
  steps.forEach((step, i) => {
    const last = i === steps.length - 1;
    if (gapAfter >= 0 && i === gapAfter) {
      parts.push('…');
      inNoise = true;
      collapsed = true;
    }
    if (i === 0) {
      parts.push(step.node);
      inNoise = false;
      return;
    }
    if (!last && isNoiseStep(step)) {
      if (!inNoise) parts.push('…');
      inNoise = true;
      collapsed = true;
      return;
    }
    inNoise = false;
    if (step.edgeType === 'element' && step.nodeType === 'synthetic') {
      parts.push(step.node); // GC root categories: `(Global handles)` rather than `[10]`
      return;
    }
    if ((step.edgeType === 'internal' || step.edgeType === 'hidden') && step.node !== '' && !step.node.startsWith('(')) {
      parts.push(shortenName(step.node, 70)); // e.g. the `global_object` edge: the target says more than the edge
      return;
    }
    const label = edgeLabel(step);
    const annotate = last || (step.node !== step.edge && !GENERIC_NODE_NAMES.has(step.node) && !step.node.startsWith('(') && !step.node.startsWith('system /'));
    parts.push(shortenName(annotate ? `${label} (${step.node})` : label, 70));
  });
  return { summary: parts.join(' → '), collapsed };
}

const RE_LISTENER = /listener|addEventListener|handler/i;
const RE_TIMER = /Timeout|Timer|setInterval|TimerHandler|Intervals/;
const RE_GLOBAL = /^Window\b|JSGlobalObject|^global(This)?$|^\(Global handles\)/;
const RE_OBSERVER = /Observer/;
const RE_WEBSOCKET = /WebSocket/;
const RE_DETACHED = /^Detached\b/;
const RE_EFFECT_NODE = /ReactiveEffect|EffectScope|ComputedRefImpl/;
const RE_EFFECT_EDGE = /^(effect|effects|deps|subs|depsTail)$/;
const RE_MODULE_SCOPE = /ScriptContext|ModuleContext/;
const RE_COLLECTION = /^(Array|Map|Set|WeakMap|WeakSet)$|OrderedHash|HashTable/;

/**
 * Heuristic classification of what keeps the target alive. Only intermediate nodes (not the target) and all edge
 * names are inspected. These are hints, not proof.
 */
function deriveHints(graph: HeapGraph, edges: number[], nodes: number[], effectFlags?: Uint8Array): RetentionHint[] {
  const found = new Set<RetentionHint>();
  const limit = Math.min(nodes.length, 400);
  for (let i = 0; i < limit; i++) {
    const edge = edges[i];
    const edgeName = graph.edgeName(edge);
    const edgeIsIndexed = graph.edgeHasIndexName(edge);
    const edgeTypeName = graph.edgeTypeName(edge);
    if (!edgeIsIndexed) {
      if (RE_LISTENER.test(edgeName)) found.add('event-listener');
      if (RE_TIMER.test(edgeName)) found.add('timer');
      if (RE_EFFECT_EDGE.test(edgeName)) found.add('vue-effect');
      if (RE_GLOBAL.test(edgeName)) found.add('global');
    }
    if (edgeTypeName === 'context' || (edgeTypeName === 'internal' && edgeName === 'context')) {
      found.add('closure');
      if (i <= 4) found.add('module-scope');
    }
    const source = i > 0 ? nodes[i - 1] : ROOT_NODE;
    if (edgeTypeName === 'element' && graph.nodeType[source] !== graph.nt.synthetic) found.add('array-or-collection');

    if (i === nodes.length - 1) continue; // the target itself is what is retained
    const node = nodes[i];
    const name = graph.nodeNameString(node);
    const type = graph.nodeTypeName(node);
    if (type === 'closure') found.add('closure');
    if (type === 'array') found.add('array-or-collection');
    if (graph.isStringNode(node)) continue;
    if (RE_LISTENER.test(name)) found.add('event-listener');
    if (RE_TIMER.test(name)) found.add('timer');
    if (RE_GLOBAL.test(name)) found.add('global');
    if (RE_OBSERVER.test(name)) found.add('observer');
    if (RE_WEBSOCKET.test(name)) found.add('websocket');
    if (RE_DETACHED.test(name) || graph.detachedness(node) === 2) found.add('detached-dom');
    if (RE_EFFECT_NODE.test(name) || (effectFlags && (effectFlags[node] & EFFECT_FLAG) !== 0)) found.add('vue-effect');
    if (RE_MODULE_SCOPE.test(name)) found.add('module-scope');
    if (RE_COLLECTION.test(name) && (type === 'object' || type === 'native' || type === 'hidden' || type === 'array')) {
      found.add('array-or-collection');
    }
  }
  return HINT_ORDER.filter((h) => found.has(h));
}

const HINT_ORDER: RetentionHint[] = [
  'event-listener',
  'timer',
  'closure',
  'global',
  'observer',
  'websocket',
  'detached-dom',
  'vue-effect',
  'module-scope',
  'array-or-collection',
];
