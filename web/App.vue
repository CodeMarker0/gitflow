<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, nextTick, watch } from 'vue'
import type { Bridge, Commit, Action, Plan, Response } from '../src/protocol'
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
    ? t('All branches', '全部分支')
    : scope.value === 'current'
      ? t('Current branch', '当前分支')
      : scope.value.replace(/^refs\/[^/]+\//, '')
)
const groups = computed(() =>
  ['favorites', 'heads', 'remotes', 'tags'].map((kind, i) => ({
    label: [t('Favorites', '收藏'), t('Local branches', '本地分支'), t('Remotes', '远端'), t('Tags', '标签')][
      i
    ],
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
  if (!writing.value) dialog.value = ''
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
  action.value = a
  dialog.value = 'plan'
  plan.value = undefined
  problem.value = ''
  call({ op: 'plan', ids: ids.value, action: a }, (r) => {
    if (r.type === 'error') problem.value = r.message
    if (r.type === 'plan') {
      plan.value = r.plan
      message.value = r.plan.message
    }
  })
}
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
        :title="t('Branch navigator', '分支导航')"
        :disabled="!meta"
        @click="small ? show('scope', $event) : (prefs.nav = !prefs.nav)"
      >
        <Icon name="layout-sidebar-left" />
      </button>
      <button
        class="repo"
        aria-haspopup="menu"
        :title="t('Switch repository', '切换仓库')"
        @click="show('repo', $event)"
      >
        <Icon name="repo" /><span class="ellipsis">{{
          repos.find((r) => r.key === root)?.name || t('Repository', '仓库')
        }}</span
        ><Icon name="chevron-down" />
      </button>
      <span class="divider" />
      <button class="scope" :title="scopeLabel" aria-haspopup="menu" @click="show('scope', $event)">
        <Icon name="git-branch" /><span class="ellipsis">{{ scopeLabel }}</span
        ><Icon name="chevron-down" />
      </button>
      <span
        v-if="meta?.shallow"
        class="warning"
        :title="t('Only locally available commits are shown', '仅显示本地已获取的历史')"
        >{{ t('Shallow', '浅克隆') }}</span
      >
      <div class="search bar" :class="{ invalid: syntax }">
        <Icon name="search" />
        <input
          ref="bar"
          v-model="input"
          spellcheck="false"
          :aria-label="t('Search history', '搜索历史')"
          :placeholder="
            small
              ? t('Search', '搜索')
              : t('Search commits, author, path or SHA', '搜索提交信息、作者、路径或 SHA')
          "
          @input="type"
          @keydown.enter.prevent="find && input === query ? step($event.shiftKey ? -1 : 1) : submit()"
          @keydown.down.prevent="focusFirst"
        />
        <kbd v-if="!input && !compact">{{ mac ? '⌘ F' : 'Ctrl F' }}</kbd>
        <button
          v-if="input"
          class="icon"
          :title="t('Clear search (Esc)', '清空搜索 (Esc)')"
          @click="submit('')"
        >
          <Icon name="close" />
        </button>
        <button
          class="mode"
          :class="{ on: find }"
          :title="t('Switch between Filter and Find', '切换筛选与查找')"
          @click="mode"
        >
          {{ find ? t('Find', '查找') : t('Filter', '筛选') }}<Icon name="arrow-swap" />
        </button>
        <div v-if="syntax" role="alert" class="syntax">{{ syntax }}</div>
      </div>
      <button
        class="icon"
        :class="{ on: menu === 'filter' || query }"
        aria-haspopup="dialog"
        :title="t('Filters', '筛选条件')"
        @click="show('filter', $event)"
      >
        <Icon name="filter" />
      </button>
      <button class="icon" :title="t('Refresh', '刷新')" @click="refresh"><Icon name="refresh" /></button>
      <button class="icon" aria-haspopup="menu" :title="t('Layout', '布局')" @click="show('layout', $event)">
        <Icon name="layout" />
      </button>
      <button
        class="icon"
        aria-haspopup="menu"
        :title="t('More actions', '更多操作')"
        @click="show('more', $event)"
      >
        <Icon name="ellipsis" />
      </button>
    </header>
    <div v-if="query" class="conditions bar">
      <button v-if="showBack" class="back" @click="back">
        <Icon name="arrow-left" />{{ t('Back to results', '返回搜索结果') }}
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
      <span role="status"
        >{{ searching ? t('Found ', '已找到 ') : '' }}{{ hits.length
        }}{{
          searching
            ? t(' · searching…', ' 条，仍在搜索…')
            : t(hits.length === 1 ? ' result' : ' results', ' 条结果')
        }}</span
      >
      <template v-if="find"
        ><button class="icon" :title="t('Previous match', '上一项')" @click="step(-1)">
          <Icon name="arrow-up" /></button
        ><button class="icon" :title="t('Next match', '下一项')" @click="step(1)">
          <Icon name="arrow-down" /></button
      ></template>
      <button class="link" @click="submit('')">{{ t('Clear all', '清除全部') }}</button>
    </div>
    <div v-if="progress" class="progress"></div>
    <div v-if="error || !meta" class="empty">
      <template v-if="!busy">
        <Icon :name="error ? 'warning' : 'repo'" />
        <strong>{{
          error ? t('Unable to read history', '无法读取提交历史') : t('No Git repository', '没有 Git 仓库')
        }}</strong>
        <span>{{
          error || t('Open a folder containing a Git repository.', '请打开包含 Git 仓库的文件夹。')
        }}</span>
        <button class="primary" @click="refresh">{{ t('Retry', '重试') }}</button>
      </template>
    </div>
    <div v-else class="workspace">
      <template v-if="nav">
        <aside :style="{ width: prefs.navWidth + 'px' }">
          <input v-model="refFilter" :placeholder="t('Find references', '查找引用')" />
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
                  :title="t('Prioritize lane', '固定轨道优先级')"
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
                <button
                  class="icon"
                  :title="t('Favorite', '收藏')"
                  @click="toggleOption(prefs.favorites, r.name)"
                >
                  <Icon :name="prefs.favorites.includes(r.name) ? 'star-full' : 'star-empty'" />
                </button>
              </div>
            </template>
          </template>
        </aside>
        <Split
          v-model="prefs.navWidth"
          :min="150"
          :max="340"
          :reset="190"
          :label="t('Navigator width', '导航宽度')"
        />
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
              <strong>{{
                query ? t('No matching commits', '未找到匹配提交') : t('No commits here yet', '暂无提交')
              }}</strong>
              <span>{{
                query
                  ? t('Try a shorter message or remove a filter.', '请缩短关键词或移除部分条件。')
                  : t('Create your first commit, then refresh.', '创建首次提交后刷新。')
              }}</span>
              <button v-if="query" class="link" @click="submit('')">
                {{ t('Clear filters', '清除筛选') }}
              </button>
            </div>
          </History>
          <div v-if="ids.length > 1" class="multi bar">
            <span
              >{{ ids.length }}{{ t(' selected', ' 条已选')
              }}<span v-if="data">
                · {{ count }}{{ t(count === 1 ? ' file' : ' files', ' 个文件') }}</span
              ></span
            >
            <button class="icon" :title="t('Copy SHAs', '复制 SHA 列表')" @click="copy(ids.join('\n'))">
              <Icon name="copy" />
            </button>
            <button
              class="icon"
              :disabled="!data"
              :title="t('Copy messages', '复制提交信息')"
              @click="copy(data!.messages.join('\n\n'))"
            >
              <Icon name="comment" />
            </button>
            <button class="icon" :title="t('Export patch', '导出补丁')" @click="call({ op: 'patch', ids })">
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
            <button v-if="small" class="icon" @click="open"><Icon name="arrow-right" /></button>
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
          :label="t('Inspector size', '检查区大小')"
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
        <button @click="scopeTo('all')">
          <Icon name="git-graph" />{{ t('All branches and tags', '全部分支与标签') }}
        </button>
        <button @click="scopeTo('current')">
          <Icon name="git-branch" />{{ t('Current branch', '当前分支') }} · {{ meta?.branch || 'HEAD' }}
        </button>
        <input v-model="refFilter" :placeholder="t('Find references', '查找引用')" />
        <template v-for="g in groups.slice(1)" :key="g.label">
          <div v-if="g.items.length" class="caption">{{ g.label }}</div>
          <button v-for="r in g.items" :key="r.name" @click="scopeTo('refs/' + r.kind + '/' + r.name)">
            {{ r.name }}
          </button>
        </template>
      </template>
      <form v-if="menu === 'filter'" @submit.prevent="apply">
        <label
          >{{ t('Author or email', '作者或邮箱') }}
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
        <label>{{ t('File or directory', '文件或目录') }}<input v-model="path" placeholder="src/" /></label>
        <label
          >{{ t('Branch or tag', '分支或标签') }}<input v-model="branch" list="branches" placeholder="main"
        /></label>
        <datalist id="branches">
          <option v-for="r in meta?.refs" :key="r.kind + r.name">{{ r.name }}</option>
        </datalist>
        <div class="bar">
          <label class="fill"
            >{{ t('From (inclusive)', '开始日期（含）') }}<input v-model="startDay" type="date" /></label
          ><label class="fill"
            >{{ t('Until (exclusive)', '结束日期（不含）') }}<input v-model="endDay" type="date"
          /></label>
        </div>
        <small>{{ t('Local calendar days', '按本地自然日筛选') }}</small>
        <label class="check"
          ><input v-model="noMerge" type="checkbox" />{{ t('Exclude merges', '排除合并提交') }}</label
        >
        <button class="primary" type="submit">{{ t('Apply filters', '应用筛选') }}</button>
      </form>
      <template v-if="menu === 'layout'">
        <label class="check"
          ><input v-model="prefs.nav" type="checkbox" />{{ t('Branch navigator', '分支导航') }}</label
        >
        <label class="check"
          ><input type="checkbox" :checked="inspecting" @change="inspecting ? close() : open()" />{{
            t('Inspector', '检查区')
          }}</label
        >
        <label v-if="width > 1500" class="check"
          ><input v-model="prefs.side" type="checkbox" />{{ t('Side by side', '左右布局') }}</label
        >
        <label class="check"
          ><input v-model="prefs.first" type="checkbox" @change="refresh" />{{
            t('First parent only', '仅第一父链')
          }}</label
        >
        <div class="caption">{{ t('Row height', '行高') }}</div>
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
        <div class="caption">{{ t('Columns', '列') }}</div>
        <label v-for="(col, i) in visibleViews" :key="col" class="check"
          ><input v-model="prefs[col]" type="checkbox" />{{
            [t('Author', '作者'), t('Date', '日期'), 'SHA'][i]
          }}</label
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
          <Icon name="target" />{{ t('Show in full graph', '在完整图中定位') }}
        </button>
        <button
          @click="
            () => {
              if (context) copy(context.id)
              hide()
            }
          "
        >
          <Icon name="copy" />{{ t('Copy SHA', '复制 SHA') }}
        </button>
        <button
          @click="
            () => {
              if (context) submit('author:' + quote(context.email))
              hide()
            }
          "
        >
          <Icon name="person" />{{ t('Filter by author', '按作者筛选') }}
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
          <Icon name="export" />{{ t('Export selected patch', '导出所选补丁') }}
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
        <button @click="manage"><Icon name="history" />{{ t('Recovery & backups', '恢复与备份') }}</button>
      </template>
    </div>
    <dialog ref="modal" @cancel.prevent="dismiss">
      <div class="bar modal-head">
        <strong class="fill">{{
          dialog === 'info' ? t('Commit details', '提交详情') : actionName(action) + t(' preview', ' 预览')
        }}</strong><button
          class="icon"
          :disabled="writing"
          :title="t('Close (Esc)', '关闭 (Esc)')"
          @click="dismiss"
        >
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
          <button class="link" @click="manage">{{ t('Recovery & backups', '恢复与备份') }}</button></template
        >
        <template v-else-if="plan">
          <div class="bar plan-target">
            <Icon name="git-branch" /><strong>{{ plan.branch }}</strong
            ><span class="muted mono">HEAD {{ short(plan.head) }}</span
            ><span class="fill" />{{ count }}{{ t(count === 1 ? ' file' : ' files', ' 个文件') }}
          </div>
          <div class="changes bar">
            <span class="green">+{{ data?.files.reduce((a, f) => a + Math.max(0, f.add), 0) }}</span
            ><span class="red">−{{ data?.files.reduce((a, f) => a + Math.max(0, f.del), 0) }}</span
            ><span class="ellipsis muted" :title="data?.files.map((f) => f.path).join('\n')">{{
              data?.files.map((f) => f.path.split('/').at(-1)).join(' · ')
            }}</span>
          </div>
          <div class="caption">{{ t('Execution order', '执行顺序') }} · {{ plan.order.length }}</div>
          <div v-for="id in plan.order" :key="id" class="plan-row bar">
            <span class="mono">{{ short(id) }}</span><span class="ellipsis">{{
              data?.messages[data.order.indexOf(id)]?.split('\n')[0]
            }}</span>
          </div>
          <template v-if="action === 'squash'">
            <div v-if="plan.replay.length">
              {{ t('Replay descendants', '重放后续提交') }} · {{ plan.replay.map(short).join(' → ') }}
            </div>
            <label
              >{{ t('New commit message', '新提交信息')
              }}<textarea v-model="message" rows="3" maxlength="100000" />
            </label>
          </template>
          <p v-if="action === 'squash' && message.length > 100000" class="error">
            {{ t('Shorten the message to 100,000 characters.', '请将提交信息缩短至 10 万个字符以内。') }}
          </p>
          <p class="risk">
            <Icon name="warning" />{{
              action === 'squash'
                ? t(
                    'Rewrites local history. Commit IDs will change.',
                    '将改写本地历史，所选及后续提交的 SHA 会变化。'
                  )
                : t(
                    'Conflicts may pause the operation. Resolve or abort from Recovery.',
                    '冲突会暂停操作，可从恢复菜单继续或中止。'
                  )
            }}
          </p>
          <div class="muted">
            {{ t('Restore from More → Recovery & backups', '可从更多 → 恢复与备份还原') }}<br /><span
              class="mono"
              >{{ plan.backup }}</span
            >
          </div>
          <div class="actions bar">
            <button :disabled="writing" @click="dismiss">{{ t('Cancel', '取消') }}</button><button
              class="primary"
              :disabled="writing || (action === 'squash' && (!message.trim() || message.length > 100000))"
              @click="run"
            >
              {{ writing ? t('Working…', '处理中…') : t('Confirm ', '确认 ') + actionName(action) }}
            </button>
          </div>
        </template>
        <p v-else>{{ t('Checking repository and selection…', '正在检查仓库与选择范围…') }}</p>
      </div>
    </dialog>
    <div v-if="toast" class="toast bar" role="status">
      {{ toast }}<button class="icon" @click="toast = ''"><Icon name="close" /></button>
    </div>
  </main>
</template>
