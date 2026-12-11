import { createApp } from 'vue';
import App from './App.vue';

const graph = new URLSearchParams(location.search).get('graph');
if (graph) void import('./graphFixture').then(({ mountGraphFixture }) => mountGraphFixture(graph));
else createApp(App).mount('#app');
