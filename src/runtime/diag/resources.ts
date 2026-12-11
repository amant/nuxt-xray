import type {
  ImageInfo,
  ResourceCategory,
  ResourceCategoryStats,
  ResourceEntryInfo,
  ResourceSummary,
  ScriptInfo,
  StylesheetInfo,
  VideoInfo,
} from '../../shared/diag-protocol';
import { redactUrl } from '../../shared/redact';

const MAX_ENTRIES = 600;
const MAX_IMAGES = 200;
const OVERSIZE_RATIO = 1.5;
const CATEGORIES: ResourceCategory[] = ['document', 'script', 'stylesheet', 'image', 'font', 'media', 'fetch', 'xhr', 'other'];

export function categorize(entry: Pick<PerformanceResourceTiming, 'initiatorType' | 'name'>): ResourceCategory {
  const init = entry.initiatorType;
  if (init === 'fetch') return 'fetch';
  if (init === 'xmlhttprequest') return 'xhr';
  if (init === 'script') return 'script';
  if (init === 'img' || init === 'image') return 'image';
  if (init === 'video' || init === 'audio') return 'media';
  if (init === 'iframe' || init === 'frame') return 'document';
  if (init === 'beacon' || init === 'other' || init === 'css' || init === 'link' || init === 'navigation' || init === '') {
    let path = entry.name;
    try {
      path = new URL(entry.name).pathname;
    } catch {
      /* keep */
    }
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    if (/^(js|mjs|cjs)$/.test(ext)) return 'script';
    if (ext === 'css') return 'stylesheet';
    if (/^(png|jpe?g|gif|webp|avif|svg|ico|bmp)$/.test(ext)) return 'image';
    if (/^(woff2?|ttf|otf|eot)$/.test(ext)) return 'font';
    if (/^(mp4|webm|ogg|mp3|wav|m4a|mov|m3u8|mpd)$/.test(ext)) return 'media';
    if (init === 'link' || init === 'css') return 'other';
  }
  return 'other';
}

