<script setup lang="ts">
import { computed, shallowRef, ref, onMounted, onUnmounted, nextTick, watch } from 'vue'
import type { Bridge, Commit, Action, Plan, Response, Summary } from '../src/protocol'
import { serialize, quote } from '../src/query'
import { short, t } from './client'
import History from './History.vue'
import Inspector from './Inspector.vue'
import { useHistory } from './useHistory'
const p = defineProps<{ bridge: Bridge }>()
const {
  root,
  repos,
  meta,
  table,
  width,
  height,
  small,
  detail,
  prefs,
  scope,
  input,
  query,
  find,
  syntax,
  showBack,
  terms,
  flat,
  hits,
  matches,
  rows,
  busy,
  searching,
  more,
  version,
  progress,
  selected,
  folded,
  parent,
  data,
  file,
  patch,
  current,
  error,
  reviewError,
  toast,
  line,
  inspecting,
  ids,
  names,
  call,
  choose,
  copy,
  close,
  open,
  loadAuthors,
  changeScope,
  fold,
  back,
  locate,
  step,
  mode,
  type,
  submit,
  refresh,
  page,
  select,
  inspect,
  preview,
  start,
  stop,
  notify,
} = useHistory(p.bridge)
const mac = navigator.platform.includes('Mac')
const bar = ref<HTMLInputElement>(),
  popup = ref<HTMLElement>(),
  menu = ref(''),
  dialog = ref(''),
  x = ref(0),
  y = ref(0),
  context = ref<Commit>()
const editing = ref<number[]>([])
const author = ref(''),
  path = ref(''),
  branch = ref(''),
  startDay = ref(''),
  endDay = ref(''),
  noMerge = ref(false),
  refFilter = ref('')
