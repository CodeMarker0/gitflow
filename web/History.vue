<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import type { Commit, Meta, Ref as GitRef } from '../src/protocol'
import { calendar, relative } from '../src/time'
import { short, zh, t, type Row, type Prefs } from './client'
const p = defineProps<{
  rows: Row[]
  version: number
  prefs: Prefs
  meta: Meta
  flat: boolean
  selected: Set<string>
  matches: Set<string>
  folded: Set<string>
  more: boolean
  busy: boolean
  compact: boolean
  small: boolean
}>()
const emit = defineEmits<{
  select: [index: number, shift: boolean, toggle: boolean, open?: boolean]
  more: []
  copy: [s: string]
  locate: [id: string]
  fold: [id: string]
  menu: [e: MouseEvent, c: Commit]
  escape: []
  pick: [s: string]
}>()
const prefs = computed(() => p.prefs)
const scroller = ref<HTMLElement>(),
  canvas = ref<HTMLCanvasElement>()
const height = ref(0),
  scroll = ref(0),
  hover = ref(-1)
const size = computed(() => p.prefs.row)
const first = computed(() => Math.max(0, Math.floor(scroll.value / size.value) - 5))
const end = computed(() => {
  void p.version
  return Math.min(p.rows.length, Math.ceil((scroll.value + height.value) / size.value) + 5)
})
const visible = computed(() => {
  void p.version
  return p.rows.slice(first.value, end.value)
})
const labels = computed(() => {
  const map = new Map<string, GitRef[]>()
  const all = [...p.meta.refs].sort((a, b) => rank(a) - rank(b))
  function rank(r: GitRef) {
    return r.kind === 'heads' ? (r.name === p.meta.branch ? 0 : 1) : r.kind === 'tags' ? 2 : 3
  }
  if (!p.meta.branch && p.meta.head) all.unshift({ id: p.meta.head, kind: 'heads', name: 'HEAD' })
  for (const r of all) {
    const list = map.get(r.id) ?? []
    if (
      r.kind === 'remotes' &&
      list.some((l) => l.kind === 'heads' && l.name === r.name.split('/').slice(1).join('/'))
    )
      continue
    list.push(r)
    map.set(r.id, list)
  }
  return map
})
const graphWidth = computed(() => (p.flat ? 0 : p.small ? 58 : p.compact ? 80 : p.prefs.graph))
const cols = computed(() =>
  [
    graphWidth.value + 'px',
    'minmax(0,1fr)',
    p.prefs.showAuthor && !p.small ? (p.compact ? 112 : p.prefs.author) + 'px' : '0px',
    p.prefs.showDate ? (p.compact ? 76 : p.prefs.date) + 'px' : '0px',
    p.prefs.showSha && !p.compact ? p.prefs.sha + 'px' : '0px',
  ].join(' ')
)
const author = computed(() => p.prefs.showAuthor && !p.small),
  date = computed(() => p.prefs.showDate),
  sha = computed(() => p.prefs.showSha && !p.compact)
