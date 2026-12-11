import { HeapSnapshotLoader, type HeapGraph } from '../../../src/analysis/heap';
import { INSTANCE_CORE, INSTANCE_SECONDARY } from '../../../src/analysis/heap/signatures';

/** Builds V8-format heap snapshot JSON (Chrome 156 field layout) from a readable node description. */

export interface FxEdge {
  to: string;
  type?: string;
  name?: string | number;
}

export interface FxNode {
  key: string;
  type?: string;
  name?: string;
  size?: number;
  id?: number;
  detached?: 0 | 1 | 2;
  edges?: FxEdge[];
}

export interface BuildOptions {
  /** Emit the `detachedness` field (default true). */
  detachedness?: boolean;
  /** Emit an extra `trace_node_id` field before `detachedness`, like older Chrome versions. */
  traceNodeId?: boolean;
  /** Escape every non-ASCII character as `\uXXXX`. */
  escapeUnicode?: boolean;
  /** Pretty-print with newlines / indentation and put `strings` before the numeric tables. */
  pretty?: boolean;
}

export const NODE_TYPES = [
  'hidden',
  'array',
  'string',
  'object',
  'code',
  'closure',
  'regexp',
  'number',
  'native',
  'synthetic',
  'concatenated string',
  'sliced string',
  'symbol',
  'bigint',
  'object shape',
];
export const EDGE_TYPES = ['context', 'element', 'property', 'internal', 'hidden', 'shortcut', 'weak'];

export const n = (key: string, props: Omit<FxNode, 'key'> = {}): FxNode => ({ key, ...props });
export const e = (to: string, type = 'property', name?: string | number): FxEdge => ({ to, type, name });
/** Property edges `{ a: 'x', b: 'y' }` → `[prop a → x, prop b → y]`. */
export const props = (map: Record<string, string>): FxEdge[] => Object.entries(map).map(([name, to]) => e(to, 'property', name));

export function buildSnapshotText(nodes: FxNode[], opts: BuildOptions = {}): string {
  const withDetached = opts.detachedness ?? true;
  const index = new Map<string, number>();
  nodes.forEach((node, i) => {
    if (index.has(node.key)) throw new Error(`duplicate fixture node ${node.key}`);
    index.set(node.key, i);
  });
  const strings: string[] = [];
  const stringIndex = new Map<string, number>();
  const str = (s: string): number => {
    let i = stringIndex.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      stringIndex.set(s, i);
    }
    return i;
  };
  str(''); // V8 keeps the empty string first

  const nodeFields = ['type', 'name', 'id', 'self_size', 'edge_count'];
  if (opts.traceNodeId) nodeFields.push('trace_node_id');
  if (withDetached) nodeFields.push('detachedness');
  const nodeArr: number[] = [];
  const edgeArr: number[] = [];
  nodes.forEach((node, i) => {
    const typeIdx = NODE_TYPES.indexOf(node.type ?? 'object');
    if (typeIdx < 0) throw new Error(`unknown node type ${node.type}`);
    const row = [typeIdx, str(node.name ?? node.key), node.id ?? 1 + i * 2, node.size ?? 10, node.edges?.length ?? 0];
    if (opts.traceNodeId) row.push(0);
    if (withDetached) row.push(node.detached ?? 0);
    nodeArr.push(...row);
    for (const edge of node.edges ?? []) {
      const target = index.get(edge.to);
      if (target === undefined) throw new Error(`edge from ${node.key} to unknown node ${edge.to}`);
      const typeName = edge.type ?? 'property';
      const edgeType = EDGE_TYPES.indexOf(typeName);
      if (edgeType < 0) throw new Error(`unknown edge type ${typeName}`);
      const indexed = typeName === 'element' || typeName === 'hidden';
      const name = indexed ? Number(edge.name ?? 0) : str(String(edge.name ?? ''));
      edgeArr.push(edgeType, name, target * nodeFields.length);
    }
  });

  const header = {
    snapshot: {
      meta: {
        node_fields: nodeFields,
        node_types: [NODE_TYPES, 'string', 'number', 'number', 'number', ...(opts.traceNodeId ? ['number'] : []), ...(withDetached ? ['number'] : [])],
        edge_fields: ['type', 'name_or_index', 'to_node'],
        edge_types: [EDGE_TYPES, 'string_or_number', 'node'],
        trace_function_info_fields: ['function_id', 'name', 'script_name', 'script_id', 'line', 'column'],
        trace_node_fields: ['id', 'function_info_index', 'count', 'size', 'children'],
        sample_fields: ['timestamp_us', 'last_assigned_id'],
        location_fields: ['object_index', 'script_id', 'line', 'column'],
      },
      node_count: nodes.length,
      edge_count: edgeArr.length / 3,
      trace_function_count: 0,
      extra_native_bytes: 0,
    },
  };
  let stringsJson = JSON.stringify(strings);
  if (opts.escapeUnicode) {
    stringsJson = stringsJson.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  }
  if (opts.pretty) {
    return [
      '{',
      `  "snapshot": ${JSON.stringify(header.snapshot, null, 2)},`,
      `  "trace_function_infos": [ ],`,
      `  "nodes": [ ${nodeArr.join(' ,\n    ')} ],`,
      `  "edges": [\n    ${edgeArr.join(',\n    ')}\n  ],`,
      `  "trace_tree": [[1, 2, [3]], "x\\"y]"],`,
      `  "samples": [],`,
      `  "locations": [],`,
      `  "strings": ${stringsJson.replace(/","/g, '",\n    "')}`,
      '}',
    ].join('\n');
  }
  return (
    `{"snapshot":${JSON.stringify(header.snapshot)},"nodes":[${nodeArr.join(',')}],"edges":[${edgeArr.join(',')}],` +
    `"trace_function_infos":[],"trace_tree":[],"samples":[],"locations":[],"strings":${stringsJson}}`
  );
}

