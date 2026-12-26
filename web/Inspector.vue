<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { short, t, type Prefs } from './client'
import type { Change, Commit, Review, Response } from '../src/protocol'
import { parseDiff } from '../src/diff'
const p = defineProps<{
  data?: Review
  commit?: Commit
  file?: Change
  patch?: Extract<Response, { type: 'diff' }>
  prefs: Prefs
  parent: number
  error: string
  line?: number
}>()
const emit = defineEmits<{
  pick: [f: Change]
  editor: [f: Change]
  copy: [s: string]
  parent: [n: number]
  close: []
  full: []
  large: []
  filter: [s: string]
}>()
const prefs = computed(() => p.prefs)
const root = ref<HTMLElement>(),
  viewer = ref<HTMLElement>(),
  width = ref(1200)
// Avoid allocating hundreds of thousands of Vue nodes on explicit large/binary previews.
const rawPatch = computed(() => {
  const text = p.patch?.text ?? ''
  return text.length > 800000 || text.split('\n', 6001).length > 6000
})
const lines = computed(() => (rawPatch.value ? [] : parseDiff(p.patch?.text ?? '')))
const code = computed(() => {
  const show =
    !!p.file &&
    /\.(m?[jt]sx?|go|py|rs|java|c|cpp|css|cs|h|json|vue)$/i.test(p.file.path) &&
    lines.value.length < 3000
  return lines.value.map((l) => {
    if (!show || !l.sign || l.text.length > 2000) return { ...l, parts: undefined }
    const re =
      /(\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:break|case|class|const|continue|default|defer|else|export|for|func|function|go|if|import|interface|let|new|nil|null|package|range|return|switch|throw|true|false|type|var|void|while|async|await|int|string|bool|error)\b|\b\d+(?:\.\d+)?\b)/g
    const parts = l.text.split(re).map((s, n) => ({
      s,
      kind:
        n % 2 === 0
          ? ''
          : s.startsWith('//')
            ? 'comment'
            : /^["']/.test(s)
              ? 'string'
              : /^\d/.test(s)
                ? 'number'
                : 'keyword',
    }))
    return { ...l, parts }
  })
})
const index = computed(
  () => p.data?.files.findIndex((f) => f.path === p.file?.path && f.tip === p.file.tip) ?? -1
)
const grouped = computed(() => {
  const files = p.data?.files ?? []
  const groups = new Map<string, Change[]>()
  for (const f of files) {
    const key = prefs.value.tree ? f.path.split('/').slice(0, -1).join('/') || '.' : ''
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(f)
  }
  return [...groups.entries()]
})
function select(i: number) {
  const f = p.data?.files[i]
  if (f) emit('pick', f)
}
function delta(n: number) {
  select(index.value + n)
}
function name(f: Change) {
  return f.old !== f.path ? f.old + ' → ' + f.path : f.path
}
const collapsed = computed(() => width.value < 710)
const hide = ref(new Set<string>())
function toggle(key: string) {
  if (!hide.value.delete(key)) hide.value.add(key)
}
let observer: ResizeObserver
onMounted(() => {
  observer = new ResizeObserver(() => (width.value = root.value!.clientWidth))
  observer.observe(root.value!)
})
onUnmounted(() => observer.disconnect())
watch(
  () => p.patch,
  async () => {
    await nextTick()
    if (!viewer.value) return
    viewer.value.scrollTo(0, 0)
    if (p.line) {
      const row = viewer.value.querySelector<HTMLElement>('.target-line')
      if (row) viewer.value.scrollTop = row.offsetTop - viewer.value.clientHeight / 2
    }
  }
)
watch(index, () =>
  nextTick(() => {
    const el = root.value?.querySelector<HTMLElement>('.file.active')
    const list = el?.parentElement
    if (!el || !list) return
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight
  })
)
const fileCount = computed(() => new Set(p.data?.files.map((f) => f.path)).size)
const summary = computed(() =>
  p.commit
    ? [p.commit.author, p.commit.email, new Date(p.commit.date).toLocaleString(document.documentElement.lang)]
        .filter(Boolean)
        .join('  ·  ')
    : (p.data?.linear ? t('Net changes') : t('Changes by commit')) +
      ' · ' +
      t(fileCount.value === 1 ? '{0} file' : '{0} files', fileCount.value)
)
</script>
<template>
  <section ref="root" class="inspector">
    <div class="summary bar">
      <Icon :name="commit ? 'person' : 'git-compare'" />
      <span class="ellipsis summary-title" :title="summary">{{ summary }}</span>
      <button v-if="commit" class="mini mono" :title="t('Copy SHA')" @click="emit('copy', commit.id)">
        {{ short(commit.id) }}<Icon name="copy" />
      </button>
      <select
        v-if="commit && commit.parents.length > 1"
        :value="parent"
        :aria-label="t('Compare parent')"
        @change="emit('parent', +($event.target as HTMLSelectElement).value)"
      >
        <option v-for="(id, i) in commit.parents" :key="id" :value="i">
          {{ t('Parent') }} {{ i + 1 }} · {{ short(id) }}
        </option>
      </select>
      <button class="icon" :title="t('Full commit messages')" :disabled="!data" @click="emit('full')">
        <Icon name="info" />
      </button>
      <button
        class="icon"
        :title="t('Open in editor')"
        :disabled="!file"
        @click="file && emit('editor', file)"
      >
        <Icon name="go-to-file" />
      </button>
      <button class="icon" :title="t('Collapse inspector')" @click="emit('close')">
        <Icon name="chevron-up" />
      </button>
    </div>
    <div v-if="error" class="empty error">{{ error }}</div>
    <div v-else-if="data && !data.files.length" class="empty">
      {{ t('No changed files') }}
    </div>
    <div v-else-if="data" class="review-body">
      <div v-if="!collapsed" class="files" :style="{ width: Math.min(prefs.listWidth, width * 0.48) + 'px' }">
        <div class="subhead bar">
          <span class="fill"
            >{{ t('Changed files') }} <span class="count">{{ fileCount }}</span></span
          >
          <button
            class="icon"
            :class="{ on: prefs.tree }"
            :title="t('Group by folder')"
            @click="prefs.tree = !prefs.tree"
          >
            <Icon :name="prefs.tree ? 'list-flat' : 'list-tree'" />
          </button>
        </div>
        <div
          class="file-list"
          tabindex="0"
          @keydown.down.prevent="delta(1)"
          @keydown.up.prevent="delta(-1)"
          @keydown.enter.prevent="file && emit('editor', file)"
        >
          <template v-for="[key, files] in grouped" :key="key">
            <button v-if="key" class="folder" @click="toggle(key)">
              <Icon :name="hide.has(key) ? 'chevron-right' : 'chevron-down'" /><Icon name="folder" />{{ key }}
            </button>
            <template v-if="!hide.has(key)">
              <button
                v-for="f in files"
                :key="f.tip + f.path"
                tabindex="-1"
                class="file"
                :class="{ active: f.path === file?.path && f.tip === file.tip, indent: key }"
                :title="name(f)"
                @click="emit('pick', f)"
                @dblclick="emit('editor', f)"
                @contextmenu.prevent="emit('filter', f.path)"
              >
                <span class="status mono" :class="f.status">{{ f.status }}</span>
                <span class="ellipsis fill filename">{{ key ? f.path.split('/').pop() : f.path }}</span>
                <span v-if="!data.linear && !commit" class="mono muted">{{ f.tip.slice(0, 5) }}</span>
                <template v-else-if="f.add >= 0"
                  ><span v-if="f.add" class="green mono">+{{ f.add }}</span
                  ><span v-if="f.del" class="red mono">−{{ f.del }}</span></template
                >
              </button></template
            >
          </template>
        </div>
      </div>
      <Split
        v-if="!collapsed"
        v-model="prefs.listWidth"
        :min="170"
        :max="Math.floor(width * 0.48)"
        :reset="260"
        :label="t('File list width')"
      />
      <div v-if="file" class="diff-pane">
        <div class="subhead bar">
          <select
            v-if="collapsed"
            :title="name(file)"
            class="fill"
            :aria-label="t('Changed files')"
            :value="index"
            @change="select(+($event.target as HTMLSelectElement).value)"
          >
            <option v-for="(f, i) in data.files" :key="i" :value="i">
              {{ f.status }} · {{ name(f) }} {{ f.add >= 0 ? '+' + f.add + ' −' + f.del : '' }}
            </option>
          </select>
          <template v-else
            ><Icon name="file-code" /><span class="ellipsis fill" :title="name(file)">{{
              name(file)
            }}</span></template
          >
          <span class="muted">{{ index + 1 }} / {{ data.files.length }}</span>
          <button class="icon" :disabled="index <= 0" :title="t('Previous file')" @click="delta(-1)">
            <Icon name="arrow-up" />
          </button>
          <button
            class="icon"
            :disabled="index === data.files.length - 1"
            :title="t('Next file')"
            @click="delta(1)"
          >
            <Icon name="arrow-down" />
          </button>
          <button
            class="icon"
            :class="{ on: prefs.ignore }"
            :title="t('Ignore whitespace')"
            @click="prefs.ignore = !prefs.ignore"
          >
            <Icon name="whitespace" />
          </button>
        </div>
        <div v-if="patch && patch.status !== 'ok'" class="empty">
          <span>{{
            patch.status === 'large'
              ? t('Large diff')
              : patch.status === 'binary'
                ? t('Binary file')
                : t('Submodule')
          }}</span><button class="primary" @click="emit('large')">{{ t('Load patch') }}</button>
        </div>
        <div v-else-if="patch && !patch.text" class="empty">
          {{ t('No visible differences') }}
        </div>
        <div v-else ref="viewer" class="viewer mono" tabindex="0" :aria-label="t('Unified diff')">
          <pre v-if="rawPatch" class="raw-patch">{{ patch?.text }}</pre>
          <div v-else class="diff-code">
            <div
              v-for="l in code"
              :key="l.i"
              class="line"
              :class="[l.kind, { 'target-line': line && line === l.right }]"
            >
              <span class="ln">{{ l.left || '' }}</span><span class="ln">{{ l.right || '' }}</span
              ><span class="sign">{{ l.sign }}</span
              ><span v-if="l.parts"
                ><span v-for="(part, n) in l.parts" :key="n" :class="part.kind">{{ part.s }}</span></span
              ><span v-else>{{ l.text }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
