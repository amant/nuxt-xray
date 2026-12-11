<script setup lang="ts">
import Button from 'primevue/button';
import { computed, inject } from 'vue';
import Panel from 'primevue/panel';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import { storeKey } from '../viewerContext';
import { vStagger } from '../motion/directives';

const store = inject(storeKey)!;
const time = (t: number) => new Date(t).toLocaleTimeString();
const apps = computed(() => store.state.detect?.apps ?? []);
const versions = computed(() => [...new Set(apps.value.map((a) => a.vueVersion ?? 'unknown version'))].join(', '));
const nuxt = computed(() => apps.value.some((a) => a.nuxt));
const problems = computed(() => store.diagnostics.value.filter((d) => d.level !== 'info'));
</script>

<template>
  <div v-stagger="'section'" class="diag">
    <section>
      <h4>Was Vue detected?</h4>
      <div v-if="!store.state.detect" class="hint pad" role="status">Nothing detected yet. Detection runs when the page has loaded; use <b>Refresh</b> to try again.</div>
      <div v-else-if="!apps.length" class="notice warn" role="status">
        <b>No.</b> No Vue application was found on this page, so Inspector, TreeView and Nuxt payload have nothing to show.
        GTM and Accessibility still work. If the app mounts late, use <b>Refresh</b>.
      </div>
      <div v-else class="notice" role="status">
        <span class="pill ok">yes</span>
        <b>Vue {{ versions }}</b>{{ nuxt ? ' with Nuxt' : '' }} · {{ apps.length }} app{{ apps.length === 1 ? '' : 's' }}
        <span v-if="apps[0]?.route" class="hint"> · route <code>{{ apps[0].route }}</code></span>
      </div>
    </section>

    <section>
      <h4>Warnings <span class="count">{{ problems.length }}</span></h4>
      <div v-if="!store.diagnostics.value.length" class="hint pad">None.</div>
      <div v-for="(d, i) in [...problems, ...store.diagnostics.value.filter((x) => x.level === 'info')]" :key="i" class="diag-item" :class="d.level">
        <span class="pill" :class="d.level">{{ d.level }}</span>
        <span>{{ d.message }}</span>
        <code class="code">{{ d.code }}</code>
      </div>
    </section>

    <section>
      <h4>
        Inspection failures <span class="count">{{ store.state.failures.length }}</span>
        <Button size="small" severity="secondary" v-if="store.state.failures.length" class="mini" @click="store.state.failures = []" label="clear" />
      </h4>
      <div v-if="!store.state.failures.length" class="hint pad">No failures recorded.</div>
      <div v-for="(f, i) in store.state.failures" :key="i" class="diag-item error">
        <span class="hint">{{ time(f.time) }}</span>
        <code>{{ f.command }}</code>
        <code class="code">{{ f.code }}</code>
        <span>{{ f.message }}</span>
      </div>
    </section>

    <Panel v-if="store.state.detect" class="detection-details" toggleable collapsed>
      <template #header><h4>Detection details</h4></template>
      <h5 class="detail-heading">Applications</h5>
      <div v-if="!apps.length" class="hint pad">No Vue application detected.</div>
      <DataTable v-else :value="apps" data-key="appId" size="small" striped-rows>
        <Column field="appId" header="App" />
        <Column header="Vue"><template #body="{ data: a }">{{ a.vueVersion ?? 'unknown' }}</template></Column>
        <Column header="Container"><template #body="{ data: a }"><code>{{ a.containerDesc }}</code></template></Column>
        <Column header="Nuxt"><template #body="{ data: a }">{{ a.nuxt ? 'yes' : 'no' }}</template></Column>
        <Column header="SSR"><template #body="{ data: a }">{{ a.ssrHydrated === null ? 'unknown' : a.ssrHydrated ? 'hydrated' : 'client-only' }}</template></Column>
        <Column header="Route"><template #body="{ data: a }">{{ a.route ?? '–' }}</template></Column>
        <Column header="Found via"><template #body="{ data: a }">{{ a.discoveredVia.join(', ') }}</template></Column>
      </DataTable>
      <h5 class="detail-heading">Runtime capabilities</h5>
      <ul class="caps">
        <li>Vue DevTools global hook: <b>{{ store.state.detect.capabilities.vueDevtoolsHook ? 'present' : 'absent' }}</b> <span class="hint">(not required)</span></li>
        <li><code>__vue_app__</code> on containers: <b>{{ store.state.detect.capabilities.prodDevtools ? 'exposed' : 'not exposed' }}</b> <span class="hint">(not required)</span></li>
        <li><code>__vueParentComponent</code> on elements: <b>{{ store.state.detect.capabilities.vueParentComponentOnElements ? 'present' : 'absent' }}</b> <span class="hint">(not required)</span></li>
        <li>Live Nuxt context: <b>{{ store.state.detect.capabilities.nuxtLiveContext ? `yes (${store.state.detect.capabilities.nuxtLiveStrategy})` : 'no' }}</b></li>
        <li>Nuxt hydration data: <b>{{ store.state.detect.capabilities.nuxtHydrationData ? 'available' : 'not found' }}</b></li>
      </ul>
    </Panel>
  </div>
</template>
