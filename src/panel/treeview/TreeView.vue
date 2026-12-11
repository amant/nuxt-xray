<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import Button from 'primevue/button';
import type { CommandMap, GraphNode, GraphSession, GraphSource } from '../../shared/protocol';
import { storeKey } from '../viewerContext';
import { LAYOUTS, type Layout, type LayoutReply, type LayoutRequest } from './layoutTypes';
import { createViewport, type GraphViewport } from './viewport';
import { vChange } from '../motion/directives';

const store = inject(storeKey)!;
const bridge = store.graphBridge;
const source = ref<GraphSource>('components');
const layout = ref<Layout>('radial');
const layoutIcons: Record<Layout, string> = { radial: 'pi-circle', force: 'pi-sparkles', cluster: 'pi-align-justify', tidy: 'pi-sitemap' };
const layoutNames: Record<Layout, string> = { radial: 'Radial', force: 'Force', cluster: 'Cluster', tidy: 'Tree' };
const layoutOrder: Layout[] = ['radial', 'force', 'cluster', 'tidy'];
const nodes = shallowRef<GraphNode[]>([]);
const canvas = ref<HTMLCanvasElement>();
const labelCanvas = ref<HTMLCanvasElement>();
const host = ref<HTMLElement>();
const minimap = ref<HTMLButtonElement>();
const footprint = ref<HTMLElement>();
const selected = ref(-1);
const hovered = ref(-1);
const selectedNode = computed(() => nodes.value[selected.value]);
const hoveredNode = computed(() => nodes.value[hovered.value]);
const trail = computed(() => {
  const path: GraphNode[] = [];
  let index = selected.value;
  while (index >= 0 && path.length < 7) {
    const node = nodes.value[index];
    path.push(node);
    index = node.parent;
  }
  return { path: path.reverse(), shortened: index >= 0 };
});
const owner = shallowRef<CommandMap['GRAPH_OWNER']['res'] | null>(null);
const hoverPosition = shallowRef<{ x: number; y: number } | null>(null);
const busy = ref(false);
const ready = ref(false);
const truncated = ref(false);
const layoutReady = ref(false);
const settling = ref(false);
const error = ref('');
const layoutError = ref('');
const graphicsError = ref('');
let viewport: GraphViewport | undefined;
let worker: Worker | undefined;
let layoutId = 0;
let captureEpoch = 0;
let ownerEpoch = 0;
let mounted = false;
let queued = false;
let running = false;
let session: GraphSession | undefined;
let generation: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let forceCapture = false;
let fitOnLayout = true;
let drag: { id: number; x: number; y: number; moved: boolean; node: number; dx: number; dy: number } | null = null;
let dragFrame = 0;
let dragTarget: { x: number; y: number } | null = null;
let initialLayout = false;
let mapDrag: { id: number; left: number; top: number; dx: number; dy: number } | null = null;

const active = () => mounted && store.state.ready && store.state.enabled && store.state.visible && store.state.tab === 'treeview';
const neverInstall = () => false;

const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;
const animated = () => !motionQuery?.matches;

function stopLayout() {
  layoutId++;
  worker?.terminate();
  worker = undefined;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  dragTarget = null;
}

// Carry current positions over (matched by node id) so a new layout or refresh springs from where nodes are.
function seedFrom(previous: GraphNode[], next: GraphNode[]) {
  const old = viewport?.snapshot();
  if (!old?.length) return undefined;
  const slots = new Map(previous.map((node, i) => [node.id, i]));
  const seed = new Float32Array(next.length * 2).fill(NaN);
  let known = 0;
  next.forEach((node, i) => {
    const slot = slots.get(node.id);
    if (slot === undefined || slot * 2 + 1 >= old.length) return;
    seed[i * 2] = old[slot * 2];
    seed[i * 2 + 1] = old[slot * 2 + 1];
    known++;
  });
  return known ? seed : undefined;
}

