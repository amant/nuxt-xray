# Vue/Nuxt Runtime Inspector
**Chrome Extension — Technical Specification v1.0**

**Status:** Proposed
**Target:** Chrome / Chromium, Manifest V3
**Framework support:** Vue 3, Nuxt 3, Nuxt 4
**Primary testing target:** Production-built, SSR-hydrated Nuxt applications such as miele.de

## 1. Objective

Build a Chrome DevTools extension that enables developers to inspect and interact with an already-built Vue/Nuxt application without requiring source code, source maps, development mode, or changes to the application's build configuration.

The extension must support:

1. Discovering Vue applications running inside the inspected page.
2. Navigating the live Vue component tree.
3. Inspecting props, attributes, and available reactive component state.
4. Dynamically modifying component props and observing the resulting UI changes.
5. Viewing the live Nuxt payload equivalent to `useNuxtApp().payload`.
6. Linking selected DOM elements to their owning Vue components.

The extension must operate entirely within the browser. Changes are for local debugging and must not modify deployed application files or server-side data.

## 2. User experience

Add a new **Nuxt-XRay** panel to Chrome DevTools.

The panel contains three sections:

### Components

A searchable tree of mounted Vue components.

For a selected component, display:

- Component name and runtime identifier.
- Parent and child components.
- Props and attributes.
- Setup state, where runtime-accessible.
- Associated DOM elements.
- Component visibility and mounted status.

### Nuxt Payload

Display the live Nuxt application payload as an expandable object viewer. A **Payload | Hooks | Plugins** toggle switches to the Nuxt hooks view (FR-06b) and the Nuxt plugins view (FR-06c).

### Diagnostics

Show Vue/Nuxt detection results, runtime capabilities, compatibility warnings, and inspection failures.

The panel must continue functioning after Nuxt client-side navigation without requiring a complete page reload.

## 3. Functional requirements

### FR-01: Detect Vue applications

**Priority: P0**

Discover mounted Vue applications by examining DOM mount containers for runtime references.

Primary discovery strategy:

- Check `#__nuxt` and other likely application containers.
- Find DOM nodes exposing `__vue_app__` or `_vnode`.
- Detect Vue version from the discovered application.
- Support multiple Vue applications on the same page.
- Recognize hydrated SSR applications.

Do not rely exclusively on `$0.__vueParentComponent`, the standard Vue DevTools hook, or production DevTools instrumentation.

Display clear diagnostics when no accessible Vue runtime is found.

### FR-02: Discover and render the component tree

**Priority: P0**

Construct a component tree from Vue's live virtual DOM and component instances.

Inspect runtime structures such as:

- `rootContainer._vnode`
- `vnode.component`
- `component.subTree`
- `vnode.children`
- `component.parent`
- `component.uid`

Handle fragments, nested components, asynchronous components, Teleport, Suspense, and conditional rendering.

Display available component names. Where names have been removed or minified, use an anonymous component label and a runtime identifier.

Implement cycle detection, depth limits, and lazy tree expansion to avoid performance problems.

### FR-03: Inspect component properties and state

**Priority: P0**

When a component is selected, display its available runtime information.

Required sections:

- **Props:** resolved values from `instance.props`.
- **Emits:** events the component declares (`defineEmits()` / `emits`), with a flag showing whether the parent listens to each.
- **Slots:** slots the parent passed in (`instance.slots`): name, compiled vs. render function, static/dynamic/forwarded, and scoped parameter names when recoverable. Slot functions are never invoked, so rendered output is not shown; `defineSlots()` declarations do not exist at runtime.
- **Attributes:** values from `instance.attrs`.
- **Setup state:** available values from `instance.setupState`.
- **defineExpose:** values published via `defineExpose()` / `expose()` (`instance.exposed`), refs unwrapped.
- **Component metadata:** name, UID, parent, root DOM element, status.

Support strings, numbers, booleans, null, arrays, and objects. Show special representations for functions, symbols, refs, circular references, DOM nodes, and values that cannot be safely serialized.

Clearly distinguish reactive data from ordinary JavaScript objects.

Never assume all source-level variables remain available after compilation.

### FR-04: Dynamically edit component props

**Priority: P0**

Allow the user to edit a selected component's existing props through the DevTools panel.

Required capabilities:

