import { HeapGraph } from './graph';

/**
 * Incremental parser for the JSON that `HeapProfiler.takeHeapSnapshot` streams as `addHeapSnapshotChunk` events.
 *
 * Chunk boundaries may fall anywhere (inside numbers, strings, escapes, surrogate pairs). The `snapshot` header is
 * parsed with `JSON.parse` on its own substring, `nodes` / `edges` are decoded number by number straight into
 * preallocated typed arrays sized from the header, and `strings` is decoded with a small state machine. Unknown
 * top-level keys (`trace_tree`, `samples`, `locations`, `scopes`, …) are skipped. Field layouts come from `meta`.
 */

const enum S {
  Begin,
  KeyOrEnd,
  Key,
  Colon,
  Value,
  AfterValue,
  Header,
  Numbers,
  StrBetween,
  StrIn,
  StrEsc,
  StrUnicode,
  Skip,
  SkipScalar,
  Done,
}

const STATE_LABEL: Record<number, string> = {
  [S.Begin]: 'before the opening brace',
  [S.KeyOrEnd]: 'between top-level properties',
  [S.Key]: 'inside a top-level key',
  [S.Colon]: 'after a top-level key',
  [S.Value]: 'before a top-level value',
  [S.AfterValue]: 'after a top-level value',
  [S.Header]: 'inside the "snapshot" header',
  [S.Numbers]: 'inside the "nodes"/"edges" arrays',
  [S.StrBetween]: 'inside the "strings" array',
  [S.StrIn]: 'inside a string of the "strings" array',
  [S.StrEsc]: 'inside an escape sequence of the "strings" array',
  [S.StrUnicode]: 'inside a \\u escape sequence of the "strings" array',
  [S.Skip]: 'inside an ignored section',
  [S.SkipScalar]: 'inside an ignored value',
};

// Destination codes of the node / edge fields.
const N_IGNORE = 0;
const N_TYPE = 1;
const N_NAME = 2;
const N_ID = 3;
const N_SELF = 4;
const N_EDGES = 5;
const N_DETACH = 6;
const E_IGNORE = 0;
const E_TYPE = 1;
const E_NAME = 2;
const E_TO = 3;

const CH_TAB = 9;
const CH_LF = 10;
const CH_CR = 13;
const CH_SPACE = 32;
const CH_QUOTE = 34;
const CH_COMMA = 44;
const CH_0 = 48;
const CH_9 = 57;
const CH_COLON = 58;
const CH_LBRACKET = 91;
const CH_BACKSLASH = 92;
const CH_RBRACKET = 93;
const CH_LBRACE = 123;
const CH_RBRACE = 125;

interface SnapshotHeader {
  snapshot?: {
    meta?: {
      node_fields?: string[];
      node_types?: unknown[];
      edge_fields?: string[];
      edge_types?: unknown[];
    };
    node_count?: number;
    edge_count?: number;
  };
}

export class HeapSnapshotLoader {
  private state: S = S.Begin;
  private key = '';
  private currentKey = '';
  private seen = { snapshot: false, nodes: false, edges: false, strings: false };

  // header collection
  private headerParts: string[] = [];
  private headerDepth = 0;
  private headerInStr = false;
  private headerEsc = false;

  // layout
  private nodeFields = 0;
  private edgeFields = 0;
  private nodeCount = 0;
  private edgeCount = 0;
  private nodeFieldCode: Uint8Array = new Uint8Array(0);
  private edgeFieldCode: Uint8Array = new Uint8Array(0);
  private nodeTypeNames: string[] = [];
  private edgeTypeNames: string[] = [];
  private hasDetachedness = false;

  // output arrays
  private nodeType: Uint8Array = new Uint8Array(0);
  private nodeName: Uint32Array = new Uint32Array(0);
  private nodeId: Float64Array = new Float64Array(0);
  private nodeSelf: Uint32Array = new Uint32Array(0);
  private nodeDetach: Uint8Array | null = null;
  private nodeEdgeCount: Uint32Array = new Uint32Array(0);
  private edgeType: Uint8Array = new Uint8Array(0);
  private edgeName: Uint32Array = new Uint32Array(0);
  private edgeTo: Uint32Array = new Uint32Array(0);
  private strings: string[] = [];

