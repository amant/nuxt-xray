import assert from 'node:assert/strict';
import { openPanel } from './panel.mjs';

export async function checkTreeView(context, fixtureUrl, panelUrl) {
  const inspected = await context.newPage();
  await inspected.goto(fixtureUrl);
  await inspected.waitForSelector('.async-panel');
  const commands = [];
  const { panel, errors } = await openPanel(context, inspected, fixtureUrl, panelUrl, (expression) => {
    const command = expression.match(/\bGRAPH_[A-Z]+\b/)?.[0];
    if (command) commands.push(command);
  });
  panel.on('console', (entry) => {
    if (entry.type() === 'error' && /shader|WebGLProgram/i.test(entry.text())) errors.push(entry.text());
  });
  const inspector = panel.getByRole('tab', { name: 'Inspector', exact: true });
  const tab = panel.getByRole('tab', { name: 'TreeView' });
  const canvas = panel.getByLabel('Graph viewport');
  const source = panel.getByLabel('Source', { exact: true });
  const layout = panel.getByRole('group', { name: 'Layout', exact: true });
  const minimap = panel.getByRole('button', { name: 'Graph minimap' });
  const open = panel.getByRole('button', { name: 'Open in Inspector' });

  await tab.click();
  assert.equal(commands.length, 0, 'disabled TreeView must not collect');
  await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).click();
  assert.equal(await source.inputValue(), 'components');
  assert.equal(await layout.getByRole('button', { name: 'Radial Tree' }).getAttribute('aria-pressed'), 'true');
  await minimap.waitFor();
  const footprint = minimap.locator('span');
  await panel.waitForFunction(() => document.querySelector('.graph-footprint')?.style.width.endsWith('px'));
  assert.ok(await panel.locator('.graph-labels').evaluate((element) => {
    const pixels = element.getContext('2d').getImageData(0, 0, element.width, element.height).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
    return false;
  }), 'the high-DPI canvas should render node labels');
  const narrow = await panel.viewportSize();
  if (narrow) {
    await panel.setViewportSize({ width: 400, height: 620 });
    const stageBounds = await canvas.boundingBox();
    const controlBounds = await layout.boundingBox();
    assert.ok(controlBounds.x >= stageBounds.x && controlBounds.x + controlBounds.width <= stageBounds.x + stageBounds.width);
    await panel.setViewportSize(narrow);
  }
  await canvas.press('+');
  const before = await footprint.getAttribute('style');
  await minimap.click({ position: { x: 12, y: 12 } });
  await panel.waitForFunction((before) => document.querySelector('.graph-footprint').getAttribute('style') !== before, before);
  const box = await footprint.boundingBox();
  const grabbed = await footprint.getAttribute('style');
  await panel.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await panel.mouse.down();
  await panel.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2 + 4, { steps: 4 });
  await panel.mouse.up();
  await panel.waitForFunction((grabbed) => document.querySelector('.graph-footprint').getAttribute('style') !== grabbed, grabbed);
  await canvas.press('Enter');
  await panel.getByText('App', { exact: true }).waitFor();
  const captures = commands.filter((command) => command === 'GRAPH_OPEN' || command === 'GRAPH_READ').length;
  for (const name of ['Tidy Tree', 'Cluster', 'Force Directed', 'Radial Tree']) {
    await layout.getByRole('button', { name, exact: true }).click();
    await panel.getByText('Laying out…', { exact: false }).waitFor({ state: 'hidden' });
    assert.equal(commands.filter((command) => command === 'GRAPH_OPEN' || command === 'GRAPH_READ').length, captures);
  }
  await checkNodeDrag(panel, layout, canvas);
  await open.click();
  await panel.locator('.detail-pane .d-name').getByText('<App>', { exact: true }).waitFor();
  await tab.click();
  await source.selectOption('dom');
  await minimap.waitFor();
  await canvas.press('Enter');
  await panel.getByText('No live Vue component owns this element.').waitFor();
  assert.ok(await open.isDisabled());
  await canvas.press(']');
  await open.waitFor();
  await panel.waitForFunction(() => Array.from(document.querySelectorAll('button')).some((button) =>
    button.textContent === 'Open in Inspector' && !button.disabled));

  const count = panel.locator('.graph-toolbar [role=status]');
  const initial = Number((await count.textContent()).match(/\d+/)[0]);
  await inspected.evaluate(() => document.querySelector('#app').append(document.createElement('small')));
  await count.filter({ hasText: `${initial + 1} nodes` }).waitFor();
  await panel.getByRole('checkbox', { name: 'Auto-refresh' }).uncheck();
  await inspected.evaluate(() => document.querySelector('#app > small').remove());
  await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
  await count.filter({ hasText: `${initial} nodes` }).waitFor();
  await panel.locator('.graph-footer strong').getByText('<header>', { exact: true }).waitFor();

  await layout.getByRole('button', { name: 'Force Directed' }).click();
  await inspector.click();
  await canvas.waitFor({ state: 'detached' });
  await tab.click();
  await minimap.waitFor();
  await canvas.evaluate((element) => element.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  await panel.getByRole('alert').filter({ hasText: 'The WebGL context was lost' }).waitFor();
  await inspector.click();
  await panel.getByRole('tree', { name: 'Vue components' }).waitFor();
  await tab.click();
  await minimap.waitFor();
  await panel.evaluate(() => window.__vni.setVisible(false));
  await panel.getByRole('switch', { name: 'Enable inspector for this tab' }).click();
  await canvas.waitFor({ state: 'detached' });
  assert.ok(commands.includes('GRAPH_CLOSE'), 'leaving or hiding TreeView must close its capture session');
  assert.deepEqual(errors, []);
  await panel.close();
  await inspected.close();
  console.log('  ok  TreeView layouts, minimap, selection, DOM refresh, and teardown');
}

