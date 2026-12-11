/**
 * Result types of the heap snapshot analysis (pure, DOM-free, runs in a Web Worker or in Node).
 * Everything is JSON-serialisable and bounded in size: the full graph is never part of a result.
 */
import type { Confidence } from '../../shared/measure';

export type RetentionHint =
  | 'event-listener'
  | 'timer'
  | 'closure'
  | 'global'
  | 'observer'
  | 'websocket'
  | 'vue-effect'
  | 'detached-dom'
  | 'module-scope'
  | 'array-or-collection';

export interface PathStep {
  /** Edge name (property name, index, `context`, …) leading to `node`. */
  edge: string;
  edgeType: string;
  /** Node display name (constructor / function / string preview, truncated). */
  node: string;
  nodeType: string;
}

/** Shortest retaining path from a GC root (the first step is closest to the root). */
export interface RetainingPath {
  steps: PathStep[];
  /** One-line, human readable rendering, e.g. `(GC roots) → Window → listeners → handler → context → ListenerLeak`. */
  summary: string;
  /** `true` when intermediate hidden/internal steps were collapsed or the path was capped. */
  truncated: boolean;
  /** Heuristic classification of what keeps the object alive; inferred, not proven. */
  hints: RetentionHint[];
}

export interface ClassAggregate {
  name: string;
  /** V8 node type: `object`, `closure`, `string`, `array`, `native`, … */
  kind: string;
  count: number;
  selfSize: number;
  retainedSize: number;
}

export interface VueInstanceRecord {
  /** Heap node id; stable between snapshots of the same page session. */
  nodeId: number;
  /** Component name read from `type.name` / `type.__name`, else the basename of `type.__file`, else `Anonymous`. */
  name: string;
  nameSource: 'name' | 'file' | 'anonymous';
  /** Node id of the component definition object (`instance.type`); groups instances of one component. */
  typeNodeId: number | null;
  /** `isUnmounted` flag read from the heap (`null` when not readable). */
  unmounted: boolean | null;
  mounted: boolean | null;
  deactivated: boolean | null;
  shallowSize: number;
  retainedSize: number;
  /**
   * Retained size minus the retained size of component instances this instance dominates.
   * Summing `selfFootprint` over instances never double counts memory.
   */
  selfFootprint: number;
  /** Number of other component instances this instance dominates. */
  dominatedInstances: number;
  /** Reactive-effect-like objects dominated by this instance, excluding those owned by nested instances. */
  effects: number;
  /** Detached DOM nodes dominated by this instance, excluding those owned by nested instances. */
  detachedDom: number;
  /** Retaining path; only computed for suspects (unmounted instances still reachable) and the top consumers. */
  path: RetainingPath | null;
  /** Confidence that the record really is a Vue 3 component instance. */
  confidence: Confidence;
}

export interface VueComponentAggregate {
  name: string;
  typeNodeIds: number[];
  instances: number;
  /** Instances flagged `isUnmounted` that are still reachable from a GC root. */
  unmountedRetained: number;
  active: number;
  /** Sum of `selfFootprint` (no double counting between nested components). */
  selfFootprint: number;
  /** Sum of `retainedSize`; nested components are counted more than once in this figure. */
  retainedSizeNested: number;
  avgSelfFootprint: number;
  effects: number;
  detachedDom: number;
  /** Node ids of every instance of this component (capped); used by `compareSnapshots` for survivors. */
  instanceIds?: number[];
  /** Node ids of the instances flagged `isUnmounted` (capped). */
  unmountedIds?: number[];
}

export interface VueHeapAnalysis {
  /** Whether any object matching the Vue 3 component-instance signature was found. */
  detected: boolean;
  /** Describes how instances were recognised (property signature, not constructor name: minified builds rename classes). */
  method: string;
  instances: VueInstanceRecord[];
  components: VueComponentAggregate[];
  totalInstances: number;
  unmountedRetained: number;
  reactiveEffects: number;
  /** Total of `selfFootprint` of every instance. */
  attributedSize: number;
  /** Node ids of all detected instances, also those cut from `instances` (capped at `AnalyzeOptions.maxInstanceIds`). */
  instanceIds?: number[];
  truncated: boolean;
  notes: string[];
}