  // number-array state
  private numbersAreNodes = true;
  private acc = 0;
  private inNum = false;
  private field = 0;
  private row = 0;
  private nodesDone = 0;
  private edgesDone = 0;

  // string state
  private cur = '';
  private uniCode = 0;
  private uniCount = 0;

  // skip state
  private skipDepth = 0;
  private skipInStr = false;
  private skipEsc = false;

  private finished = false;

  /** Approximate completion (0..1), based on the decoded node/edge count; strings count for the last 5%. */
  get progress(): number {
    if (this.finished || this.state === S.Done) return 1;
    const total = this.nodeCount * this.nodeFields + this.edgeCount * this.edgeFields;
    if (total === 0) return 0;
    const done = this.nodesDone + this.edgesDone;
    return Math.min(0.95, (done / total) * 0.95);
  }

  push(chunk: string): void {
    if (this.finished) throw new Error('HeapSnapshotLoader: push() called after finish()');
    const n = chunk.length;
    let i = 0;
    while (i < n) {
      switch (this.state) {
        case S.Done: {
          const c = chunk.charCodeAt(i);
          if (c === CH_SPACE || c === CH_LF || c === CH_CR || c === CH_TAB || c === 0xfeff) {
            i++;
            break;
          }
          throw this.syntax('unexpected data after the end of the snapshot object', chunk, i);
        }
        case S.Begin: {
          const c = chunk.charCodeAt(i);
          if (isWs(c) || c === 0xfeff) i++;
          else if (c === CH_LBRACE) {
            this.state = S.KeyOrEnd;
            i++;
          } else throw this.syntax('a heap snapshot must be a JSON object', chunk, i);
          break;
        }
        case S.KeyOrEnd: {
          const c = chunk.charCodeAt(i);
          if (isWs(c) || c === CH_COMMA) i++;
          else if (c === CH_QUOTE) {
            this.key = '';
            this.state = S.Key;
            i++;
          } else if (c === CH_RBRACE) {
            this.state = S.Done;
            i++;
          } else throw this.syntax('expected a property name', chunk, i);
          break;
        }
        case S.Key: {
          const start = i;
          while (i < n) {
            const c = chunk.charCodeAt(i);
            if (c === CH_QUOTE || c === CH_BACKSLASH) break;
            i++;
          }
          this.key += chunk.slice(start, i);
          if (i < n) {
            if (chunk.charCodeAt(i) === CH_BACKSLASH) throw this.syntax('escapes in top-level keys are not supported', chunk, i);
            this.currentKey = this.key;
            this.state = S.Colon;
            i++;
          }
          break;
        }
        case S.Colon: {
          const c = chunk.charCodeAt(i);
          if (isWs(c)) i++;
          else if (c === CH_COLON) {
            this.state = S.Value;
            i++;
          } else throw this.syntax('expected ":" after a property name', chunk, i);
          break;
        }
        case S.Value:
          i = this.beginValue(chunk, i);
          break;
        case S.AfterValue: {
          const c = chunk.charCodeAt(i);
          if (isWs(c)) i++;
          else if (c === CH_COMMA) {
            this.state = S.KeyOrEnd;
            i++;
          } else if (c === CH_RBRACE) {
            this.state = S.Done;
            i++;
          } else throw this.syntax('expected "," or "}"', chunk, i);
          break;
        }
        case S.Header:
          i = this.scanHeader(chunk, i);
          break;
        case S.Numbers:
          i = this.scanNumbers(chunk, i);
          break;
        case S.StrBetween: {
          const c = chunk.charCodeAt(i);
          if (isWs(c) || c === CH_COMMA) i++;
          else if (c === CH_QUOTE) {
            this.cur = '';
            this.state = S.StrIn;
            i++;
          } else if (c === CH_RBRACKET) {
            this.seen.strings = true;
            this.state = S.AfterValue;
            i++;
          } else throw this.syntax('expected a string in the "strings" array', chunk, i);
          break;
        }
        case S.StrIn: {
          const start = i;
          while (i < n) {
            const c = chunk.charCodeAt(i);
            if (c === CH_QUOTE || c === CH_BACKSLASH) break;
            i++;
          }
          if (i > start) this.cur += chunk.slice(start, i);
          if (i < n) {
            if (chunk.charCodeAt(i) === CH_QUOTE) {
              this.strings.push(this.cur);
              this.cur = '';
              this.state = S.StrBetween;
            } else this.state = S.StrEsc;
            i++;
          }
          break;
        }
        case S.StrEsc: {
          const c = chunk.charCodeAt(i);
          i++;
          switch (c) {
            case CH_QUOTE:
              this.cur += '"';
              this.state = S.StrIn;
              break;
            case CH_BACKSLASH:
              this.cur += '\\';
              this.state = S.StrIn;
              break;
            case 47: // /
              this.cur += '/';
              this.state = S.StrIn;
              break;
            case 98: // b
              this.cur += '\b';
              this.state = S.StrIn;
              break;
            case 102: // f
              this.cur += '\f';
              this.state = S.StrIn;
              break;
            case 110: // n
              this.cur += '\n';
              this.state = S.StrIn;
              break;
            case 114: // r
              this.cur += '\r';
              this.state = S.StrIn;
              break;
            case 116: // t
              this.cur += '\t';
              this.state = S.StrIn;
              break;
            case 117: // u
              this.uniCode = 0;
              this.uniCount = 0;
              this.state = S.StrUnicode;
              break;
            default:
              throw this.syntax('invalid escape sequence in a string', chunk, i - 1);
          }
          break;
        }
        case S.StrUnicode: {
          const c = chunk.charCodeAt(i);
          let d: number;
          if (c >= 48 && c <= 57) d = c - 48;
          else if (c >= 97 && c <= 102) d = c - 87;
          else if (c >= 65 && c <= 70) d = c - 55;
          else throw this.syntax('invalid \\u escape sequence in a string', chunk, i);
          this.uniCode = (this.uniCode << 4) | d;
          i++;
          if (++this.uniCount === 4) {
            this.cur += String.fromCharCode(this.uniCode);
            this.state = S.StrIn;
          }
          break;
        }
        case S.Skip:
          i = this.scanSkip(chunk, i);
          break;
        case S.SkipScalar: {
          const c = chunk.charCodeAt(i);
          if (c === CH_COMMA || c === CH_RBRACE || isWs(c)) this.state = S.AfterValue;
          else i++;
          break;
        }
      }
    }
  }

