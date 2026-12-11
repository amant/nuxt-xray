import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import JsonEditor from '../../src/panel/components/JsonEditor.vue';
import { formatJson, highlightJson, lineColToOffset, minifyJson, parseJson } from '../../src/panel/jsonEditor';
import { installTestDesignSystem } from './panelSetup';

describe('json editor utilities', () => {
  it('reports the line and column of a syntax error', () => {
    const r = parseJson('{\n  "a": 1,\n  "b": }\n');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.line).toBe(3);
      expect(r.col).toBe(8);
      expect(r.message).not.toMatch(/position|line \d/);
    }
    expect(parseJson('[1,]')).toMatchObject({ ok: false, line: 1, col: 4 });
    expect(parseJson('{"a":')).toMatchObject({ ok: false, message: 'Unexpected end of input', line: 1, col: 6 });
    expect(parseJson('{"a":1} x')).toMatchObject({ ok: false, col: 9 });
    expect(parseJson('   ').ok).toBe(false);
    expect(parseJson('{"a":[1,2]}').ok).toBe(true);
  });

  it('maps line and column back to a text offset', () => {
    expect(lineColToOffset('ab\ncde', 2, 2)).toBe(4);
  });

  it('formats, minifies and escapes while highlighting', () => {
    expect(formatJson({ a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}');
    expect(minifyJson({ a: [1, 2] })).toBe('{"a":[1,2]}');
    const html = highlightJson('{"<b>": "x", "n": null}', 1);
    expect(html).not.toContain('<b>');
    expect(html).toContain('class="j-key"');
    expect(html).toContain('je-err');
  });
});

describe('JsonEditor', () => {
  let app: ReturnType<typeof createApp> | undefined;
  afterEach(() => {
    app?.unmount();
    document.body.innerHTML = '';
  });

  function mount(initial: string, opts: { lossy?: boolean } = {}) {
    const text = ref(initial);
    const events: string[] = [];
    const Host = defineComponent({
      setup: () => () =>
        h(JsonEditor, {
          modelValue: text.value,
          original: initial,
          label: 'data',
          lossy: opts.lossy,
          'onUpdate:modelValue': (v: string) => { text.value = v; },
          onApply: () => events.push('apply'),
          onCancel: () => events.push('cancel'),
        }),
    });
    const target = document.createElement('div');
    document.body.append(target);
    app = createApp(Host);
    installTestDesignSystem(app);
    app.mount(target);
    const area = () => target.querySelector<HTMLTextAreaElement>('textarea')!;
    const apply = () => [...target.querySelectorAll<HTMLButtonElement>('footer button')].find((b) => b.textContent?.trim() === 'Apply')!;
    const type = async (v: string) => {
      area().value = v;
      area().dispatchEvent(new Event('input'));
      await nextTick();
    };
    return { target, text, events, area, apply, type };
  }

  it('validates live and only enables Apply for a modified, valid draft', async () => {
    const { target, area, apply, type, events } = mount('{"a":1}');
    expect(apply().disabled).toBe(true);
    await type('{"a":');
    expect(target.querySelector('.je-status')!.getAttribute('role')).toBe('alert');
    expect(apply().disabled).toBe(true);
    await type('{"a":2}');
    expect(target.querySelector('.je-status')!.textContent).toContain('Valid JSON');
    expect(apply().disabled).toBe(false);
    area().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(events).toEqual(['apply']);
  });

  it('cancels with Escape', async () => {
    const { target, events } = mount('{}');
    target.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(events).toEqual(['cancel']);
  });

  it('keeps Apply disabled for lossy values until the warning is acknowledged', async () => {
    const { target, apply, type } = mount('[1]', { lossy: true });
    await type('[1,2]');
    expect(target.querySelector('.je-banner')).not.toBeNull();
    expect(apply().disabled).toBe(true);
    target.querySelector<HTMLInputElement>('.je-ack input')!.click();
    await nextTick();
    expect(apply().disabled).toBe(false);
    expect(target.querySelector('.je-banner')).toBeNull();
  });
});
