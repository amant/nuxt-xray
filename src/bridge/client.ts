import { A11Y_MODULE_GLOBAL, type A11yCapabilities } from '../shared/accessibility-protocol';
import {
  PROTOCOL_VERSION,
  RUNTIME_KEY,
  type CommandMap,
  type CommandName,
  type RequestEnvelope,
  type Result,
  type Scope,
} from '../shared/protocol';

export interface EvalOutcome {
  value?: unknown;
  error?: string;
}

/** Evaluates an expression in the inspected page. In production this is `chrome.devtools.inspectedWindow.eval`. */
export type EvalFn = (expression: string) => Promise<EvalOutcome>;

export interface BridgeOptions {
  scope: Scope;
  evalFn: EvalFn;
  /** Returns the source of the self-contained page runtime (`runtime.js`). */
  loadRuntimeSource: () => Promise<string>;
  /** Returns the source of a packaged lazy module (`<name>.js`), loaded only on first use. */
  loadModuleSource?: (name: ModuleName) => Promise<string>;
  /** Called for every failed command so that the UI can show inspection failures. */
  onError?: (command: CommandName | 'INSTALL', code: string, message: string) => void;
}

const MISSING = '__VNI_RUNTIME_MISSING__';

export type ModuleName = 'accessibility';

const MODULE_GLOBALS: Record<ModuleName, string> = { accessibility: A11Y_MODULE_GLOBAL };

/**
 * Evaluates a packaged IIFE module inside a closure and hands it to the runtime of `generation` only.
 * A page-owned `window.axe` is preserved (the bundled axe-core assigns it unconditionally) and page AMD
 * `define`/CommonJS globals are shadowed so the engine never registers itself with page loaders.
 */
export function buildModuleLoader(name: ModuleName, source: string, generation: string): string {
  const key = JSON.stringify(RUNTIME_KEY);
  return `(function(){var rt=window[Symbol.for(${key})];if(!rt||rt.protocol!==${PROTOCOL_VERSION})return "missing";if(rt.generation!==${JSON.stringify(generation)})return "stale";if(rt.hasModule(${JSON.stringify(name)}))return "ok";var w=window,own=Object.prototype.hasOwnProperty.call(w,"axe"),d=own?Object.getOwnPropertyDescriptor(w,"axe"):void 0;if(d&&!d.configurable)return "error:The page defines a non-configurable window.axe, so the bundled engine cannot be loaded without changing it.";if(d)Object.defineProperty(w,"axe",{value:void 0,writable:true,configurable:true});var mod;try{mod=(function(define,module,exports){${source}
;return ${MODULE_GLOBALS[name]};})(void 0,void 0,void 0);}catch(e){return "error:"+String(e&&e.message||e);}finally{try{if(d)Object.defineProperty(w,"axe",d);else delete w.axe;}catch(e){}}var err=rt.attachModule(${JSON.stringify(name)},mod);return err?"error:"+err:"ok";})()`;
}