  finish(): HeapGraph {
    if (this.finished) throw new Error('HeapSnapshotLoader: finish() called twice');
    if (this.state !== S.Done) {
      throw new Error(`Truncated or malformed heap snapshot: input ended ${STATE_LABEL[this.state] ?? 'unexpectedly'}`);
    }
    const missing = (['snapshot', 'nodes', 'edges', 'strings'] as const).filter((k) => !this.seen[k]);
    if (missing.length) throw new Error(`Malformed heap snapshot: missing ${missing.map((k) => `"${k}"`).join(', ')}`);

    const n = this.nodeCount;
    const firstEdge = new Uint32Array(n + 1);
    let total = 0;
    for (let i = 0; i < n; i++) {
      firstEdge[i] = total;
      total += this.nodeEdgeCount[i];
    }
    firstEdge[n] = total;
    if (total !== this.edgeCount) {
      throw new Error(`Malformed heap snapshot: nodes declare ${total} edges but the header announces ${this.edgeCount}`);
    }
    const graph = new HeapGraph({
      nodeTypeNames: this.nodeTypeNames,
      edgeTypeNames: this.edgeTypeNames,
      nodeType: this.nodeType,
      nodeName: this.nodeName,
      nodeId: this.nodeId,
      nodeSelfSize: this.nodeSelf,
      nodeDetachedness: this.nodeDetach,
      firstEdge,
      edgeType: this.edgeType,
      edgeNameOrIndex: this.edgeName,
      edgeTo: this.edgeTo,
      strings: this.strings,
    });
    this.finished = true;
    this.release();
    return graph;
  }