- Toggle boolean props using a checkbox.
- Edit string and numeric props.
- Edit null and simple structured values.
- Edit object and array props through a validated JSON editor where supported.
- Display the original and edited values.
- Restore the previous value.
- Reset all local changes for the selected component.

Implementation behavior:

1. Identify the live component instance.
2. Check that the component is still mounted.
3. Validate the requested property and value.
4. Apply the change through the available Vue runtime object.
5. Allow Vue's reactivity system to update the component.
6. Read back the value and verify whether the change was retained.
7. Report the resulting status in the UI.

Editing `instance.props` may work for stateful Vue components because Vue maintains reactive props on the client. However, the extension must account for props being controlled by parent components.

The editor must explicitly communicate whether a change was:

- Applied and retained.
- Applied but subsequently overwritten by the parent.
- Accepted without a visible DOM change.
- Rejected or unsupported.

**Persistent prop overrides are not an MVP requirement.** They may require additional instrumentation and must not be promised for arbitrary production bundles.

### FR-05: DOM-to-component inspection

**Priority: P0**

Integrate with Chrome's Elements panel.

Required workflow:

1. Developer selects an HTML element in Chrome DevTools.
2. Developer opens Nuxt-XRay and chooses **Inspect selected element**.
3. Extension identifies the closest owning Vue component using the virtual DOM tree and runtime DOM references.
4. Extension selects that component in its component tree.
5. Extension displays its props and available state.

The mapping must not depend exclusively on `__vueParentComponent`.

Also provide:

- Highlight selected component in the page.
- Scroll associated DOM element into view.
- Reveal the relevant element in Chrome's Elements panel.

Support multi-root components where feasible.

### FR-06: Display live Nuxt payload

**Priority: P0**

Read the client-side Nuxt application context and display the equivalent of:

`useNuxtApp().payload`

Use runtime-access strategies in this order:

1. Access `$nuxt` through a discovered Vue application's global properties.
2. Use a safely callable Nuxt context accessor where available.
3. Fall back to `window.__NUXT__` or Nuxt's serialized hydration data when the live context is inaccessible.

**The interface must distinguish a live payload from a serialized hydration snapshot.**

Display available sections including:

- `data` — cached `useAsyncData` / `useFetch` results.
- `state` — Nuxt shared state.
- `config` — client-visible runtime configuration.
- `serverRendered` — SSR indicator.
- `error` and other runtime payload fields when present.

Provide:

- Expandable JSON-like tree.
- Search across property names and values.
- Copy individual values or paths.
- Manual refresh.
- Optional live-refresh mode.
- Visual indication when values change.

Treat serialized fallback data as read-only. The MVP live payload inspector is also read-only.

### FR-06b: Nuxt hooks

**Priority: P2**

The Nuxt Payload tab offers a **Hooks** view listing the hooks of the live `nuxtApp.hooks` (hookable) instance:

- Per hook: listener count, number of executions, total / average / max / last duration.
- Per listener (expandable row): name and function preview, executions, total / average / max duration, errors, and an **Open** button that locates the function in the loaded bundles and opens it in the Sources panel.
- Search, "only called" filter, manual refresh, live refresh and **Reset counters**.

Counting starts when the view is first opened (listeners are wrapped with timing proxies that forward arguments, return values and errors unchanged). Hooks fired earlier, including startup hooks, are covered only when the page is reloaded with the existing instrumentation option, which attaches the monitor as soon as the Nuxt app context is created. Limitations: async listener durations are wall-clock; `hookOnce` listeners appear as hookable's internal wrapper; native or bound functions cannot be linked to source; very short minified functions give low-confidence matches; snapshot-only pages have no hooks view.

### FR-06c: Nuxt plugins

**Priority: P2**

The Nuxt Payload tab offers a **Plugins** view listing the plugins of the inspected Nuxt app:

- Per plugin: name (`_name`, else function name), `parallel`, `dependsOn`, whether it registers `hooks`, primitive `env` flags.
- An **Open** button that opens the plugin in the Sources panel: at the exact function location reported by the debugger, or, when the script has no URL, by searching the loaded bundles for the function text.
- Search and a manual **Refresh plugins**.

Nuxt discards its plugin array after startup, so the view uses deep inspection (`chrome.debugger`, enabled explicitly from the view): `Runtime.queryObjects` over `Function.prototype`, keeping functions tagged `__nuxt_plugin`, and `[[FunctionLocation]]` plus `Debugger.scriptParsed` for the location. Limitations: execution order is not recoverable (listed alphabetically); `defineNuxtPlugin(fn)` returns an untagged function, so only object-syntax plugins are found; plugins in chunks that are not loaded (or were garbage collected) are missing; snapshot-only and non-Nuxt pages show an empty list.

