/**
 * Typed-array representation of a V8 heap snapshot. No per-node / per-edge JS objects are created:
 * every accessor works on indices (node index = position in the snapshot's node table, edge index = position
 * in the global edge table, edges of a node are contiguous starting at `firstEdge[node]`).
 */

export interface HeapGraphInit {
  nodeTypeNames: string[];
  edgeTypeNames: string[];
  nodeType: Uint8Array;
  /** Index into `strings`. */
  nodeName: Uint32Array;
  nodeId: Float64Array;
  nodeSelfSize: Uint32Array;
  /** `null` when the snapshot has no `detachedness` field (older Chrome versions). */
  nodeDetachedness: Uint8Array | null;
  /** `nodeCount + 1` entries: first edge of each node, last entry = edge count. */
  firstEdge: Uint32Array;
  edgeType: Uint8Array;
  /** String index for named edge types, plain index for `element` / `hidden` edges. */
  edgeNameOrIndex: Uint32Array;
  /** Node index (not the raw byte-offset V8 writes). */
  edgeTo: Uint32Array;
  strings: string[];
}

export interface Retainer {
  from: number;
  edge: number;
}

export const ROOT_NODE = 0;

function typeIndex(names: string[], name: string): number {
  return names.indexOf(name);
}

export class HeapGraph {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly strings: string[];
  readonly nodeTypeNames: string[];
  readonly edgeTypeNames: string[];
  readonly nodeType: Uint8Array;
  readonly nodeName: Uint32Array;
  readonly nodeIds: Float64Array;
  readonly nodeSelfSize: Uint32Array;
  readonly nodeDetachedness: Uint8Array | null;
  readonly firstEdge: Uint32Array;
  readonly edgeType: Uint8Array;
  readonly edgeNameOrIndex: Uint32Array;
  readonly edgeTo: Uint32Array;
  readonly rootIndex = ROOT_NODE;

  /** Node type codes (-1 when the snapshot does not declare the type). */
  readonly nt: Readonly<Record<NodeTypeKey, number>>;
  /** Edge type codes (-1 when the snapshot does not declare the type). */
  readonly et: Readonly<Record<EdgeTypeKey, number>>;

  private retainerOffsets: Uint32Array | null = null;
  private retainerEdges: Uint32Array | null = null;

  constructor(init: HeapGraphInit) {
    this.strings = init.strings;
    this.nodeTypeNames = init.nodeTypeNames;
    this.edgeTypeNames = init.edgeTypeNames;
    this.nodeType = init.nodeType;
    this.nodeName = init.nodeName;
    this.nodeIds = init.nodeId;
    this.nodeSelfSize = init.nodeSelfSize;
    this.nodeDetachedness = init.nodeDetachedness;
    this.firstEdge = init.firstEdge;
    this.edgeType = init.edgeType;
    this.edgeNameOrIndex = init.edgeNameOrIndex;
    this.edgeTo = init.edgeTo;
    this.nodeCount = init.nodeType.length;
    this.edgeCount = init.edgeType.length;
    const n = init.nodeTypeNames;
    const e = init.edgeTypeNames;
    this.nt = {
      hidden: typeIndex(n, 'hidden'),
      array: typeIndex(n, 'array'),
      string: typeIndex(n, 'string'),
      object: typeIndex(n, 'object'),
      code: typeIndex(n, 'code'),
      closure: typeIndex(n, 'closure'),
      regexp: typeIndex(n, 'regexp'),
      number: typeIndex(n, 'number'),
      native: typeIndex(n, 'native'),
      synthetic: typeIndex(n, 'synthetic'),
      concatenatedString: typeIndex(n, 'concatenated string'),
      slicedString: typeIndex(n, 'sliced string'),
      symbol: typeIndex(n, 'symbol'),
      bigint: typeIndex(n, 'bigint'),
      objectShape: typeIndex(n, 'object shape'),
    };
    this.et = {
      context: typeIndex(e, 'context'),
      element: typeIndex(e, 'element'),
      property: typeIndex(e, 'property'),
      internal: typeIndex(e, 'internal'),
      hidden: typeIndex(e, 'hidden'),
      shortcut: typeIndex(e, 'shortcut'),
      weak: typeIndex(e, 'weak'),
    };
  }

  // ---- nodes -------------------------------------------------------------------------------------------------
  nodeTypeName(node: number): string {
    return this.nodeTypeNames[this.nodeType[node]] ?? 'unknown';
  }

  nodeNameString(node: number): string {
    return this.strings[this.nodeName[node]] ?? '';
  }