// Dragging a node must pull its neighbours (Verlet springs), then everything must spring back to rest.
async function checkNodeDrag(panel, layout, canvas) {
  await panel.evaluate(() => {
    const OriginalWorker = window.Worker;
    window.__layoutTrace = { replies: [], sent: [], OriginalWorker };
    window.Worker = class extends OriginalWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => data.positions && window.__layoutTrace?.replies.push({
          settled: data.settled, bounds: data.bounds, positions: Array.from(data.positions),
        }));
      }
      postMessage(message, transfer) {
        if ('drag' in message || 'release' in message) window.__layoutTrace?.sent.push(message);
        super.postMessage(message, transfer);
      }
    };
  });
  await layout.getByRole('button', { name: 'Tidy Tree', exact: true }).click();
  await panel.waitForFunction(() => window.__layoutTrace.replies.some((reply) => reply.settled), null, { timeout: 15_000 });
  await canvas.press('f');
  const { rest, bounds } = await panel.evaluate(() => {
    const reply = window.__layoutTrace.replies.find((item) => item.settled);
    return { rest: reply.positions, bounds: reply.bounds };
  });
  const box = await canvas.boundingBox();
  const [x0, y0, x1, y1] = bounds;
  const scale = Math.min(3, Math.max(1, box.width - 116) / Math.max(1, x1 - x0), Math.max(1, box.height - 116) / Math.max(1, y1 - y0));
  const nodes = rest.length / 2;
  const target = nodes - 1;
  const screen = (i, dx = 0, dy = 0) => ({
    x: box.x + box.width / 2 + (rest[i * 2] - (x0 + x1) / 2) * scale + dx,
    y: box.y + box.height / 2 - (rest[i * 2 + 1] - (y0 + y1) / 2) * scale + dy,
  });
  const grab = screen(target);
  await panel.mouse.move(grab.x, grab.y);
  await panel.mouse.down();
  const pull = screen(target, 90, 70);
  await panel.mouse.move(pull.x, pull.y, { steps: 8 });
  await panel.waitForFunction(() => window.__layoutTrace.sent.some((message) => 'drag' in message));
  const moved = await panel.waitForFunction((target) => {
    const last = window.__layoutTrace.replies.at(-1).positions;
    return last.length > 0 && !window.__layoutTrace.replies.at(-1).settled ? last : null;
  }, target).then((handle) => handle.jsonValue());
  const displaced = (positions, i) => Math.hypot(positions[i * 2] - rest[i * 2], positions[i * 2 + 1] - rest[i * 2 + 1]);
  assert.ok(displaced(moved, target) > 20, 'the dragged node should leave its resting position');
  let neighbours = 0;
  for (let i = 0; i < nodes; i++) if (i !== target && displaced(moved, i) > 1) neighbours++;
  assert.ok(neighbours > 0, 'dragging a node should tug other nodes along');
  await panel.mouse.up();
  await panel.waitForFunction(() => window.__layoutTrace.sent.some((message) => message.release));
  await panel.waitForFunction(() => window.__layoutTrace.replies.at(-1).settled, null, { timeout: 15_000 });
  const final = await panel.evaluate(() => window.__layoutTrace.replies.at(-1).positions);
  assert.ok(final.every((value, i) => Math.abs(value - rest[i]) < 1e-3), 'the graph should spring back to rest');
  await panel.evaluate(() => {
    window.Worker = window.__layoutTrace.OriginalWorker;
    delete window.__layoutTrace;
  });
}

