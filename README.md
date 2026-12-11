# Nuxt-XRay

A Chrome extension for inspecting **production-built** Vue 3 / Nuxt applications — no source maps, dev mode or Vue DevTools hook required.

![X-ray](/public/icons/nuxt-x-ray-heart.svg "X-Ray")

## Build & install

```bash
pnpm install
pnpm build          # builds dist/ (extension) — runtime.js (page script) + panel
```

Chrome → `chrome://extensions` → enable *Developer mode* → **Load unpacked** → select `dist/`. Open DevTools on a page and choose the **Vue/Nuxt Inspector** panel.

## Usage

- **Off by default, per tab:** use the *Enabled for this tab* switch in the panel header. While off, nothing is injected into or read from the page. The state belongs to the inspected tab (kept in `chrome.storage.session`, so it resets when the browser closes) and turns off automatically if the tab navigates to a different origin. Turning it off disposes the page script and reverts any prop edits.
- **Inspector:** component tree with search (name, `#uid`, CSS, XPath or quoted text), async/teleport/suspense badges, lazy expansion with icon buttons for Expand all / Collapse all (capped at 5000 scanned nodes). The details pane shows metadata, parent/children, DOM elements, props, attrs, setup state and data.
- **TreeView:** opens in Components / Radial Tree. Switch to DOM to see physical element ancestry inside Vue containers, excluding out-of-container Teleports. All four layouts use GPU-drawn Bézier links and glowing nodes, and nodes move with springy Verlet physics: they bounce into place when you switch layout or the graph changes, and you can drag a node to pull the tree along (reduced-motion settings skip the bounce). Zoom in on dense graphs to reveal labels. Drag empty space to pan, click the minimap to recenter or drag its rectangle to pan, or press **F** to fit. Pick a **Layout**, then select a node to see what owns it and open its Vue component in Inspector. If WebGL fails, **Open Inspector** takes you to the component tree. The graph requires WebGL 2 and reports partial results above 25,000 nodes.
- **Reveal Source:** production bundles have no source maps to follow, so the inspector triangulates instead. It reads fingerprints from the live component (exact `setup()`/`render()` text, the `data-v-*` scope id, CSS-module class hashes, `__file` when present), searches every loaded script and stylesheet via `inspectedWindow.getResources()`, and opens the strongest match at its line and column in the Sources panel. All matches are listed in a *Source* section, each clickable. Components in chunks that have not loaded yet cannot be found.
- **Pick from page:** press **Pick from page** and click an element on the inspected page to select the component that owns it. Hovering (or keyboard-focusing) a tree row shows **Highlight & scroll**, **Reveal in Elements** and **Reveal Source** actions that go the other way; they select the row first.
- **Prop editing:** boolean / string / number / JSON editors with declared-type validation. Results are verified by a read-back; edits that are rejected or overwritten by the parent show a toast, successful edits are silent. An edited prop gets an accent border and a restore icon on hover/focus; the details header also shows how many props are edited and a **Restore props** button for all at once. Edits are runtime-only and are not persisted.
- **Nuxt payload:** read-only view of the live `useNuxtApp().payload`, or a labelled *snapshot* of `#__NUXT_DATA__` / `window.__NUXT__` when no live context is reachable. The toolbar shows which source is in use. Search, icon buttons for Expand all / Collapse all, changed-value highlighting, **Refresh payload**, optional live refresh (live source only).
- **Nuxt hooks:** a **Payload | Hooks** toggle on the same tab lists the live Nuxt (hookable) hooks with listener counts, executions, total/avg/max durations, and per-listener rows whose **Open** button jumps to the function in Sources. Counting starts when the view opens; reload with instrumentation to also capture startup hooks (`app:created`, `app:mounted`, …). Async durations are wall-clock; `hookOnce`, native and bound listeners can't be linked.
- **Nuxt plugins:** the **Plugins** segment lists the app's object-syntax plugins (`defineNuxtPlugin({ name, setup, … })`) with `parallel`, `dependsOn`, hooks and `env` flags, and an **Open** button that jumps to the plugin in Sources (exact script location from the debugger, else a function-text search of the loaded bundles). Nuxt does not keep its plugin list, so this needs deep inspection (`chrome.debugger`, started from the view). Limits: startup order is not recoverable, plain `defineNuxtPlugin(fn)` plugins are untagged and not found, plugins in not-yet-loaded chunks are missing.
- **Redaction:** values under sensitive-looking keys (password, token, secret, cookie, …) and JWT/Bearer-like strings are masked until explicitly revealed.
- **Console helper (opt-in):** exposes `$vni` (never overwrites existing page globals).
- **Runtime info:** first answers whether Vue was detected (version, Nuxt, app count), then warnings and a log of inspection failures with their codes. The apps table and runtime capabilities are under **Detection details**.
- **Performance tab:** memory, component lifecycle and footprint, leak suspicion (multi-signal, GC-verified, with evidence and next steps), main-thread busy % (not CPU utilization), network, resources, storage, a timeline and JSON/HTML/CSV reports. Every metric is labelled *measured*, *estimated*, *inferred* or *unavailable*. Press **Start monitoring**; nothing runs in the page before that. Sampling interval, **Deep inspection** and reloading with instrumentation are under **Recording options**, whose button summarises any non-default setting. Start with the **Overview**, then use **Memory** (Start baseline → repeat an interaction → Mark cycle). Details: [docs/performance-diagnostics.md](docs/performance-diagnostics.md); example output: [docs/sample-report.html](docs/sample-report.html).