  nodeId(node: number): number {
    return this.nodeIds[node];
  }

  selfSize(node: number): number {
    return this.nodeSelfSize[node];
  }

  edgeCountOf(node: number): number {
    return this.firstEdge[node + 1] - this.firstEdge[node];
  }

  /** `undefined` when the snapshot has no detachedness field; otherwise 0 = unknown, 1 = attached, 2 = detached. */
  detachedness(node: number): number | undefined {
    return this.nodeDetachedness ? this.nodeDetachedness[node] : undefined;
  }

  isStringNode(node: number): boolean {
    const t = this.nodeType[node];
    return t === this.nt.string || t === this.nt.concatenatedString || t === this.nt.slicedString;
  }

  // ---- edges -------------------------------------------------------------------------------------------------
  firstEdgeIndex(node: number): number {
    return this.firstEdge[node];
  }

  /** Exclusive end of the edges of `node`. */
  endEdgeIndex(node: number): number {
    return this.firstEdge[node + 1];
  }

  *edgesOf(node: number): IterableIterator<number> {
    const end = this.firstEdge[node + 1];
    for (let e = this.firstEdge[node]; e < end; e++) yield e;
  }

  edgeTypeName(edge: number): string {
    return this.edgeTypeNames[this.edgeType[edge]] ?? 'unknown';
  }

  /** `element` and `hidden` edges are numbered; every other edge type has a string name. */
  edgeHasIndexName(edge: number): boolean {
    const t = this.edgeType[edge];
    return t === this.et.element || t === this.et.hidden;
  }

  /** Edge name as shown by DevTools: property name, or the element/hidden index as a string. */
  edgeName(edge: number): string {
    return this.edgeHasIndexName(edge) ? String(this.edgeNameOrIndex[edge]) : (this.strings[this.edgeNameOrIndex[edge]] ?? '');
  }

  /** String index of a named edge, `-1` for numbered edges. */
  edgeNameStringIndex(edge: number): number {
    return this.edgeHasIndexName(edge) ? -1 : this.edgeNameOrIndex[edge];
  }

  edgeTarget(edge: number): number {
    return this.edgeTo[edge];
  }

  /** Node that owns `edge` (binary search over `firstEdge`). */
  edgeSource(edge: number): number {
    let lo = 0;
    let hi = this.nodeCount - 1;
    const fe = this.firstEdge;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (fe[mid] <= edge) lo = mid;
      else hi = mid - 1;
    }
    // Upper bound: the last node with `firstEdge <= edge` is the one with a non-empty range containing it.
    return lo;
  }

  /** Weak edges never keep their target alive; shortcut edges are only essential when they leave the root (DevTools). */
  isEssentialEdge(source: number, edge: number): boolean {
    const t = this.edgeType[edge];
    return t !== this.et.weak && (t !== this.et.shortcut || source === ROOT_NODE);
  }

  // ---- retainers (built lazily, one CSR index for the whole graph) ----------------------------------------------
  private ensureRetainerIndex(): void {
    if (this.retainerOffsets) return;
    const n = this.nodeCount;
    const offsets = new Uint32Array(n + 1);
    for (let e = 0; e < this.edgeCount; e++) offsets[this.edgeTo[e] + 1]++;
    for (let i = 0; i < n; i++) offsets[i + 1] += offsets[i];
    const fill = offsets.slice(0, n);
    const edges = new Uint32Array(this.edgeCount);
    for (let e = 0; e < this.edgeCount; e++) edges[fill[this.edgeTo[e]]++] = e;
    this.retainerOffsets = offsets;
    this.retainerEdges = edges;
  }

  /** Edge indices pointing at `node` (all edge types, including weak). */
  retainerEdgeIndices(node: number): Uint32Array {
    this.ensureRetainerIndex();
    return this.retainerEdges!.subarray(this.retainerOffsets![node], this.retainerOffsets![node + 1]);
  }

  retainers(node: number): Retainer[] {
    const out: Retainer[] = [];
    for (const edge of this.retainerEdgeIndices(node)) out.push({ from: this.edgeSource(edge), edge });
    return out;
  }
}

export type NodeTypeKey =
  | 'hidden'
  | 'array'
  | 'string'
  | 'object'
  | 'code'
  | 'closure'
  | 'regexp'
  | 'number'
  | 'native'
  | 'synthetic'
  | 'concatenatedString'
  | 'slicedString'
  | 'symbol'
  | 'bigint'
  | 'objectShape';

export type EdgeTypeKey = 'context' | 'element' | 'property' | 'internal' | 'hidden' | 'shortcut' | 'weak';
