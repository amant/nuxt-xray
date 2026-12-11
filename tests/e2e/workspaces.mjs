import assert from 'node:assert/strict';
import { openPanel } from './panel.mjs';

// Toolbar heights (document top to `.diag-body`) at 520 px before specialist settings moved into disclosures.
const OLD_NARROW_HEIGHTS = { Performance: 202, Accessibility: 232, GTM: 244 };

/**
 * Workspace disclosures: the main action stays visible, specialist settings live in one labelled region
 * that opens without side effects, keeps its values, and closes with Escape back to its trigger.
 */
export async function checkWorkspaceDisclosures(browser, fixtureUrl) {
  const context = await browser.newContext();
  const ok = (name) => console.log(`  ok  ${name}`);
  try {
    const inspected = await context.newPage();
    await inspected.goto(fixtureUrl);
    await inspected.waitForSelector('.async-panel');
    const { panel, errors } = await openPanel(context, inspected, fixtureUrl);
    await panel.setViewportSize({ width: 520, height: 600 });
    await panel.getByRole('button', { name: 'Enable for this tab', exact: true }).click();

    for (const [tab, old] of Object.entries(OLD_NARROW_HEIGHTS)) {
      await panel.getByRole('tab', { name: tab, exact: true }).click();
      const top = await panel.locator('.diag-body').evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(top < old, `${tab} toolbar must be shorter than before at 520 px: ${top} >= ${old}`);
      assert.equal(await panel.locator('.options-region:visible').count(), 0, `${tab} opens with options closed`);
    }
    ok('workspace toolbars are shorter at 520 px with options closed');

    // Performance: specialist recording settings are one click away and nothing starts by opening them.
    await panel.getByRole('tab', { name: 'Performance', exact: true }).click();
    await panel.getByRole('button', { name: 'Start monitoring', exact: true }).waitFor();
    const recording = panel.getByRole('button', { name: /^Recording options/ });
    assert.equal(await recording.getAttribute('aria-expanded'), 'false');
    await recording.click();
    assert.equal(await recording.getAttribute('aria-expanded'), 'true');
    const perfRegion = panel.getByRole('region', { name: 'Recording options' });
    await perfRegion.getByRole('button', { name: 'Reload with instrumentation', exact: true }).waitFor();
    await perfRegion.getByRole('switch', { name: 'Deep inspection' }).focus();
    await panel.keyboard.press('Escape');
    await perfRegion.waitFor({ state: 'hidden' });
    assert.equal(await recording.evaluate((el) => el === document.activeElement), true, 'Escape returns focus to the trigger');
    assert.equal(await recording.getAttribute('aria-expanded'), 'false');
    assert.equal(await panel.getByRole('button', { name: 'Start monitoring', exact: true }).count(), 1, 'opening options must not start monitoring');
    ok('Recording options hold instrumentation and close with Escape to the trigger');

    // Accessibility: scope lives in Scan options, and opening them does not load the engine.
    await panel.getByRole('tab', { name: 'Accessibility', exact: true }).click();
    await panel.getByRole('button', { name: 'Scan page', exact: true }).waitFor();
    await panel.getByRole('button', { name: /^Scan options/ }).click();
    const a11yRegion = panel.getByRole('region', { name: 'Scan options' });
    await a11yRegion.getByRole('radio', { name: /Elements panel/ }).check();
    await panel.getByRole('button', { name: 'Scan selected element', exact: true }).waitFor();
    assert.equal(await inspected.evaluate(() => !!window.__storefrontXrayA11y), false, 'opening Scan options must not load the engine');
    await a11yRegion.getByRole('radio', { name: /Whole page/ }).check();
    await a11yRegion.getByRole('button', { name: 'Close scan options' }).click();
    await a11yRegion.waitFor({ state: 'hidden' });
    ok('Scan options set the scope without loading the engine');

    // GTM: filters keep their values across close/open and are summarised on the trigger.
    await panel.getByRole('tab', { name: 'GTM', exact: true }).click();
    const filters = panel.getByRole('button', { name: /^Filters/ });
    await filters.click();
    const gtmRegion = panel.getByRole('region', { name: 'Filters' });
    await gtmRegion.getByRole('combobox', { name: 'Vendor' }).waitFor();
    await gtmRegion.getByRole('switch', { name: 'Hide gtm.* events' }).check();
    await gtmRegion.getByRole('switch', { name: 'Hide gtm.* events' }).press('Escape');
    await gtmRegion.waitFor({ state: 'hidden' });
    assert.match(await filters.textContent(), /1 active/);
    await panel.getByRole('button', { name: /^Capture options/ }).click();
    await panel.getByRole('region', { name: 'Capture options' }).waitFor();
    assert.equal(await gtmRegion.isVisible(), false, 'only one GTM section is open at a time');
    await filters.click();
    assert.equal(await gtmRegion.getByRole('switch', { name: 'Hide gtm.* events' }).isChecked(), true, 'filters keep their values');
    await gtmRegion.getByRole('button', { name: 'Clear filters', exact: true }).click();
    assert.doesNotMatch(await filters.textContent(), /active/);
    ok('GTM filters persist across close/open and one section opens at a time');

    await panel.getByRole('tab', { name: 'Inspector', exact: true }).click();
    assert.equal(await panel.getByRole('button', { name: 'Search help' }).count(), 0);
    await panel.getByRole('button', { name: 'Expand all', exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Collapse all', exact: true }).waitFor();

    // Side-docked: one pane at a time; arrows move focus only, Enter opens details, Back restores the tree position.
    const detailPane = panel.locator('.detail-pane');
    const card = panel.getByRole('treeitem', { name: 'ProductCard', exact: true });
    assert.equal(await detailPane.isVisible(), false, 'details stay hidden until a component is activated');
    await card.focus();
    await panel.keyboard.press('ArrowDown');
    assert.equal(await detailPane.isVisible(), false, 'arrow keys only move focus');
    await card.focus();
    await card.press('Enter');
    await detailPane.waitFor({ state: 'visible' });
    assert.equal(await panel.locator('.tree').isVisible(), false);
    await panel.getByRole('button', { name: 'Back to components', exact: true }).click();
    await panel.locator('.tree').waitFor({ state: 'visible' });
    assert.equal(await card.evaluate((el) => el === document.activeElement), true, 'Back returns focus to the selected component');
    assert.equal(await detailPane.isVisible(), false);
    ok('Inspector shows one pane when side-docked and Back restores focus');

    // Very narrow docks swap seven tabs for a labelled switcher listing every workspace.
    await panel.setViewportSize({ width: 400, height: 600 });
    await panel.getByRole('combobox', { name: 'Workspace' }).waitFor();
    assert.equal(await panel.getByRole('tab').count(), 0);
    await panel.getByRole('combobox', { name: 'Workspace' }).click();
    assert.equal(await panel.getByRole('option').count(), 7);
    await panel.getByRole('option', { name: 'GTM', exact: true }).click();
    await panel.getByRole('toolbar', { name: 'GTM tracking inspector' }).waitFor();
    ok('very narrow docks use a Workspace switcher with all seven destinations');

    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
