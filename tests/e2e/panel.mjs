import assert from 'node:assert/strict';

export async function checkPanelScrolling(browser, fixtureUrl) {
  const context = await browser.newContext();
  try {
    const inspected = await context.newPage();
    await inspected.goto(fixtureUrl);
    await inspected.waitForSelector('.async-panel');
    await inspected.evaluate(() => {
      function findCard(vnode) {
        if (!vnode || typeof vnode !== 'object') return null;
        if (vnode.component?.type.__name === 'ProductCard') return vnode.component;
        for (const child of [vnode.component?.subTree, ...(Array.isArray(vnode.children) ? vnode.children : [])]) {
          const found = findCard(child);
          if (found) return found;
        }
        return null;
      }
      const card = findCard(document.getElementById('app')._vnode);
      if (!card) throw new Error('ProductCard fixture instance not found');
      for (let i = 0; i < 40; i++) card.props[`scrollProp${i}`] = `Property ${i}`;
    });

    const { panel, errors } = await openPanel(context, inspected, fixtureUrl);
    await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).click();
    await panel.getByRole('treeitem', { name: 'ProductCard', exact: true }).press('Enter');
    await panel.locator('.prop').filter({ hasText: 'scrollProp39' }).waitFor();

    const pane = panel.locator('.detail-pane');
    for (const theme of ['light', 'dark']) {
      await panel.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
      for (const viewport of [{ width: 1280, height: 720 }, { width: 520, height: 600 }]) {
        await panel.setViewportSize(viewport);
        // Side-docked widths show one pane at a time; activating the selected row opens its details.
        await panel.waitForFunction((narrow) => document.querySelector('.inspector-split').classList.contains('single') === narrow, viewport.width < 600);
        if (viewport.width < 600 && !(await pane.isVisible())) await panel.getByRole('treeitem', { name: 'ProductCard', exact: true }).press('Enter');
        await pane.waitFor({ state: 'visible' });
        const sections = pane.locator('.details > .p-panel-toggleable:visible');
        const spacing = await sections.evaluateAll((els) => els.map((el) => ({
          border: ['Right', 'Bottom', 'Left'].map((side) => getComputedStyle(el)[`border${side}Width`]).join(' '),
          divider: getComputedStyle(el).borderTopWidth,
          margin: getComputedStyle(el).margin,
          header: getComputedStyle(el.querySelector('.p-panel-header')).paddingInlineStart,
          content: getComputedStyle(el.querySelector('.p-panel-content')).paddingInlineStart,
        })));
        assert.ok(spacing.length > 0 && spacing.every(({ border, margin, header, content }) =>
          border === '0px 0px 0px' && margin === '0px' && parseFloat(header) > 0 && parseFloat(content) > 0),
        `inspector sections must retain padding without side borders or margins (${theme}, ${viewport.width}px): ${JSON.stringify(spacing)}`);
        assert.deepEqual(spacing.map((s) => s.divider), spacing.map((_, i) => (i === 0 ? '0px' : '1px')), `a divider sits between accordions only (${theme}, ${viewport.width}px)`);
        assert.equal(await panel.locator('.prop').first().evaluate((el) => getComputedStyle(el).borderBottomWidth), '0px', 'prop rows have no divider');
        await pane.evaluate((el) => { el.scrollTop = 0; });
        const prop = panel.locator('.prop').filter({ hasText: 'scrollProp0' });
        assert.equal(await prop.getByRole('textbox', { name: 'Edit scrollProp0', exact: true }).count(), 0, 'values read as text until Edit is chosen');
        assert.equal(await prop.locator('.vn').count(), 1, 'a primitive value is shown once');
        await prop.hover();
        await prop.getByRole('button', { name: 'Edit scrollProp0', exact: true }).click();
        const editor = prop.getByRole('textbox', { name: 'Edit scrollProp0', exact: true });
        assert.equal(await editor.evaluate((el) => el === document.activeElement), true, 'opening the editor focuses it');
        const copy = prop.getByRole('button', { name: 'Copy value', exact: true });
        await prop.hover();
        await editor.focus();
        const inputBounds = await editor.boundingBox();
        const copyBounds = await copy.boundingBox();
        const paneBounds = await pane.boundingBox();
        assert.ok(copyBounds.x >= inputBounds.x + inputBounds.width || copyBounds.y >= inputBounds.y + inputBounds.height,
          'copy actions must not overlap the editor');
        assert.ok(copyBounds.x + copyBounds.width <= paneBounds.x + paneBounds.width, 'copy actions must fit inside the pane');
        await editor.press('Escape');
        assert.equal(await prop.getByRole('button', { name: 'Edit scrollProp0', exact: true }).evaluate((el) => el === document.activeElement), true, 'Escape returns focus to Edit');
        const dimensions = await pane.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
        assert.ok(dimensions.scroll > dimensions.client, 'fixture must overflow the details pane');
        await pane.hover();
        await panel.mouse.wheel(0, 100000);
        await panel.waitForFunction(() => document.querySelector('.detail-pane').scrollTop > 0, null, { timeout: 2000 });
        await panel.waitForFunction(() => {
          const pane = document.querySelector('.detail-pane');
          return pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1;
        }, null, { timeout: 2000 });
        const last = await panel.locator('.prop').last().boundingBox();
        const bounds = await pane.boundingBox();
        assert.ok(last.y >= bounds.y && last.y + last.height <= bounds.y + bounds.height, 'last property must be reachable');
        assert.equal(await panel.locator('.tree').evaluate((el) => el.scrollTop), 0, 'details must scroll independently of the tree');
        console.log(`  ok  inspector properties scroll independently (${theme}, ${viewport.width}px)`);
      }
    }
    assert.deepEqual(errors, [], 'panel must not report browser errors');
  } finally {
    await context.close();
  }
}

