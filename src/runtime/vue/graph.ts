import type { CommandMap, GraphNode, GraphProgress, GraphSource } from '../../shared/protocol';
import { resolveName } from './component';
import { discoverApps, type DiscoveredApp } from './discovery';
import type { Highlighter } from './highlight';
import { buildOwnerMap, findOwnerIn } from './owner';
import type { Registry } from './registry';
import { walkChildComponents, type ChildEntry } from './walk';

export const GRAPH_LIMIT = 25_000;
const MAX_STEPS = 4_096;
const PAGE_SIZE = 512;

type Entry = { instance: any; parent: number } | { element: Element; parent: number };

function* components(apps: DiscoveredApp[]): Generator<Entry | null> {
  const seen = new WeakSet<object>();
  let index = 0;
  for (const app of apps) {
    if (!app.rootInstance) continue;
    const stack: { parent: number; children: Iterator<ChildEntry | null> }[] = [];
    let instance = app.rootInstance;
    let parent = -1;
    while (true) {
      if (instance && !instance.isUnmounted && !seen.has(instance)) {
        seen.add(instance);
        stack.push({ parent: index++, children: walkChildComponents(instance, Infinity) });
        yield { instance, parent };
      }
      const frame = stack.at(-1);
      if (!frame) break;
      const next = frame.children.next();
      if (next.done) stack.pop();
      parent = frame.parent;
      instance = next.done ? null : next.value?.instance;
      if (!instance) yield null;
    }
  }
}

function* elements(apps: DiscoveredApp[]): Generator<Entry | null> {
  const containers = new Set(apps.map((app) => app.container));
  const seen = new WeakSet<Element>();
  let index = 0;
  for (const root of containers) {
    let ancestor = root.parentElement;
    for (; ancestor && !containers.has(ancestor); ancestor = ancestor.parentElement) yield null;
    if (ancestor) continue;
    const stack: { element: Element; next: Element | null; parent: number }[] = [];
    let element: Element | null = root;
    let parent = -1;
    while (element) {
      if (!seen.has(element) && (parent === -1 ? element.isConnected : element.parentElement === stack.at(-1)?.element)) {
        seen.add(element);
        stack.push({ element, next: element.firstElementChild, parent: index++ });
        yield { element, parent };
      }
      element = null;
      while (stack.length && !element) {
        const frame = stack[stack.length - 1];
        element = frame.next;
        parent = frame.parent;
        if (element) frame.next = element.nextElementSibling;
        else stack.pop();
      }
    }
  }
}

interface Snapshot {
  records: GraphNode[];
  roots: number[];
  elements: Map<string, WeakRef<Element>>;
  truncated: boolean;
}
interface Job {
  snapshot: Snapshot;
  iterator: Generator<Entry | null>;
  revision: number;
  changed: boolean;
}
type GraphCommand = Extract<keyof CommandMap, `GRAPH_${string}`>;

