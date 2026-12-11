export type JsonParse = { ok: true; value: unknown } | { ok: false; message: string; line: number | null; col: number | null };

/** Strict JSON scanner used only to explain a failure: V8 messages often lack a position. */
function locateError(text: string): { pos: number; message: string } | null {
  let i = 0;
  const fail = (message: string, at = i): never => { throw { pos: at, message }; };
  const ws = () => { while (i < text.length && /[ \t\r\n]/.test(text[i]!)) i++; };
  const unexpected = (): never => (i >= text.length ? fail('Unexpected end of input') : fail(`Unexpected token ${JSON.stringify(text[i])}`));
  const str = () => {
    i++;
    while (i < text.length && text[i] !== '"') {
      const c = text[i]!;
      if (c < ' ') fail('Control characters in strings must be escaped');
      if (c === '\\') {
        const n = text[i + 1];
        if (n === 'u' ? !/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6)) : !n || !'"\\/bfnrt'.includes(n)) fail('Invalid escape sequence');
        i += n === 'u' ? 6 : 2;
      } else i++;
    }
    if (i >= text.length) fail('Unterminated string');
    i++;
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++; ws();
      if (text[i] === '}') { i++; return; }
      for (;;) {
        ws();
        if (text[i] !== '"') fail(i >= text.length ? 'Unexpected end of input' : 'Expected a property name in double quotes');
        str(); ws();
        if (text[i] !== ':') fail(i >= text.length ? 'Unexpected end of input' : "Expected ':' after property name");
        i++; value(); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return; }
        fail(i >= text.length ? 'Unexpected end of input' : "Expected ',' or '}' after property value");
      }
    } else if (c === '[') {
      i++; ws();
      if (text[i] === ']') { i++; return; }
      for (;;) {
        value(); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return; }
        fail(i >= text.length ? 'Unexpected end of input' : "Expected ',' or ']' after array element");
      }
    } else if (c === '"') str();
    else {
      const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
      if (!m) unexpected();
      i += m![0].length;
    }
  };
  try {
    value(); ws();
    if (i < text.length) fail(`Unexpected token ${JSON.stringify(text[i])} after the JSON value`);
    return null;
  } catch (e) {
    return e && typeof e === 'object' && 'pos' in e ? (e as { pos: number; message: string }) : null;
  }
}

/** Parse JSON and, when it fails, locate the problem as a 1-based line and column. */
export function parseJson(text: string): JsonParse {
  if (text.trim() === '') return { ok: false, message: 'Enter a JSON value.', line: null, col: null };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    const found = locateError(text);
    if (found) return { ok: false, message: found.message, ...positionToLineCol(text, found.pos) };
    return { ok: false, message: (e as Error).message, line: null, col: null };
  }
}

export function positionToLineCol(text: string, pos: number): { line: number; col: number } {
  const head = text.slice(0, Math.max(0, Math.min(pos, text.length)));
  const line = head.split('\n').length;
  return { line, col: pos - (head.lastIndexOf('\n') + 1) + 1 };
}

export function lineColToOffset(text: string, line: number, col: number): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < Math.min(line - 1, lines.length); i++) offset += lines[i]!.length + 1;
  return Math.min(offset + Math.max(0, col - 1), text.length);
}

export const formatJson = (value: unknown): string => JSON.stringify(value, null, 2) ?? 'null';
export const minifyJson = (value: unknown): string => JSON.stringify(value) ?? 'null';

export function sizeLabel(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TOKEN = /("(?:\\.|[^"\\])*"?)(\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Highlight one line of JSON text as escaped HTML (strings never span lines in valid JSON). */
export function highlightLine(line: string): string {
  let out = '';
  let last = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(line); m; m = TOKEN.exec(line)) {
    out += escapeHtml(line.slice(last, m.index));
    const [all, str, colon] = m;
    if (str !== undefined) {
      out += `<span class="${colon ? 'j-key' : 'j-str'}">${escapeHtml(str)}</span>${colon ? escapeHtml(colon) : ''}`;
    } else {
      const cls = all === 'null' ? 'j-null' : all === 'true' || all === 'false' ? 'j-bool' : 'j-num';
      out += `<span class="${cls}">${all}</span>`;
    }
    last = m.index + all.length;
  }
  return out + escapeHtml(line.slice(last));
}

/** One block per line so the overlay can mark the error line; very large text skips highlighting. */
export function highlightJson(text: string, errorLine: number | null, plainAbove = 200_000): string {
  const plain = text.length > plainAbove;
  return text
    .split('\n')
    .map((l, i) => `<div class="je-ln${errorLine === i + 1 ? ' je-err' : ''}">${plain ? escapeHtml(l) : highlightLine(l)}</div>`)
    .join('');
}
