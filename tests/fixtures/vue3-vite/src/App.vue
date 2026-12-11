<script setup lang="ts">
import { ref } from 'vue';
import ProductCard from './ProductCard.vue';
import Fragmented from './Fragmented.vue';
import AsyncPanel from './AsyncPanel.vue';
import Modal from './Modal.vue';
import BigList from './BigList.vue';

const route = ref<'home' | 'about'>('home');
const showModal = ref(true);
const showBig = ref(false);
const product = ref({ title: 'Washer', price: 999, token: 'abc.def.ghi', tags: ['a', 'b'] });
</script>

<template>
  <header id="nav">
    <button id="go-about" @click="route = 'about'">About</button>
    <button id="go-home" @click="route = 'home'">Home</button>
    <button id="toggle-modal" @click="showModal = !showModal">toggle modal</button>
    <button id="show-big" @click="showBig = true">big</button>
  </header>
  <main v-if="route === 'home'" id="home">
    <ProductCard :product="product" :featured="false" label="Fixture card" />
    <Fragmented />
    <Suspense>
      <AsyncPanel />
      <template #fallback><p>loading…</p></template>
    </Suspense>
    <Modal v-if="showModal" />
    <BigList v-if="showBig" :count="1500" />
  </main>
  <main v-else id="about"><h1>About</h1></main>
</template>