/** Opens the real built panel against `inspected`; only the DevTools transport is mocked. */
export async function openPanel(context, inspected, fixtureUrl, panelUrl = new URL('panel/panel.html', fixtureUrl).href, onEval) {
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.exposeFunction('inspectEval', async (expression) => {
    const start = performance.now();
    try {
      return { result: await inspected.evaluate(expression) };
    } catch (e) {
      return { exception: { value: String(e) } };
    } finally {
      onEval?.(expression, performance.now() - start);
    }
  });
  await panel.addInitScript(({ panelUrl }) => {
    const event = () => ({ addListener() {}, removeListener() {} });
    const storage = () => {
      const values = {};
      return {
        async get(key) { return { [key]: values[key] }; },
        async set(update) { Object.assign(values, update); },
      };
    };
    // Only the DevTools transport is mocked; Vue, PrimeVue, styles and page runtime are real.
    window.chrome = {
      devtools: {
        inspectedWindow: {
          tabId: 1,
          eval(expression, cb) { window.inspectEval(expression).then(({ result, exception }) => cb(result, exception)); },
          getResources(cb) { cb([]); },
        },
        panels: { themeName: 'light' },
        network: { onNavigated: event(), onRequestFinished: event(), getHAR(cb) { cb({ entries: [] }); } },
      },
      storage: { session: storage(), local: storage() },
      runtime: {
        getURL: (file) => new URL(file, panelUrl).href,
        getManifest: () => ({ version: '0.0.0-e2e' }),
        connect() {
          let receive;
          return {
            onMessage: { addListener(cb) { receive = cb; } },
            onDisconnect: event(),
            postMessage(request) {
              queueMicrotask(() => receive({ id: request.id, ok: true, data: { attached: false, instrumented: false } }));
            },
            disconnect() {},
          };
        },
      },
    };
  }, { panelUrl });
  await panel.goto(panelUrl);
  return { panel, errors };
}