const side = computed(() => width.value > 1500 && prefs.value.side && inspecting.value)
const nav = computed(() => prefs.value.nav && !small.value)
const available = computed(() => width.value - (nav.value ? prefs.value.navWidth : 0))
const area = computed(() => (side.value ? available.value : height.value - 40 - (query.value ? 30 : 0)))
const compact = computed(() => (side.value ? available.value * prefs.value.ratio : available.value) < 960)
const scopeLabel = computed(() =>
  scope.value === 'all'
    ? t('All branches')
    : scope.value === 'current'
      ? t('Current branch')
      : scope.value.replace(/^refs\/[^/]+\//, '')
)
const groups = computed(() =>
  ['favorites', 'heads', 'remotes', 'tags'].map((kind, i) => ({
    label: [t('Favorites'), t('Local branches'), t('Remotes'), t('Tags')][i],
    items:
      meta.value?.refs.filter(
        (r) =>
          (kind === 'favorites' ? prefs.value.favorites.includes(r.name) : r.kind === kind) &&
          r.name.toLowerCase().includes(refFilter.value.toLowerCase())
      ) ?? [],
  }))
)
const authors = computed(() =>
  names.value.filter((n) => n.toLowerCase().includes(author.value.toLowerCase())).slice(0, 30)
)
const summary = shallowRef<Summary>()
const selectionKey = computed(() =>
  [root.value, meta.value?.head, meta.value?.branch, ...ids.value].join('|')
)
const plan = ref<Plan>(),
  message = ref(''),
  problem = ref(''),
  writing = ref(false),
  action = ref<Action>('squash')
const actions = ['squash', 'cherry-pick', 'revert'] as const
const actionName = (a: Action) => (a === 'cherry-pick' ? 'Cherry-pick' : a === 'revert' ? 'Revert' : 'Squash')
const count = computed(() => new Set(data.value?.files.map((f) => f.path)).size)
const density = [24, 28, 32]
const visibleViews = ['showAuthor', 'showDate', 'showSha'] as const
function toggleOption(list: string[], item: string) {
  const i = list.indexOf(item)
  if (i >= 0) list.splice(i, 1)
  else list.push(item)
}
function hide() {
  menu.value = ''
}
function dismiss() {
  if (writing.value) return
  dialog.value = ''
  plan.value = undefined
  summary.value = undefined
  message.value = ''
  problem.value = ''
}
function show(name: string, e: MouseEvent, c?: Commit) {
  if (c && !selected.value.has(c.id)) select(rows.value.findIndex((r) => r.commit.id === c.id))
  if (menu.value === name && name !== 'context') {
    hide()
    return
  }
  menu.value = name
  context.value = c
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  x.value = c ? e.clientX : rect.left
  y.value = c ? e.clientY : rect.bottom + 4
  if (name === 'filter') {
    loadAuthors()
    editing.value = []
    const field = (keys: string[]) => {
      const index = terms.value.findIndex((a) => keys.includes(a.key))
      if (index === -1) return ''
      editing.value.push(index)
      return terms.value[index].value
    }
    author.value = field(['author', 'me'])
    path.value = field(['path'])
    branch.value = field(['branch'])
    startDay.value = terms.value.find((a) => a.key === 'after')?.value ?? ''
    endDay.value = terms.value.find((a) => a.key === 'before')?.value ?? ''
    noMerge.value = terms.value.some((a) => a.key === 'exclude')
  }
  refFilter.value = ''
  nextTick(() => {
    const el = popup.value
    if (!el) return
    x.value = Math.max(4, Math.min(x.value, innerWidth - el.offsetWidth - 6))
    y.value = Math.max(4, Math.min(y.value, innerHeight - el.offsetHeight - 6))
    el.querySelector<HTMLElement>('input,button')?.focus()
  })
}
function apply() {
  const q = terms.value
    .filter((a, i) => !editing.value.includes(i) && !['after', 'before', 'exclude'].includes(a.key))
    .map(serialize)
  if (author.value.trim()) q.push(author.value === '@me' ? '@me' : 'author:' + quote(author.value.trim()))
  if (path.value) q.push('path:' + quote(path.value))
  if (branch.value) q.push('branch:' + quote(branch.value))
  if (startDay.value) q.push('after:' + startDay.value)
  if (endDay.value) q.push('before:' + endDay.value)
  if (noMerge.value) q.push('-is:merge')
  hide()
  submit(q.join(' '))
}
function scopeTo(s: string) {
  hide()
  changeScope(s)
}
function keyboard(e: KeyboardEvent) {
  if (e.key === 'Escape' && e.target instanceof HTMLInputElement && menu.value === 'filter') {
    hide()
    e.preventDefault()
    return
  }
  if (e.key === 'Escape') {
    if (dialog.value) dismiss()
    else if (menu.value) hide()
    else if (small.value && detail.value) close()
    else if (showBack.value) back()
    else if (input.value || query.value) submit('')
    else if (inspecting.value) close()
    else return
    e.preventDefault()
    return
  }
  if (dialog.value) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !window.getSelection()?.toString()) {
    e.preventDefault()
    hide()
    bar.value?.focus()
    bar.value?.select()
  }
}
function planFor(a: Action) {
  hide()
  if (input.value.trim() !== query.value || busy.value) return
  if (dialog.value || !ids.value.length || writing.value) return
  const key = selectionKey.value
  action.value = a
  dialog.value = 'plan'
  plan.value = undefined
  problem.value = ''
  call({ op: 'plan', ids: ids.value, action: a }, (r) => {
    if (dialog.value !== 'plan' || key !== selectionKey.value || problem.value) return
    if (r.type === 'error') problem.value = r.message
    if (r.type === 'plan') {
      if (r.plan.branch !== meta.value?.branch || r.plan.head !== meta.value?.head || r.plan.action !== a) {
        problem.value = t('Review the selection again. The repository or selection changed.')
        return
      }
      summary.value = r.summary
      plan.value = r.plan
      message.value = r.plan.message
    }
  })
}
watch(root, () => {
  writing.value = false
  dismiss()
})
watch(selectionKey, () => {
  if (dialog.value === 'plan' && !writing.value && !problem.value) {
    problem.value = t('Review the selection again. The repository or selection changed.')
    plan.value = undefined
  }
})
function run() {
  if (!plan.value || writing.value) return
  writing.value = true
  call({ op: 'apply', token: plan.value.token, message: message.value }, (r: Response) => {
    writing.value = false
    if (r.type === 'error') {
      problem.value = r.message
      plan.value = undefined
      refresh()
    } else {
      dismiss()
      notify(r)
    }
  })
}
function manage() {
  hide()
  dismiss()
  call({ op: 'manage' })
}
function resize() {
  width.value = innerWidth
  height.value = innerHeight
  hide()
}
function outside(e: PointerEvent) {
  if (!popup.value?.contains(e.target as Node) && !(e.target as HTMLElement).closest('[aria-haspopup]'))
    hide()
}
function setParent(n: number) {
  parent.value = n
  inspect()
}
function focusFirst() {
  if (rows.value.length) {
    select(0)
    table.value?.go(0, true)
  }
}
function pickPath(s: string) {
  submit('path:' + quote(s))
}
function openInfo() {
  dialog.value = 'info'
  hide()
}
const modal = ref<HTMLDialogElement>()
watch(dialog, async (value) => {
  await nextTick()
  if (value) modal.value?.showModal()
  else modal.value?.close()
})
onMounted(() => {
  start()
  window.addEventListener('resize', resize)
  window.addEventListener('keydown', keyboard)
  window.addEventListener('pointerdown', outside)
})
onUnmounted(() => {
  stop()
  window.removeEventListener('resize', resize)
  window.removeEventListener('keydown', keyboard)
  window.removeEventListener('pointerdown', outside)
})
</script>
<template>
  <main :class="{ small, compact }">
    <header class="toolbar bar">
      <button
        class="icon"
        :class="{ on: nav }"
        :title="t('Branch navigator')"
        :disabled="!meta"
        @click="small ? show('scope', $event) : (prefs.nav = !prefs.nav)"
      >
        <Icon name="layout-sidebar-left" />
      </button>
      <button class="repo" aria-haspopup="menu" :title="t('Switch repository')" @click="show('repo', $event)">
        <Icon name="repo" /><span class="ellipsis">{{
          repos.find((r) => r.key === root)?.name || t('Repository')
        }}</span
        ><Icon name="chevron-down" />
      </button>
      <span class="divider" />
      <button class="scope" :title="scopeLabel" aria-haspopup="menu" @click="show('scope', $event)">
        <Icon name="git-branch" /><span class="ellipsis">{{ scopeLabel }}</span
        ><Icon name="chevron-down" />
      </button>
      <span v-if="meta?.shallow" class="warning" :title="t('Only locally available commits are shown')">{{
        t('Shallow')
      }}</span>
      <div class="search bar" :class="{ invalid: syntax }">
        <Icon name="search" />
        <input
          ref="bar"
          v-model="input"
          spellcheck="false"
          :aria-label="t('Search history')"
          :placeholder="small ? t('Search') : t('Search commits, author, path or SHA')"
          @input="type"
          @keydown.enter.prevent="find && input === query ? step($event.shiftKey ? -1 : 1) : submit()"
          @keydown.down.prevent="focusFirst"
        />
        <kbd v-if="!input && !compact">{{ mac ? '⌘ F' : 'Ctrl F' }}</kbd>
        <button v-if="input" class="icon" :title="t('Clear search (Esc)')" @click="submit('')">
          <Icon name="close" />
        </button>
        <button class="mode" :class="{ on: find }" :title="t('Switch between Filter and Find')" @click="mode">
          {{ find ? t('Find') : t('Filter') }}<Icon name="arrow-swap" />
        </button>
        <div v-if="syntax" role="alert" class="syntax">{{ syntax }}</div>
      </div>
      <button
        class="icon"
        :class="{ on: menu === 'filter' || query }"
        aria-haspopup="dialog"
        :title="t('Filters')"
        @click="show('filter', $event)"
      >
        <Icon name="filter" />
      </button>
      <button class="icon" :title="t('Refresh')" @click="refresh"><Icon name="refresh" /></button>
      <button class="icon" aria-haspopup="menu" :title="t('Layout')" @click="show('layout', $event)">
        <Icon name="layout" />
      </button>
      <button class="icon" aria-haspopup="menu" :title="t('More actions')" @click="show('more', $event)">
        <Icon name="ellipsis" />
      </button>
    </header>
    <div v-if="query" class="conditions bar">
      <button v-if="showBack" class="back" @click="back">
        <Icon name="arrow-left" />{{ t('Back to results') }}
      </button>
      <div class="chips fill">
        <button
          v-for="(term, i) in terms"
          :key="i"
          class="chip"
          :title="serialize(term)"
          @click="
            submit(
              terms
                .filter((_, j) => j !== i)
                .map(serialize)
                .join(' ')
            )
          "
        >
          <span class="ellipsis">{{ serialize(term) }}</span><Icon name="close" />
        </button>
      </div>
      <span role="status">{{
        searching
          ? t('Found {0} · searching…', hits.length)
          : t(hits.length === 1 ? '{0} result' : '{0} results', hits.length)
      }}</span>
      <template v-if="find"
        ><button class="icon" :title="t('Previous match')" @click="step(-1)">
          <Icon name="arrow-up" /></button
        ><button class="icon" :title="t('Next match')" @click="step(1)">
          <Icon name="arrow-down" /></button
      ></template>
      <button class="link" @click="submit('')">{{ t('Clear all') }}</button>
    </div>
    <div v-if="progress" class="progress"></div>
    <div v-if="error || !meta" class="empty">
      <template v-if="!busy">
        <Icon :name="error ? 'warning' : 'repo'" />
        <strong>{{ error ? t('Unable to read history') : t('No Git repository') }}</strong>
        <span>{{ error || t('Open a folder containing a Git repository.') }}</span>
        <button class="primary" @click="refresh">{{ t('Retry') }}</button>
      </template>
    </div>
    <div v-else class="workspace">
      <template v-if="nav">
        <aside :style="{ width: prefs.navWidth + 'px' }">
          <input v-model="refFilter" :placeholder="t('Find references')" />
          <template v-for="g in groups" :key="g.label">
            <template v-if="g.items.length">
              <div class="caption">{{ g.label }}</div>
              <div v-for="r in g.items" :key="r.kind + r.name" class="branch-row bar">
                <button class="fill" :title="r.name" @click="scopeTo('refs/' + r.kind + '/' + r.name)">
                  <Icon :name="r.kind === 'tags' ? 'tag' : 'git-branch'" /><span class="ellipsis">{{
                    r.name
                  }}</span>
                </button>
                <button
                  class="icon"
                  :title="t('Prioritize lane')"
                  :class="{ on: prefs.pins.includes(r.name) }"
                  @click="
                    () => {
                      toggleOption(prefs.pins, r.name)
                      refresh()
                    }
                  "
                >
                  <Icon name="pin" />
                </button>
                <button class="icon" :title="t('Favorite')" @click="toggleOption(prefs.favorites, r.name)">
                  <Icon :name="prefs.favorites.includes(r.name) ? 'star-full' : 'star-empty'" />
                </button>
              </div>
            </template>
          </template>
        </aside>
        <Split v-model="prefs.navWidth" :min="150" :max="340" :reset="190" :label="t('Navigator width')" />
      </template>
      <div class="panes" :class="{ side }">
        <div
          v-show="!small || !detail"
          class="upper"
          :style="{ flex: inspecting && ids.length && !small ? '0 0 ' + prefs.ratio * 100 + '%' : '1' }"
        >
          <History
            ref="table"
            :rows="rows"
            :version="version"
            :prefs="prefs"
            :meta="meta"
            :flat="flat"
            :selected="selected"
            :matches="matches"
            :folded="folded"
            :more="more"
            :busy="busy"
            :compact="compact"
            :small="small"
            @select="select"
            @more="page()"
            @copy="copy"
            @locate="locate"
            @fold="fold"
            @menu="(e, c) => show('context', e, c)"
            @pick="scopeTo"
          >
            <div v-if="!rows.length && !busy && !searching" class="empty">
              <Icon :name="query ? 'search' : 'git-commit'" />
              <strong>{{ query ? t('No matching commits') : t('No commits here yet') }}</strong>
              <span>{{
                query
                  ? t('Try a shorter message or remove a filter.')
                  : t('Create your first commit, then refresh.')
              }}</span>
              <button v-if="query" class="link" @click="submit('')">
                {{ t('Clear filters') }}
              </button>
            </div>
          </History>
          <div v-if="ids.length > 1" class="multi bar">
            <span
              >{{ t('{0} selected', ids.length)
              }}<span v-if="data"> · {{ t(count === 1 ? '{0} file' : '{0} files', count) }}</span></span
            >
            <button class="icon" :title="t('Copy SHAs')" @click="copy(ids.join('\n'))">
              <Icon name="copy" />
            </button>
            <button
              class="icon"
              :disabled="!data"
              :title="t('Copy messages')"
              @click="copy(data!.messages.join('\n\n'))"
            >
              <Icon name="comment" />
            </button>
            <button class="icon" :title="t('Export patch')" @click="call({ op: 'patch', ids })">
              <Icon name="export" />
            </button>
            <button
              v-for="a in actions"
              :key="a"
              :disabled="!data || busy || input.trim() !== query"
              @click="planFor(a)"
            >
              {{ actionName(a) }}
            </button>
            <button
              v-if="width <= 470"
              class="icon"
              aria-haspopup="menu"
              :title="t('More actions')"
              @click="show('more', $event)"
            >
              <Icon name="ellipsis" />
            </button>
            <button v-if="small" class="icon" :title="t('Inspector')" @click="open">
              <Icon name="arrow-right" />
            </button>
          </div>
        </div>
        <Split
          v-if="inspecting && ids.length && !small"
          v-model="prefs.ratio"
          :min="0.23"
          :max="0.82"
          :reset="0.6"
          :size="area"
          :horizontal="!side"
          :label="t('Inspector size')"
        />
        <Inspector
          v-if="inspecting && ids.length"
          :data="data"
          :file="file"
          :commit="current"
          :patch="patch"
          :prefs="prefs"
          :parent="parent"
          :small="small"
          :error="reviewError"
          :line="line"
          @pick="preview"
          @close="close"
          @parent="setParent"
          @full="openInfo"
          @editor="(f) => call({ op: 'editor', file: f })"
          @copy="copy"
          @large="file && preview(file, true)"
          @filter="pickPath"
        />
      </div>
    </div>
    <div v-if="menu" ref="popup" class="popup" :class="menu" :style="{ top: y + 'px', left: x + 'px' }">
      <template v-if="menu === 'repo'"
        ><button
          v-for="r in repos"
          :key="r.key"
          @click="
            () => {
              choose(r.key)
              hide()
            }
          "
        >
          <Icon :name="root === r.key ? 'check' : 'repo'" />{{ r.name }}
        </button></template
      >
      <template v-if="menu === 'scope'">
        <button @click="scopeTo('all')"><Icon name="git-graph" />{{ t('All branches and tags') }}</button>
        <button @click="scopeTo('current')">
          <Icon name="git-branch" />{{ t('Current branch') }} · {{ meta?.branch || 'HEAD' }}
        </button>
        <input v-model="refFilter" :placeholder="t('Find references')" />
        <template v-for="g in groups.slice(1)" :key="g.label">
          <div v-if="g.items.length" class="caption">{{ g.label }}</div>
          <button v-for="r in g.items" :key="r.name" @click="scopeTo('refs/' + r.kind + '/' + r.name)">
            {{ r.name }}
          </button>
        </template>
      </template>
      <form v-if="menu === 'filter'" @submit.prevent="apply">
        <label
          >{{ t('Author or email') }}
          <div class="bar">
            <input v-model="author" class="fill" list="people" placeholder="Alex Li" /><button
              type="button"
              class="link"
              @click="author = '@me'"
            >
              @me
            </button>
          </div></label
        >
        <datalist id="people"><option v-for="s in authors" :key="s" :value="s" /></datalist>
        <label>{{ t('File or directory') }}<input v-model="path" placeholder="src/" /></label>
        <label>{{ t('Branch or tag') }}<input v-model="branch" list="branches" placeholder="main" /></label>
        <datalist id="branches">
          <option v-for="r in meta?.refs" :key="r.kind + r.name">{{ r.name }}</option>
        </datalist>
        <div class="bar">
          <label class="fill">{{ t('From (inclusive)') }}<input v-model="startDay" type="date" /></label
          ><label class="fill">{{ t('Until (exclusive)') }}<input v-model="endDay" type="date" /></label>
        </div>
        <small>{{ t('Local calendar days') }}</small>
        <label class="check"><input v-model="noMerge" type="checkbox" />{{ t('Exclude merges') }}</label>
        <button class="primary" type="submit">{{ t('Apply filters') }}</button>
      </form>
      <template v-if="menu === 'layout'">
        <label class="check"><input v-model="prefs.nav" type="checkbox" />{{ t('Branch navigator') }}</label>
        <label class="check"
          ><input type="checkbox" :checked="inspecting" @change="inspecting ? close() : open()" />{{
            t('Inspector')
          }}</label
        >
        <label v-if="width > 1500" class="check"
          ><input v-model="prefs.side" type="checkbox" />{{ t('Side by side') }}</label
        >
        <label class="check"
          ><input v-model="prefs.first" type="checkbox" @change="refresh" />{{
            t('First parent only')
          }}</label
        >
        <div class="caption">{{ t('Row height') }}</div>
        <div class="bar">
          <button
            v-for="n in density"
            :key="n"
            class="fill"
            :class="{ on: prefs.row === n }"
            @click="prefs.row = n"
          >
            {{ n }} px
          </button>
        </div>
        <div class="caption">{{ t('Columns') }}</div>
        <label v-for="(col, i) in visibleViews" :key="col" class="check"
          ><input v-model="prefs[col]" type="checkbox" />{{ [t('Author'), t('Date'), 'SHA'][i] }}</label
        >
      </template>
      <template v-if="menu === 'context' && context">
        <button
          @click="
            () => {
              if (context) locate(context.id)
              hide()
            }
          "
        >
          <Icon name="target" />{{ t('Show in full graph') }}
        </button>
        <button
          @click="
            () => {
              if (context) copy(context.id)
              hide()
            }
          "
        >
          <Icon name="copy" />{{ t('Copy SHA') }}
        </button>
        <button
          @click="
            () => {
              if (context) submit('author:' + quote(context.email))
              hide()
            }
          "
        >
          <Icon name="person" />{{ t('Filter by author') }}
        </button>
      </template>
      <template v-if="menu === 'more' || menu === 'context'">
        <button
          :disabled="!ids.length"
          @click="
            () => {
              call({ op: 'patch', ids })
              hide()
            }
          "
        >
          <Icon name="export" />{{ t('Export selected patch') }}
        </button>
        <button
          v-for="a in actions"
          :key="a"
          :disabled="!ids.length || busy || input.trim() !== query"
          @click="planFor(a)"
        >
          <Icon :name="a === 'squash' ? 'git-merge' : a === 'revert' ? 'discard' : 'git-pull-request'" />{{
            actionName(a)
          }}
          · {{ ids.length }}
        </button>
        <button @click="manage"><Icon name="history" />{{ t('Recovery & backups') }}</button>
      </template>
    </div>
    <dialog ref="modal" aria-labelledby="dialog-title" @cancel.prevent="dismiss">
      <div class="bar modal-head">
        <strong id="dialog-title" class="fill">{{
          dialog === 'info' ? t('Commit details') : t('{0} preview', actionName(action))
        }}</strong><button class="icon" :disabled="writing" :title="t('Close (Esc)')" @click="dismiss">
          <Icon name="close" />
        </button>
      </div>
      <div class="modal-content">
        <template v-if="dialog === 'info'">
          <p v-if="current">{{ current.author }} &lt;{{ current.email }}&gt; · {{ current.date }}</p>
          <div v-for="(msg, i) in data?.messages" :key="i">
            <span class="mono muted">{{ data?.order[i] }}</span>
            <pre>{{ msg }}</pre>
          </div>
        </template>
        <template v-else-if="problem"
          ><p class="error">{{ problem }}</p>
          <button class="link" @click="manage">{{ t('Recovery & backups') }}</button></template
        >
        <template v-else-if="plan && summary">
          <div class="target-label muted">
            {{ t('Target branch') }} · {{ repos.find((r) => r.key === root)?.name }}
          </div>
          <div class="bar plan-target">
            <Icon name="git-branch" /><strong>{{ plan.branch }}</strong>
            <span class="mono muted" :title="plan.head">HEAD {{ short(plan.head) }}</span>
          </div>
          <details class="plan-files">
            <summary>
              <span
                >{{ t('Source changes') }} ·
                {{ t(summary.paths.length === 1 ? '{0} file' : '{0} files', summary.paths.length) }}</span
              >
              <span class="green">+{{ summary.add }}</span
              ><span class="red">−{{ summary.del }}</span>
            </summary>
            <div class="plan-list mono" tabindex="0">
              <div v-for="path in summary.paths" :key="path">{{ path }}</div>
            </div>
          </details>
          <div class="caption">{{ t('Execution order') }} · {{ plan.order.length }}</div>
          <div class="plan-list" tabindex="0" :aria-label="t('Execution order')">
            <div v-for="(id, i) in plan.order" :key="id" class="plan-row bar">
              <span class="mono" :title="id">{{ short(id) }}</span>
              <span class="ellipsis" :title="summary.titles[i]">{{
                summary.titles[i] || t('(empty message)')
              }}</span>
            </div>
          </div>
          <template v-if="action === 'squash'">
            <details v-if="plan.replay.length" class="replay">
              <summary>{{ t('Replay descendants') }} · {{ plan.replay.length }}</summary>
              <div class="plan-list mono" tabindex="0">{{ plan.replay.map(short).join(' → ') }}</div>
            </details>
            <label
              >{{ t('New commit message') }}<textarea v-model="message" rows="3" :disabled="writing" />
            </label>
          </template>
          <p v-if="action === 'squash' && message.length > 100000" class="error">
            {{ t('Shorten the message to 100,000 characters.') }}
          </p>
          <div class="muted">
            {{ t('Restore from More → Recovery & backups') }}<br /><span class="mono">{{ plan.backup }}</span>
          </div>
        </template>
        <p v-else role="status">{{ t('Checking repository and selection…') }}</p>
      </div>
      <div v-if="dialog === 'plan' && plan && !problem" class="confirmation">
        <p class="risk" role="note">
          <Icon name="warning" />{{
            action === 'squash'
              ? t('Rewrites local history. Commit IDs will change.')
              : t('Conflicts may pause the operation. Resolve or abort from Recovery.')
          }}
        </p>
        <div class="actions bar">
          <button :disabled="writing" @click="dismiss">{{ t('Cancel') }}</button><button
            class="primary"
            :disabled="writing || (action === 'squash' && (!message.trim() || message.length > 100000))"
            @click="run"
          >
            {{ writing ? t('Working…') : t('Confirm {0}', actionName(action)) }}
          </button>
        </div>
      </div>
    </dialog>
    <div v-if="toast" class="toast bar" role="status">
      {{ toast }}<button class="icon" @click="toast = ''"><Icon name="close" /></button>
    </div>
  </main>
</template>