export async function benchmarkTreeView(context, fixtureUrl, panelUrl, refreshHz) {
  for (const shape of ['broad', 'uneven']) {
    for (const source of ['components', 'dom']) {
      const inspected = await context.newPage();
      await inspected.goto(new URL(`?graph=${shape}`, fixtureUrl).href);
      await inspected.waitForFunction(() => document.querySelectorAll('#app i').length >= 12_000);
      const bridge = new Map();
      let finalRead;
      const { panel, errors } = await openPanel(context, inspected, fixtureUrl, panelUrl, (expression, ms) => {
        const command = expression.match(/\bGRAPH_[A-Z]+\b/)?.[0];
        if (command) bridge.set(command, (bridge.get(command) ?? 0) + ms);
        if (command === 'GRAPH_READ') finalRead?.(expression);
      });
      const cdp = await context.newCDPSession(panel);
      const tab = panel.getByRole('tab', { name: 'TreeView' });
      const runtimeInfo = panel.getByRole('tab', { name: 'Runtime info', exact: true });
      await tab.click();
      await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).click();
      await panel.getByRole('checkbox', { name: 'Auto-refresh' }).uncheck();
      const ready = panel.getByRole('button', { name: 'Graph minimap' });
      await ready.waitFor();
      await panel.getByLabel('Source', { exact: true }).selectOption(source);
      await ready.waitFor();
      const count = Number((await panel.locator('.graph-toolbar [role=status]').textContent()).split(' ')[0].replaceAll(',', ''));
      assert.ok(count > 12_000 && count < 25_000);
      bridge.clear();
      let reads = 0;
      const complete = new Promise((resolve) => {
        finalRead = () => { if (++reads === Math.ceil(count / 512)) resolve(performance.now()); };
      });
      const captured = performance.now();
      await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
      const captureTimeout = AbortSignal.timeout(15_000);
      const captureWallMs = Math.round(await Promise.race([
        complete,
        new Promise((_, reject) => captureTimeout.addEventListener('abort', () => reject(captureTimeout.reason), { once: true })),
      ]) - captured);
      finalRead = undefined;
      const captureBridgeMs = Math.round(bridge.get('GRAPH_CAPTURE') ?? 0);
      const readBridgeMs = Math.round(bridge.get('GRAPH_READ') ?? 0);
      const viewport = await panel.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
      const heap = [];
      const recordHeap = async () => {
        await cdp.send('HeapProfiler.collectGarbage');
        const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
        heap.push({ jsMiB: +(usedSize / 2 ** 20).toFixed(2), backingMiB: +(backingStorageSize / 2 ** 20).toFixed(2) });
      };
      await recordHeap();
      for (const layout of ['radial', 'tidy', 'cluster', 'force']) {
        const result = await panel.evaluate(async ({ layout, refreshHz, inspectZoom }) => {
          const canvas = document.querySelector('.graph-viewport');
          const active = document.querySelector('.graph-layout [aria-pressed=true]');
          const status = document.querySelector('.graph-toolbar [role=status]');
          const mini = document.querySelector('.graph-map');
          const { left, top, width, height } = canvas.getBoundingClientRect();
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const switchTo = (value) => document.querySelector(`.graph-layout [data-layout="${value}"]`).click();
          if (active.dataset.layout === layout) {
            switchTo('tidy');
            await frame();
          }
          let firstLayoutMs = 0, firstSettledMs = 0;
          const OriginalWorker = window.Worker;
          window.Worker = class extends OriginalWorker {
            constructor(...args) {
              super(...args);
              this.addEventListener('message', ({ data }) => {
                if (!data.positions) return;
                if (!firstLayoutMs) firstLayoutMs = performance.now() - start;
                if (data.settled) firstSettledMs = performance.now() - start;
              });
            }
          };
          const start = performance.now();
          switchTo(layout);
          await Promise.resolve();
          window.Worker = OriginalWorker;
          while (!firstLayoutMs || mini.classList.contains('graph-map-hidden')) {
            if (performance.now() - start > 5000) throw new Error(`No first layout for ${layout}`);
            await frame();
          }
          // Observe actual WebGL draws (not idle animation frames) on the production canvas.
          const gl = canvas.getContext('webgl2');
          const proto = WebGL2RenderingContext.prototype;
          const normal = { drawArrays: proto.drawArrays, drawElementsInstanced: proto.drawElementsInstanced };
          const frames = [];
          let measuredFrames = frames;
          let submittedNodes = 0, submittedEdges = 0;
          let timestamp = 0;
          for (const method of Object.keys(normal)) proto[method] = function (...args) {
            if (this === gl && timestamp) {
              if (measuredFrames.at(-1) !== timestamp) measuredFrames.push(timestamp);
              if (method === 'drawArrays') submittedNodes = Math.max(submittedNodes, args[2]);
              else submittedEdges = Math.max(submittedEdges, args[4]);
            }
            return normal[method].apply(this, args);
          };
          let concurrentFrames = 0;
          async function replay() {
            for (let i = 0; i <= 144; i++) {
              const now = await frame();
              const settling = status?.textContent.includes('Laying out');
              if (i === 144) break;
              timestamp = now;
              if (settling) concurrentFrames++;
              canvas.dispatchEvent(new KeyboardEvent('keydown', { key: i % 24 < 12 ? 'ArrowRight' : 'ArrowLeft' }));
              canvas.dispatchEvent(new WheelEvent('wheel', {
                clientX: left + width * 0.5, clientY: top + height * 0.5, deltaY: i % 24 < 12 ? -12 : 12,
                cancelable: true,
              }));
            }
          }
          const detailFrames = [];
          try {
            await replay();
            if (inspectZoom) {
              // Zoom into the branch nearest the center, exercising the label index and full curve tessellation.
              for (let i = 0; i < 18; i++) canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
              await frame();
              measuredFrames = detailFrames;
              await replay();
            }
          } finally {
            Object.assign(proto, normal);
          }
          while (!firstSettledMs && performance.now() - start < 20_000) {
            await frame();
          }
          if (!firstSettledMs) throw new Error(`${layout} did not settle.`);
          const deltas = frames.slice(1).map((time, i) => time - frames[i]).sort((a, b) => a - b);
          const interval = 1000 / refreshHz;
          const detailDeltas = detailFrames.slice(1).map((time, i) => time - detailFrames[i]).sort((a, b) => a - b);
          return {
            layout, drawnFrames: frames.length, concurrentFrames, submittedNodes, submittedEdges,
            firstLayoutMs: Math.round(firstLayoutMs), settledMs: Math.round(firstSettledMs),
            medianMs: +deltas[Math.floor(deltas.length / 2)].toFixed(2),
            p95Ms: +deltas[Math.ceil(deltas.length * 0.95) - 1].toFixed(2),
            missedDisplayFrames: deltas.reduce((sum, delta) => sum + Math.max(0, Math.round(delta / interval) - 1), 0),
            over60HzBudget: deltas.filter((delta) => delta > 17).length,
            ...(detailDeltas.length ? {
              detailP95Ms: +detailDeltas[Math.ceil(detailDeltas.length * 0.95) - 1].toFixed(2),
              detailOver60HzBudget: detailDeltas.filter((delta) => delta > 17).length,
            } : {}),
          };
        }, { layout, refreshHz, inspectZoom: source === 'dom' && shape === 'uneven' && layout === 'radial' });
        assert.equal(result.submittedNodes, count, 'all graph nodes must be submitted to the GPU');
        assert.equal(result.submittedEdges, count - 1, 'all graph edges must be submitted to the GPU');
        console.log(JSON.stringify({ shape, source, count, viewport, refreshHz, ...result }));
      }
      for (let i = 0; i < 3; i++) {
        await runtimeInfo.click();
        await ready.waitFor({ state: 'detached' });
        await recordHeap();
        await tab.click();
        await ready.waitFor();
        await recordHeap();
      }
      console.log(JSON.stringify({ shape, source, captureWallMs, captureBridgeMs, readBridgeMs, heap }));
      assert.deepEqual(errors, []);
      await panel.close();
      await inspected.close();
    }
  }
}
