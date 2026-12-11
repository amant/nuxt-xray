# UI library decision (Inspector pilot)

**Decision:** stay on PrimeVue (preset + workbench tokens + native value rows).

## Evidence
- The pilot needed only supported PrimeVue slots (`#toggleicon`, `#nodetoggleicon`), the `pt` API
  (named tree toggle button) and one `!important` override (single-pane Splitter flex size, which is inline-styled).
- `src/panel/styles.css` contains ~28 `.p-` selectors.
- Typecheck, unit, build and fixture e2e (including axe) pass.

## Not done
- A Reka UI prototype was **not built**; the comparison is therefore not measured. Revisit only if
  the overrides above grow.
- Validation by regular Inspector developers is **pending**; rollout to other workspaces is gated on it.

## Rollback
Pilot changes are confined to App.vue, ComponentsView/Details, PropRow and the workbench block in styles.css.
