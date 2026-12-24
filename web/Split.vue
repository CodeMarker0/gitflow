<script setup lang="ts">
import { ref } from 'vue'
const p = withDefaults(
  defineProps<{
    modelValue: number
    min: number
    max: number
    reset: number
    label: string
    horizontal?: boolean
    size?: number
  }>(),
  { size: 1 }
)
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()
const active = ref(false)
let start = 0,
  value = 0
function pos(e: PointerEvent) {
  return p.horizontal ? e.clientY : e.clientX
}
function down(e: PointerEvent) {
  if (e.button !== 0) return
  start = pos(e)
  value = p.modelValue
  active.value = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function change(v: number) {
  emit('update:modelValue', Math.max(p.min, Math.min(p.max, v)))
}
function arrow(e: KeyboardEvent) {
  if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
    e.stopPropagation()
    e.preventDefault()
    change(p.modelValue + (/Right|Down/.test(e.key) ? 8 : -8) / p.size)
  }
}
</script>
<template>
  <div
    role="separator"
    tabindex="0"
    :aria-label="label"
    :aria-orientation="horizontal ? 'horizontal' : 'vertical'"
    :aria-valuenow="modelValue"
    :aria-valuemin="min"
    :aria-valuemax="max"
    class="split"
    :class="{ horizontal, active }"
    @pointerdown.prevent="down"
    @pointermove="active && change(value + (pos($event) - start) / size)"
    @lostpointercapture="active = false"
    @dblclick="change(reset)"
    @keydown="arrow"
  ></div>
</template>