export function loadText(text: string, chunkSize = Infinity): HeapGraph {
  const loader = new HeapSnapshotLoader();
  if (!Number.isFinite(chunkSize)) loader.push(text);
  else for (let i = 0; i < text.length; i += chunkSize) loader.push(text.slice(i, i + chunkSize));
  return loader.finish();
}

export function buildGraph(nodes: FxNode[], opts?: BuildOptions): HeapGraph {
  return loadText(buildSnapshotText(nodes, opts));
}

/** Minimal rooted graph: `root → (GC roots) → first of ...children` is built by the caller; this adds the root pair. */
export function withRoots(...rest: FxNode[]): FxNode[] {
  return [n('root', { type: 'synthetic', name: '', size: 0, edges: [e('gc', 'element', 1)] }), n('gc', { type: 'synthetic', name: '(GC roots)', size: 0 }), ...rest];
}

/** Shared oddballs referenced by `vueInstance` nodes (Chrome 156: `native` nodes named true / false / null). */
export function oddballs(): FxNode[] {
  return [n('true', { type: 'native', size: 0 }), n('false', { type: 'native', size: 0 }), n('null', { type: 'native', size: 0 })];
}

export interface VueFixtureOptions {
  name?: string | null;
  unmounted?: boolean;
  mounted?: boolean;
  /** Properties to leave out (simulates a lookalike object). */
  omit?: string[];
  nameProp?: 'name' | '__name' | 'displayName';
  file?: string;
  /** Share the component definition between instances. */
  typeKey?: string;
  size?: number;
  extraEdges?: FxEdge[];
}

/** Nodes of a fake component instance `${key}` (+ its definition and name string). Needs `oddballs()` and node `child`. */
export function vueInstance(key: string, o: VueFixtureOptions = {}): FxNode[] {
  const omit = new Set(o.omit ?? []);
  const typeKey = o.typeKey ?? `${key}:type`;
  const edges: FxEdge[] = [];
  const all = [...INSTANCE_CORE, ...INSTANCE_SECONDARY];
  for (const name of all) {
    if (omit.has(name)) continue;
    let to = 'null';
    if (name === 'isUnmounted') to = o.unmounted ? 'true' : 'false';
    else if (name === 'isMounted') to = o.mounted === false ? 'false' : 'true';
    else if (name === 'isDeactivated') to = 'false';
    else if (name === 'type') to = typeKey;
    edges.push(e(to, 'property', name));
  }
  edges.push(...(o.extraEdges ?? []));
  const out: FxNode[] = [n(key, { name: 'Object', size: o.size ?? 244, edges })];
  if (!o.typeKey) {
    const typeEdges: FxEdge[] = [];
    if (o.name !== null && o.name !== undefined) {
      typeEdges.push(e(`${typeKey}:str`, 'property', o.nameProp ?? 'name'));
      out.push(n(`${typeKey}:str`, { type: 'string', name: o.name, size: 24 }));
    }
    if (o.file) {
      typeEdges.push(e(`${typeKey}:file`, 'property', '__file'));
      out.push(n(`${typeKey}:file`, { type: 'string', name: o.file, size: 40 }));
    }
    out.push(n(typeKey, { name: 'Object', size: 40, edges: typeEdges }));
  }
  return out;
}
