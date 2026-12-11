import type { GtmEvent } from '../../shared/gtm-protocol';

/** Bounded, append-only buffer with monotonically increasing sequence numbers and drop accounting. */
export class GtmBuffer {
  private items: GtmEvent[] = [];
  private seq = 0;
  /** Everything up to this sequence was removed on purpose (`clear`), not lost. */
  private floor = 0;

  constructor(
    private readonly capacity: number,
    private readonly onEvict?: (e: GtmEvent) => void,
  ) {}

  get cursor(): number {
    return this.seq;
  }

  next(): number {
    return ++this.seq;
  }

  push(e: GtmEvent): void {
    this.items.push(e);
    if (this.items.length > this.capacity) {
      for (const old of this.items.splice(0, this.items.length - this.capacity)) this.onEvict?.(old);
    }
  }

  /** At most `limit` events after `cursor`, plus how many were evicted before they could be read. */
  read(cursor: number, limit: number): { events: GtmEvent[]; cursor: number; more: boolean; missed: number } {
    const oldest = this.items.length ? this.items[0].seq : this.seq + 1;
    const missed = Math.max(0, oldest - 1 - Math.max(cursor, this.floor));
    const all = this.items.filter((e) => e.seq > cursor);
    const events = all.slice(0, limit);
    return { events, cursor: events.length ? events[events.length - 1].seq : Math.max(cursor, 0), more: all.length > events.length, missed };
  }

  clear(): void {
    for (const old of this.items) this.onEvict?.(old);
    this.items = [];
    this.floor = this.seq;
  }
}
