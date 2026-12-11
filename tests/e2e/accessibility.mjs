import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openPanel } from './panel.mjs';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/**
 * Accessibility tab end-to-end in Chrome: real panel build, real page runtime and lazily loaded engine
 * (only the DevTools transport is mocked). Covers real contrast computation, open shadow DOM, overlays,
 * history persistence in IndexedDB, and runs axe against the panel UI itself in both themes.
 */
export async function checkAccessibilityPanel(browser, fixtureUrl) {
  const context = await browser.newContext();
  const ok = (name) => console.log(`  ok  ${name}`);
  try {
    const inspected = await context.newPage();
    const pageErrors = [];
    inspected.on('pageerror', (e) => pageErrors.push(String(e)));
    await inspected.goto(`${fixtureUrl}?token=SECRET123#frag`);
    await inspected.waitForSelector('.async-panel');
    await inspected.evaluate(() => {
      const box = document.createElement('section');
      box.id = 'a11y-fixture';
      box.innerHTML = `<p id="low" style="color:#aaaaaa;background:#ffffff;font-size:14px">Low contrast text</p><img id="noalt" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20">`;
      const host = document.createElement('x-field');
      host.id = 'shadow-host';
      host.attachShadow({ mode: 'open' }).innerHTML = '<input id="shadow-input" type="text">';
      box.appendChild(host);
      document.body.appendChild(box);
    });
    const hadAxe = await inspected.evaluate(() => 'axe' in window);

    const { panel, errors } = await openPanel(context, inspected, fixtureUrl);
    await panel.setViewportSize({ width: 1280, height: 800 });
    await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).click();
    await panel.getByRole('tab', { name: 'Accessibility', exact: true }).click();
    await panel.getByText('Nothing runs until you ask').waitFor();
    assert.equal(await inspected.evaluate(() => !!window.__storefrontXrayA11y), false, 'engine must not load before a scan');

    await panel.getByRole('button', { name: 'Scan page', exact: true }).click();
    await panel.locator('.a11y-status').getByText('Completed', { exact: true }).waitFor({ timeout: 60_000 });
    await panel.getByText('not a compliance assessment').waitFor();
    assert.equal(await inspected.evaluate(() => 'axe' in window), hadAxe, 'page window.axe must stay untouched');
    ok('accessibility scan runs lazily and completes');

    const issues = panel.locator('.a11y-issues');
    const openRule = async (search) => {
      await panel.getByRole('tab', { name: 'Issues', exact: true }).click();
      await issues.getByRole('textbox', { name: 'Search rules' }).fill(search);
      await issues.locator('.a11y-rule').first().click();
      await issues.locator('.a11y-rule-detail h3').waitFor();
    };

    await openRule('color-contrast');
    const contrastText = await issues.locator('.a11y-rule-detail').innerText();
    assert.match(contrastText, /Contrast 2\.\d+:1 \(expected 4\.5:1\)/, 'real contrast ratio is reported');
    ok('real colour contrast is computed');

    await issues.getByRole('textbox', { name: 'Search rules' }).fill('');
    await openRule('label');
    const labelText = await issues.locator('.a11y-rule-detail').innerText();
    assert.match(labelText, /#shadow-host >>> #shadow-input|x-field.* >>> /, 'open shadow-root nodes are reported with shadow-aware locators');
    ok('open shadow DOM is scanned');

    await issues.getByRole('button', { name: /^Highlight .*shadow-input/ }).click();
    await inspected.waitForFunction(() => document.querySelectorAll('[data-storefront-xray-a11y-overlay]').length > 0);
    await issues.getByRole('button', { name: 'Clear highlights', exact: true }).click();
    await inspected.waitForFunction(() => document.querySelectorAll('[data-storefront-xray-a11y-overlay] *').length === 0 && !document.querySelector('[data-storefront-xray-a11y-overlay] [style]'));
    ok('highlight overlays show and clear');

    await panel.getByRole('tab', { name: 'Contrast', exact: true }).click();
    await panel.locator('.a11y-contrast').getByText('Needs review because', { exact: false }).or(panel.locator('.a11y-contrast .finding').first()).first().waitFor();

    await panel.getByRole('tab', { name: 'Keyboard', exact: true }).click();
    await panel.getByRole('button', { name: 'Compute tab order', exact: true }).click();
    await panel.locator('.a11y-taborder li').first().waitFor();
    await panel.getByRole('button', { name: 'Show on page', exact: true }).click();
    await inspected.waitForFunction(() => document.querySelectorAll('[data-storefront-xray-a11y-overlay] *').length > 0);
    await panel.getByRole('tab', { name: 'Overview', exact: true }).click();
    await inspected.waitForFunction(() => document.querySelectorAll('[data-storefront-xray-a11y-overlay] *').length === 0);
    ok('tab-order overlay is removed when leaving the Keyboard view');

    await panel.getByRole('tab', { name: 'Structure', exact: true }).click();
    await panel.getByRole('button', { name: 'Load', exact: true }).click();
    await panel.locator('.a11y-inventory li').first().waitFor();

    await panel.getByRole('tab', { name: 'History & reports', exact: true }).click();
    await panel.getByRole('button', { name: 'Save snapshot', exact: true }).click();
    await panel.locator('.a11y-snapshots tbody tr').first().waitFor();
    await panel.getByRole('button', { name: 'Preview HTML', exact: true }).click();
    const preview = await panel.locator('.a11y-preview').innerText();
    assert.ok(preview.includes('<!doctype html>') && !preview.includes('SECRET123') && !preview.includes('#frag'), 'reports never contain query strings or fragments');
    ok('snapshot saved to IndexedDB and report previewed');

    // The panel itself must pass automated checks in both themes and at narrow widths.
    await panel.getByRole('tab', { name: 'Issues', exact: true }).click();
    await issues.getByRole('textbox', { name: 'Search rules' }).fill('');
    await issues.locator('.a11y-rule').first().click();
    await panel.addScriptTag({ content: axeSource });
    // Toasts fade in and out; measure the settled UI.
    await panel.locator('.toast').waitFor({ state: 'detached', timeout: 10_000 });
    for (const theme of ['light', 'dark']) {
      await panel.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      // PrimeVue animates colour changes; measure after transitions settle.
      await panel.waitForTimeout(600);
      for (const width of [1280, 520]) {
        await panel.setViewportSize({ width, height: 800 });
        const result = await panel.evaluate(async () => {
          const r = await window.axe.run(document.querySelector('.a11y-panel'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'], resultTypes: ['violations'] });
          return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.any.map((c) => JSON.stringify(c.data)).join(' ')}`) }));
        });
        assert.deepEqual(result, [], `axe violations in the Accessibility panel (${theme}, ${width}px)`);
        const overflow = await panel.evaluate(() => {
          const el = document.querySelector('.a11y-panel');
          return el.scrollWidth - el.clientWidth;
        });
        assert.ok(overflow <= 1, `panel must not overflow horizontally at ${width}px (${overflow}px)`);
      }
    }
    ok('accessibility panel passes axe in light/dark at 1280px and 520px');

    await panel.setViewportSize({ width: 1280, height: 800 });
    for (const view of ['Overview', 'Contrast', 'Structure', 'Keyboard', 'Guided checks', 'History & reports']) {
      await panel.getByRole('tab', { name: view, exact: true }).click();
      await panel.waitForTimeout(400);
      const result = await panel.evaluate(async () => {
        const r = await window.axe.run(document.querySelector('.a11y-panel'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'], resultTypes: ['violations'] });
        return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.any.map((c) => JSON.stringify(c.data)).join(' ')}`) }));
      });
      assert.deepEqual(result, [], `axe violations in the ${view} view`);
    }
    ok('every accessibility subview passes axe (dark)');

    await panel.getByRole('tab', { name: 'Inspector', exact: true }).click();
    await inspected.waitForFunction(() => document.querySelectorAll('[data-storefront-xray-a11y-overlay] *').length === 0);
    assert.deepEqual(errors, [], 'panel must not report browser errors');
    assert.deepEqual(pageErrors, [], 'inspected page must not report errors');
  } finally {
    await context.close();
  }
}