  private release(): void {
    this.nodeType = new Uint8Array(0);
    this.nodeName = new Uint32Array(0);
    this.nodeId = new Float64Array(0);
    this.nodeSelf = new Uint32Array(0);
    this.nodeDetach = null;
    this.nodeEdgeCount = new Uint32Array(0);
    this.edgeType = new Uint8Array(0);
    this.edgeName = new Uint32Array(0);
    this.edgeTo = new Uint32Array(0);
    this.strings = [];
    this.headerParts = [];
  }

  private beginValue(chunk: string, i: number): number {
    const c = chunk.charCodeAt(i);
    if (isWs(c)) return i + 1;
    const key = this.currentKey;
    if (key === 'snapshot') {
      if (c !== CH_LBRACE) throw this.syntax('"snapshot" must be an object', chunk, i);
      this.headerParts = [];
      this.headerDepth = 0;
      this.headerInStr = false;
      this.headerEsc = false;
      this.state = S.Header;
      return i; // the opening brace is part of the header text
    }
    if (key === 'nodes' || key === 'edges') {
      if (!this.seen.snapshot) throw this.syntax(`"${key}" appears before the "snapshot" header`, chunk, i);
      if (c !== CH_LBRACKET) throw this.syntax(`"${key}" must be an array`, chunk, i);
      this.numbersAreNodes = key === 'nodes';
      this.acc = 0;
      this.inNum = false;
      this.field = 0;
      this.row = 0;
      this.state = S.Numbers;
      return i + 1;
    }
    if (key === 'strings') {
      if (c !== CH_LBRACKET) throw this.syntax('"strings" must be an array', chunk, i);
      this.strings = [];
      this.state = S.StrBetween;
      return i + 1;
    }
    if (c === CH_LBRACE || c === CH_LBRACKET) {
      this.skipDepth = 1;
      this.skipInStr = false;
      this.skipEsc = false;
      this.state = S.Skip;
      return i + 1;
    }
    if (c === CH_QUOTE) {
      this.skipDepth = 0;
      this.skipInStr = true;
      this.skipEsc = false;
      this.state = S.Skip;
      return i + 1;
    }
    this.state = S.SkipScalar;
    return i;
  }

  private scanSkip(chunk: string, i: number): number {
    const n = chunk.length;
    while (i < n) {
      const c = chunk.charCodeAt(i++);
      if (this.skipInStr) {
        if (this.skipEsc) this.skipEsc = false;
        else if (c === CH_BACKSLASH) this.skipEsc = true;
        else if (c === CH_QUOTE) {
          this.skipInStr = false;
          if (this.skipDepth === 0) {
            this.state = S.AfterValue;
            return i;
          }
        }
      } else if (c === CH_QUOTE) this.skipInStr = true;
      else if (c === CH_LBRACE || c === CH_LBRACKET) this.skipDepth++;
      else if (c === CH_RBRACE || c === CH_RBRACKET) {
        if (--this.skipDepth === 0) {
          this.state = S.AfterValue;
          return i;
        }
      }
    }
    return i;
  }

  private scanHeader(chunk: string, i: number): number {
    const n = chunk.length;
    const start = i;
    while (i < n) {
      const c = chunk.charCodeAt(i++);
      if (this.headerInStr) {
        if (this.headerEsc) this.headerEsc = false;
        else if (c === CH_BACKSLASH) this.headerEsc = true;
        else if (c === CH_QUOTE) this.headerInStr = false;
      } else if (c === CH_QUOTE) this.headerInStr = true;
      else if (c === CH_LBRACE) this.headerDepth++;
      else if (c === CH_RBRACE && --this.headerDepth === 0) {
        this.headerParts.push(chunk.slice(start, i));
        this.parseHeader();
        this.state = S.AfterValue;
        return i;
      }
    }
    this.headerParts.push(chunk.slice(start, n));
    return n;
  }