function requestLayout(fit: boolean, seed = seedFrom(nodes.value, nodes.value)) {
  stopLayout();
  layoutError.value = '';
  settling.value = false;
  if (!active() || !viewport || !nodes.value.length || graphicsError.value) return;
  fitOnLayout ||= fit;
  initialLayout = true;
  const id = layoutId;
  const fail = (message: string) => {
    if (id !== layoutId) return;
    settling.value = false;
    layoutError.value = message;
    stopLayout();
  };
  try {
    worker = new Worker(new URL('./layoutWorker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (event) => fail(event.message || 'The layout worker could not start.');
    worker.onmessage = ({ data }: MessageEvent<LayoutReply>) => {
      if (data.id !== layoutId || !active()) return;
      if ('error' in data) return fail(data.error);
      viewport?.setPositions(data.positions, layout.value, data.bounds);
      layoutReady.value = true;
      if (data.settled) initialLayout = false;
      // Only the first force convergence reads as "laying out"; later bounces are just motion.
      settling.value = initialLayout && layout.value === 'force';
      if (fitOnLayout) {
        viewport?.fit();
        // Force nodes keep spreading, so keep following them until they settle.
        if (layout.value !== 'force' || data.settled) fitOnLayout = false;
      }
    };
    const parents = Int32Array.from(nodes.value, (node) => node.parent);
    const transfer: Transferable[] = [parents.buffer];
    if (seed) transfer.push(seed.buffer);
    worker.postMessage({ id, layout: layout.value, parents, seed, animate: animated() } satisfies LayoutRequest, transfer);
    settling.value = layout.value === 'force';
  } catch (cause) {
    fail(cause instanceof Error ? cause.message : String(cause));
  }
}

function closeSession() {
  const previous = session;
  session = undefined;
  if (previous) void bridge.send('GRAPH_CLOSE', previous, neverInstall);
}

function reset(clear: boolean) {
  captureEpoch++;
  ownerEpoch++;
  clearTimeout(timer);
  closeSession();
  stopLayout();
  drag = mapDrag = null;
  minimap.value?.classList.remove('graph-map-dragging');
  hovered.value = -1;
  if (clear) clearGraph();
}

function clearGraph() {
  nodes.value = [];
  ready.value = layoutReady.value = settling.value = false;
  truncated.value = false;
  selected.value = -1;
  owner.value = null;
  fitOnLayout = true;
  viewport?.setGraph([]);
}

function schedule() {
  clearTimeout(timer);
  if (active() && store.state.autoRefresh && !error.value) timer = setTimeout(() => void capture(false), 1500);
}

async function capture(force: boolean) {
  clearTimeout(timer);
  if (!active()) return;
  forceCapture ||= force;
  if (running) { queued = true; return; }
  running = true;
  const manual = forceCapture;
  forceCapture = false;
  const epoch = captureEpoch;
  const current = () => active() && epoch === captureEpoch;
  if (manual || !ready.value) busy.value = true;
  error.value = '';
  try {
    if (!session) {
      const result = await bridge.send('GRAPH_OPEN', { source: source.value, session: crypto.randomUUID() }, current);
      if (!current()) {
        if (result.ok) void bridge.send('GRAPH_CLOSE', result.data, neverInstall);
        return;
      }
      if (!result.ok) throw new Error(result.error.message);
      if (generation && generation !== result.data.generation) clearGraph();
      generation = result.data.generation;
      session = result.data;
    }
    const identity = session;
    let progress;
    do {
      const result = await bridge.send('GRAPH_CAPTURE', { ...identity, force: manual }, neverInstall);
      if (!current()) return;
      if (!result.ok) throw new Error(result.error.message);
      progress = result.data;
      if (progress.state === 'pending') await new Promise<void>((resolve) => setTimeout(resolve, 0));
    } while (progress.state === 'pending' && current());
    if (!current()) return;
    if (progress.state === 'ready') {
      const next: GraphNode[] = [];
      while (next.length < progress.count) {
        const result = await bridge.send('GRAPH_READ', { ...identity, offset: next.length }, neverInstall);
        if (!current()) return;
        if (!result.ok) throw new Error(result.error.message);
        if (!result.data.length) throw new Error('The TreeView snapshot ended before all nodes were received.');
        next.push(...result.data);
      }
      const selectedId = selectedNode.value?.id;
      const geometryChanged = !ready.value || next.length !== nodes.value.length ||
        next.some((node, i) => node.id !== nodes.value[i].id || node.parent !== nodes.value[i].parent);
      const previousNodes = nodes.value;
      nodes.value = next;
      truncated.value = progress.truncated;
      selected.value = selectedId ? next.findIndex(({ id }) => id === selectedId) : -1;
      hovered.value = -1;
      if (geometryChanged) {
        const seed = seedFrom(previousNodes, next);
        layoutReady.value = false;
        viewport?.setGraph(next);
        requestLayout(fitOnLayout, seed);
      } else viewport?.updateLabels(next);
      ready.value = true;
    }
    if (selectedNode.value && (progress.state === 'ready' || !owner.value)) void resolveOwner();
  } catch (cause) {
    if (current()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      closeSession();
      owner.value = { reason: 'Refresh the graph to verify the selection.' };
    }
  } finally {
    running = false;
    busy.value = false;
    if (queued) {
      queued = false;
      void capture(false);
    } else schedule();
  }
}

async function resolveOwner(open = false) {
  const node = selectedNode.value;
  const identity = session;
  const epoch = ++ownerEpoch;
  if (!open) owner.value = null;
  if (!node || !identity || !active()) return;
  const result = await bridge.send('GRAPH_OWNER', { ...identity, id: node.id }, neverInstall);
  if (epoch !== ownerEpoch || !active() || node.id !== selectedNode.value?.id) return;
  owner.value = result.ok ? result.data : { reason: result.error.message };
  if (open && 'ref' in owner.value) await store.revealComponent(owner.value.ref, owner.value.path, true);
}

async function highlightSelected() {
  const node = selectedNode.value;
  const identity = session;
  if (!node || !identity || !active()) return;
  await bridge.send('GRAPH_HIGHLIGHT', { ...identity, id: node.id }, neverInstall);
}

function selectNode(index: number) {
  selected.value = index;
  void resolveOwner();
  if (index >= 0) void highlightSelected();
}

function updateLabels() {
  if (hovered.value >= 0) hoverPosition.value = viewport?.project(hovered.value) ?? null;
}

function point(event: MouseEvent, element: HTMLElement) {
  const { left, top } = element.getBoundingClientRect();
  return { x: event.clientX - left, y: event.clientY - top };
}

function pointerDown(event: PointerEvent) {
  if (!layoutReady.value || event.button !== 0) return;
  canvas.value!.setPointerCapture(event.pointerId);
  let node = -1, dx = 0, dy = 0;
  if (viewport && worker && animated()) {
    const { x, y } = point(event, canvas.value!);
    node = viewport.hit(x, y);
    const origin = viewport.nodeAt(node);
    if (origin) {
      const world = viewport.toWorld(x, y);
      dx = origin.x - world.x;
      dy = origin.y - world.y;
    } else node = -1;
  }
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, node, dx, dy };
}
function pushDrag() {
  dragFrame = 0;
  if (!dragTarget || !worker) return;
  const { x, y } = dragTarget;
  dragTarget = null;
  worker.postMessage({ id: layoutId, drag: drag?.node ?? -1, x, y } satisfies LayoutRequest);
}
function pointerMove(event: PointerEvent) {
  if (!layoutReady.value || !viewport) return;
  if (drag && drag.id === event.pointerId) {
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (drag.node >= 0 && worker) {
      if (!drag.moved && Math.hypot(dx, dy) <= 3) return;
      drag.moved = true;
      hovered.value = -1;
      const { x, y } = point(event, canvas.value!);
      const world = viewport.toWorld(x, y);
      dragTarget = { x: world.x + drag.dx, y: world.y + drag.dy };
      dragFrame ||= requestAnimationFrame(pushDrag);
    } else if (drag.moved || Math.hypot(dx, dy) > 3) {
      drag = { ...drag, x: event.clientX, y: event.clientY, moved: true };
      hovered.value = -1;
      fitOnLayout = false;
      viewport.pan(dx, dy);
    }
  } else {
    const { x, y } = point(event, canvas.value!);
    const index = viewport.hit(x, y);
    hovered.value = index;
  }
}
function pointerUp(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return;
  if (drag.node >= 0 && drag.moved) {
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    if (dragTarget) pushDrag();
    worker?.postMessage({ id: layoutId, release: true } satisfies LayoutRequest);
  } else if (!drag.moved && viewport && layoutReady.value) {
    const { x, y } = point(event, canvas.value!);
    selectNode(viewport.hit(x, y));
  }
  drag = null;
}
function dragEnd() {
  if (drag?.node !== undefined && drag.node >= 0 && drag.moved) worker?.postMessage({ id: layoutId, release: true } satisfies LayoutRequest);
  drag = null;
}
function wheel(event: WheelEvent) {
  if (!layoutReady.value) return;
  fitOnLayout = false;
  const { x, y } = point(event, canvas.value!);
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 160 : 1);
  viewport?.zoom(Math.exp(Math.max(-2, Math.min(2, -delta * 0.002))), x, y);
}
function fit() {
  if (!layoutReady.value) return;
  fitOnLayout = false;
  viewport?.fit();
}
function mapPointerDown(event: PointerEvent) {
  if (!layoutReady.value || !viewport || event.button !== 0) return;
  const map = minimap.value!;
  const bounds = map.getBoundingClientRect();
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
  const rect = viewport.footprint();
  const inside = Math.abs(x - rect.x) <= rect.halfW && Math.abs(y - rect.y) <= rect.halfH;
  mapDrag = { id: event.pointerId, left: bounds.left, top: bounds.top, dx: inside ? rect.x - x : 0, dy: inside ? rect.y - y : 0 };
  map.setPointerCapture(event.pointerId);
  map.classList.add('graph-map-dragging');
  fitOnLayout = false;
  if (!inside) viewport.recenter(x, y);
  event.preventDefault();
}
function mapPointerMove(event: PointerEvent) {
  if (mapDrag?.id !== event.pointerId || !viewport) return;
  viewport.recenter(event.clientX - mapDrag.left + mapDrag.dx, event.clientY - mapDrag.top + mapDrag.dy);
}
function mapPointerEnd(event: PointerEvent) {
  if (mapDrag?.id !== event.pointerId) return;
  mapDrag = null;
  minimap.value?.classList.remove('graph-map-dragging');
}
// Pointer events handle mouse/touch; a click with no detail comes from the keyboard.
function recenter(event: MouseEvent) {
  if (event.detail === 0) fit();
}
function keyboard(event: KeyboardEvent) {
  if (!viewport || !layoutReady.value) return;
  switch (event.key) {
    case '+': case '=': viewport.zoom(1.25); break;
    case '-': viewport.zoom(0.8); break;
    case 'f': case 'Home': fit(); break;
    case 'ArrowLeft': viewport.pan(40, 0); break;
    case 'ArrowRight': viewport.pan(-40, 0); break;
    case 'ArrowUp': viewport.pan(0, 40); break;
    case 'ArrowDown': viewport.pan(0, -40); break;
    case 'Enter': selectNode(selected.value < 0 ? 0 : selected.value); break;
    case '[': selectNode(Math.max(0, selected.value - 1)); break;
    case ']': selectNode(Math.min(nodes.value.length - 1, selected.value + 1)); break;
    default: return;
  }
  event.preventDefault();
}

