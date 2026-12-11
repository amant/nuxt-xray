import { SW_PORT_NAME, type SwEvent, type SwMessage, type SwRequest } from '../shared/sw-protocol';
import { DebuggerSessions, SwError, type CookiesApi, type DebuggerApi } from './debuggerSession';

const debuggerApi: DebuggerApi = {
  attach: (t, v) => chrome.debugger.attach(t, v),
  detach: (t) => chrome.debugger.detach(t),
  sendCommand: (t, m, p) => chrome.debugger.sendCommand(t, m, p),
  getTargets: () => chrome.debugger.getTargets(),
};

const cookiesApi: CookiesApi = {
  hasPermission: () => chrome.permissions.contains({ permissions: ['cookies'] }),
  getAll: (f) => chrome.cookies.getAll(f) as unknown as ReturnType<CookiesApi['getAll']>,
};

const ports = new Set<chrome.runtime.Port>();
const broadcast = (e: SwEvent) => {
  for (const p of ports) {
    try {
      p.postMessage(e satisfies SwMessage);
    } catch {
      ports.delete(p);
    }
  }
};

const sessions = new DebuggerSessions(debuggerApi, cookiesApi, broadcast, async () => {
  const res = await fetch(chrome.runtime.getURL('instrument.js'));
  return res.text();
});

chrome.debugger.onEvent.addListener((source, method, params) => sessions.onEvent(source.tabId, method, params));
chrome.debugger.onDetach.addListener((source, reason) => sessions.onDetach(source.tabId, reason));
chrome.tabs.onRemoved.addListener((tabId) => void sessions.detach(tabId));

async function dispatch(req: SwRequest): Promise<unknown> {
  const { tabId } = req;
  const args = req.args as any;
  switch (req.cmd) {
    case 'status':
      return sessions.status(tabId);
    case 'attach':
      return sessions.attach(tabId);
    case 'detach':
      return sessions.detach(tabId);
    case 'metrics':
      return sessions.metrics(tabId);
    case 'gc':
      return sessions.gc(tabId);
    case 'snapshot':
      return sessions.snapshot(tabId, String(args.requestId));
    case 'instrument':
      return sessions.instrument(tabId, !!args.enable);
    case 'cookies':
      return sessions.cookies(String(args.url));
    case 'nuxtPlugins':
      return sessions.nuxtPlugins(tabId);
    default:
      throw new SwError('UNSUPPORTED', `Unknown command "${String((req as SwRequest).cmd)}".`);
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== SW_PORT_NAME) return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener(async (req: SwRequest) => {
    let msg: SwMessage;
    try {
      msg = { id: req.id, ok: true, data: await dispatch(req) };
    } catch (e) {
      const code = e instanceof SwError ? e.code : 'FAILED';
      msg = { id: req.id, ok: false, error: { code, message: e instanceof Error ? e.message : String(e) } };
    }
    try {
      port.postMessage(msg);
    } catch {
      ports.delete(port);
    }
  });
});
