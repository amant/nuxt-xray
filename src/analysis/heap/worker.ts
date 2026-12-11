import { analyzeSnapshot } from './analyze';
import { compareSnapshots } from './compare';
import { HeapSnapshotLoader } from './loader';
import type { HeapSnapshotAnalysis, SnapshotComparison } from './types';

export type WorkerIn =
  | { type: 'begin'; id: string; label: string; takenAt: number }
  | { type: 'chunk'; data: string }
  | { type: 'end' }
  | { type: 'compare'; before: HeapSnapshotAnalysis; after: HeapSnapshotAnalysis }
  | { type: 'cancel' };

export type WorkerOut =
  | { type: 'progress'; phase: string; fraction: number }
  | { type: 'analysis'; analysis: HeapSnapshotAnalysis }
  | { type: 'comparison'; comparison: SnapshotComparison }
  | { type: 'error'; message: string };

const PARSE_PROGRESS_SHARE = 0.4;
const PROGRESS_INTERVAL_MS = 100;

/**
 * Message handler of the heap analysis worker. One snapshot is streamed at a time (`begin` → `chunk`* → `end`);
 * only the analysis summary is posted back, the graph is released as soon as the analysis is done.
 */
export function createHeapWorkerHandler(post: (msg: WorkerOut, transfer?: Transferable[]) => void): (msg: WorkerIn) => void {
  let loader: HeapSnapshotLoader | null = null;
  let current: { id: string; label: string; takenAt: number } | null = null;
  let lastProgress = 0;

  const fail = (e: unknown): void => {
    loader = null;
    current = null;
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  };

  return (msg) => {
    try {
      switch (msg.type) {
        case 'begin':
          loader = new HeapSnapshotLoader();
          current = { id: msg.id, label: msg.label, takenAt: msg.takenAt };
          lastProgress = 0;
          break;
        case 'chunk': {
          if (!loader) return; // cancelled or never started: ignore trailing chunks
          loader.push(msg.data);
          const t = Date.now();
          if (t - lastProgress >= PROGRESS_INTERVAL_MS) {
            lastProgress = t;
            post({ type: 'progress', phase: 'parse', fraction: loader.progress * PARSE_PROGRESS_SHARE });
          }
          break;
        }
        case 'end': {
          if (!loader || !current) throw new Error('Heap worker: "end" received without a "begin"');
          const meta = current;
          let graph = loader.finish();
          loader = null;
          current = null;
          post({ type: 'progress', phase: 'parse', fraction: PARSE_PROGRESS_SHARE });
          const analysis = analyzeSnapshot(graph, meta, {
            onProgress: (phase, fraction) => post({ type: 'progress', phase, fraction: PARSE_PROGRESS_SHARE + fraction * (1 - PARSE_PROGRESS_SHARE) }),
          });
          graph = null as never; // drop the only reference to the typed arrays before replying
          post({ type: 'analysis', analysis });
          break;
        }
        case 'compare':
          post({ type: 'comparison', comparison: compareSnapshots(msg.before, msg.after) });
          break;
        case 'cancel':
          loader = null;
          current = null;
          break;
      }
    } catch (e) {
      fail(e);
    }
  };
}

interface WorkerScope {
  WorkerGlobalScope?: new () => unknown;
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((e: MessageEvent<WorkerIn>) => void) | null;
}

// Only register inside a real (dedicated) worker, never when imported from Node, jsdom or a page.
const scope = globalThis as unknown as WorkerScope;
if (typeof scope.WorkerGlobalScope === 'function' && scope instanceof scope.WorkerGlobalScope) {
  const handler = createHeapWorkerHandler((msg, transfer) => scope.postMessage(msg, transfer ?? []));
  scope.onmessage = (e) => handler(e.data);
}
