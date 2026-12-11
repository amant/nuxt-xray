import assert from 'node:assert/strict';
import { openPanel } from './panel.mjs';

/**
 * GTM tab end-to-end in Chrome: real panel build and real page runtime (only the DevTools transport is mocked).
 * Covers history import, live capture through a GTM-style re-wrapped `push`, gtag classification, consent state,
 * the element highlight, and that the page's own `push` keeps working and is restored when the inspector is turned off.
 */
export async function checkGtmPanel(browser, fixtureUrl) {
  const context = await browser.newContext();
  const ok = (name) => console.log(`  ok  ${name}`);
  try {
    const inspected = await context.newPage();
    const pageErrors = [];
    inspected.on('pageerror', (e) => pageErrors.push(String(e)));
    await inspected.goto(fixtureUrl);
    await inspected.waitForSelector('.async-panel');
    await inspected.evaluate(() => {
      window.dataLayer = [{ event: 'gtm.js', 'gtm.start': Date.now() }, { event: 'page_data', page: 'home' }];
      window.gtag = function () {
        window.dataLayer.push(arguments);
      };
      const btn = document.createElement('button');
      btn.id = 'gtm-buy';
      btn.className = 'buy primary';
      btn.textContent = 'Buy';
      document.body.appendChild(btn);
      window.__originalPush = window.dataLayer.push;
    });

    const { panel, errors } = await openPanel(context, inspected, fixtureUrl);
    await panel.setViewportSize({ width: 1280, height: 800 });
    await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).click();
    await panel.getByRole('tab', { name: 'GTM', exact: true }).click();
    const rows = panel.locator('.gtm-row');
    await rows.filter({ hasText: 'page_data' }).waitFor();
    assert.match((await rows.filter({ hasText: 'page_data' }).textContent()) ?? '', /history/);
    ok('existing dataLayer content is imported as history');

    // GTM replaces push with its own wrapper after our hook; the chain has to keep working.
    const result = await inspected.evaluate(() => {
      const before = window.dataLayer.push;
      let gtmSaw = 0;
      window.dataLayer.push = function (...args) {
        gtmSaw++;
        return before.apply(this, args);
      };
      const ret = window.dataLayer.push({ event: 'add_to_cart', value: 19.9 });
      window.gtag('consent', 'update', { ad_storage: 'granted' });
      window.gtag('event', 'purchase', { transaction_id: 'T-1' });
      window.dataLayer.push({ event: 'gtm.click', 'gtm.element': document.getElementById('gtm-buy') });
      return { ret, gtmSaw, length: window.dataLayer.length, last: window.dataLayer[window.dataLayer.length - 1].event };
    });
    assert.equal(result.gtmSaw, 4, 'the page-side wrapper chain still receives every push');
    assert.equal(result.last, 'gtm.click');
    for (const name of ['add_to_cart', 'consent update', 'event purchase', 'gtm.click']) {
      await rows.filter({ hasText: name }).first().waitFor({ timeout: 10_000 });
    }
    ok('live pushes and gtag() calls are captured through a re-wrapped push');

    await rows.filter({ hasText: 'add_to_cart' }).first().click();
    await panel.getByText('value', { exact: true }).first().waitFor();
    ok('payload of the selected event is shown');

    await rows.filter({ hasText: 'gtm.click' }).first().click();
    await panel.getByRole('tab', { name: 'Source', exact: true }).click();
    await panel.locator('.gtm-detail code', { hasText: 'button#gtm-buy.buy.primary' }).waitFor();
    await panel.getByRole('button', { name: 'Highlight', exact: true }).click();
    await inspected.waitForSelector('[data-vue-nuxt-inspector-overlay]', { timeout: 5000 });
    ok('highlight draws an overlay over gtm.element');

    await panel.getByRole('tab', { name: 'Consent', exact: true }).click();
    await panel.getByText('ad_storage').first().waitFor();
    await panel.getByRole('tab', { name: 'Timeline', exact: true }).click();

    await panel.getByRole('button', { name: 'Clear', exact: true }).click();
    await panel.getByText('Nothing captured yet').waitFor();
    ok('clear empties the log');

    await panel.getByLabel('Enable inspector for this tab').click();
    await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).waitFor();
    const restored = await inspected.evaluate(() => {
      window.dataLayer.push = window.__originalPush;
      return window.dataLayer.push({ event: 'after_off' }) === window.dataLayer.length;
    });
    assert.ok(restored);
    assert.deepEqual(errors, [], 'panel errors');
    assert.deepEqual(pageErrors, [], 'page errors');
    ok('turning the inspector off leaves the page working');
  } finally {
    await context.close();
  }
}
