import { createLayoutRunner } from './layout';
import type { LayoutRequest, LayoutReply } from './layoutTypes';

declare const self: {
  onmessage: ((event: MessageEvent<LayoutRequest>) => void) | null;
  postMessage(reply: LayoutReply, transfer: Transferable[]): void;
};

const run = createLayoutRunner((reply) => {
  self.postMessage(reply, 'positions' in reply ? [reply.positions.buffer] : []);
});
self.onmessage = (event) => run(event.data);