  private parseHeader(): void {
    let parsed: SnapshotHeader['snapshot'];
    try {
      parsed = (JSON.parse(`{"snapshot":${this.headerParts.join('')}}`) as SnapshotHeader).snapshot;
    } catch (e) {
      throw new Error(`Malformed heap snapshot: the "snapshot" header is not valid JSON (${(e as Error).message})`);
    }
    this.headerParts = [];
    const meta = parsed?.meta;
    if (!parsed || !meta || !Array.isArray(meta.node_fields) || !Array.isArray(meta.edge_fields)) {
      throw new Error('Malformed heap snapshot: "snapshot.meta.node_fields" / "edge_fields" are missing');
    }
    if (!Number.isInteger(parsed.node_count) || !Number.isInteger(parsed.edge_count)) {
      throw new Error('Malformed heap snapshot: "snapshot.node_count" / "edge_count" are missing');
    }
    const nodeTypeNames = Array.isArray(meta.node_types?.[0]) ? (meta.node_types![0] as string[]) : null;
    const edgeTypeNames = Array.isArray(meta.edge_types?.[0]) ? (meta.edge_types![0] as string[]) : null;
    if (!nodeTypeNames || !edgeTypeNames) throw new Error('Malformed heap snapshot: "meta.node_types" / "edge_types" are missing');

    this.nodeTypeNames = nodeTypeNames;
    this.edgeTypeNames = edgeTypeNames;
    this.nodeFields = meta.node_fields.length;
    this.edgeFields = meta.edge_fields.length;
    this.nodeCount = parsed.node_count!;
    this.edgeCount = parsed.edge_count!;
    if (this.nodeCount < 1) throw new Error('Malformed heap snapshot: the snapshot has no nodes');

    const nodeCode = new Uint8Array(this.nodeFields);
    meta.node_fields.forEach((f, idx) => {
      nodeCode[idx] =
        f === 'type' ? N_TYPE : f === 'name' ? N_NAME : f === 'id' ? N_ID : f === 'self_size' ? N_SELF : f === 'edge_count' ? N_EDGES : f === 'detachedness' ? N_DETACH : N_IGNORE;
    });
    const edgeCode = new Uint8Array(this.edgeFields);
    meta.edge_fields.forEach((f, idx) => {
      edgeCode[idx] = f === 'type' ? E_TYPE : f === 'name_or_index' ? E_NAME : f === 'to_node' ? E_TO : E_IGNORE;
    });
    for (const [label, code, fields, required] of [
      ['node', nodeCode, meta.node_fields, [N_TYPE, N_NAME, N_ID, N_SELF, N_EDGES]],
      ['edge', edgeCode, meta.edge_fields, [E_TYPE, E_NAME, E_TO]],
    ] as const) {
      for (const r of required) {
        if (!code.includes(r)) throw new Error(`Malformed heap snapshot: ${label} fields ${JSON.stringify(fields)} lack a required field`);
      }
    }
    this.nodeFieldCode = nodeCode;
    this.edgeFieldCode = edgeCode;
    this.hasDetachedness = nodeCode.includes(N_DETACH);

    const nc = this.nodeCount;
    const ec = this.edgeCount;
    this.nodeType = new Uint8Array(nc);
    this.nodeName = new Uint32Array(nc);
    this.nodeId = new Float64Array(nc);
    this.nodeSelf = new Uint32Array(nc);
    this.nodeDetach = this.hasDetachedness ? new Uint8Array(nc) : null;
    this.nodeEdgeCount = new Uint32Array(nc);
    this.edgeType = new Uint8Array(ec);
    this.edgeName = new Uint32Array(ec);
    this.edgeTo = new Uint32Array(ec);
    this.seen.snapshot = true;
  }

