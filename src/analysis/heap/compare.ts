import type { ClassDelta, ComponentDelta, DetachedNodeRecord, HeapSnapshotAnalysis, SnapshotComparison } from './types';

const MAX_CLASS_DELTAS = 100;
const MAX_COMPONENT_DELTAS = 200;
const MAX_TOP_NEW = 20;

/**
 * Compares two analyses of the same page session (node ids are only stable within one session).
 * Survivors / new retained instances are derived from the capped instance-id lists kept in the analyses
 * (`vue.instanceIds`, `components[].instanceIds` / `unmountedIds`).
 */
export function compareSnapshots(before: HeapSnapshotAnalysis, after: HeapSnapshotAnalysis): SnapshotComparison {
  const notes: string[] = [];

  // ---- classes ----
  const classMap = new Map<string, ClassDelta>();
  const key = (name: string, kind: string): string => `${kind}\u0000${name}`;
  const blank = (name: string, kind: string): ClassDelta => ({
    name,
    kind,
    countBefore: 0,
    countAfter: 0,
    selfSizeBefore: 0,
    selfSizeAfter: 0,
    retainedSizeBefore: 0,
    retainedSizeAfter: 0,
  });
  for (const c of before.classes) {
    const d = classMap.get(key(c.name, c.kind)) ?? blank(c.name, c.kind);
    d.countBefore = c.count;
    d.selfSizeBefore = c.selfSize;
    d.retainedSizeBefore = c.retainedSize;
    classMap.set(key(c.name, c.kind), d);
  }
  for (const c of after.classes) {
    const d = classMap.get(key(c.name, c.kind)) ?? blank(c.name, c.kind);
    d.countAfter = c.count;
    d.selfSizeAfter = c.selfSize;
    d.retainedSizeAfter = c.retainedSize;
    classMap.set(key(c.name, c.kind), d);
  }
  const magnitude = (d: ClassDelta): number =>
    Math.max(Math.abs(d.retainedSizeAfter - d.retainedSizeBefore), Math.abs(d.selfSizeAfter - d.selfSizeBefore));
  const classes = [...classMap.values()]
    .filter((d) => d.countAfter !== d.countBefore || magnitude(d) !== 0)
    .sort((a, b) => magnitude(b) - magnitude(a) || b.countAfter - b.countBefore - (a.countAfter - a.countBefore))
    .slice(0, MAX_CLASS_DELTAS);
  notes.push('Class lists are capped per snapshot: a class missing from one list is treated as 0 there, so its delta is approximate.');

  // ---- components ----
  const beforeIds = new Set<number>(before.vue.instanceIds ?? before.vue.instances.map((i) => i.nodeId));
  if (before.vue.instanceIds && before.vue.totalInstances > before.vue.instanceIds.length) {
    notes.push('Baseline instance ids were capped: survivor counts may be underestimated.');
  }
  const beforeByName = new Map(before.vue.components.map((c) => [c.name, c]));
  const afterByName = new Map(after.vue.components.map((c) => [c.name, c]));
  const names = new Set([...beforeByName.keys(), ...afterByName.keys()]);
  const components: ComponentDelta[] = [];
  for (const name of names) {
    const b = beforeByName.get(name);
    const a = afterByName.get(name);
    const afterIds = a?.instanceIds ?? after.vue.instances.filter((i) => i.name === name).map((i) => i.nodeId);
    const afterUnmounted =
      a?.unmountedIds ?? after.vue.instances.filter((i) => i.name === name && i.unmounted === true).map((i) => i.nodeId);
    const example = after.vue.instances
      .filter((i) => i.name === name && i.unmounted === true && i.path)
      .sort((x, y) => Number(beforeIds.has(x.nodeId)) - Number(beforeIds.has(y.nodeId)) || y.retainedSize - x.retainedSize)[0];
    components.push({
      name,
      instancesBefore: b?.instances ?? 0,
      instancesAfter: a?.instances ?? 0,
      unmountedRetainedBefore: b?.unmountedRetained ?? 0,
      unmountedRetainedAfter: a?.unmountedRetained ?? 0,
      selfFootprintBefore: b?.selfFootprint ?? 0,
      selfFootprintAfter: a?.selfFootprint ?? 0,
      survivors: afterIds.filter((id) => beforeIds.has(id)).length,
      newRetainedUnmounted: afterUnmounted.filter((id) => !beforeIds.has(id)).length,
      effectsBefore: b?.effects ?? 0,
      effectsAfter: a?.effects ?? 0,
      detachedDomBefore: b?.detachedDom ?? 0,
      detachedDomAfter: a?.detachedDom ?? 0,
      examplePath: example?.path ?? null,
    });
  }
  components.sort(
    (x, y) =>
      y.selfFootprintAfter - y.selfFootprintBefore - (x.selfFootprintAfter - x.selfFootprintBefore) ||
      y.instancesAfter - y.instancesBefore - (x.instancesAfter - x.instancesBefore),
  );
  const keptComponents = components.slice(0, MAX_COMPONENT_DELTAS);
  if (components.length > keptComponents.length) notes.push(`Component deltas truncated to ${MAX_COMPONENT_DELTAS} of ${components.length}.`);
  if (!before.vue.detected && !after.vue.detected) notes.push('No Vue 3 component instances in either snapshot.');

  // ---- detached DOM ----
  const beforeDetached = new Set(before.detached.ids);
  let persisting = 0;
  for (const id of after.detached.ids) if (beforeDetached.has(id)) persisting++;
  if (after.detached.count > after.detached.ids.length || before.detached.count > before.detached.ids.length) {
    notes.push('Detached node id lists were capped: persisting/added counts are approximate.');
  }
  const topNew: DetachedNodeRecord[] = after.detached.top.filter((r) => !beforeDetached.has(r.nodeId)).slice(0, MAX_TOP_NEW);

  return {
    before: { id: before.id, label: before.label, takenAt: before.takenAt },
    after: { id: after.id, label: after.label, takenAt: after.takenAt },
    nodeCountDelta: after.nodeCount - before.nodeCount,
    totalSelfSizeDelta: after.totalSelfSize - before.totalSelfSize,
    classes,
    components: keptComponents,
    detached: {
      before: before.detached.count,
      after: after.detached.count,
      persisting,
      added: Math.max(0, after.detached.count - persisting),
      topNew,
    },
    notes,
  };
}
