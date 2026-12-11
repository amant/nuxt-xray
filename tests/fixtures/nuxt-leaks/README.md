# nuxt-leaks fixture

Nuxt 4 app (production build, node-server preset, Vue devtools disabled) with deliberately leaky and healthy
components, used to exercise the extension's memory/leak diagnostics.

## Run

```sh
pnpm --dir tests/fixtures/nuxt-leaks install --ignore-workspace   # once
pnpm --dir tests/fixtures/nuxt-leaks build                        # nuxt build
PORT=3100 node tests/fixtures/nuxt-leaks/.output/server/index.mjs
```

From tests: `import { startNuxtFixture } from './serve.mjs'` → `const { url, stop } = await startNuxtFixture({ port: 0 })`
(throws if the fixture is not built).

## Pages

| Route | Mode |
| --- | --- |
| `/` | SSR + hydration, healthy component, links |
| `/leaks` | SSR + hydration, scenario lab |
| `/spa/leaks` | client-only (`routeRules: { '/spa/**': { ssr: false } }`), scenario lab |
| `/routes/a`, `/routes/b`, `/routes/c` | client-side NuxtLink navigation; each mounts a `ListenerLeak` plus another component |

## Scenario lab (`ScenarioLab.vue`)

Per scenario `<id>`: `toggle-<id>` button, `cycle-<id>` button (mount → `nextTick` → unmount, repeated
`cycles` times), and `<section data-testid="scenario-<id>">` rendered only while mounted. `cycles` is the
`data-testid="cycles"` number input (default 1); `cycle-all` cycles every scenario.

| id | Component | Behaviour | Expected verdict |
| --- | --- | --- | --- |
| `healthy` | `HealthyWidget` | reactive state, everything released on unmount | Low |
| `listener-leak` | `ListenerLeak` | `window` resize/keydown listeners never removed, closure keeps ~100 KB | High after ≥3 cycles |
| `timer-leak` | `TimerLeak` | `setInterval` never cleared, closure keeps ~100 KB | High after ≥3 cycles |
| `large-state` | `LargeStateWidget` | ~4–5 MB reactive state (50k objects), released on unmount | large while mounted, not leaking |
| `repeated-creation` | `RepeatedCreation` | pushes `getCurrentInstance()` + ~50 KB into a module array | High after ≥3 cycles |
| `detached-dom` | `DetachedDomLeak` | 200-element subtree removed from the document but retained | High after ≥3 cycles |
| `bounded-cache` | `BoundedCache` | module-level LRU capped at 5 entries | bounded / Low |

Measured with CDP (`HeapProfiler.collectGarbage` + `Runtime.getHeapUsage`), 10 cycles: listener ≈ +1.0 MB,
timer ≈ +1.0 MB, repeated-creation ≈ +0.5 MB, detached-dom ≈ +4000 DOM nodes (`Memory.getDOMCounters`; little
V8 heap), healthy / large-state / bounded-cache ≈ flat.