export interface DetachedNodeRecord {
  nodeId: number;
  name: string;
  selfSize: number;
  retainedSize: number;
  path: RetainingPath | null;
}

export interface DetachedAnalysis {
  count: number;
  /** Sum of the self sizes of detached nodes. */
  totalSelfSize: number;
  /** Highest-retained detached nodes; capped. */
  top: DetachedNodeRecord[];
  /** Whether the snapshot carries V8's `detachedness` field (otherwise the `Detached ` name prefix is used). */
  usedDetachednessField: boolean;
  /** Node ids of every detached node (capped) for cross-snapshot comparison. */
  ids: number[];
}

export interface HeapSnapshotAnalysis {
  id: string;
  label: string;
  takenAt: number;
  durationMs: number;
  nodeCount: number;
  edgeCount: number;
  /** Sum of node self sizes in the snapshot. */
  totalSelfSize: number;
  classes: ClassAggregate[];
  vue: VueHeapAnalysis;
  detached: DetachedAnalysis;
  warnings: string[];
}

export interface ClassDelta {
  name: string;
  kind: string;
  countBefore: number;
  countAfter: number;
  selfSizeBefore: number;
  selfSizeAfter: number;
  retainedSizeBefore: number;
  retainedSizeAfter: number;
}

export interface ComponentDelta {
  name: string;
  instancesBefore: number;
  instancesAfter: number;
  unmountedRetainedBefore: number;
  unmountedRetainedAfter: number;
  selfFootprintBefore: number;
  selfFootprintAfter: number;
  /** Instances present (same node id) in both snapshots. */
  survivors: number;
  /** Instances created after the baseline that are unmounted but still reachable. */
  newRetainedUnmounted: number;
  effectsBefore: number;
  effectsAfter: number;
  detachedDomBefore: number;
  detachedDomAfter: number;
  /** Retaining path of one retained, unmounted instance, when known. */
  examplePath: RetainingPath | null;
}

export interface SnapshotComparison {
  before: { id: string; label: string; takenAt: number };
  after: { id: string; label: string; takenAt: number };
  nodeCountDelta: number;
  totalSelfSizeDelta: number;
  classes: ClassDelta[];
  components: ComponentDelta[];
  detached: {
    before: number;
    after: number;
    /** Detached nodes (by node id) that exist in both snapshots. */
    persisting: number;
    added: number;
    topNew: DetachedNodeRecord[];
  };
  notes: string[];
}

export interface AnalyzeOptions {
  /** Called synchronously between analysis phases; `fraction` is within 0..1 for the whole analysis. */
  onProgress?: (phase: string, fraction: number) => void;
  /** Max `vue.instances` entries (unmounted ones first, then by retained size). Default 2000. */
  maxInstances?: number;
  /** Max node ids kept in `vue.instanceIds`, and per component in `instanceIds`/`unmountedIds`. Default 50000 / 5000. */
  maxInstanceIds?: number;
  maxComponentIds?: number;
  /** Max `classes` entries. Default 200. */
  maxClasses?: number;
  /** Retaining paths computed for unmounted instances (largest first). Default 100. */
  maxUnmountedPaths?: number;
  /** Retaining paths for the largest instances overall. Default 20. */
  maxTopInstancePaths?: number;
  /** Max steps kept per retaining path. Default 40. */
  maxPathSteps?: number;
  /** Detached nodes listed in `detached.top` (retained size order) and how many get a path. Defaults 50 / 10. */
  maxDetachedTop?: number;
  maxDetachedPaths?: number;
  /** Max node ids in `detached.ids`. Default 20000. */
  maxDetachedIds?: number;
}
