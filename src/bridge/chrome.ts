import type { EvalFn, ModuleName } from './client';

/** `chrome.devtools.inspectedWindow.eval` as a promise. Only available inside a DevTools extension page. */
export const chromeEval: EvalFn = (expression) =>
  new Promise((resolve) => {
    chrome.devtools.inspectedWindow.eval(expression, (result: unknown, exception?: chrome.devtools.inspectedWindow.EvaluationExceptionInfo) => {
      if (exception) {
        resolve({ error: String(exception.value ?? exception.description ?? exception.code ?? 'evaluation failed') });
      } else {
        resolve({ value: result });
      }
    });
  });

async function loadPackaged(file: string): Promise<string> {
  const res = await fetch(chrome.runtime.getURL(file));
  if (!res.ok) throw new Error(`${file} not found (${res.status})`);
  return res.text();
}

export const loadRuntimeSource = (): Promise<string> => loadPackaged('runtime.js');

export const loadModuleSource = (name: ModuleName): Promise<string> => loadPackaged(`${name}.js`);
