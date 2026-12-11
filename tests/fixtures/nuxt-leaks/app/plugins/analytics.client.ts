// Object-syntax plugin: shows up in the inspector's Nuxt payload > Plugins view.
export default defineNuxtPlugin({
  name: 'fixture-analytics',
  parallel: true,
  setup() {
    return { provide: { fixtureAnalytics: () => 'ready' } };
  },
});
