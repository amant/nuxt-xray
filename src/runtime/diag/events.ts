import type { TimelineEvent, TimelineKind } from '../../shared/diag-protocol';

/** Bounded, append-only event log with monotonically increasing sequence numbers. */
export class EventLog {
  private items: TimelineEvent[] = [];
  private seq = 0;

  constructor(private readonly capacity = 500) {}

  get cursor(): number {
    return this.seq;
  }

  push(kind: TimelineKind, label: string, extra: { detail?: string; value?: number; t?: number } = {}): void {
    const ev: TimelineEvent = { seq: ++this.seq, t: extra.t ?? Date.now(), kind, label };
    if (extra.detail !== undefined) ev.detail = extra.detail;
    if (extra.value !== undefined) ev.value = extra.value;
    this.items.push(ev);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
  }

  since(cursor: number): TimelineEvent[] {
    return cursor >= this.seq ? [] : this.items.filter((e) => e.seq > cursor);
  }

  clear(): void {
    this.items = [];
  }
}