### FR-07: Nuxt client-side navigation

**Priority: P1**

Support Nuxt route changes without reloading Chrome DevTools.

Requirements:

- Detect when components are mounted or removed.
- Refresh the component tree on navigation.
- Invalidate references to unmounted instances.
- Update the active page payload.
- Preserve selection only while the component remains valid.
- Display a notice when the previously selected component is replaced.

Prioritize explicit refresh and lightweight change detection before implementing continuous instrumentation.

### FR-08: Console integration

**Priority: P1**

Provide optional debugging commands:

- Inspect the currently selected component.
- Print its available props and state.
- Print the current Nuxt payload.
- Refresh the component tree.

Console commands must be available only when debugging is explicitly enabled and must not conflict with existing page globals.

## 4. Technical architecture

### Chrome extension

Use **Manifest V3** with a DevTools page.

Recommended implementation stack:

- TypeScript.
- Vue 3 for the extension's own UI.
- Vite for bundling.
- Chrome DevTools extension APIs.
- No backend service.

### Runtime inspector

Create an independent runtime-inspection module responsible for:

- Finding mounted Vue applications.
- Traversing Vue virtual nodes.
- Resolving component instances.
- Reading and editing props.
- Retrieving Nuxt payload data.
- Serializing runtime values safely.

Keep this module independent of the DevTools UI.

### Communication

Use `chrome.devtools.inspectedWindow.eval()` for page-context inspection commands. This API can access the inspected page's JavaScript runtime.

Transmit JSON-safe snapshots rather than entire Vue instances.

Where persistent page instrumentation becomes necessary, use narrowly scoped, explicitly enabled page-context scripts and a validated communication protocol.

Do not use network interception or production JavaScript bundle rewriting for MVP functionality.

### Suggested project structure

- `src/devtools/` — panel registration and Chrome integration.
- `src/panel/` — component tree, property editor, payload viewer, diagnostics.
- `src/runtime/vue/` — application discovery, VNode traversal, component resolution.
- `src/runtime/nuxt/` — Nuxt context and payload inspection.
- `src/runtime/serialization/` — safe runtime value representation.
- `src/bridge/` — typed command and response handling.
- `src/shared/` — shared TypeScript interfaces.
- `tests/` — unit tests, browser integration tests, fixture applications.

## 5. Runtime command contract

Define a typed request/response protocol for these operations:

| Command | Result |
|---|---|
| `DETECT_APPS` | Discovered Vue applications and versions |
| `GET_COMPONENT_TREE` | Serialized component hierarchy |
| `GET_COMPONENT` | Props, state, metadata |
| `SELECT_DOM_ELEMENT` | Owning component identifier |
| `HIGHLIGHT_COMPONENT` | Highlight operation result |
| `SET_COMPONENT_PROP` | Mutation outcome and readback |
| `RESET_COMPONENT_PROP` | Restore outcome |
| `GET_NUXT_PAYLOAD` | Live payload or fallback snapshot |
| `GET_NUXT_HOOKS` | Hooks with listeners, executions and durations (attaches the monitor on first use) |
| `GET_HOOK_SOURCE_HINTS` | Source-locating hints for one hook listener |
| `nuxtPlugins` (service worker) | Object-syntax Nuxt plugins with source locations, read through `chrome.debugger` |
| `REFRESH` | Updated application inspection state |

Every operation must return an explicit success or error status.

Component references must be scoped to the inspected tab, frame, application, and current mount lifecycle.

A component becoming unmounted or inaccessible must produce a stale-reference error instead of silently targeting another component.

## 6. Non-functional requirements

### Production compatibility

- Must not require `__VUE_PROD_DEVTOOLS__`.
- Must not require source maps.
- Must not require the Vue global DevTools hook.
- Must support client-side hydration following SSR.
- Must not assume component names are preserved by minification.

### Performance

- Lazy-load large component trees.
- Avoid serializing the complete application state on every update.
- Enforce traversal and serialization limits.
- Release references after navigation or unmounting.
- Keep inspection activity minimal while the panel is closed.

### Security and privacy