const selectedIndex = computed(() => {
  void p.version
  const id = [...p.selected].at(-1)
  return id ? p.rows.findIndex((r) => r.commit.id === id) : -1
})
const pitch = computed(() => {
  let max = 1
  for (const { node } of visible.value)
    if (node) {
      max = Math.max(max, node.lane)
      for (const e of node.edges) max = Math.max(max, e.from, e.to)
    }
  return Math.min(14, (graphWidth.value - 25) / max)
})
const x = (lane: number) => 16 + lane * pitch.value
let frame = 0
function paint() {
  frame = 0
  const el = canvas.value
  if (!el || !height.value || p.flat) return
  const dpr = devicePixelRatio
  const w = graphWidth.value,
    h = height.value,
    step = size.value
  if (el.width !== Math.ceil(w * dpr) || el.height !== Math.ceil(h * dpr)) {
    el.width = Math.ceil(w * dpr)
    el.height = Math.ceil(h * dpr)
  }
  const ctx = el.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const style = getComputedStyle(el)
  const colors = [0, 1, 2, 3, 4].map((n) => style.getPropertyValue('--rail' + n).trim())
  const selected = style.getPropertyValue('--selected').trim()
  const color = (n: number) => colors[n % 5]
  const y = (i: number) => step * (i + first.value + 0.5) - scroll.value
  const rows = visible.value
  rows.forEach((r, i) => {
    const node = r.node
    if (!node) return
    for (const edge of node.edges) {
      const a = x(edge.from),
        b = x(edge.to),
        top = y(i)
      ctx.globalAlpha = hover.value < 0 || hover.value === edge.color ? 1 : 0.26
      ctx.strokeStyle = color(edge.color)
      ctx.lineWidth = hover.value === edge.color ? 2.8 : 1.65
      ctx.beginPath()
      ctx.moveTo(a, top)
      ctx.bezierCurveTo(a, top + step * 0.55, b, top + step * 0.45, b, top + step)
      ctx.stroke()
    }
  })
  rows.forEach(({ node, commit: c }, i) => {
    if (!node) return
    ctx.globalAlpha = hover.value < 0 || hover.value === node.color ? 1 : 0.45
    const merge = c.parents.length > 1,
      head = c.id === p.meta.head
    const dot = (radius: number, fill: string, stroke?: string) => {
      ctx.beginPath()
      ctx.arc(x(node.lane), y(i), radius, 0, Math.PI * 2)
      ctx.fillStyle = fill
      ctx.fill()
      if (stroke) {
        ctx.strokeStyle = stroke
        ctx.lineWidth = 1.7
        ctx.stroke()
      }
    }
    if (merge || head)
      dot(
        head ? 6.2 : 5.3,
        p.selected.has(c.id) ? selected : style.getPropertyValue('--surface').trim(),
        color(node.color)
      )
    dot(merge ? 2.1 : head ? 3.3 : 3.8, color(node.color))
  })
  ctx.globalAlpha = 1
}
function draw() {
  if (!frame) frame = requestAnimationFrame(paint)
}
function move(e: MouseEvent) {
  const bounds = canvas.value!.getBoundingClientRect()
  const i = Math.floor((e.clientY - bounds.top + scroll.value) / size.value)
  const lane = Math.round((e.clientX - bounds.left - 16) / pitch.value)
  const node = p.rows[i]?.node
  hover.value =
    node?.lane === lane ? node.color : (node?.edges.find((edge) => edge.from === lane)?.color ?? -1)
}
function scrollChanged() {
  const el = scroller.value!
  scroll.value = el.scrollTop
  if (!p.flat && p.more && !p.busy && el.scrollHeight - el.scrollTop - el.clientHeight < 400) emit('more')
  draw()
}
function go(i: number, focus = false) {
  const el = scroller.value
  if (!el || i < 0) return
  const top = i * size.value
  if (top < el.scrollTop || top + size.value > el.scrollTop + el.clientHeight)
    el.scrollTop = Math.max(0, top - el.clientHeight * 0.38)
  if (focus) el.focus({ preventScroll: true })
  scrollChanged()
}
function restore(value: number) {
  if (scroller.value) {
    scroller.value.scrollTop = value
    scrollChanged()
  }
}
defineExpose({ go, restore, top: () => scroller.value?.scrollTop ?? 0 })
function key(e: KeyboardEvent) {
  if (!p.rows.length || e.altKey || e.metaKey || e.ctrlKey) return
  const i = selectedIndex.value
  const index =
    e.key === 'ArrowDown'
      ? i + 1
      : e.key === 'ArrowUp'
        ? i - 1
        : e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? p.rows.length - 1
            : -2
  if (index !== -2) {
    e.preventDefault()
    const n = Math.min(Math.max(index, 0), p.rows.length - 1)
    emit('select', n, e.shiftKey, false)
    go(n)
  } else if (e.key === 'Enter' && i >= 0) {
    e.preventDefault()
    emit('select', i, false, false, true)
  }
}
let resize: ResizeObserver, theme: MutationObserver
onMounted(() => {
  resize = new ResizeObserver(() => {
    const el = scroller.value!
    height.value = el.clientHeight
    draw()
  })
  resize.observe(scroller.value!)
  theme = new MutationObserver(draw)
  theme.observe(document.body, { attributes: true })
  theme.observe(document.documentElement, { attributes: true })
  window.addEventListener('resize', draw)
})
onUnmounted(() => {
  resize.disconnect()
  theme.disconnect()
  cancelAnimationFrame(frame)
  window.removeEventListener('resize', draw)
})
watch(
  () => [p.version, p.flat, p.selected, graphWidth.value, size.value, hover.value, height.value],
  () => nextTick(draw)
)
function refTitle(id: string) {
  return labels.value
    .get(id)
    ?.map((r) => r.name)
    .join('\n')
}
function when(c: Commit) {
  return p.compact ? calendar(c.date, zh.value) : relative(c.date, zh.value)
}
</script>
<template>
  <div class="history" :style="{ '--cols': cols, '--row': size + 'px' }">
    <div class="grid head" :class="{ covered: selected.size > 1 }">
      <span v-if="!flat" class="graphcol"
        >{{ t('Graph', '提交图')
        }}<Split
          v-if="!compact"
          v-model="prefs.graph"
          :min="72"
          :max="260"
          :reset="104"
          :label="t('Graph width', '图宽')"
      /></span>
      <span class="subject">{{ t('Commit message', '提交信息') }}</span>
      <span v-if="author" class="author"
        >{{ t('Author', '作者')
        }}<Split
          v-if="!compact"
          v-model="prefs.author"
          :size="-1"
          :min="86"
          :max="240"
          :reset="140"
          :label="t('Author width', '作者列宽')"
      /></span>
      <span v-if="date" class="date"
        >{{ t('Date', '时间')
        }}<Split
          v-if="!compact"
          v-model="prefs.date"
          :size="-1"
          :min="80"
          :max="190"
          :reset="108"
          :label="t('Date width', '时间列宽')"
      /></span>
      <span v-if="sha" class="sha"
        >SHA<Split
          v-model="prefs.sha"
          :size="-1"
          :min="84"
          :max="150"
          :reset="96"
          :label="t('SHA width', 'SHA 列宽')"
      /></span>
    </div>
    <div class="stage">
      <div
        ref="scroller"
        class="scroll"
        role="listbox"
        aria-multiselectable="true"
        :aria-label="t('History', '历史')"
        tabindex="0"
        :aria-activedescendant="selectedIndex >= 0 ? 'row' + selectedIndex : undefined"
        @scroll.passive="scrollChanged"
        @keydown.self="key"
        @mousemove="!flat && move($event)"
        @mouseleave="hover = -1"
      >
        <div :style="{ height: rows.length * size + 'px' }">
          <div :style="{ transform: 'translateY(' + first * size + 'px)' }">
            <div
              v-for="({ commit: c }, i) in visible"
              :key="c.id"
              :id="'row' + (i + first)"
              role="option"
              :aria-selected="selected.has(c.id)"
              :aria-label="[c.title, c.author, c.date, c.id, t('Parents', '父提交'), ...c.parents].join(' ')"
              class="grid commit"
              :class="{
                selected: selected.has(c.id),
                match: matches.has(c.id),
                lead: i + first === selectedIndex,
              }"
              @click="
                (ev: MouseEvent) => {
                  scroller?.focus({ preventScroll: true })
                  emit('select', first + i, ev.shiftKey, ev.metaKey || ev.ctrlKey)
                }
              "
              @dblclick="emit('select', first + i, false, false, true)"
              @contextmenu.prevent="emit('menu', $event, c)"
            >
              <span class="subject">
                <button
                  v-if="c.parents.length > 1 && !flat"
                  class="icon fold"
                  :title="folded.has(c.id) ? t('Expand merge', '展开合并') : t('Fold merge', '折叠合并')"
                  @click.stop="emit('fold', c.id)"
                >
                  <Icon :name="folded.has(c.id) ? 'chevron-right' : 'chevron-down'" />
                </button>
                <template v-if="labels.has(c.id)">
                  <button
                    v-for="r in labels.get(c.id)!.slice(0, small ? 1 : 2)"
                    :key="r.kind + r.name"
                    class="ref"
                    :class="[
                      r.kind,
                      { current: r.kind === 'heads' && (r.name === meta.branch || r.name === 'HEAD') },
                    ]"
                    :title="refTitle(c.id)"
                    @click.stop="
                      emit('pick', r.name === 'HEAD' ? 'current' : 'refs/' + r.kind + '/' + r.name)
                    "
                  >
                    <Icon
                      :name="r.kind === 'tags' ? 'tag' : r.kind === 'remotes' ? 'cloud' : 'git-branch'"
                    /><span>{{ r.name }}</span>
                  </button>
                  <span
                    v-if="labels.get(c.id)!.length > (small ? 1 : 2)"
                    class="count"
                    :title="refTitle(c.id)"
                    >+{{ labels.get(c.id)!.length - (small ? 1 : 2) }}</span
                  >
                </template>
                <span class="ellipsis msg" :title="c.title">{{
                  c.title || t('(empty message)', '（空消息）')
                }}</span>
              </span>
              <span v-if="author" class="author ellipsis" :title="c.author + ' <' + c.email + '>'">{{
                c.author
              }}</span>
              <span v-if="date" class="date ellipsis" :title="c.date">{{ when(c) }}</span>
              <span v-if="sha" class="sha mono">{{ short(c.id) }}</span>
              <div class="row-tools">
                <button
                  v-if="flat"
                  class="icon"
                  :title="t('Show in full graph', '在完整图中定位')"
                  @click.stop="emit('locate', c.id)"
                >
                  <Icon name="target" />
                </button>
                <button class="icon" :title="t('Copy SHA', '复制 SHA')" @click.stop="emit('copy', c.id)">
                  <Icon name="copy" />
                </button>
                <button
                  class="icon"
                  :title="t('More actions', '更多操作')"
                  @click.stop="emit('menu', $event, c)"
                >
                  <Icon name="ellipsis" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <canvas
        v-show="!flat"
        ref="canvas"
        :style="{ width: graphWidth + 'px', height: height + 'px' }"
        aria-hidden="true"
      ></canvas>
      <slot />
    </div>
  </div>
</template>
