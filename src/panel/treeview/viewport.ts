import { quadtree, type Quadtree } from 'd3-quadtree';
import {
  BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, OrthographicCamera, Points, Scene, ShaderMaterial, Vector2, WebGLRenderer,
} from 'three';
import type { GraphNode } from '../../shared/protocol';
import { createLabels } from './labels';
import type { Layout, LayoutBounds } from './layoutTypes';
import { edgeFragment, edgeVertex, nodeFragment, nodeVertex } from './shaders';

const PALETTE = [0x46d9ee, 0xb17bfa, 0xf6af57, 0x6baffa, 0x5edbc1, 0xfa8acb];
const SEGMENTS = 16;
const ribbon = new Float32Array((SEGMENTS + 1) * 6);
const triangles = new Uint16Array(SEGMENTS * 6);
for (let i = 0; i <= SEGMENTS; i++) {
  ribbon.set([i, -1, 0, i, 1, 0], i * 6);
  if (i < SEGMENTS) triangles.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 2, 2 * i + 1, 2 * i + 3], i * 6);
}
export interface CameraView { x: number; y: number; scale: number }

export function createViewport(
  host: HTMLElement,
  canvas: HTMLCanvasElement,
  labelCanvas: HTMLCanvasElement,
  minimap: HTMLButtonElement,
  footprint: HTMLElement,
  onFrame: () => void,
  onError: (message: string) => void,
) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false });
  if (!context) throw new Error('WebGL 2 is unavailable. Enable graphics acceleration in Chrome, then reopen TreeView.');
  const labels = createLabels(labelCanvas);
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, depth: false, stencil: false });
  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  const overview = camera.clone();
  const settings = { transparent: true, depthTest: false, depthWrite: false };
  const nodeUniforms = {
    diameter: { value: 20 }, pixelRatio: { value: 1 }, glow: { value: 0.34 },
    selectedNode: { value: -1 }, hoveredNode: { value: -1 },
  };
  const edgeUniforms = {
    viewportSize: { value: new Vector2() }, spread: { value: 3 }, strength: { value: 0.8 },
    curveMode: { value: 0 }, segments: { value: SEGMENTS },
  };
  const pointsMaterial = new ShaderMaterial({ ...settings, vertexShader: nodeVertex, fragmentShader: nodeFragment, uniforms: nodeUniforms });
  const edgeMaterial = new ShaderMaterial({
    ...settings, side: DoubleSide, forceSinglePass: true, vertexShader: edgeVertex, fragmentShader: edgeFragment, uniforms: edgeUniforms,
  });
  const view: CameraView = { x: 0, y: 0, scale: 1 };
  let mini: CameraView = { ...view };
  let width = 1;
  let height = 1;
  let miniW = 1;
  let miniH = 1;
  let miniX = 0;
  let miniY = 0;
  let positions: Float32Array = new Float32Array(0);
  let records: GraphNode[] = [];
  let colors: string[] = [];
  let hubs = new Float32Array(0);
  let links = new Uint16Array(0);
  let layout: Layout = 'radial';
  let selected = -1;
  let hovered = -1;
  let indices: number[] = [];
  let bounds = [0, 0, 0, 0];
  let index: Quadtree<number> | null = null;
  let vertices = new BufferAttribute(new Float32Array(0), 3);
  let endpoints = new InstancedBufferAttribute(new Float32Array(0), 4);
  let points: Points<BufferGeometry, ShaderMaterial> | undefined;
  let edges: Mesh<InstancedBufferGeometry, ShaderMaterial> | undefined;
  let raf = 0;
  let visible = true;
  let lost = false;

  function applyView(cam: OrthographicCamera, { x, y, scale }: CameraView, w: number, h: number) {
    cam.left = -w / (2 * scale);
    cam.right = -cam.left;
    cam.top = h / (2 * scale);
    cam.bottom = -cam.top;
    cam.position.set(x, y, 1);
    cam.updateProjectionMatrix();
  }

  function fitted(w: number, h: number, padding: number): CameraView {
    const [x0, y0, x1, y1] = bounds;
    return {
      x: (x0 + x1) / 2,
      y: (y0 + y1) / 2,
      scale: Math.min(3, Math.max(1, w - padding) / Math.max(1, x1 - x0), Math.max(1, h - padding) / Math.max(1, y1 - y0)),
    };
  }

  function requestFrame() {
    if (visible && !lost && !raf) raf = requestAnimationFrame(draw);
  }

  function draw() {
    raf = 0;
    applyView(camera, view, width, height);
    renderer.setScissorTest(false);
    renderer.setClearColor(0, 0);
    renderer.setViewport(0, 0, width, height);
    configureDraw(false);
    renderer.render(scene, camera);
    if (positions.length) {
      mini = fitted(miniW, miniH, 18);
      applyView(overview, mini, miniW, miniH);
      renderer.setScissorTest(true);
      renderer.setScissor(miniX, miniY, miniW, miniH);
      renderer.setViewport(miniX, miniY, miniW, miniH);
      renderer.setClearColor(0x151c24, 1);
      configureDraw(true);
      renderer.render(scene, overview);
      const halfW = width / (2 * view.scale) * mini.scale;
      const halfH = height / (2 * view.scale) * mini.scale;
      const x = (view.x - mini.x) * mini.scale + miniW / 2;
      const y = (mini.y - view.y) * mini.scale + miniH / 2;
      footprint.style.cssText = `width:${2 * halfW}px;height:${2 * halfH}px;transform:translate(${x - halfW}px,${y - halfH}px)`;
    }
    labels.draw(records, positions, colors, hubs, spatialIndex, view, selected, layout === 'radial', {
      left: miniX - 4, right: miniX + miniW + 4, top: height - miniY - miniH - 4, bottom: height - miniY + 4,
    });
    onFrame();
  }

  function configureDraw(minimap: boolean) {
    const dense = records.length > 120 && view.scale < 0.38;
    const segments = minimap ? 3 : dense ? 5 : SEGMENTS;
    edgeUniforms.segments.value = segments;
    edges?.geometry.setDrawRange(0, segments * 6);
    edgeUniforms.viewportSize.value.set(minimap ? miniW : width, minimap ? miniH : height);
    edgeUniforms.spread.value = minimap ? 1 : dense ? 1.35 : 3.5;
    edgeUniforms.strength.value = minimap ? 0.43 : dense ? 0.35 : 0.88;
    nodeUniforms.diameter.value = minimap ? 2.5 : dense ? 4 : records.length > 120 ? 16 : 26;
    nodeUniforms.glow.value = dense || minimap ? 0.15 : 0.44;
    nodeUniforms.selectedNode.value = minimap ? -1 : selected;
    nodeUniforms.hoveredNode.value = minimap ? -1 : hovered;
  }

  function resize() {
    if (!visible || lost) return;
    width = Math.max(host.clientWidth, 1);
    height = Math.max(host.clientHeight, 1);
    miniW = Math.max(minimap.offsetWidth, 1);
    miniH = Math.max(minimap.offsetHeight, 1);
    miniX = minimap.offsetLeft;
    miniY = height - minimap.offsetTop - miniH;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    nodeUniforms.pixelRatio.value = dpr;
    renderer.setSize(width, height, false);
    labels.resize(width, height, dpr);
    requestFrame();
  }

  function clearGeometry() {
    if (points) { scene.remove(points); points.geometry.dispose(); }
    if (edges) { scene.remove(edges); edges.geometry.dispose(); }
    points = edges = undefined;
  }

  function setGraph(nodes: GraphNode[]) {
    clearGeometry();
    records = nodes;
    positions = new Float32Array(0);
    index = null;
    indices = nodes.map((_, i) => i);
    vertices = new BufferAttribute(new Float32Array(nodes.length * 3), 3).setUsage(DynamicDrawUsage);
    const tints = new Uint8Array(nodes.length * 3);
    const children = new Uint16Array(nodes.length);
    const forks = new Uint8Array(nodes.length);
    const branches = new Uint8Array(nodes.length);
    hubs = new Float32Array(nodes.length);
    colors = new Array<string>(nodes.length);
    let linkCount = 0;
    for (const { parent } of nodes) if (parent >= 0) { children[parent]++; linkCount++; }
    // Keep a fan of leaves one color; change color when a junction leads to another fork.
    for (let i = nodes.length - 1; i >= 0; i--) {
      const { parent } = nodes[i];
      if (children[i] > 1) forks[i] = 1;
      if (parent >= 0 && forks[i]) forks[parent] = 1;
    }
    links = new Uint16Array(linkCount * 2);
    const from = new Uint8Array(linkCount * 3);
    const to = new Uint8Array(linkCount * 3);
    let nextBranch = 0;
    let cursor = 0;
    nodes.forEach((node, i) => {
      const p = node.parent;
      branches[i] = (p < 0 || (children[p] > 1 && forks[i])) ? nextBranch++ % PALETTE.length : branches[p];
      const rgb = PALETTE[branches[i]];
      colors[i] = `#${rgb.toString(16).padStart(6, '0')}`;
      hubs[i] = p < 0 || children[i] > 1 ? 1 : 0;
      tints[i * 3] = rgb >> 16;
      tints[i * 3 + 1] = (rgb >> 8) & 255;
      tints[i * 3 + 2] = rgb & 255;
      if (p >= 0) {
        links[cursor * 2] = p;
        links[cursor * 2 + 1] = i;
        for (let channel = 0; channel < 3; channel++) {
          from[cursor * 3 + channel] = tints[p * 3 + channel];
          to[cursor * 3 + channel] = tints[i * 3 + channel];
        }
        cursor++;
      }
    });
    const pointGeometry = new BufferGeometry();
    pointGeometry.setAttribute('position', vertices);
    pointGeometry.setAttribute('tint', new BufferAttribute(tints, 3, true));
    pointGeometry.setAttribute('hub', new BufferAttribute(hubs, 1));
    pointGeometry.setDrawRange(0, 0);
    const edgeGeometry = new InstancedBufferGeometry();
    edgeGeometry.setIndex(new BufferAttribute(triangles, 1));
    edgeGeometry.setAttribute('position', new BufferAttribute(ribbon, 3));
    endpoints = new InstancedBufferAttribute(new Float32Array(linkCount * 4), 4).setUsage(DynamicDrawUsage);
    edgeGeometry.setAttribute('endpoints', endpoints);
    edgeGeometry.setAttribute('fromTint', new InstancedBufferAttribute(from, 3, true));
    edgeGeometry.setAttribute('toTint', new InstancedBufferAttribute(to, 3, true));
    edgeGeometry.instanceCount = 0;
    points = new Points(pointGeometry, pointsMaterial);
    edges = new Mesh(edgeGeometry, edgeMaterial);
    points.frustumCulled = edges.frustumCulled = false;
    points.renderOrder = 1;
    scene.add(points, edges);
    requestFrame();
  }

  function setPositions(next: Float32Array, nextLayout: Layout, fixedBounds?: LayoutBounds) {
    positions = next;
    layout = nextLayout;
    edgeUniforms.curveMode.value = layout === 'radial' ? 0 : layout === 'force' ? 2 : 1;
    index = null;
    const data = vertices.array;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < positions.length / 2; i++) {
      const x = positions[i * 2], y = positions[i * 2 + 1];
      data[i * 3] = x;
      data[i * 3 + 1] = y;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    // Animated layouts report their resting bounds so the camera and minimap don't jitter while nodes bounce.
    bounds = fixedBounds ?? (positions.length ? [x0, y0, x1, y1] : [0, 0, 0, 0]);
    vertices.needsUpdate = true;
    const edgeData = endpoints.array;
    for (let i = 0; i < links.length; i++) {
      const vertex = links[i] * 2;
      edgeData[i * 2] = positions[vertex];
      edgeData[i * 2 + 1] = positions[vertex + 1];
    }
    endpoints.needsUpdate = true;
    points?.geometry.setDrawRange(0, positions.length / 2);
    if (edges) edges.geometry.instanceCount = links.length / 2;
    requestFrame();
  }

  function spatialIndex() {
    return index ??= quadtree(indices, (i) => positions[i * 2], (i) => positions[i * 2 + 1]);
  }

  function hit(x: number, y: number): number {
    if (!positions.length) return -1;
    return spatialIndex().find(view.x + (x - width / 2) / view.scale, view.y - (y - height / 2) / view.scale, 9 / view.scale) ?? -1;
  }

  function contextLost(event: Event) {
    event.preventDefault();
    lost = true;
    cancelAnimationFrame(raf);
    raf = 0;
    onError('The WebGL context was lost. Reopen TreeView to try again.');
  }
  canvas.addEventListener('webglcontextlost', contextLost);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  resize();

  return {
    setGraph, setPositions, hit,
    snapshot() { return positions.slice(); },
    toWorld(x: number, y: number) {
      return { x: view.x + (x - width / 2) / view.scale, y: view.y - (y - height / 2) / view.scale };
    },
    nodeAt(i: number) {
      return i >= 0 && i < positions.length / 2 ? { x: positions[i * 2], y: positions[i * 2 + 1] } : null;
    },
    updateLabels(nodes: GraphNode[]) { records = nodes; requestFrame(); },
    emphasize(selection: number, hover: number) {
      selected = selection;
      hovered = hover;
      requestFrame();
    },
    fit() { Object.assign(view, fitted(width, height, 116)); requestFrame(); },
    pan(x: number, y: number) { view.x -= x / view.scale; view.y += y / view.scale; requestFrame(); },
    zoom(factor: number, x = width / 2, y = height / 2) {
      const next = Math.max(0.000001, Math.min(30, view.scale * factor));
      const delta = 1 / view.scale - 1 / next;
      view.x += (x - width / 2) * delta;
      view.y -= (y - height / 2) * delta;
      view.scale = next;
      requestFrame();
    },
    recenter(x: number, y: number) {
      const [x0, y0, x1, y1] = bounds;
      view.x = Math.min(x1, Math.max(x0, mini.x + (x - miniW / 2) / mini.scale));
      view.y = Math.min(y1, Math.max(y0, mini.y - (y - miniH / 2) / mini.scale));
      requestFrame();
    },
    // Minimap-space rectangle of the visible area, used for drag hit-testing.
    footprint() {
      const halfW = width / (2 * view.scale) * mini.scale;
      const halfH = height / (2 * view.scale) * mini.scale;
      return {
        x: (view.x - mini.x) * mini.scale + miniW / 2,
        y: (mini.y - view.y) * mini.scale + miniH / 2,
        halfW, halfH,
      };
    },
    project(i: number) {
      if (i < 0 || i >= positions.length / 2) return null;
      const x = (positions[i * 2] - view.x) * view.scale + width / 2;
      const y = (view.y - positions[i * 2 + 1]) * view.scale + height / 2;
      return x >= 0 && x <= width && y >= 0 && y <= height ? { x, y } : null;
    },
    show(value: boolean) {
      visible = value;
      if (visible) resize();
      else { cancelAnimationFrame(raf); raf = 0; }
    },
    dispose() {
      visible = false;
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      canvas.removeEventListener('webglcontextlost', contextLost);
      clearGeometry();
      pointsMaterial.dispose();
      edgeMaterial.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

export type GraphViewport = ReturnType<typeof createViewport>;