- Activate only on developer-approved sites.
- Default to read-only inspection until the user explicitly edits a value.
- Do not collect telemetry or send application data to an external server.
- Do not automatically export cookies, credentials, tokens, or other sensitive values.
- Redact likely sensitive payload fields by default.
- Require deliberate action before revealing or copying redacted information.
- Validate editing operations and prevent arbitrary JavaScript execution through value editors.
- Never persist payload snapshots without an explicit user action.

### Reliability

- Catch and report runtime access errors.
- Handle circular objects and proxy values.
- Support missing, minified, or inaccessible component metadata.
- Do not alter application behavior during ordinary inspection.
- Avoid global monkey-patching as a default implementation strategy.

## 7. Testing requirements

Create production-built fixture applications covering:

- Vue 3 with Vite.
- Nuxt 3 with SSR.
- Nuxt 4 with SSR.
- Nested components passing props through several parents.
- Boolean props and object props.
- Components using `script setup`.
- Fragment and Teleport rendering.
- Suspense and asynchronous components.
- Client-side route navigation.
- Components that mount and unmount conditionally.
- Large component trees.
- Missing or disabled Vue DevTools instrumentation.

Also perform manual testing on an authorized production Nuxt deployment such as `miele.de`.

The extension must not depend on source maps or development build metadata in these tests.

## 8. Acceptance criteria

**AC-01 — Application discovery**

Given a production-built Nuxt application has hydrated successfully, the inspector identifies a Vue application when compatible runtime references are available.

**AC-02 — Component tree**

The inspector displays the current component hierarchy and permits navigation to a specific mounted component.

**AC-03 — Component properties**

Selecting a component reveals available props and displays their current values.

**AC-04 — Dynamic prop modification**

Changing a supported reactive boolean prop immediately updates the rendered component when that prop controls its appearance or behavior.

**AC-05 — Modification verification**

If a parent render overwrites the edited prop, the inspector reports that the override was not retained.

**AC-06 — DOM selection**

Selecting a Vue-rendered DOM element allows the inspector to resolve an owning component when the runtime mapping is available.

**AC-07 — Nuxt payload**

The Nuxt Payload tab displays the current live `nuxtApp.payload` when the Nuxt context is accessible, its Hooks view lists Nuxt hooks with listeners, executions, durations and links to listener source, and its Plugins view lists Nuxt plugins with links to their source.

**AC-08 — Fallback transparency**

If only SSR hydration data can be retrieved, the interface clearly labels it as a snapshot rather than live runtime state.

**AC-09 — No rebuild**

The extension operates without requiring modifications to the inspected application.

**AC-10 — Reset**

The developer can restore an edited value when the original component instance remains available.

## 9. Scope exclusions for v1

Do not implement:

- Editing Vue source files or templates.
- Hot Module Replacement.
- Recompiling or replacing deployed application bundles.
- Server-side Nuxt context inspection.
- Modifying Nuxt payload data through the UI.
- Automatically persisting prop overrides across navigation or reloads.
- Full Vue DevTools parity, including timelines and dependency graphs. (Runtime performance, memory and leak diagnostics are a separate feature: see `docs/performance-diagnostics.md`.)
- Guaranteed recovery of source-level component names or local variables removed by compilation.
- Support for Nuxt 2 or Vue 2.

## 10. Implementation milestones

**Milestone 0 — Feasibility spike**

Prove that an existing production-built Nuxt application exposes usable runtime references, that component traversal works, and that a test component's boolean prop can be modified.

Validate access to the live Nuxt payload.

Do not proceed on an assumption that all websites expose the same runtime structures.

**Milestone 1 — Read-only inspector**

Implement the DevTools panel, application detection, component tree, property viewer, and Nuxt payload viewer.

**Milestone 2 — Interactive debugging**

Implement DOM-to-component selection, component highlighting, prop modification, readback verification, and reset.

**Milestone 3 — Hardening**

Test real-world production builds, navigation, asynchronous components, large trees, sensitive data handling, and Vue version differences.

**Milestone 4 — Advanced capabilities**

Evaluate persistent overrides, local state editing, richer router integration, and optional integration with existing Vue DevTools.

## 11. Definition of done

The MVP is complete when a developer can open a compatible already-built Nuxt website, select a rendered component in Chrome DevTools, inspect its available props, toggle a boolean property and observe its UI effect, and inspect the live Nuxt payload—all without rebuilding or modifying the application.