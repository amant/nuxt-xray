# Motion design

Motion in the panel explains change (what appeared, moved or updated). It never gates the task: content is interactive immediately, and nothing waits on an animation.

## Rules

1. Durations are 120–240 ms, ease-out. Only `opacity` and `transform` are animated, apart from the height of the Options region.
2. `prefers-reduced-motion: reduce` leaves only opacity fades of 80 ms or less. There is no movement, count-up or draw-in.
3. Without Web Animations (jsdom unit tests) or in a hidden document, every helper is a no-op.
4. Streaming data never re-animates on each tick. Live lists animate only newly added rows.

## Tokens

CSS custom properties live in `src/panel/styles.css` (`--motion-fast|base|slow`, `--ease-out`, `--ease-in-out`, `--motion-offset`, `--motion-press`, `--motion-stagger`). `src/panel/motion/tokens.ts` mirrors them for JS. Keep the two in sync.

## Building blocks (`src/panel/motion/`)

Import the directives locally in the component that uses them.

| Tool | Use |
| --- | --- |
| `v-enter` | Fade and rise when the element mounts. |
| `v-stagger="'selector'"` | Children enter in sequence, capped at 12. |
| `v-flash="key"` | Brief highlight when `key` changes. The `.mount` modifier also flashes on mount. |
| `v-swap="key"` | Animates the visible child of a container when `key` changes. Used for tab panels that stay mounted. |
| `v-change="key"` | Re-enters the element itself when `key` changes. Used for detail panes keyed by selection. |
| `v-count="{ value, format }"` | Counts a metric up from zero once, on first appearance. The element must contain only text. |
| `<Reveal kind="height\|fade">` | `<Transition>` wrapper for disclosures and cross-fades. Extra attributes such as `mode` pass through. |

Simple hover, press, caret rotation, toast and list entrances are plain CSS in `styles.css`.

## Do not animate

- The TreeView WebGL canvas with CSS or Web Animations. Its motion is physics (see below), not a keyframed animation.
- Tree rows, value trees, payload trees and long tables (animate only the container).
- Chart ticks or any 1 s sample stream.
- Anything that delays an interactive control from being visible or usable.

## TreeView physics

The TreeView graph is the one deliberate exception to the 120–240 ms rule. Nodes are moved by a Verlet simulation (`src/panel/treeview/physics.ts`) running in the layout worker, so layouts feel springy instead of jumping.

- Every layout is the same engine. Radial, Tree and Cluster use their computed positions as spring anchors; Force Directed has no anchors and uses repulsion plus link springs.
- Switching layout or refreshing a changed graph starts from the nodes' current positions (matched by node id), so they spring to the new layout. New nodes spawn at their parent.
- Dragging a node pins it to the pointer; linked nodes follow, and letting go flings it and the tree springs back. Dragging empty space still pans.
- The simulation always comes to rest (friction ramps up, free graphs cool, rest tolerances scale with the graph) and then stops the worker timer. Fit and the minimap use the resting bounds so the camera does not move while nodes bounce.
- With `prefers-reduced-motion: reduce` there is no physics: layouts are posted at their final positions and a node drag pans instead.
- Motion never gates interaction: the graph is hoverable, selectable and pannable from the first frame.

## Checking a change

Run `pnpm test` and `pnpm test:e2e`. In Chrome, switch every tab with reduced motion off and on. `document.getAnimations()` should settle and no inline `opacity`, `transform` or `background-color` should remain on elements afterwards.