watch(source, () => { reset(true); void capture(true); });
watch(layout, () => requestLayout(true));
watch([selected, hovered], ([selection, hover]) => viewport?.emphasize(selection, hover));
watch(() => store.state.graphRefresh, () => void capture(true));
watch(() => store.state.autoRefresh, schedule);
watch(() => store.state.visible, (visible) => {
  viewport?.show(visible);
  if (!visible) reset(false);
  else {
    requestLayout(false);
    void capture(false);
  }
});

onMounted(() => {
  mounted = true;
  try {
    viewport = createViewport(host.value!, canvas.value!, labelCanvas.value!, minimap.value!, footprint.value!, updateLabels, (message) => {
      graphicsError.value = message;
      stopLayout();
    });
    viewport.show(store.state.visible);
  } catch (cause) {
    graphicsError.value = cause instanceof Error ? cause.message : String(cause);
  }
  void capture(true);
});
onBeforeUnmount(() => {
  mounted = false;
  reset(false);
  viewport?.dispose();
});
</script>

<template>
  <section class="graph-panel" aria-label="TreeView graph">
    <div class="graph-toolbar">
      <div class="graph-control"><label for="graph-source">Source</label>
        <select id="graph-source" v-model="source" aria-describedby="graph-source-help">
          <option value="components">Components</option>
          <option value="dom">DOM</option>
        </select>
      </div>
      <Button size="small" severity="secondary" label="Fit graph" :disabled="!layoutReady || !!graphicsError" @click="fit" />
      <span v-if="ready" role="status">{{ nodes.length.toLocaleString() }} nodes<span v-if="settling"> · Laying out…</span></span>
    </div>
    <p v-if="truncated" class="graph-warning" role="status">Partial graph: showing the first 25,000 nodes.</p>
    <p v-if="error" class="graph-warning" role="alert">{{ error }} Use Refresh to retry.</p>
    <p v-if="graphicsError" class="graph-warning" role="alert">
      {{ graphicsError }} Inspector is still available.
      <Button size="small" severity="secondary" label="Open Inspector" @click="store.setTab('components')" />
    </p>
    <p v-if="layoutError" class="graph-warning" role="alert">{{ layoutError }} Change the layout or reopen TreeView to retry.</p>
    <div class="graph-workspace">
    <div ref="host" class="graph-stage">
      <canvas
        ref="canvas" class="graph-viewport" tabindex="0" aria-label="Graph viewport"
        aria-describedby="graph-keyboard-help"
        @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp"
        @lostpointercapture="dragEnd" @pointerleave="hovered = -1" @wheel.prevent="wheel" @keydown="keyboard"
      />
      <canvas ref="labelCanvas" class="graph-labels" aria-hidden="true" />
      <div class="graph-layout" role="group" aria-labelledby="graph-layout-label">
        <span id="graph-layout-label" class="graph-layout-label">Layout</span>
        <button
          v-for="id in layoutOrder" :key="id" type="button" :data-layout="id"
          :aria-label="LAYOUTS.find((item) => item.id === id)?.label" :aria-pressed="layout === id" @click="layout = id"
        ><i class="pi" :class="layoutIcons[id]" aria-hidden="true" />{{ layoutNames[id] }}</button>
      </div>
      <div v-if="busy && !ready" class="graph-placeholder" role="status">Capturing graph…</div>
      <div v-else-if="ready && !nodes.length" class="graph-placeholder">No nodes found for this source.</div>
      <div v-else-if="ready && !layoutReady && !layoutError && !graphicsError" class="graph-placeholder" role="status">Laying out graph…</div>
      <div v-if="hoveredNode && hoverPosition && layoutReady && !graphicsError" class="graph-tooltip" role="tooltip" :style="{ left: `${hoverPosition.x}px`, top: `${hoverPosition.y}px` }">{{ hoveredNode.label }}</div>
      <button ref="minimap" type="button" class="graph-map" :class="{ 'graph-map-hidden': !layoutReady || graphicsError }" aria-label="Graph minimap" title="Click or drag to move · Enter to fit" @click="recenter"
        @pointerdown="mapPointerDown" @pointermove="mapPointerMove" @pointerup="mapPointerEnd"
        @pointercancel="mapPointerEnd" @lostpointercapture="mapPointerEnd">
        <span ref="footprint" class="graph-footprint" />
      </button>
    </div>
    <aside class="graph-footer" aria-label="Graph selection">
      <h3>Selected node</h3>
      <div v-if="selectedNode" v-change="selectedNode.id" class="graph-trail" aria-live="polite">
        <span v-if="trail.shortened">…</span>
        <template v-for="(node, i) in trail.path" :key="node.id">
          <span v-if="i > 0" aria-hidden="true">›</span>
          <strong v-if="node === selectedNode">{{ node.label }}</strong>
          <span v-else class="graph-crumb">{{ node.label }}</span>
        </template>
      </div>
      <template v-if="selectedNode">
        <Button size="small" severity="secondary" label="Open in Inspector" :disabled="!owner || 'reason' in owner" @click="resolveOwner(true)" />
        <p v-if="!owner">Resolving selection…</p><p v-else-if="'reason' in owner">{{ owner.reason }}</p>
      </template>
      <p v-else>Select a node to see what owns it.</p>
      <p id="graph-keyboard-help">Drag to pan · Scroll or use +/− to zoom · F to fit · [ / ] to select</p>
    </aside>
    </div>
  </section>
