# Performance diagnostics (the "Performance" tab)

Diagnostics for production Vue/Nuxt apps: memory, leak suspicion, a main-thread CPU proxy, network, resources, storage, a timeline and exportable reports. It is part of Nuxt-XRay and reuses the page runtime and bridge.

**Rule of this feature: every number says where it came from.** Each metric carries a provenance label — `measured` (a browser API reported it), `estimated` (computed from a model or sampling), `inferred` (derived from other signals) or `unavailable` (with the reason). Nothing is called "CPU utilization": without a profiler the browser does not expose that, so we show *main-thread busy %*.

## Layout

| Path | Role |
| --- | --- |
| `src/runtime/diag/` | Page side: lifecycle tracker (WeakRef), footprint estimator, observers (long tasks, paint, layout shift, resources), storage summary, event log |
| `src/instrument/` | Optional page script (`dist/instrument.js`) wrapping `addEventListener`, `setInterval`, Mutation/Resize/IntersectionObservers, `MediaQueryList` and `WebSocket` to count live vs. registered |
| `src/background/` | MV3 service worker owning `chrome.debugger` (only the SW can) |
| `src/analysis/heap/` | Heap snapshot parser, dominators/retained sizes, retaining paths, snapshot diff, run in a Web Worker |
| `src/panel/diag/` | Panel store (sampling loop, GC probe, investigations), leak engine, series, network collector, report builder |
| `src/panel/views/*View.vue` | Overview, Component memory, Memory, CPU, Network, Resources, Storage, Timeline, Reports |
| `tests/fixtures/nuxt-leaks/` | Production Nuxt 4 app with deliberate leaks (see its README) |

Data flow: panel ⇄ `inspectedWindow.eval` ⇄ page runtime (lifecycle, observers). Panel ⇄ port ⇄ service worker ⇄ `chrome.debugger` (heap usage, forced GC, performance metrics, snapshots, instrumentation script). Heap snapshot chunks stream SW → panel → Web Worker; the snapshot never needs to fit in a message.

## Measurement capability matrix

| Capability | Source | Needs debugger | Provenance | Notes |
| --- | --- | --- | --- | --- |
| JS heap size | `Runtime.getHeapUsage` | yes | measured | Falls back to `performance.memory` (Chrome only, deprecated, quantised) → `estimated` |
| Forced GC | `HeapProfiler.collectGarbage` | yes | measured | Used before each investigation observation ("Compare after GC") |
| Main-thread busy % | `Performance.getMetrics` `TaskDuration` delta | yes | measured (a proxy for CPU) | Without debugger: long-task proxy → `inferred` |
| DOM nodes / listeners | `Performance.getMetrics` (`Nodes`, `JSEventListeners`) | yes | measured | |
| Detached DOM | browser node count − attached nodes | yes | inferred | Includes nodes the browser itself keeps |
| Component instances | Walk of the live Vue tree, `WeakRef` | no | measured | Mount is `observed` only after the first scan; otherwise `preexisting` |
| Unmounted-but-alive | Vue's `isUnmounted` + `WeakRef.deref()` | no | measured (Not GC-verified) | `retained-after-gc` only after a forced GC |
| Per-component memory | Reachability walk over owned state | no | estimated | Shared objects go to a "shared" bucket, never double counted |
| Heap snapshot analysis | `HeapProfiler.takeHeapSnapshot` | yes | measured | Retaining paths, retained size, detached nodes |
| Long tasks / paint / CLS | `PerformanceObserver` | no | measured | Chrome subset only |
| Listener/timer/observer leaks | `instrument.js` | yes (injected at document start) | measured | Needs a reload; reports registered vs live |
| Network | `devtools.network` / CDP | no | measured | Transfer vs decoded sizes shown separately; no response bodies |
| Resources, storage | Resource Timing, `navigator.storage`, `localStorage` keys | no | measured / estimated | Values are never read into reports |
| Cookies | `chrome.cookies` (optional permission) | no | measured | Names/attributes only |

## Leak engine

Pure function of observations (`src/panel/diag/leakEngine.ts`), signals A–G plus L:

A heap growth after GC · B unmounted instances not collected · C detached DOM growth · D instances retained after GC · E effects per instance rising · F live instances not returning to baseline · G heap-snapshot retention · L instrumentation live count.

Rules of evidence: a single heap increase is never High; **High** needs ≥3 cycles, ≥2 distinct signals and at least one strong (post-GC or snapshot-verified) signal — instrumentation findings need one strong signal; growth followed by a plateau is **Low** (bounded cache); fewer than 2 observations is **Unknown**. Heap growth is judged on net growth (`max(256 KB, 3 %)`) with a small per-cycle noise floor (48 KB) when the series is measured and post-GC. All thresholds are editable in the Memory view.

Important and verified by the Nuxt fixture: a leaked listener whose closure keeps *state* but not the *instance* leaves no unmounted instance behind. Without instrumentation or a snapshot the honest result is a page-level heap finding (Medium), not a component finding. With instrumentation, it is High.

## Chrome API requirements and permissions

- `debugger` is required in the manifest (Chrome has no optional `debugger`). It is attached **only after the user switches on "Deep inspection"**, Chrome shows its banner, and it detaches on request, tab close, or when the panel is disabled.
- `cookies` and host permissions are **optional**, requested on demand from the Storage view.
- `storage` for the leak thresholds.
- Chrome ≥ 110. Only one debugger client can attach to a tab: if DevTools' own Performance/Memory panels hold it, attach reports the conflict.

## Compatibility and risks

- Lifecycle, footprint and component attribution read Vue 3 **private internals** (`scope.effects`, `isUnmounted`, `subTree`, `setupState`). Verified on Vue 3.5.44 / Nuxt 4; the code degrades to `unavailable` with a reason rather than throwing.
- Quick mount/unmount cycles are caught by a `MutationObserver`-triggered scan, budgeted to ~10 % of main-thread time. Nothing is patched for this.
- Heap snapshots of large apps are heavy; they run in a worker, with a size cap and progress, and are never sent anywhere.
- Top frame only (iframes not supported).
- Instrumentation wraps native APIs on the page: opt-in, requires reload, can be switched off.

## Privacy

Nothing leaves the browser. Reports are generated locally. Query strings are stripped from URLs by default; sensitive-named parameters, JWT/Bearer-like strings and cookie/storage **values** are never included; CSV cells that start with `=`, `+`, `-`, `@` are neutralised; HTML reports are escaped. See `src/shared/redact.ts`.

## Limitations

No real CPU utilization or per-function profiling; no frame-accurate scripting breakdown; per-component bytes are estimates; the leak engine reports *suspicion with evidence*, not proof — intentional caches and `<KeepAlive>` look like retention. No cross-origin iframe or worker heap coverage.

## Tests

- `tests/unit/diag/*` — runtime, series/leak engine, panel store, report, debugger session, heap library (75 tests, includes a real-Chrome heap snapshot integration test).
- `tests/unit/diag/nuxt-leaks.test.ts` — real Chrome + production Nuxt fixture + real runtime + real store, with CDP standing in for the service worker. Healthy, bounded-cache and large-state are never High; repeated-creation and instrumented listener/timer leaks are High; uninstrumented listener/timer/detached-DOM leaks are at least Medium (page level). Run `pnpm build` and build the fixture first (see the file header); it is skipped when Chrome or the fixture is missing. `SAMPLE_REPORT=1` regenerates `docs/sample-report.{html,json}`.
- Not verified automatically: loading the unpacked extension in branded Chrome (it ignores `--load-extension`), the service worker against a real `chrome.debugger`, and the panel in a real DevTools tab. Test these manually before release.
