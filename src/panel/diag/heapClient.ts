import type { HeapSnapshotAnalysis, SnapshotComparison } from '../../analysis/heap/types';
import type { WorkerIn, WorkerOut } from '../../analysis/heap/worker';

export interface WorkerLike {
  postMessage(msg: WorkerIn): void;
  terminate(): void;
  onmessage: ((e: { data: WorkerOut }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
}

/** Runs heap snapshot parsing and analysis in a Web Worker so the panel stays responsive. */
export class HeapClient {
  private worker: WorkerLike | null = null;

  constructor(private readonly create: () => WorkerLike) {}

  private ensure(): WorkerLike {
    this.worker ??= this.create();
    return this.worker;
  }

  /** `feed` calls `push` for every chunk and resolves when the last one was sent. */
  analyze(
    meta: { id: string; label: string },
    feed: (push: (chunk: string) => void) => Promise<unknown>,
    onProgress?: (phase: string, fraction: number) => void,
  ): Promise<HeapSnapshotAnalysis> {
    const w = this.ensure();
    return new Promise((resolve, reject) => {
      const finish = (fn: () => void) => {
        w.onmessage = null;
        w.onerror = null;
        fn();
      };
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'progress') onProgress?.(m.phase, m.fraction);
        else if (m.type === 'analysis') finish(() => resolve(m.analysis));
        else if (m.type === 'error') finish(() => reject(new Error(m.message)));
      };
      w.onerror = (e) => finish(() => reject(new Error(e.message ?? 'Heap worker crashed.')));
      w.postMessage({ type: 'begin', id: meta.id, label: meta.label, takenAt: Date.now() });
      feed((chunk) => w.postMessage({ type: 'chunk', data: chunk }))
        .then(() => w.postMessage({ type: 'end' }))
        .catch((err) => {
          w.postMessage({ type: 'cancel' });
          finish(() => reject(err instanceof Error ? err : new Error(String(err))));
        });
    });
  }

  compare(before: HeapSnapshotAnalysis, after: HeapSnapshotAnalysis): Promise<SnapshotComparison> {
    const w = this.ensure();
    return new Promise((resolve, reject) => {
      w.onmessage = (e) => {
        if (e.data.type === 'comparison') resolve(e.data.comparison);
        else if (e.data.type === 'error') reject(new Error(e.data.message));
      };
      w.postMessage({ type: 'compare', before, after });
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