function sizeOrNull(n: number): number | null {
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Entries with a zero transfer size but non-zero body were served from cache; zero everywhere means the size is hidden. */
export function entryInfo(e: PerformanceResourceTiming, base: string): ResourceEntryInfo {
  const cached = e.transferSize === 0 && e.decodedBodySize > 0;
  return {
    url: redactUrl(e.name, base),
    category: categorize(e),
    initiator: e.initiatorType,
    start: Math.round(e.startTime),
    duration: Math.round(e.duration),
    transferSize: cached ? 0 : sizeOrNull(e.transferSize),
    encodedSize: sizeOrNull(e.encodedBodySize),
    decodedSize: sizeOrNull(e.decodedBodySize),
    cached,
    protocol: e.nextHopProtocol || '',
  };
}

export function aggregateCategories(entries: ResourceEntryInfo[]): ResourceCategoryStats[] {
  const map = new Map<ResourceCategory, ResourceCategoryStats>();
  for (const c of CATEGORIES) {
    map.set(c, { category: c, count: 0, transferBytes: 0, encodedBytes: 0, decodedBytes: 0, sizeUnknown: 0, cached: 0 });
  }
  for (const e of entries) {
    const s = map.get(e.category)!;
    s.count++;
    s.transferBytes += e.transferSize ?? 0;
    s.encodedBytes += e.encodedSize ?? 0;
    s.decodedBytes += e.decodedSize ?? 0;
    if (e.cached) s.cached++;
    if (e.transferSize === null && e.encodedSize === null && e.decodedSize === null) s.sizeUnknown++;
  }
  return [...map.values()];
}

function collectScripts(byUrl: Map<string, ResourceEntryInfo>): ScriptInfo[] {
  const out: ScriptInfo[] = [];
  for (const s of Array.from(document.scripts).slice(0, 300)) {
    const url = s.src ? redactUrl(s.src, location.href) : '';
    const e = url ? byUrl.get(url) : undefined;
    out.push({
      url: url || '(inline)',
      inline: !s.src,
      async: s.async,
      defer: s.defer,
      module: s.type === 'module',
      transferBytes: e?.transferSize ?? null,
      decodedBytes: e?.decodedSize ?? (s.src ? null : s.text.length),
    });
  }
  return out;
}

function collectStylesheets(byUrl: Map<string, ResourceEntryInfo>): StylesheetInfo[] {
  const out: StylesheetInfo[] = [];
  for (const sheet of Array.from(document.styleSheets).slice(0, 300)) {
    const url = sheet.href ? redactUrl(sheet.href, location.href) : '';
    let rules: number | null = null;
    let accessible = true;
    try {
      rules = sheet.cssRules.length;
    } catch {
      accessible = false;
    }
    const e = url ? byUrl.get(url) : undefined;
    let inlineBytes: number | null = null;
    if (!sheet.href && sheet.ownerNode instanceof HTMLStyleElement) inlineBytes = sheet.ownerNode.textContent?.length ?? 0;
    out.push({
      url: url || '(inline)',
      inline: !sheet.href,
      rules,
      accessible,
      transferBytes: e?.transferSize ?? null,
      decodedBytes: e?.decodedSize ?? inlineBytes,
    });
  }
  return out;
}

function collectImages(): { list: ImageInfo[]; total: number; decodedBytes: number } {
  const imgs = Array.from(document.images);
  const list: ImageInfo[] = [];
  let decodedBytes = 0;
  const vh = window.innerHeight;
  for (const img of imgs) {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const r = img.getBoundingClientRect();
    const est = nw * nh * 4;
    decodedBytes += est;
    if (list.length >= MAX_IMAGES) continue;
    const dpr = window.devicePixelRatio || 1;
    const oversized = r.width > 0 && r.height > 0 && (nw > r.width * dpr * OVERSIZE_RATIO || nh > r.height * dpr * OVERSIZE_RATIO);
    list.push({
      url: redactUrl(img.currentSrc || img.src, location.href),
      naturalWidth: nw,
      naturalHeight: nh,
      renderedWidth: Math.round(r.width),
      renderedHeight: Math.round(r.height),
      decodedBytesEstimate: est,
      oversized,
      loading: img.loading,
      inViewport: r.bottom > 0 && r.top < vh,
    });
  }
  list.sort((a, b) => b.decodedBytesEstimate - a.decodedBytesEstimate);
  return { list, total: imgs.length, decodedBytes };
}

function collectVideos(byUrl: Map<string, ResourceEntryInfo>): VideoInfo[] {
  return Array.from(document.querySelectorAll('video')).slice(0, 50).map((v) => {
    const buffered: Array<[number, number]> = [];
    try {
      for (let i = 0; i < v.buffered.length && i < 20; i++) buffered.push([v.buffered.start(i), v.buffered.end(i)]);
    } catch {
      /* ignore */
    }
    const src = v.currentSrc || v.src;
    const url = src ? redactUrl(src, location.href) : '';
    return {
      src: url || '(none)',
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      duration: Number.isFinite(v.duration) ? v.duration : null,
      paused: v.paused,
      readyState: v.readyState,
      networkState: v.networkState,
      buffered,
      transferBytes: byUrl.get(url)?.transferSize ?? null,
    };
  });
}

function collectFonts(): ResourceSummary['fonts'] {
  const families = new Set<string>();
  let loaded = 0;
  let faces = 0;
  try {
    document.fonts.forEach((f) => {
      faces++;
      if (f.status === 'loaded') {
        loaded++;
        families.add(f.family.replace(/^["']|["']$/g, ''));
      }
    });
  } catch {
    /* FontFaceSet unsupported */
  }
  return { loaded, faces, families: [...families].slice(0, 50) };
}

export function summarizeResources(longTasks: { count: number; busyMs: number }): ResourceSummary {
  const notes: string[] = [];
  const raw = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]);
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const base = location.href;
  const entries: ResourceEntryInfo[] = [];
  if (nav) {
    entries.push({
      url: redactUrl(location.href, base),
      category: 'document',
      initiator: 'navigation',
      start: 0,
      duration: Math.round(nav.duration),
      transferSize: sizeOrNull(nav.transferSize),
      encodedSize: sizeOrNull(nav.encodedBodySize),
      decodedSize: sizeOrNull(nav.decodedBodySize),
      cached: nav.transferSize === 0 && nav.decodedBodySize > 0,
      protocol: nav.nextHopProtocol || '',
    });
  }
  for (const e of raw) entries.push(entryInfo(e, base));
  const byUrl = new Map<string, ResourceEntryInfo>();
  for (const e of entries) if (!byUrl.has(e.url)) byUrl.set(e.url, e);
  const images = collectImages();
  const truncated = entries.length > MAX_ENTRIES;
  if (raw.length >= 250) {
    notes.push('The browser limits the Resource Timing buffer (250 entries by default); older entries may be missing. Use the Network section for complete request history.');
  }
  return {
    t: Date.now(),
    categories: aggregateCategories(entries),
    entries: entries.slice(-MAX_ENTRIES),
    scripts: collectScripts(byUrl),
    stylesheets: collectStylesheets(byUrl),
    images: images.list,
    videos: collectVideos(byUrl),
    fonts: collectFonts(),
    imageElements: images.total,
    videoElements: document.querySelectorAll('video').length,
    decodedImageBytesEstimate: images.decodedBytes,
    longTasksTotal: longTasks,
    truncated,
    notes,
  };
}
