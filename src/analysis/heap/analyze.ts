import type {
  AnalyzeOptions,
  ClassAggregate,
  DetachedAnalysis,
  DetachedNodeRecord,
  HeapSnapshotAnalysis,
  RetainingPath,
  VueComponentAggregate,
  VueHeapAnalysis,
  VueInstanceRecord,
} from './types';
import type { Confidence } from '../../shared/measure';
import { HeapGraph } from './graph';
import { computeDominators, type DominatorResult } from './dominators';
import { buildRetainerTree, EFFECT_FLAG, nodeLabel, shortenName, shortestRetainingPath, type RetainerTree } from './paths';
import {
  CODE_DEACTIVATED,
  CODE_MOUNTED,
  CODE_TYPE,
  CODE_UNMOUNTED,
  buildSignatureTable,
  classifyInstance,
  isEffectMask,
} from './signatures';

const FLAG_INSTANCE = 1;
const FLAG_EFFECT = EFFECT_FLAG;
const FLAG_DETACHED = 4;

const MAX_COMPONENTS = 300;
const MAX_TYPE_IDS = 20;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export const VUE_DETECTION_METHOD =
  'property signature of createComponentInstance() objects (vnode, type, appContext, isMounted, isUnmounted, subTree + ≥5 of 26 secondary properties); independent of constructor names';

interface InstanceInfo {
  node: number;
  confidence: Confidence;
  name: string;
  nameSource: VueInstanceRecord['nameSource'];
  typeNode: number | null;
  unmounted: boolean | null;
  mounted: boolean | null;
  deactivated: boolean | null;
  retained: number;
  selfFootprint: number;
  dominatedInstances: number;
  effects: number;
  detachedDom: number;
  owner: number;
}

export function analyzeSnapshot(
  graph: HeapGraph,
  meta: { id: string; label: string; takenAt: number },
  opts: AnalyzeOptions = {},
): HeapSnapshotAnalysis {
  const t0 = now();
  const progress = (phase: string, fraction: number): void => opts.onProgress?.(phase, fraction);
  const maxInstances = opts.maxInstances ?? 2000;
  const maxInstanceIds = opts.maxInstanceIds ?? 50000;
  const maxComponentIds = opts.maxComponentIds ?? 5000;
  const maxClasses = opts.maxClasses ?? 200;
  const maxUnmountedPaths = opts.maxUnmountedPaths ?? 100;
  const maxTopInstancePaths = opts.maxTopInstancePaths ?? 20;
  const maxPathSteps = opts.maxPathSteps ?? 40;
  const maxDetachedTop = opts.maxDetachedTop ?? 50;
  const maxDetachedPaths = opts.maxDetachedPaths ?? 10;
  const maxDetachedIds = opts.maxDetachedIds ?? 20000;
  const warnings: string[] = [];

  progress('dominators', 0);
  const dom = computeDominators(graph);

  progress('scan', 0.4);
  const n = graph.nodeCount;
  const flags = new Uint8Array(n);
  const instanceConfidence = new Map<number, Confidence>();
  const scan = scanNodes(graph, dom, flags, instanceConfidence);

  progress('classes', 0.55);
  const classes = aggregateClasses(graph, dom, scan.classOf, scan.labels, maxClasses);

  progress('vue', 0.7);
  let tree: RetainerTree | null = null;
  const getTree = (): RetainerTree => (tree ??= buildRetainerTree(graph));
  const pathOf = (node: number): RetainingPath | null =>
    shortestRetainingPath(graph, node, getTree(), { maxSteps: maxPathSteps, effectFlags: flags });

  const vue = analyzeVue(graph, dom, flags, instanceConfidence, scan, pathOf, {
    maxInstances,
    maxInstanceIds,
    maxComponentIds,
    maxUnmountedPaths,
    maxTopInstancePaths,
  });

  progress('detached', 0.85);
  const detached = analyzeDetached(graph, dom, flags, pathOf, { maxDetachedTop, maxDetachedPaths, maxDetachedIds });
  if (!graph.nodeDetachedness) {
    warnings.push('Snapshot has no `detachedness` field (older Chrome): detached DOM detection falls back to the "Detached " node-name prefix.');
  }
  if (!vue.detected) {
    warnings.push('No Vue 3 component instances were found (Vue absent, not mounted, or an unsupported Vue version).');
  }
  if (scan.unreachableDetached > 0) {
    warnings.push(`${scan.unreachableDetached} detached node(s) reachable only through weak references were ignored.`);
  }
  if (dom.reachableCount < n * 0.5) {
    warnings.push(`Only ${dom.reachableCount} of ${n} nodes are strongly reachable from the root; retained sizes cover just those.`);
  }

  progress('done', 1);
  return {
    id: meta.id,
    label: meta.label,
    takenAt: meta.takenAt,
    durationMs: Math.round(now() - t0),
    nodeCount: n,
    edgeCount: graph.edgeCount,
    totalSelfSize: scan.totalSelfSize,
    classes,
    vue,
    detached,
    warnings,
  };
}

