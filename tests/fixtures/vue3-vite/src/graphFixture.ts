import { createApp, defineComponent, h, type VNode } from 'vue';

const Leaf = defineComponent({ name: 'GraphLeaf', render: () => h('i') });
const Branch = defineComponent({
  name: 'GraphBranch',
  props: { level: { type: Number, required: true }, leaves: { type: Number, required: true } },
  setup: ({ level, leaves }) => () => {
    const children: VNode[] = Array.from({ length: leaves }, () => h(Leaf));
    if (level) children.push(h(Branch, { level: level - 1, leaves }));
    return h('section', children);
  },
});

export function mountGraphFixture(shape: string) {
  createApp({
    name: 'GraphRoot',
    render: () => h('main', shape === 'uneven'
      ? Array.from({ length: 120 }, (_, i) => h(Branch, { level: i % 11, leaves: 17 }))
      : Array.from({ length: 12_000 }, () => h(Leaf))),
  }).mount('#app');
}