  private scanNumbers(chunk: string, i: number): number {
    const n = chunk.length;
    const nodes = this.numbersAreNodes;
    let acc = this.acc;
    let inNum = this.inNum;
    while (i < n) {
      const c = chunk.charCodeAt(i);
      if (c >= CH_0 && c <= CH_9) {
        acc = acc * 10 + (c - CH_0);
        inNum = true;
        i++;
        continue;
      }
      if (inNum) {
        if (nodes) this.putNode(acc);
        else this.putEdge(acc);
        acc = 0;
        inNum = false;
      }
      if (c === CH_COMMA || isWs(c)) {
        i++;
      } else if (c === CH_RBRACKET) {
        i++;
        this.acc = 0;
        this.inNum = false;
        this.endNumbers(nodes);
        return i;
      } else {
        this.acc = acc;
        this.inNum = inNum;
        throw this.syntax(`unexpected character in the "${nodes ? 'nodes' : 'edges'}" array (only non-negative integers are expected)`, chunk, i);
      }
    }
    this.acc = acc;
    this.inNum = inNum;
    return i;
  }

  private endNumbers(nodes: boolean): void {
    if (this.field !== 0) throw new Error(`Malformed heap snapshot: the "${nodes ? 'nodes' : 'edges'}" array ends inside a record`);
    const expected = nodes ? this.nodeCount : this.edgeCount;
    if (this.row !== expected) {
      throw new Error(`Malformed heap snapshot: "${nodes ? 'nodes' : 'edges'}" holds ${this.row} records but the header announces ${expected}`);
    }
    if (nodes) this.seen.nodes = true;
    else this.seen.edges = true;
    this.state = S.AfterValue;
  }

  private putNode(v: number): void {
    const row = this.row;
    if (row >= this.nodeCount) throw new Error('Malformed heap snapshot: more nodes than the header announces');
    switch (this.nodeFieldCode[this.field]) {
      case N_TYPE:
        this.nodeType[row] = v;
        break;
      case N_NAME:
        this.nodeName[row] = v;
        break;
      case N_ID:
        this.nodeId[row] = v;
        break;
      case N_SELF:
        this.nodeSelf[row] = v;
        break;
      case N_EDGES:
        this.nodeEdgeCount[row] = v;
        break;
      case N_DETACH:
        this.nodeDetach![row] = v;
        break;
    }
    this.nodesDone++;
    if (++this.field === this.nodeFields) {
      this.field = 0;
      this.row = row + 1;
    }
  }

  private putEdge(v: number): void {
    const row = this.row;
    if (row >= this.edgeCount) throw new Error('Malformed heap snapshot: more edges than the header announces');
    switch (this.edgeFieldCode[this.field]) {
      case E_TYPE:
        this.edgeType[row] = v;
        break;
      case E_NAME:
        this.edgeName[row] = v;
        break;
      case E_TO: {
        // V8 stores the offset of the target in the node table; convert to a node index.
        const idx = v / this.nodeFields;
        if (!(idx < this.nodeCount) || idx !== Math.floor(idx)) {
          throw new Error(`Malformed heap snapshot: edge ${row} points to an invalid node offset ${v}`);
        }
        this.edgeTo[row] = idx;
        break;
      }
    }
    this.edgesDone++;
    if (++this.field === this.edgeFields) {
      this.field = 0;
      this.row = row + 1;
    }
  }

  private syntax(message: string, chunk: string, at: number): Error {
    const ctx = chunk.slice(Math.max(0, at - 20), at + 20).replace(/\s+/g, ' ');
    return new Error(`Malformed heap snapshot: ${message} (near "${ctx}")`);
  }
}

function isWs(c: number): boolean {
  return c === CH_SPACE || c === CH_LF || c === CH_CR || c === CH_TAB;
}
