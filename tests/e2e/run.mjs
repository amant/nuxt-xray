// Browser e2e: loads a real production Vite build of a Vue 3 app in Chrome, injects dist/runtime.js
// (exactly what the DevTools panel does) and drives the command contract against it.
// Requires `npm run build` (for dist/runtime.js) and a Chrome install (CHROME_PATH to override).
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { checkWorkspaceDisclosures } from './workspaces.mjs';
import { checkPanelScrolling } from './panel.mjs';
import { checkAccessibilityPanel } from './accessibility.mjs';
import { checkGtmPanel } from './gtm.mjs';
import { benchmarkTreeView, checkTreeView } from './treeview.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixtureDir = join(root, 'tests/fixtures/vue3-vite/dist');
const panelDir = join(root, 'dist');
const runtimeSrc = readFileSync(join(root, 'dist/runtime.js'), 'utf8');
const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((req, res) => {
  const requestUrl = new URL(req.url, 'http://x');
  const rel = normalize(decodeURIComponent(requestUrl.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = rel.startsWith('/panel/') ? join(panelDir, rel.slice('/panel/'.length)) : join(fixtureDir, rel);
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return res.writeHead(404).end();
  const headers = { 'content-type': mime[extname(file)] ?? 'application/octet-stream' };
  if (rel === '/panel/panel.html' && requestUrl.searchParams.has('extension-csp')) {
    headers['content-security-policy'] = "script-src 'self'; object-src 'self'; worker-src 'self'";
  }
  res.writeHead(200, headers).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const check = (name, cond, extra) => {
  console.log(`${cond ? '  ok ' : 'FAIL '} ${name}${!cond && extra !== undefined ? ` -> ${JSON.stringify(extra)}` : ''}`);
  if (!cond) failed++;
};

const benchmark = process.argv.includes('--treeview-benchmark');
if (benchmark || process.argv.includes('--treeview-extension')) {
  try {
    const context = await chromium.launchPersistentContext('', {
      executablePath: CHROME, headless: false, viewport: null,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--window-size=1280,850'],
    });
    try {
      const cdp = await context.browser().newBrowserCDPSession();
      const { id } = await cdp.send('Extensions.loadUnpacked', { path: panelDir });
      const panelUrl = `chrome-extension://${id}/panel.html`;
      if (benchmark) {
        const refreshHz = Number(process.env.TREEVIEW_REFRESH_HZ);
        if (!(refreshHz > 0)) throw new Error('Set TREEVIEW_REFRESH_HZ to the desktop display refresh rate.');
        const { gpu } = await cdp.send('SystemInfo.getInfo');
        console.log(JSON.stringify({ devices: gpu.devices, featureStatus: gpu.featureStatus }));
        if (gpu.featureStatus.webgl !== 'enabled') throw new Error('Hardware WebGL is required for this benchmark.');
        await benchmarkTreeView(context, url, panelUrl, refreshHz);
      } else await checkTreeView(context, url, panelUrl);
    } finally {
      await context.close();
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  process.exit(0);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(url);
  await page.waitForSelector('.async-panel');

  const prodLike = await page.evaluate(() => ({
    vueApp: !!document.getElementById('app').__vue_app__,
    parent: !!document.querySelector('.card').__vueParentComponent,
    hook: !!window.__VUE_DEVTOOLS_GLOBAL_HOOK__,
  }));
  check('fixture is a production build (no __vueParentComponent, no devtools hook)', !prodLike.parent && !prodLike.hook, prodLike);

  // Some Vue versions always set __vue_app__; remove it so discovery provably relies only on container._vnode.
  await page.evaluate(() => {
    delete document.getElementById('app').__vue_app__;
  });
  await page.evaluate(runtimeSrc);
  let seq = 0;
  const send = async (command, payload = {}, $0Selector = null) => {
    const envelope = { id: ++seq, scope: { tabId: 1, frame: 'top' }, command, payload };
    const raw = await page.evaluate(
      ({ envelope, sel }) => {
        const rt = window[Symbol.for('vue-nuxt-inspector.runtime')];
        return rt.handle(JSON.stringify(envelope), sel ? document.querySelector(sel) : null, null);
      },
      { envelope, sel: $0Selector },
    );
    const parsed = JSON.parse(raw);
    return parsed.result;
  };
  const flat = (nodes, out = []) => {
    for (const n of nodes) {
      out.push(n);
      if (n.children) flat(n.children, out);
    }
    return out;
  };
  const treeNames = async (extra = {}) => {
    const r = await send('GET_COMPONENT_TREE', { defaultDepth: 12, ...extra });
    return { r, nodes: r.ok ? flat(r.data.roots) : [] };
  };

  // AC: detection without devtools hooks
  const det = await send('DETECT_APPS', {});
  check('detects the app', det.ok && det.data.apps.length === 1, det);
  check('reports Vue version', det.ok && /^3\./.test(det.data.apps[0]?.vueVersion ?? ''), det.data?.apps?.[0]);

  // tree
  const { nodes } = await treeNames();
  const names = nodes.map((n) => n.name);
  for (const n of ['App', 'ProductCard', 'Fragmented', 'AsyncPanel', 'Modal']) check(`tree contains <${n}>`, names.includes(n), names);
  check('AsyncPanel is flagged async', nodes.find((n) => n.name === 'AsyncPanel')?.flags.async === true);

  // details + redaction
  const card = nodes.find((n) => n.name === 'ProductCard');
  const det1 = await send('GET_COMPONENT', { ref: card.ref });
  check('component details load', det1.ok);
  const keys = det1.ok ? det1.data.props.map((p) => p.key) : [];
  check('props are listed', keys.includes('product') && keys.includes('featured') && keys.includes('label'), keys);
  check('defineExpose members are listed in a production build', det1.ok && ['clicks', 'reset'].every((k) => det1.data.exposed?.some((e) => e.key === k)), det1.data?.exposed);
  check('DOM elements are listed', det1.ok && det1.data.elements.length >= 1);
  check('token inside object prop is redacted', JSON.stringify(det1.data?.props).includes('abc.def.ghi') === false);

  // prop edit: boolean prop changes DOM
  check('badge absent before edit', (await page.$('.badge-featured')) === null);
  const set = await send('SET_COMPONENT_PROP', { ref: card.ref, key: 'featured', value: true });
  check('edit accepted', set.ok, set);
  await page.waitForTimeout(150);
  const ver = await send('VERIFY_COMPONENT_PROP', { ref: card.ref, key: 'featured' });
  check('edit verified as applied', ver.ok && ver.data.status === 'applied_retained' && ver.data.verified, ver.data ?? ver);
  check('DOM reflects the edit', (await page.$('.badge-featured')) !== null);

  // parent re-render overwrites the override
  await page.click('#toggle-modal');
  await page.click('#toggle-modal');
  const bad = await send('SET_COMPONENT_PROP', { ref: card.ref, key: 'featured', value: { $evil: 1 }, });
  check('type-mismatched edit does not crash', bad.ok || bad.error?.code, bad);
  const proto = await send('SET_COMPONENT_PROP', { ref: card.ref, key: '__proto__', value: 1 });
  check('prototype-pollution key rejected', !proto.ok || proto.data.status === 'rejected', proto);

  const reset = await send('RESET_COMPONENT_PROP', { ref: card.ref });
  check('reset works', reset.ok, reset);
  await page.waitForTimeout(100);
  check('DOM restored after reset', (await page.$('.badge-featured')) === null);

  // DOM -> component (via $0), including teleported and fragment content
  const sel = await send('SELECT_DOM_ELEMENT', {}, '.card-title');
  check('select DOM element maps to ProductCard', sel.ok && sel.data.name === 'ProductCard', sel);
  const selTp = await send('SELECT_DOM_ELEMENT', {}, '.modal');
  check('teleported element maps to Modal', selTp.ok && selTp.data.name === 'Modal', selTp);
  const selFrag = await send('SELECT_DOM_ELEMENT', {}, '.frag-b');
  check('fragment element maps to Fragmented', selFrag.ok && selFrag.data.name === 'Fragmented', selFrag);

  // Reveal Source: fingerprints from the live component must be found verbatim in the minified production bundle
  const hintsRes = await send('GET_SOURCE_HINTS', { ref: card.ref });
  check('source hints load', hintsRes.ok, hintsRes);
  const bundleUrl = await page.evaluate(() => [...document.scripts].map((x) => x.src).find((u) => /\.js/.test(u)));
  const bundleText = await (await fetch(bundleUrl)).text();
  const fns = hintsRes.data?.functions ?? [];
  check('component function text exists in the bundle', fns.length > 0 && fns.some((f) => bundleText.includes(f.text)), fns.map((f) => f.label));
  check('scope id (data-v-*) is exposed and present in the bundle', !!hintsRes.data?.scopeId && bundleText.includes(hintsRes.data.scopeId), hintsRes.data?.scopeId);
  check('DOM carries the same scope attribute', hintsRes.data?.scopeAttrs?.includes(hintsRes.data?.scopeId), hintsRes.data?.scopeAttrs);

  // search
  const q = await treeNames({ query: 'productcard' });
  check('search finds components by name', q.nodes.some((n) => n.matched && n.name === 'ProductCard'));

  // router-style navigation: old refs become stale, tree updates
  await page.click('#go-about');
  const stale = await send('GET_COMPONENT', { ref: card.ref });
  check('unmounted component yields a stale-reference error', !stale.ok && stale.error.code === 'STALE_REFERENCE', stale);
  const after = await treeNames();
  check('tree no longer contains ProductCard after navigation', !after.nodes.some((n) => n.name === 'ProductCard'));
  await page.click('#go-home');

  // large tree stays bounded
  await page.click('#show-big');
  const t0 = Date.now();
  const big = await send('GET_COMPONENT_TREE', { defaultDepth: 12 });
  check('large tree is capped and fast', big.ok && big.data.nodeCount <= 5100 && Date.now() - t0 < 3000, big.data && { n: big.data.nodeCount, ms: Date.now() - t0 });

  check('no page errors', pageErrors.length === 0, pageErrors);
  await checkPanelScrolling(browser, url);
  const graphContext = await browser.newContext();
  try {
    await checkTreeView(graphContext, url, new URL('panel/panel.html?extension-csp', url).href);
  } finally {
    await graphContext.close();
  }
  await checkAccessibilityPanel(browser, url);
  await checkGtmPanel(browser, url);
  await checkWorkspaceDisclosures(browser, url);
} finally {
  await browser.close();
  server.close();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall e2e checks passed');
process.exit(failed ? 1 : 0);