// ---- single pass over all nodes: classes, Vue instance / effect signatures, detached DOM ------------------------------
interface ScanResult {
  classOf: Int32Array;
  labels: { text: string[]; kinds: string[] };
  totalSelfSize: number;
  reactiveEffects: number;
  unreachableInstances: number;
  unreachableDetached: number;
  sig: Uint32Array;
  detachedNodes: number[];
}

function scanNodes(graph: HeapGraph, dom: DominatorResult, flags: Uint8Array, instanceConfidence: Map<number, Confidence>): ScanResult {
  const n = graph.nodeCount;
  const { strings, nodeType, nodeName, nodeSelfSize, firstEdge, edgeType, edgeNameOrIndex, nt, et } = graph;
  const idom = dom.idom;
  const sig = buildSignatureTable(strings);
  const detachedField = graph.nodeDetachedness;

  // class keys: (normalised label, node type) → class index
  const classOf = new Int32Array(n);
  const classIndex = new Map<number, number>();
  const texts: string[] = [];
  const kinds: string[] = [];
  const S = strings.length;
  const norm = new Int32Array(S).fill(-1);
  const interned = new Map<string, number>();
  const internLabel = (text: string): number => {
    let id = interned.get(text);
    if (id === undefined) {
      id = S + interned.size;
      interned.set(text, id);
    }
    return id;
  };
  const labelText = new Map<number, string>();
  const collapsed = new Int32Array(graph.nodeTypeNames.length).fill(-1);
  const collapsedTypes = new Set(['string', 'concatenated string', 'sliced string', 'regexp', 'bigint', 'code']);
  graph.nodeTypeNames.forEach((name, i) => {
    if (collapsedTypes.has(name)) collapsed[i] = internLabel(name === 'code' ? '(compiled code)' : `(${name})`);
  });
  for (const [text, id] of interned) labelText.set(id, text);

  const normalise = (nameIdx: number, native: boolean): number => {
    let id = norm[nameIdx];
    if (id !== -1) return id;
    const name = strings[nameIdx];
    let text: string | null = null;
    if (native) {
      const m = /^(Detached )?<([^\s>/]+)/.exec(name);
      if (m) text = `${m[1] ?? ''}<${m[2]}>`;
    }
    if (text === null && name.startsWith('system / Context / scope')) text = 'system / Context';
    if (text === null) id = nameIdx;
    else {
      id = internLabel(text);
      labelText.set(id, text);
    }
    norm[nameIdx] = id;
    return id;
  };

  const detachedNodes: number[] = [];
  let totalSelfSize = 0;
  let reactiveEffects = 0;
  let unreachableInstances = 0;
  let unreachableDetached = 0;

  for (let v = 0; v < n; v++) {
    const type = nodeType[v];
    totalSelfSize += nodeSelfSize[v];

    let label = collapsed[type];
    if (label === -1) label = normalise(nodeName[v], type === nt.native);
    const key = label * 16 + type;
    let cls = classIndex.get(key);
    if (cls === undefined) {
      cls = texts.length;
      classIndex.set(key, cls);
      texts.push(label < S ? strings[label] : labelText.get(label)!);
      kinds.push(graph.nodeTypeNames[type] ?? 'unknown');
    }
    classOf[v] = cls;

    const reachable = idom[v] >= 0;

    if (type === nt.object) {
      let mask = 0;
      let effMask = 0;
      let nameFlag = false;
      const end = firstEdge[v + 1];
      for (let e = firstEdge[v]; e < end; e++) {
        if (edgeType[e] !== et.property) continue;
        const s = sig[edgeNameOrIndex[e]];
        if (s === 0) continue;
        const lo = s & 0xff;
        if (lo !== 0) mask |= 1 << (lo - 1);
        const mid = (s >>> 8) & 0xff;
        if (mid !== 0) effMask |= 1 << (mid - 1);
        nameFlag = true;
      }
      if (nameFlag) {
        const confidence = classifyInstance(mask);
        if (confidence) {
          if (reachable) {
            flags[v] |= FLAG_INSTANCE;
            instanceConfidence.set(v, confidence);
          } else unreachableInstances++;
        } else if (isEffectMask(effMask)) {
          if (reachable) {
            flags[v] |= FLAG_EFFECT;
            reactiveEffects++;
          }
        }
      }
    }

    // detached DOM: V8's detachedness field (2 = detached) and/or the legacy "Detached " prefix of native nodes
    const isDetached =
      (detachedField !== null && detachedField[v] === 2) ||
      (type === nt.native && strings[nodeName[v]].startsWith('Detached '));
    if (isDetached) {
      if (reachable) {
        flags[v] |= FLAG_DETACHED;
        detachedNodes.push(v);
      } else unreachableDetached++;
    }
  }

  return {
    classOf,
    labels: { text: texts, kinds },
    totalSelfSize,
    reactiveEffects,
    unreachableInstances,
    unreachableDetached,
    sig,
    detachedNodes,
  };
}