### Accessibility tab

Works on any page (Vue is not required), needs no extra permissions and sends nothing off the machine. Nothing is scanned until you press **Scan page**. Under **Scan options** you can switch the scope to the element selected in the Elements panel (`$0`, a component-scope result with no page score; the button then reads **Scan selected element**), choose the standard, toggle best practices and set a state label. The button summarises the current choices while closed. After a scan, **Save snapshot** and **Export report** appear in the status row. Tab selection, refresh, mutations and route changes only mark results *stale*.

- **Engine:** a pinned [axe-core](https://github.com/dequelabs/axe-core) 4.14.1, built into `dist/accessibility.js` and loaded into the page only on the first accessibility action. It runs as a private instance; an existing page `window.axe` is never read or replaced. Presets cover WCAG 2.0/2.1/2.2 A and AA (default 2.2 AA) plus an optional best-practices toggle. Scans can be cancelled and time out after 2 minutes.
- **Overview:** score, outcome and impact counts, needs-review count, manual-check progress and coverage. Each count links to the filtered findings.
- **Issues:** searchable rule groups split into violations / needs review / passes / not applicable, with impact, WCAG tags, engine messages, help links and a bounded text-only preview of each node. Every node has **Highlight**, **Reveal** (in Elements) and **Locator** (copy; open shadow roots use `>>>`) actions, plus **Component** (opens its Vue owner in the Inspector) on Vue pages.
- **Contrast:** measured ratios and thresholds for automated findings. A calculator with alpha compositing covers AA/AAA normal and large text and non-text (3:1). Gradients, images and ambiguous layering are left as *needs review*; colours are never guessed.
- **Structure:** headings outline, landmarks, images, links/buttons, forms and ARIA, with computed accessible names from `dom-accessibility-api`. This is a DOM-derived inspection, not Chrome's accessibility tree or a screen-reader transcript.
- **Keyboard:** an *estimated* tab order from `tabbable` with numbered overlays and positive-tabindex warnings, and opt-in recording of focus *observed* while you operate the page. It never moves focus or clicks, and it does not claim to prove the absence of keyboard traps.
- **Guided checks:** original manual checklists (alternatives, order, visible focus, keyboard, dialogs, form errors, reflow/zoom/spacing, motion, media) with status, notes and attached `$0` targets. Results are marked stale when the page changes and never affect automated results.
- **History & reports:** explicit save to IndexedDB in the panel's origin, named baseline, comparison of two snapshots (or a snapshot against the current scan), and JSON/HTML/CSV export. Retention is whichever comes first: 50 snapshots or 20 MiB. Storage failures are reported, not hidden.

**Score:** `round(100 × passing WCAG rules ÷ (passing + failing WCAG rules))`, with equal rule weights. Needs-review rules, best practices, manual checks and not-applicable rules are excluded. No score is shown when nothing was evaluated, and the score is qualified when checks are unresolved, the scope is a single element or frames were skipped. It is an *X-Ray automated-check score, not a compliance assessment*. Automated rules cover only part of WCAG, and zero findings do not mean the page conforms.

**Coverage limits:** the top document and open shadow roots only. Iframes are reported as unscanned and closed shadow roots cannot be reached. X-Ray's own overlays are excluded from scans and are cleared before measuring contrast. Overlays, focus listeners and live element references are released on disable, navigation, panel hide, or when the 30 s lease the panel keeps renewing expires.

**Privacy:** saved and exported data reduce URLs to origin + path (no query, fragment or credentials). Node previews, engine messages and notes are opt-in for each snapshot, and input values and raw page HTML are never stored. HTML reports are escaped and carry a restrictive CSP. CSV cells that look like formulas are neutralised.

**Licences:** axe-core is MPL-2.0; `dom-accessibility-api` and `tabbable` are MIT. Their licence texts ship in `dist/licenses/`.

### GTM tab

Shows the tracking activity of **any page** (Vue is not required): every `dataLayer` push, `gtag()` / `ga()` call, consent update and outgoing tracking request, newest at the bottom. It needs no extra permissions and sends nothing off the machine.

- **Capture:** when the inspector is turned on for the tab, `dataLayer.push` is wrapped (no reload, no debugger banner). The wrapper records the call and then forwards `this`, arguments and the return value untouched, and re-wraps if GTM or the page replaces `push` or the array. Items already in the array are imported as *history*; their time and caller are unknown. Extra data layer names can be added under **Capture options**, and names announced by a GTM loader (`gtm.js?…&l=`) are found automatically. Up to 1000 events are buffered in the page.
- **Timeline:** time since page load, gap to the previous row, type, name, vendor and a payload preview. Search stays in the toolbar; row type, vendor and hiding GTM's own `gtm.*` events are under **Filters**, whose button shows how many are active. When filters hide every row, the timeline says so and offers to clear them. **Pause** freezes the display while capture continues and shows queued rows on resume; **Clear** empties the log; **Preserve log** (remembered, under **Capture options**) keeps rows across full page loads and marks each navigation.
- **Details:** a redacted payload tree, decoded request parameters, the call site (opens in Sources) and a raw JSON view. For `gtm.element` events, **Highlight** draws an overlay over the element while the page still holds it.
- **Requests:** read from the DevTools network log for GA4 (including batched POSTs), Universal Analytics, Google Ads, Floodlight, GTM/gtag loads, Meta, TikTok, Pinterest, LinkedIn, Bing and Adobe, matched by path and parameters so first-party server-side GTM endpoints are recognised. Blocked or failed requests are flagged. Only requests made while DevTools was open are available.
- **Containers & tags** and **Consent:** GTM / GA4 / Ads IDs from scripts, `window.google_tag_manager` and `gtag('config')`; data layers and whether they are hooked; vendors seen on the network; the current Consent Mode state with a timeline of `default` / `update` commands.
- **Export:** under **Export**, the visible rows as JSON or CSV. Exports reduce URLs to origin + path, mask identifier-like values (client and click IDs, e-mail addresses, …) and neutralise spreadsheet formulas.

**Inferred data is labelled.** GTM does not say which tags a container holds or fired, so tags are inferred from requests. A request is linked to an event by event name (*name match*) or, failing that, by time (*inferred by time*). `ga()` capture and the consent state read from `google_tag_data` are best-effort.

**Limits:** events pushed before the hook was installed have no timestamp or caller; very busy pages can overflow the page buffer (reported as *dropped*); server-side endpoints on fully custom paths may not be recognised; only the top frame is observed. Payloads are redacted for JWT/Bearer-like strings and sensitive keys; the UI otherwise shows the data as pushed.

### Permissions and overhead

- `debugger` is declared in the manifest but is attached **only when you switch on "Deep inspection"** (Chrome shows its "is debugging this browser" banner). It unlocks measured heap size, forced GC, main-thread busy %, heap snapshots and listener/timer instrumentation.
- `cookies` and site access are **optional** and requested on demand. Reports never contain storage/cookie values and strip URL query strings by default.
- Monitoring is off until started; sampling is adjustable and the lifecycle scan is time-budgeted (~10 % of main-thread time at most).

## Architecture

| Path | Role |
| --- | --- |
| `src/runtime/` | Self-contained page-context runtime (bundled as an IIFE `dist/runtime.js`): discovery, tree, owner mapping, prop editing, serializer, Nuxt payload |
| `src/shared/protocol.ts` | Typed command contract (`DETECT_APPS`, `GET_COMPONENT_TREE`, …) |
| `src/bridge/` | Panel → page transport over `chrome.devtools.inspectedWindow.eval` (JSON strings only; scoped by tab/frame/session; stale refs are rejected) |
| `src/runtime/diag/`, `src/instrument/` | Page-side diagnostics (lifecycle, footprint, observers) and the optional instrumentation script |
| `src/background/` | Service worker that owns `chrome.debugger` |
| `src/analysis/heap/` | Heap snapshot parser/analysis (Web Worker) |
| `src/accessibility/`, `src/runtime/accessibility.ts` | Lazily loaded accessibility engine (`dist/accessibility.js`: axe-core, inventory, tab order, overlays) and its runtime adapter |
| `src/runtime/gtm/`, `src/shared/gtm-protocol.ts` | `dataLayer` / `gtag` / `ga` hooks, ring buffer, container and consent detection, element highlight and their wire types |
| `src/panel/` | Vue 3 UI (`diag/` = monitoring store, leak engine, reports; `accessibility/` = scan store, history, reports; `gtm/` = tracking store, request decoding, correlation, export; `views/` = tabs) |

Apps are discovered from `container._vnode` (always present), so `__vue_app__`, `__vueParentComponent` and `__VUE_DEVTOOLS_GLOBAL_HOOK__` are optional.

### Panel design system

The panel uses MIT-licensed **PrimeVue 4**, Aura and locally bundled PrimeIcons. `src/panel/designSystem.ts` defines the compact blue preset; the existing DevTools `data-theme` attribute selects light or dark mode. Navigation, resizable inspector panes, the component tree, diagnostic tables, cards, panels and form controls use PrimeVue. `src/panel/styles.css` shares its semantic tokens while retaining syntax highlighting, redaction and changed-value styling for the specialized value viewer.

Panels use subtle motion (120–240 ms, opacity/transform only, reduced-motion aware) built on the small `motion` library. See [docs/motion-design.md](docs/motion-design.md).

## Tests

```bash
pnpm typecheck
pnpm test            # unit + jsdom panel smoke test (real Vue, real runtime)
pnpm test:e2e    # builds a Vue 3 production fixture and drives it in headless Chrome
```

The leak detector is also tested end-to-end against a production Nuxt 4 app with deliberate leaks:

```bash
pnpm build
pnpm --dir tests/fixtures/nuxt-leaks install --ignore-workspace && pnpm --dir tests/fixtures/nuxt-leaks build
pnpm test            # includes tests/unit/diag/nuxt-leaks.test.ts (~1 min, skipped if Chrome/fixture is missing)
```

The e2e uses `playwright-core` with a local Chrome (`CHROME_PATH` to override) and requires `pnpm build` first. It also checks scrolling long inspector property lists in the production panel, using mocked Chrome APIs, in light/dark mode and wide/narrow layouts.

The accessibility e2e scans the fixture through the production panel and asserts:

- lazy engine loading and that the page's `window.axe` is left untouched
- real contrast ratios and open-shadow-DOM findings with `>>>` locators
- overlay cleanup and IndexedDB saves
- that report previews strip the URL query and fragment
- that axe-core finds no violations in the accessibility panel itself, in light/dark mode at 1280 px and 520 px with no horizontal overflow, and in every subview in dark mode

Unit tests (`tests/unit/accessibility/`) cover the protocol, scan jobs, DOM tools, the store lifecycle, persistence (with `fake-indexeddb`), sanitisation, comparison and the rendered views.

The GTM tab has unit tests (`tests/unit/gtm/`) for the page hook, request decoding, correlation, the store and exports, a jsdom panel test, and an e2e (`tests/e2e/gtm.mjs`) that drives a page with a GTM-style re-wrapped `push` in Chrome. Only the DevTools transport is mocked, so the real `chrome.devtools.network` feed and Sources navigation still need a manual check in the installed extension.

### TreeView browser validation and benchmark

After `pnpm build` and `pnpm fixture:build`, run `node tests/e2e/run.mjs --treeview-extension` to test the packaged panel, worker and WebGL under the unpacked extension's CSP. Run `TREEVIEW_REFRESH_HZ=120 node tests/e2e/run.mjs --treeview-benchmark`, replacing `120` with the desktop display's refresh rate. Both commands use desktop Chrome with a mocked DevTools transport.

On an Apple M4 Max (36 GB, macOS 27.2.1, Chrome 157, ANGLE Metal, 1280 × 763 CSS px at DPR 2, 120 Hz), the broad and uneven fixtures submitted 12,001–12,872 nodes and all their edges to the GPU. The same pan/zoom replay with the minimap enabled drew 144 frames per case: median **8.3 ms**, p95 **8.5–9.3 ms**, and no inferred missed frames, including during force convergence. The uneven DOM fixture measured **8.8 ms p95** zoomed in with full curve tessellation and labels. These are intervals between frames that issued a WebGL draw, not compositor presentation timestamps.

| Source | Capture/read elapsed | Capture calls | Read calls |
| --- | ---: | ---: | ---: |
| Components | 78–81 ms | 14 ms | 20–21 ms |
| DOM | 50–53 ms | 7–8 ms | 11–12 ms |

The bridge call timings include page work and the test transport. The Verlet physics adds no measurable frame cost; the draw statistics above include the bouncing. First worker positions took **8–26 ms**; the springy layouts came to rest in **2.4–3.4 s** and Force Directed in **8.8–10.1 s** at 12,000+ nodes (smaller graphs settle faster). Over three TreeView / Runtime info switches, post-GC panel JS heap measured **10.14–10.47 MiB** with TreeView open and **8.34–8.58 MiB** with it closed. Backing storage measured **2.29–2.33 MiB** open and **1.68 MiB** closed. These figures exclude GPU memory and the inspected page.

## Known limitations / not covered

- Only the top frame is inspected; iframes are not supported yet.
- Performance: no real CPU utilization or profiling; per-component memory is an estimate; leak ratings are suspicion with evidence, not proof (caches and `<KeepAlive>` look like retention). The service worker against a real `chrome.debugger` is not covered by automated tests. See [docs/performance-diagnostics.md](docs/performance-diagnostics.md).
- Nuxt 3 / Nuxt 4 SSR fixtures and testing against real sites are not included; Nuxt support is covered by unit tests with a simulated live context and hydration payload.
- Components without a `name` / `__name` / registered name (e.g. template-only SFCs in production) appear as `Anonymous` with their `#uid`.
- `<script setup>` bindings that are not exposed on `setupState` (inline-template builds) cannot be listed; the details pane notes this.
- The extension itself has not been exercised inside a real DevTools panel in an automated way; the panel UI is covered by jsdom smoke tests and a browser scrolling regression test with mocked Chrome APIs, and the runtime by the browser e2e.
- Accessibility: browser tests use a mocked DevTools transport. The real `inspectedWindow.eval`, `$0`/`inspect()` and storage behaviour of the installed extension still need a manual check. Iframes and closed shadow roots are not scanned, and keyboard and screen-reader behaviour need the guided manual checks.

## Inspector workbench pilot
- Props are read-first; use **Edit** (Escape cancels).
- Below 600 px the Inspector shows one pane; Enter/click/pick opens details, **Components** returns.
- Below 440 px the workspace tabs become a **Workspace** selector.
