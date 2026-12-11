<script setup lang="ts">
defineOptions({ inheritAttrs: false });
</script>

<template>
  <Teleport to="#modal-target">
    <div class="modal" role="dialog">modal content</div>
  </Teleport>
</template>
