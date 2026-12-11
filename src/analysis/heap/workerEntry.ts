/// <reference lib="webworker" />
import { createHeapWorkerHandler, type WorkerIn } from './worker';

const handle = createHeapWorkerHandler((msg, transfer) => (self as unknown as Worker).postMessage(msg, transfer ?? []));
self.onmessage = (e: MessageEvent<WorkerIn>) => handle(e.data);