</template>

<style scoped>
.graph-panel { flex: 1; display: flex; min-height: 28rem; flex-direction: column; container-type: inline-size; }
.graph-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem; padding: .5rem .75rem; }
.graph-control { display: flex; align-items: center; gap: .4rem; font-weight: 600; }
.graph-toolbar select { padding: .3rem; background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: .3rem; font: inherit; }
.graph-panel p { margin: 0; padding: .35rem .75rem; color: var(--fg-dim); }
.graph-panel .graph-warning { color: var(--fg); background: var(--warn-bg); }
.graph-workspace { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) clamp(12rem, 23%, 19rem); border-block: 1px solid #313b48; background: #141a21; color: #e1e9f4; color-scheme: dark; }
.graph-stage { position: relative; min-height: 16rem; overflow: hidden; background:
  radial-gradient(ellipse at 48% 47%, #0a53666b, transparent 62%),
  linear-gradient(#91adca1d 1px, transparent 1px), linear-gradient(90deg, #91adca1d 1px, transparent 1px),
  linear-gradient(#91adca0a 1px, transparent 1px), linear-gradient(90deg, #91adca0a 1px, transparent 1px), #0b1016;
  background-size: auto, 48px 48px, 48px 48px, 12px 12px, 12px 12px, auto;
}
.graph-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.graph-viewport { touch-action: none; cursor: grab; }
.graph-viewport:active { cursor: grabbing; }
.graph-viewport:focus-visible { outline: 2px solid #59aeff; outline-offset: -2px; }
.graph-labels { pointer-events: none; }
.graph-layout { position: absolute; top: .65rem; left: 50%; transform: translateX(-50%); display: flex; gap: .15rem; padding: .2rem; border: 1px solid #374450; border-radius: 2rem; background: #1b2630; box-shadow: 0 4px 14px #0006; }
.graph-layout button { transition: background-color var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out); border: 0; border-radius: 2rem; background: transparent; color: #bac7d5; padding: .34rem .58rem; cursor: pointer; white-space: nowrap; font: inherit; font-size: .8rem; }
.graph-layout button:hover { background: #334253; color: white; }
.graph-layout button[aria-pressed='true'] { background: linear-gradient(145deg, #0874da, #158ef6); color: white; box-shadow: inset 0 0 0 1px #70c1ff66, 0 0 14px #168bfd55; }
.graph-layout button:focus-visible, .graph-map:focus-visible { outline: 2px solid #8bceff; outline-offset: 1px; }
.graph-layout i { margin-right: .3rem; font-size: .8em; }
.graph-layout-label { align-self: center; padding-inline: .5rem .2rem; color: #8fa1b4; font-size: .75rem; }
.graph-placeholder { animation: mo-fade var(--motion-base) var(--ease-out); position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; color: #c0cfdf; }
.graph-map { position: absolute; left: .75rem; bottom: .75rem; width: min(10.5rem, 40%); height: min(7rem, 44%); padding: 0; overflow: hidden; border: 0; outline: 1px solid #455465; border-radius: .38rem; background: transparent; box-shadow: 0 4px 12px #0006; cursor: crosshair; touch-action: none; user-select: none; }
.graph-map-dragging { cursor: grabbing; }
.graph-map { transition: opacity var(--motion-base) var(--ease-out), visibility var(--motion-base); }
.graph-map-hidden { visibility: hidden; opacity: 0; }
.graph-footprint { will-change: transform; position: absolute; inset: 0 auto auto 0; pointer-events: none; border: 1px solid #80b8e2; background: #4b9de62b; }
.graph-tooltip { animation: mo-fade var(--motion-fast) var(--ease-out); position: absolute; pointer-events: none; transform: translate(11px, -50%); max-width: min(16rem, 40%); overflow-wrap: anywhere; padding: .28rem .55rem; border-radius: .32rem; border: 1px solid #3a495c; background: #19222d; box-shadow: 0 4px 12px #0009; font-size: .83rem; }
.graph-footer { min-width: 0; padding: .9rem; border-left: 1px solid #313b48; }
.graph-footer h3 { margin: 0 0 .65rem; font-size: .94rem; }
.graph-footer p { padding: 0; margin: .55rem 0 0; font-size: .82rem; color: #a7b7c9; }
.graph-trail { display: flex; flex-wrap: wrap; align-items: center; gap: .28rem; margin-bottom: .85rem; font: .75rem ui-monospace, SFMono-Regular, Consolas, monospace; }
.graph-trail strong, .graph-crumb { transition: background-color var(--motion-fast) var(--ease-out); border-radius: 1rem; padding: .22rem .45rem; overflow-wrap: anywhere; background: #262f39; }
.graph-trail strong { color: #b9e2ff; background: #193754; box-shadow: inset 0 0 0 1px #407bab; }
@container (max-width: 640px) {
  .graph-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(17rem, 1fr) auto; }
  .graph-footer { border-left: 0; border-top: 1px solid #313b48; padding: .65rem .85rem; }
}
@container (max-width: 360px) {
  .graph-layout i { display: none; }
  .graph-layout button { padding-inline: .44rem; }
  .graph-layout-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
</style>
