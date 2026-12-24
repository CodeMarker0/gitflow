<script setup lang="ts">
defineProps<{ name: string }>()
</script>
<template><i aria-hidden="true" class="codicon" :class="'codicon-' + name"></i></template>