// ---- classes ---------------------------------------------------------------------------------------------------
/**
 * Count / self size cover every node. `retainedSize` is the sum of the retained sizes of the class' nodes that are not
 * dominated by another node of the same class (like DevTools), so nested instances are not counted twice.
 */
function aggregateClasses(
  graph: HeapGraph,
  dom: DominatorResult,
  classOf: Int32Array,
  labels: { text: string[]; kinds: string[] },
  maxClasses: number,
): ClassAggregate[] {
  const n = graph.nodeCount;
  const k = labels.text.length;
  const count = new Float64Array(k);
  const self = new Float64Array(k);
  const retained = new Float64Array(k);
  for (let v = 0; v < n; v++) {
    const c = classOf[v];
    count[c]++;
    self[c] += graph.nodeSelfSize[v];
  }

  // iterative DFS over the dominator tree with a per-class nesting counter
  const { idom, order, reachableCount } = dom;
  const childStart = new Uint32Array(n + 1);
  for (let i = 1; i < reachableCount; i++) childStart[idom[order[i]] + 1]++;
  for (let v = 0; v < n; v++) childStart[v + 1] += childStart[v];
  const fill = childStart.slice(0, n);
  const children = new Uint32Array(Math.max(0, reachableCount - 1));
  for (let i = 1; i < reachableCount; i++) {
    const v = order[i];
    children[fill[idom[v]]++] = v;
  }
  const active = new Int32Array(k);
  const stack = new Uint32Array(reachableCount);
  const cursor = childStart.slice(0, n);
  let sp = 0;
  const root = order[0];
  stack[sp++] = root;
  if (active[classOf[root]]++ === 0) retained[classOf[root]] += dom.retained[root];
  while (sp > 0) {
    const v = stack[sp - 1];
    if (cursor[v] < childStart[v + 1]) {
      const c = children[cursor[v]++];
      const cls = classOf[c];
      if (active[cls]++ === 0) retained[cls] += dom.retained[c];
      stack[sp++] = c;
    } else {
      active[classOf[v]]--;
      sp--;
    }
  }

  const indices: number[] = [];
  for (let c = 0; c < k; c++) if (retained[c] > 0 || self[c] > 0) indices.push(c);
  indices.sort((a, b) => retained[b] - retained[a] || self[b] - self[a]);
  return indices.slice(0, maxClasses).map((c) => ({
    name: shortenName(labels.text[c], 120),
    kind: labels.kinds[c],
    count: count[c],
    selfSize: self[c],
    retainedSize: retained[c],
  }));
}