export function createGraphRuntime(
  reg: Registry,
  generation: string,
  fail: (code: 'INVALID_ARGUMENT' | 'STALE_REFERENCE', message: string) => never,
  highlighter: Highlighter,
) {
  let active: { session: string; source: GraphSource } | null = null;
  let observer: MutationObserver | null = null;
  let snapshot: Snapshot | null = null;
  let job: Job | null = null;
  let revision = 0;
  let capturedRevision = -1;
  let nextId = 0;
  const elementIds = new WeakMap<Element, string>();
  let ownerMap: ReturnType<typeof buildOwnerMap> | null = null;
  const dispose = () => {
    observer?.disconnect();
    observer = active = snapshot = job = ownerMap = null;
    capturedRevision = -1;
  };
  const requireSession = (req: { generation: string; session: string }) => {
    if (!active || req.generation !== generation || req.session !== active.session) {
      return fail('STALE_REFERENCE', 'TreeView session ended. Refresh to capture the current page.');
    }
    return active;
  };
  const handlers: { [C in GraphCommand]: (req: CommandMap[C]['req']) => CommandMap[C]['res'] } = {
    GRAPH_OPEN: ({ source, session }) => {
      if ((source !== 'components' && source !== 'dom') || typeof session !== 'string' || !session || session.length > 100) {
        return fail('INVALID_ARGUMENT', 'Invalid TreeView source or session.');
      }
      dispose();
      active = { source, session };
      if (source === 'dom') {
        observer = new MutationObserver(() => { revision++; ownerMap = null; });
        observer.observe(document, { subtree: true, childList: true });
      }
      return { generation, session };
    },
    GRAPH_CAPTURE: (req): GraphProgress => {
      const { source } = requireSession(req);
      if (!job) {
        if (!req.force && source === 'dom' && capturedRevision === revision) return { state: 'unchanged' };
        const apps = discoverApps(reg, true);
        reg.prune();
        job = {
          snapshot: { records: [], roots: [], elements: new Map(), truncated: false },
          iterator: source === 'dom' ? elements(apps) : components(apps),
          revision,
          changed: req.force || !snapshot,
        };
      }
      const capture = job;
      const current = capture.snapshot;
      const finish = (): GraphProgress => {
        const changed = capture.changed || snapshot?.records.length !== current.records.length || snapshot?.truncated !== current.truncated;
        capturedRevision = capture.revision;
        job = null;
        if (changed) {
          snapshot = current;
          ownerMap = null;
        }
        return changed
          ? { state: 'ready', count: current.records.length, roots: current.roots, truncated: current.truncated }
          : { state: 'unchanged' };
      };
      const deadline = performance.now() + 6;
      for (let step = 0; step < MAX_STEPS; step++) {
        if (step > 0 && step % 32 === 0 && performance.now() >= deadline) break;
        const next = capture.iterator.next();
        if (next.done) return finish();
        const entry = next.value;
        if (!entry) continue;
        const { parent } = entry;
        const index = current.records.length;
        if (index === GRAPH_LIMIT) {
          current.truncated = true;
          return finish();
        }
        let node: GraphNode;
        if ('element' in entry) {
          const { element } = entry;
          let id = elementIds.get(element);
          if (!id) { id = `dom-${++nextId}`; elementIds.set(element, id); }
          node = { id, parent, label: `<${element.localName.slice(0, 120)}>` };
          current.elements.set(id, new WeakRef(element));
        } else {
          const ref = reg.refFor(entry.instance);
          node = { id: ref, ref, parent, label: resolveName(entry.instance).name.slice(0, 120) };
        }
        if (!capture.changed) {
          const previous = snapshot?.records[index];
          capture.changed = previous?.id !== node.id || previous.parent !== node.parent || previous.label !== node.label;
        }
        if (parent === -1) current.roots.push(index);
        current.records.push(node);
      }
      return { state: 'pending' };
    },
    GRAPH_READ: (req) => {
      requireSession(req);
      if (!snapshot || !Number.isSafeInteger(req.offset) || req.offset < 0 || req.offset > snapshot.records.length) {
        return fail('INVALID_ARGUMENT', 'Invalid TreeView snapshot offset.');
      }
      return snapshot.records.slice(req.offset, req.offset + PAGE_SIZE);
    },
    GRAPH_CLOSE: (req) => {
      if (req.generation === generation && active?.session === req.session) dispose();
      return null;
    },
    GRAPH_HIGHLIGHT: (req) => {
      const { source } = requireSession(req);
      if (source === 'components') {
        if (!reg.isValid(req.id)) return { highlighted: 0 };
        return { highlighted: highlighter.show(reg.resolve(req.id), true) };
      }
      const element = snapshot?.elements.get(req.id)?.deref();
      return { highlighted: element ? highlighter.showElement(element, true) : 0 };
    },
    GRAPH_OWNER: (req) => {
      const { source } = requireSession(req);
      let instance: any;
      if (source === 'components') {
        if (!reg.isValid(req.id)) return { reason: 'This component was removed.' };
        instance = reg.resolve(req.id);
      } else {
        const element = snapshot?.elements.get(req.id)?.deref();
        if (!element?.isConnected) return { reason: 'This element was removed.' };
        const apps = discoverApps(reg, true);
        if (!apps.some((app) => app.container.contains(element))) return { reason: 'This element moved outside the Vue app.' };
        ownerMap ??= buildOwnerMap(apps);
        instance = findOwnerIn(ownerMap.map, element)?.instance;
        if (!instance || instance.isUnmounted) return { reason: 'No live Vue component owns this element.' };
      }
      const refs: string[] = [];
      const seen = new WeakSet<object>();
      for (let i = instance; i && !seen.has(i) && refs.length < GRAPH_LIMIT; i = i.parent) {
        seen.add(i);
        refs.push(reg.refFor(i));
      }
      return { ref: refs[0], path: refs.reverse() };
    },
  };
  return { handlers, dispose };
}