export function buildExpression(envelope: RequestEnvelope): string {
  // A JSON string literal is a valid JS string literal; the request is parsed in the page, never evaluated as code.
  const literal = JSON.stringify(JSON.stringify(envelope)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `(function(){var rt=window[Symbol.for(${JSON.stringify(RUNTIME_KEY)})];if(!rt||rt.protocol!==${PROTOCOL_VERSION})return ${JSON.stringify(MISSING)};return rt.handle(${literal},typeof $0==="undefined"?null:$0,typeof inspect==="function"?inspect:null);})()`;
}

export class Bridge {
  private seq = 0;
  private source: Promise<string> | null = null;
  private readonly modules: Partial<Record<ModuleName, Promise<string>>> = {};

  constructor(private readonly opts: BridgeOptions) {}

  get scope(): Scope {
    return this.opts.scope;
  }

  async send<C extends CommandName>(
    command: C,
    payload: CommandMap[C]['req'] = {} as never,
    canInstall: () => boolean = () => true,
  ): Promise<Result<CommandMap[C]['res']>> {
    const envelope: RequestEnvelope<C> = { id: ++this.seq, scope: this.opts.scope, command, payload };
    let out = await this.opts.evalFn(buildExpression(envelope));
    if (out.error === undefined && out.value === MISSING) {
      if (!canInstall()) return { ok: false, error: { code: 'RUNTIME_UNAVAILABLE', message: 'The page runtime is no longer available.' } };
      const installed = await this.install(canInstall);
      if (installed) return this.fail(command, 'RUNTIME_UNAVAILABLE', installed);
      if (!canInstall()) return { ok: false, error: { code: 'RUNTIME_UNAVAILABLE', message: 'The inspection was cancelled.' } };
      out = await this.opts.evalFn(buildExpression(envelope));
    }
    if (out.error !== undefined) return this.fail(command, 'RUNTIME_UNAVAILABLE', `Could not reach the page: ${out.error}`);
    if (typeof out.value !== 'string' || out.value === MISSING) {
      return this.fail(command, 'RUNTIME_UNAVAILABLE', 'The inspector runtime did not respond.');
    }
    try {
      const parsed = JSON.parse(out.value) as { id: number | null; result: Result<CommandMap[C]['res']> };
      if (parsed.id !== envelope.id) return this.fail(command, 'RUNTIME_ERROR', 'Out-of-order response from the page.');
      if (!parsed.result.ok) this.opts.onError?.(command, parsed.result.error.code, parsed.result.error.message);
      return parsed.result;
    } catch (e) {
      return this.fail(command, 'RUNTIME_ERROR', `Malformed response: ${(e as Error).message}`);
    }
  }

  /**
   * Load a lazy module into the runtime instance identified by `generation`. A runtime replaced meanwhile
   * (navigation, disable) never receives it. Returns an error message, or null on success.
   */
  async loadModule(name: ModuleName, generation: string): Promise<string | null> {
    if (!this.opts.loadModuleSource) return 'Lazy modules are not available in this context.';
    let src: string;
    try {
      this.modules[name] ??= this.opts.loadModuleSource(name);
      src = await this.modules[name]!;
    } catch (e) {
      delete this.modules[name];
      return `Could not load ${name}.js: ${(e as Error).message}`;
    }
    const out = await this.opts.evalFn(buildModuleLoader(name, src, generation));
    if (out.error !== undefined) return `Could not install ${name}: ${out.error}`;
    if (out.value === 'ok') return null;
    if (out.value === 'stale' || out.value === 'missing') return 'The page changed while the engine was loading; try again.';
    return typeof out.value === 'string' && out.value.startsWith('error:') ? out.value.slice(6) : `Unexpected loader response.`;
  }

  /** Capabilities of the accessibility adapter, loading the engine on first use. */
  async ensureAccessibility(): Promise<Result<A11yCapabilities>> {
    const caps = await this.send('A11Y_CAPABILITIES');
    if (!caps.ok || caps.data.engineLoaded) return caps;
    const err = await this.loadModule('accessibility', caps.data.generation);
    if (err) {
      this.opts.onError?.('A11Y_CAPABILITIES', 'ENGINE_UNAVAILABLE', err);
      return { ok: false, error: { code: 'ENGINE_UNAVAILABLE', message: err } };
    }
    return this.send('A11Y_CAPABILITIES');
  }

  /** Dispose the page runtime (reverts edits, highlights and the console helper) and remove it from the page. */
  async uninstall(): Promise<void> {
    const key = JSON.stringify(RUNTIME_KEY);
    await this.opts.evalFn(
      `(function(){var k=Symbol.for(${key});var rt=window[k];if(rt){try{rt.dispose()}catch(e){}try{delete window[k]}catch(e){}}return true})()`,
    );
  }

  /** Inject the page runtime. Returns an error message, or null on success. */
  private async install(canInstall: () => boolean): Promise<string | null> {
    try {
      this.source ??= this.opts.loadRuntimeSource();
      const src = await this.source;
      if (!canInstall()) return 'The inspection was cancelled.';
      const r = await this.opts.evalFn(src);
      return r.error !== undefined ? `Could not install the runtime: ${r.error}` : null;
    } catch (e) {
      this.source = null;
      return `Could not load the runtime: ${(e as Error).message}`;
    }
  }

  private fail<T>(command: CommandName, code: 'RUNTIME_UNAVAILABLE' | 'RUNTIME_ERROR', message: string): Result<T> {
    this.opts.onError?.(command, code, message);
    return { ok: false, error: { code, message } };
  }
}