// ---- Vue ---------------------------------------------------------------------------------------------------------
interface VueCaps {
  maxInstances: number;
  maxInstanceIds: number;
  maxComponentIds: number;
  maxUnmountedPaths: number;
  maxTopInstancePaths: number;
}

function readBoolean(graph: HeapGraph, edge: number): boolean | null {
  const target = graph.edgeTarget(edge);
  // Chrome 156 encodes booleans as shared `native` oddball nodes named `true` / `false` (never strings).
  if (graph.isStringNode(target)) return null;
  const name = graph.nodeNameString(target);
  return name === 'true' ? true : name === 'false' ? false : null;
}

function baseName(file: string): string {
  const clean = file.split(/[?#]/)[0];
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

function readComponentName(graph: HeapGraph, sig: Uint32Array, typeNode: number): { name: string; source: VueInstanceRecord['nameSource'] } {
  const found: (string | null)[] = [null, null, null, null];
  const end = graph.endEdgeIndex(typeNode);
  for (let e = graph.firstEdgeIndex(typeNode); e < end; e++) {
    if (graph.edgeType[e] !== graph.et.property) continue;
    const code = (sig[graph.edgeNameOrIndex[e]] >>> 16) & 0xff;
    if (code === 0) continue;
    const target = graph.edgeTarget(e);
    if (!graph.isStringNode(target)) continue;
    const text = graph.nodeNameString(target);
    if (text) found[code - 1] = text;
  }
  const label = found[0] ?? found[1] ?? found[2];
  if (label) return { name: shortenName(label, 120), source: 'name' };
  if (found[3]) return { name: shortenName(baseName(found[3]), 120), source: 'file' };
  // functional components: the definition is the function itself
  if (graph.nodeType[typeNode] === graph.nt.closure) {
    const fnName = graph.nodeNameString(typeNode);
    if (fnName) return { name: shortenName(fnName, 120), source: 'name' };
  }
  return { name: 'Anonymous', source: 'anonymous' };
}

function analyzeVue(
  graph: HeapGraph,
  dom: DominatorResult,
  flags: Uint8Array,
  instanceConfidence: Map<number, Confidence>,
  scan: ScanResult,
  pathOf: (node: number) => RetainingPath | null,
  caps: VueCaps,
): VueHeapAnalysis {
  const notes: string[] = [];
  const infos: InstanceInfo[] = [];
  const ordinal = new Map<number, number>();

  for (const [node, confidence] of instanceConfidence) {
    let typeNode: number | null = null;
    let unmounted: boolean | null = null;
    let mounted: boolean | null = null;
    let deactivated: boolean | null = null;
    const end = graph.endEdgeIndex(node);
    for (let e = graph.firstEdgeIndex(node); e < end; e++) {
      if (graph.edgeType[e] !== graph.et.property) continue;
      const code = scan.sig[graph.edgeNameOrIndex[e]] & 0xff;
      if (code === CODE_TYPE) typeNode = graph.edgeTarget(e);
      else if (code === CODE_UNMOUNTED) unmounted = readBoolean(graph, e);
      else if (code === CODE_MOUNTED) mounted = readBoolean(graph, e);
      else if (code === CODE_DEACTIVATED) deactivated = readBoolean(graph, e);
    }
    const named = typeNode !== null ? readComponentName(graph, scan.sig, typeNode) : { name: 'Anonymous', source: 'anonymous' as const };
    ordinal.set(node, infos.length);
    infos.push({
      node,
      confidence,
      name: named.name,
      nameSource: named.source,
      typeNode,
      unmounted,
      mounted,
      deactivated,
      retained: dom.retained[node],
      selfFootprint: dom.retained[node],
      dominatedInstances: 0,
      effects: 0,
      detachedDom: 0,
      owner: -1,
    });
  }

  // nearest dominating instance of every node that matters (instances, effects, detached DOM)
  if (infos.length > 0) {
    const { idom, order } = dom;
    const owner = new Int32Array(graph.nodeCount).fill(-1);
    for (let i = 1; i < order.length; i++) {
      const v = order[i];
      const d = idom[v];
      owner[v] = flags[d] & FLAG_INSTANCE ? d : owner[d];
    }
    for (let v = 0; v < graph.nodeCount; v++) {
      const f = flags[v];
      if (f === 0 || owner[v] < 0) continue;
      const info = infos[ordinal.get(owner[v])!];
      if (f & FLAG_EFFECT) info.effects++;
      if (f & FLAG_DETACHED) info.detachedDom++;
    }
    for (const info of infos) {
      let p = owner[info.node];
      info.owner = p;
      if (p < 0) continue;
      infos[ordinal.get(p)!].selfFootprint -= info.retained; // only the nearest instance subtracts: no double counting
      while (p >= 0) {
        infos[ordinal.get(p)!].dominatedInstances++;
        p = owner[p];
      }
    }
  }

  // ---- per-component aggregates (over every instance) ----
  const byName = new Map<string, VueComponentAggregate>();
  const typeSeen = new Map<string, Set<number>>();
  let attributedSize = 0;
  let unmountedRetained = 0;
  for (const info of infos) {
    attributedSize += info.selfFootprint;
    let agg = byName.get(info.name);
    if (!agg) {
      agg = {
        name: info.name,
        typeNodeIds: [],
        instances: 0,
        unmountedRetained: 0,
        active: 0,
        selfFootprint: 0,
        retainedSizeNested: 0,
        avgSelfFootprint: 0,
        effects: 0,
        detachedDom: 0,
        instanceIds: [],
        unmountedIds: [],
      };
      byName.set(info.name, agg);
      typeSeen.set(info.name, new Set());
    }
    agg.instances++;
    agg.selfFootprint += info.selfFootprint;
    agg.retainedSizeNested += info.retained;
    agg.effects += info.effects;
    agg.detachedDom += info.detachedDom;
    const id = graph.nodeId(info.node);
    if (agg.instanceIds!.length < caps.maxComponentIds) agg.instanceIds!.push(id);
    if (info.unmounted === true) {
      agg.unmountedRetained++;
      unmountedRetained++;
      if (agg.unmountedIds!.length < caps.maxComponentIds) agg.unmountedIds!.push(id);
    } else agg.active++;
    if (info.typeNode !== null) {
      const seen = typeSeen.get(info.name)!;
      const typeId = graph.nodeId(info.typeNode);
      if (!seen.has(typeId) && seen.size < MAX_TYPE_IDS) {
        seen.add(typeId);
        agg.typeNodeIds.push(typeId);
      }
    }
  }
  let components = [...byName.values()];
  for (const c of components) c.avgSelfFootprint = c.instances > 0 ? c.selfFootprint / c.instances : 0;
  components.sort((a, b) => b.selfFootprint - a.selfFootprint || b.instances - a.instances);
  if (components.length > MAX_COMPONENTS) {
    notes.push(`Component list truncated to ${MAX_COMPONENTS} of ${components.length} components.`);
    components = components.slice(0, MAX_COMPONENTS);
  }

  // ---- instance records: unmounted first, then largest ----
  const ranked = infos.slice().sort((a, b) => {
    const ua = a.unmounted === true ? 1 : 0;
    const ub = b.unmounted === true ? 1 : 0;
    return ub - ua || b.retained - a.retained;
  });
  const kept = ranked.slice(0, caps.maxInstances);
  const truncated = infos.length > kept.length;
  if (truncated) {
    notes.push(`Instance list truncated to ${kept.length} of ${infos.length} (unmounted instances first, then by retained size); aggregates cover all instances.`);
  }

  const pathFor = new Set<InstanceInfo>();
  ranked.filter((i) => i.unmounted === true).sort((a, b) => b.retained - a.retained).slice(0, caps.maxUnmountedPaths).forEach((i) => pathFor.add(i));
  infos.slice().sort((a, b) => b.retained - a.retained).slice(0, caps.maxTopInstancePaths).forEach((i) => pathFor.add(i));
  const keptSet = new Set(kept);

  const records: VueInstanceRecord[] = kept
    .sort((a, b) => b.retained - a.retained)
    .map((info) => ({
      nodeId: graph.nodeId(info.node),
      name: info.name,
      nameSource: info.nameSource,
      typeNodeId: info.typeNode !== null ? graph.nodeId(info.typeNode) : null,
      unmounted: info.unmounted,
      mounted: info.mounted,
      deactivated: info.deactivated,
      shallowSize: graph.selfSize(info.node),
      retainedSize: info.retained,
      selfFootprint: info.selfFootprint,
      dominatedInstances: info.dominatedInstances,
      effects: info.effects,
      detachedDom: info.detachedDom,
      path: pathFor.has(info) && keptSet.has(info) ? pathOf(info.node) : null,
      confidence: info.confidence,
    }));

  const instanceIds = infos.slice(0, caps.maxInstanceIds).map((i) => graph.nodeId(i.node));
  if (infos.length > caps.maxInstanceIds) notes.push(`instanceIds capped at ${caps.maxInstanceIds}.`);
  if (scan.unreachableInstances > 0) {
    notes.push(`${scan.unreachableInstances} instance(s) reachable only through weak references were ignored (pending garbage collection).`);
  }
  if (infos.some((i) => i.unmounted === null)) notes.push('Some instances have no readable `isUnmounted` flag.');
  if (infos.some((i) => i.confidence !== 'high')) notes.push('Some instances matched the property signature only partially (confidence medium/low).');

  return {
    detected: infos.length > 0,
    method: VUE_DETECTION_METHOD,
    instances: records,
    components,
    totalInstances: infos.length,
    unmountedRetained,
    reactiveEffects: scan.reactiveEffects,
    attributedSize,
    instanceIds,
    truncated,
    notes,
  };
}

// ---- detached DOM ----------------------------------------------------------------------------------------------------
function analyzeDetached(
  graph: HeapGraph,
  dom: DominatorResult,
  flags: Uint8Array,
  pathOf: (node: number) => RetainingPath | null,
  caps: { maxDetachedTop: number; maxDetachedPaths: number; maxDetachedIds: number },
): DetachedAnalysis {
  const nodes: number[] = [];
  let totalSelfSize = 0;
  for (let v = 0; v < graph.nodeCount; v++) {
    if (flags[v] & FLAG_DETACHED) {
      nodes.push(v);
      totalSelfSize += graph.selfSize(v);
    }
  }
  const byRetained = nodes.slice().sort((a, b) => dom.retained[b] - dom.retained[a]);
  const top: DetachedNodeRecord[] = byRetained.slice(0, caps.maxDetachedTop).map((node, i) => ({
    nodeId: graph.nodeId(node),
    name: nodeLabel(graph, node),
    selfSize: graph.selfSize(node),
    retainedSize: dom.retained[node],
    path: i < caps.maxDetachedPaths ? pathOf(node) : null,
  }));
  return {
    count: nodes.length,
    totalSelfSize,
    top,
    usedDetachednessField: graph.nodeDetachedness !== null,
    ids: nodes.slice(0, caps.maxDetachedIds).map((v) => graph.nodeId(v)),
  };
}
