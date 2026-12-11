import { reactive, shallowRef } from 'vue';
import type { A11yRuleResult, A11yScanMeta, ManualOutcome } from '../../shared/accessibility-protocol';
import type { A11yScore } from '../../shared/accessibility-model';
import { compareSnapshots, type Comparison } from './compare';
import { exportSnapshot, type A11yReportFormat } from './report';
import { SnapshotStorageError, type SnapshotRepository } from './repository';
import { DEFAULT_CONTENT, buildSnapshot, snapshotBytes, type A11ySnapshot, type ContentOptions, type SnapshotMeta } from './snapshot';

export interface LiveScan {
  meta: A11yScanMeta;
  rules: readonly A11yRuleResult[];
  score: A11yScore;
  manual: readonly ManualOutcome[];
  stateKey: string;
}

export interface HistoryDeps {
  repository: SnapshotRepository | null;
  toolVersion: string;
  /** The completed live scan, or null. */
  live(): LiveScan | null;
  download(filename: string, mime: string, content: string): void;
  now(): number;
  toast(msg: string): void;
}

const PREVIEW_CHARS = 20_000;

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

export function createA11yHistory(deps: HistoryDeps) {
  const state = reactive({
    loaded: false,
    busy: false,
    error: '',
    /** Retention notices from the latest save (which snapshots were evicted). */
    notice: '',
    content: { ...DEFAULT_CONTENT } as ContentOptions,
    compareFrom: null as string | null,
    compareTo: null as string | null,
    preview: '',
    previewFormat: 'json' as A11yReportFormat,
  });
  const list = shallowRef<SnapshotMeta[]>([]);
  const comparison = shallowRef<Comparison | null>(null);

  const available = () => !!deps.repository;

  async function guard<T>(fn: (repo: SnapshotRepository) => Promise<T>): Promise<T | undefined> {
    const repo = deps.repository;
    if (!repo) {
      state.error = 'Snapshot history is not available in this context.';
      return undefined;
    }
    state.busy = true;
    state.error = '';
    try {
      return await fn(repo);
    } catch (e) {
      state.error = e instanceof SnapshotStorageError ? e.message : `History storage failed: ${(e as Error)?.message ?? String(e)}`;
      return undefined;
    } finally {
      state.busy = false;
    }
  }

  async function refresh() {
    await guard(async (repo) => {
      list.value = await repo.list();
      state.loaded = true;
    });
  }

  function current(content: ContentOptions = state.content): A11ySnapshot | null {
    const live = deps.live();
    if (!live) return null;
    return buildSnapshot({ id: newId(), savedAt: deps.now(), toolVersion: deps.toolVersion, ...live, content });
  }

  /** Persists a sanitised snapshot of the current completed scan. Never reports success on failure. */
  async function save(): Promise<SnapshotMeta | null> {
    const snap = current();
    if (!snap) {
      deps.toast('Run a scan to completion before saving.');
      return null;
    }
    const r = await guard((repo) => repo.save(snap));
    if (!r) return null;
    state.notice = r.evicted.length
      ? `Removed ${r.evicted.length} older snapshot(s) to stay within the history limits: ${r.evicted.map((m) => m.name).join('; ')}.`
      : '';
    deps.toast(`Saved snapshot (${(r.meta.bytes / 1024).toFixed(0)} KiB)`);
    await refresh();
    return r.meta;
  }

  async function remove(id: string) {
    await guard((repo) => repo.delete(id));
    if (state.compareFrom === id) state.compareFrom = null;
    if (state.compareTo === id) state.compareTo = null;
    comparison.value = null;
    await refresh();
  }

  async function clear() {
    await guard((repo) => repo.clear());
    state.compareFrom = state.compareTo = null;
    state.notice = '';
    comparison.value = null;
    await refresh();
  }

  async function setBaseline(id: string | null) {
    await guard((repo) => repo.setBaseline(id));
    await refresh();
  }

  async function load(id: string): Promise<A11ySnapshot | null> {
    if (id === 'live') return current();
    return (await guard((repo) => repo.get(id))) ?? null;
  }

  /** Compares two saved snapshots (or `live`) conservatively. */
  async function compare(fromId = state.compareFrom, toId = state.compareTo) {
    comparison.value = null;
    if (!fromId || !toId) return;
    const [a, b] = [await load(fromId), await load(toId)];
    if (!a || !b) {
      state.error ||= 'One of the snapshots could not be loaded.';
      return;
    }
    comparison.value = compareSnapshots(a, b);
  }

  async function exportReport(format: A11yReportFormat, id: string | 'live' = 'live') {
    const snap = await load(id);
    if (!snap) return deps.toast(id === 'live' ? 'Run a scan to completion before exporting.' : 'Snapshot not found.');
    const baseline = list.value.find((m) => m.baseline && m.id !== snap.id);
    const base = baseline ? await load(baseline.id) : null;
    const r = exportSnapshot(snap, format, base ? compareSnapshots(base, snap) : null);
    deps.download(r.filename, r.mime, r.content);
  }

  /** Shows exactly what would be saved/exported with the current content settings. */
  function preview(format: A11yReportFormat = state.previewFormat) {
    state.previewFormat = format;
    const snap = current();
    if (!snap) {
      state.preview = '';
      return deps.toast('Run a scan to completion to preview a report.');
    }
    const content = exportSnapshot(snap, format).content;
    state.preview = content.length > PREVIEW_CHARS ? `${content.slice(0, PREVIEW_CHARS)}\n… (${content.length - PREVIEW_CHARS} more characters)` : content;
  }

  function currentSize(): number | null {
    const snap = current();
    return snap ? snapshotBytes(snap) : null;
  }

  return { state, list, comparison, available, refresh, current, save, remove, clear, setBaseline, compare, exportReport, preview, currentSize };
}

export type A11yHistory = ReturnType<typeof createA11yHistory>;
