import { ref, shallowRef, computed, watch, nextTick, triggerRef } from 'vue'
import type { Commit, Meta, Target, Review, Change, Repo, Response, Bridge } from '../src/protocol'
import { parse, quote, serialize, type Term } from '../src/query'
import { Graph } from '../src/graph'
import { client, t, locale, defaults, type Row } from './client'
import type History from './History.vue'
type View = {
  top: number
  within: number
  expanded: boolean
  ids: string[]
  path?: string
  ln?: number
  topId?: string
  scope: string
  first: boolean
}
export function useHistory(bridge: Bridge) {
  const root = ref(''),
    repos = ref<Repo[]>([]),
    meta = shallowRef<Meta>(),
    table = ref<InstanceType<typeof History>>()
  const width = ref(innerWidth),
    height = ref(innerHeight)
  const small = computed(() => width.value < 680),
    inspecting = ref(false)
  const stored = bridge.load(),
    prefs = ref(defaults())
  watch(
    prefs,
    () => {
      if (root.value) {
        stored[root.value] = prefs.value
        bridge.save(JSON.parse(JSON.stringify(stored)))
      }
    },
    { deep: true }
  )
  const scope = ref('all'),
    input = ref(''),
    query = ref(''),
    find = ref(false),
    syntax = ref(''),
    showBack = ref(false)
  const filters = ref<Term[]>([])
  const draft = computed(() =>
    [input.value.trim(), ...filters.value.map(serialize)].filter(Boolean).join(' ')
  )
  const terms = computed(() => parse(query.value, locale.value)),
    flat = computed(() => !!query.value && !find.value && !showBack.value)
  const list = shallowRef<Row[]>([]),
    hits = shallowRef<Row[]>([]),
    matches = shallowRef(new Set<string>())
  const rows = computed(() => (flat.value ? hits.value : list.value))
  const busy = ref(true),
    searching = ref(false),
    more = ref(false),
    version = ref(0),
    progress = ref(false)
  const selected = shallowRef(new Set<string>()),
    folded = ref(new Set<string>()),
    parent = ref(0)
  const data = shallowRef<Review>(),
    file = shallowRef<Change>(),
    patch = shallowRef<Extract<Response, { type: 'diff' }>>()
  const current = shallowRef<Commit>(),
    error = ref(''),
    reviewError = ref(''),
    toast = ref(''),
    line = ref<number>()
  const ids = computed(() => [...selected.value])
  const names = shallowRef<string[]>([])
  let graph = new Graph(),
    loaded: Commit[] = [],
    anchor = 0,
    target: Target | undefined,
    previous: View | undefined,
    results: View | undefined,
    findIndex = -1
  let timer: ReturnType<typeof setTimeout>,
    messageTimer: ReturnType<typeof setTimeout>,
    delay: ReturnType<typeof setTimeout>
  const checking = ref(false)
  watch(
    () => busy.value || searching.value || checking.value,
    (loading) => {
      clearTimeout(delay)
      if (!loading) progress.value = false
      else delay = setTimeout(() => (progress.value = true), 150)
    }
  )
  function say(text: string) {
    clearTimeout(messageTimer)
    toast.value = text
    messageTimer = setTimeout(() => (toast.value = ''), 5000)
  }
  function notify(r: Response) {
    if (r.type === 'notice') {
      say(r.text)
      if (r.head) {
        // Old commits can still be reachable via another branch after a rewrite.
        // Never leave those commits armed for a second batch operation.
        clearReview()
        current.value = undefined
        selected.value = new Set([r.head])
      }
      if (r.refresh) refresh()
    }
    if (r.type === 'refresh') refresh()
    if (r.type === 'error') {
      if (!meta.value) {
        error.value = r.message
        busy.value = false
      } else say(r.message)
    }
    if (r.type === 'init') {
      locale.value = r.locale
      document.documentElement.lang = r.locale
      repos.value = r.repos
      if (!r.repos.length) {
        rpc.reset()
        list.value = []
        hits.value = []
        loaded = []
        names.value = []
        matches.value = new Set()
        selected.value = new Set()
        query.value = input.value = ''
        filters.value = []
        searching.value = false
        more.value = false
        clearReview()
        root.value = ''
        meta.value = undefined
        error.value = ''
        busy.value = false
        return
      }
      if (!r.target && repos.value.some((repo) => repo.key === root.value)) return
      choose(r.target?.repo ?? r.repos[0].key, r.target)
    }
  }
  const rpc = client(bridge, () => root.value, notify)
  const call = rpc.call
  function clearReview() {
    rpc.cancel('review')
    rpc.cancel('diff')
    checking.value = false
    data.value = undefined
    patch.value = undefined
    file.value = undefined
    reviewError.value = ''
  }
  function preview(f: Change, large = false, ln?: number) {
    line.value = ln
    patch.value = undefined
    reviewError.value = ''
    file.value = f
    checking.value = true
    call({ op: 'diff', file: f, ignore: prefs.value.ignore, large }, (r) => {
      checking.value = false
      if (r.type === 'diff') patch.value = r
      if (r.type === 'error') reviewError.value = r.message
    })
  }
  function inspect(path?: string, ln?: number) {
    clearReview()
    if (!ids.value.length || (!inspecting.value && ids.value.length === 1)) return
    checking.value = true
    call({ op: 'review', ids: ids.value, parent: parent.value }, (r) => {
      checking.value = false
      if (r.type === 'error') reviewError.value = r.message
      if (r.type !== 'review') return
      data.value = r.data
      const f =
        r.data.files.find((f) => f.path === path || f.old === path) ??
        r.data.files.find((f) => f.add >= 0 && !f.submodule && f.add + f.del > 0) ??
        r.data.files[0]
      if (f && inspecting.value) preview(f, false, f.path === path ? ln : undefined)
      if (path && ln && f?.path !== path) say(t('Line could not be mapped to this diff.'))
    })
  }
  function select(index: number, shift = false, toggle = false, activate = false, source?: Target) {
    const c = rows.value[index]?.commit
    if (!c) return
    if (activate && !shift && !toggle && inspecting.value && current.value?.id === c.id) {
      close()
      return
    }
    const next = new Set<string>()
    if (shift) {
      if (Math.abs(anchor - index) >= 500) {
        say(t('Select up to 500 commits'))
        return
      }
      for (let i = anchor; i !== index; i += Math.sign(index - anchor)) {
        if (rows.value[i]) next.add(rows.value[i].commit.id)
      }
      next.add(c.id)
    } else {
      if (toggle) for (const id of ids.value) next.add(id)
      if (next.has(c.id) && next.size > 1) next.delete(c.id)
      else next.add(c.id)
      anchor = index
    }
    if (next.size > 500) {
      say(t('Select up to 500 commits'))
      return
    }
    selected.value = next
    current.value = next.size === 1 ? rows.value.find((r) => next.has(r.commit.id))?.commit : undefined
    parent.value = 0
    if (activate || source || next.size > 1) inspecting.value = true
    if (activate) nextTick(() => table.value?.go(index))
    inspect(source?.path, source?.line)
  }
  function snapshot(): View {
    const { top, index, within } = table.value?.position() ?? { top: 0, index: 0, within: 0 }
    return {
      top,
      within,
      expanded: inspecting.value,
      scope: scope.value,
      first: prefs.value.first,
      topId: rows.value[index]?.commit.id,
      ids: ids.value,
      path: file.value?.path,
      ln: line.value,
    }
  }
  function restore(view?: View, prefer?: string) {
    const all = rows.value
    const wanted = new Set(view?.ids ?? [])
    const selectedRows = all.filter((r) => wanted.has(r.commit.id))
    const i = selectedRows.length
      ? all.indexOf(selectedRows[0])
      : Math.max(
          0,
          all.findIndex((r) => r.commit.id === prefer)
        )
    anchor = i
    current.value = selectedRows.length > 1 ? undefined : all[i]?.commit
    inspecting.value = !!view?.expanded && selectedRows.length > 0
    selected.value = new Set(
      (selectedRows.length ? selectedRows : all.slice(i, i + 1)).map((r) => r.commit.id)
    )
    parent.value = 0
    inspect(target?.path ?? view?.path, target?.line ?? view?.ln)
    nextTick(() => {
      if (view) {
        const n = all.findIndex((r) => r.commit.id === view.topId)
        if (n < 0) table.value?.restore(view.top)
        else
          table.value?.restore(inspecting.value ? view.within : Math.min(view.within, prefs.value.row - 1), n)
      } else {
        table.value?.restore(0)
        if (prefer) table.value?.go(i)
      }
    })
  }
  // A refresh may span a metadata read and several streamed batches. Preserve
  // any selection, disclosure or file change made since the request started.
  function restoreAfterRefresh(view?: View, prefer?: string) {
    if (
      view &&
      (view.ids !== ids.value || view.expanded !== inspecting.value || view.path !== file.value?.path)
    ) {
      view = snapshot()
    }
    restore(view, prefer)
  }
  function initGraph() {
    const refs = meta.value!.refs
    graph = new Graph(
      new Set([meta.value!.head, ...refs.filter((r) => prefs.value.pins.includes(r.name)).map((r) => r.id)]),
      new Set([meta.value!.head, ...refs.map((r) => r.id)]),
      folded.value,
      prefs.value.first
    )
    list.value = []
  }
  function append(commits: Commit[]) {
    for (const c of commits) {
      const node = graph.append(c)
      if (node) list.value.push({ commit: c, node })
    }
    triggerRef(list)
    version.value++
  }
  function rebuild() {
    const v = snapshot()
    initGraph()
    append(loaded)
    restore(v)
  }
  function jump(id: string) {
    const index = list.value.findIndex((r) => r.commit.id === id)
    if (index < 0 && more.value) {
      page(undefined, id)
      return
    }
    if (index < 0) {
      say(t('Commit outside this history'))
      target = undefined
      return
    }
    inspecting.value = true
    const item = target
    target = undefined
    select(index, false, false, false, item)
    nextTick(() => table.value?.go(index, true))
  }
  // The last accepted query and the query in flight can differ while Git is
  // reading metadata. Never restart an older filter over a new Enter keypress.
  let desiredQuery = ''
  let requested = 0
  function page(view?: View, until?: string, reset = false) {
    if (!meta.value) return
    busy.value = true
    let rebuilding = reset
    const count = reset ? 0 : loaded.length
    call(
      {
        op: 'log',
        query: '',
        scope: scope.value,
        first: prefs.value.first,
        skip: count,
        seek: until,
        limit: reset && view ? requested : 300,
      },
      (r) => {
        busy.value = r.type === 'rows' && !r.done
        if (r.type === 'error') {
          error.value = r.message
          return
        }
        if (r.type !== 'rows') return
        if (rebuilding) {
          if (view && !flat.value) view = snapshot()
          loaded = []
          initGraph()
          rebuilding = false
        }
        loaded.push(...r.rows)
        append(r.rows)
        more.value = r.more
        if (!r.done) return
        if (until) {
          jump(until)
          return
        }
        if (
          reset &&
          !view &&
          !flat.value &&
          scope.value === 'all' &&
          meta.value?.head &&
          more.value &&
          !list.value.some((r) => r.commit.id === meta.value!.head)
        ) {
          page(undefined, meta.value.head)
          return
        }
        if (!flat.value && (reset || view)) restoreAfterRefresh(view, meta.value?.head)
      }
    )
  }
  function refresh() {
    if (!root.value) {
      call({ op: 'init' })
      return
    }
    const view = meta.value ? snapshot() : undefined
    requested = loaded.length
    busy.value = true
    error.value = ''
    rpc.cancel('log')
    rpc.cancel('search')
    searching.value = false
    call({ op: 'meta' }, (r) => {
      if (r.type === 'error') {
        error.value = r.message
        busy.value = false
        return
      }
      if (r.type !== 'meta') return
      meta.value = r.meta
      if (
        scope.value.startsWith('refs/') &&
        !r.meta.refs.some((ref) => 'refs/' + ref.kind + '/' + ref.name === scope.value)
      )
        scope.value = 'all'
      page(flat.value ? undefined : view, target?.id, true)
      if (desiredQuery)
        search(desiredQuery, flat.value && desiredQuery === query.value ? snapshot() : undefined)
    })
  }
  function choose(key: string, initial?: Target) {
    rpc.reset()
    clearTimeout(timer)
    filters.value = []
    root.value = key
    prefs.value = { ...defaults(), ...(stored[key] as object) }
    if (initial?.id) prefs.value.first = false
    target = initial
    meta.value = undefined
    loaded = []
    list.value = []
    hits.value = []
    folded.value.clear()
    inspecting.value = false
    selected.value = new Set()
    current.value = undefined
    clearReview()
    names.value = []
    scope.value = 'all'
    find.value = false
    showBack.value = false
    matches.value = new Set()
    previous = results = undefined
    more.value = searching.value = false
    desiredQuery =
      input.value =
      query.value =
        initial?.path && !initial.id ? 'path:' + quote(initial.path) : ''
    syntax.value = ''
    refresh()
  }
  function search(s: string, view?: View) {
    desiredQuery = s
    if (!meta.value) return
    searching.value = true
    syntax.value = ''
    let first = true
    call(
      { op: 'log', scope: scope.value, query: s, first: prefs.value.first, skip: 0 },
      (r) => {
        if (r.type === 'error') {
          syntax.value = r.message
          desiredQuery = query.value
          searching.value = false
          return
        }
        if (r.type !== 'rows') return
        if (first) {
          if (view && flat.value) view = snapshot()
          if (!query.value) previous = snapshot()
          query.value = s
          hits.value = []
          matches.value = new Set()
          findIndex = -1
        }
        for (const commit of r.rows) {
          hits.value.push({ commit })
          if (find.value) matches.value.add(commit.id)
        }
        triggerRef(hits)
        triggerRef(matches)
        version.value++
        if (first && flat.value && !view) restore()
        if (view && r.done && flat.value) restoreAfterRefresh(view)
        first = false
        searching.value = !r.done
      },
      'search'
    )
  }
  function submit(s?: string, nextFilters = s === undefined ? filters.value : []) {
    clearTimeout(timer)
    rpc.cancel('search')
    searching.value = false
    syntax.value = ''
    desiredQuery = query.value
    if (s !== undefined) input.value = s
    filters.value = nextFilters
    showBack.value = false
    const text = draft.value
    if (text.length > 8192) {
      syntax.value = t('Query exceeds 8192 characters')
      return
    }
    if (!text) {
      const was = !!query.value
      desiredQuery = query.value = ''
      hits.value = []
      matches.value = new Set()
      version.value++
      if (was) restore(previous, meta.value?.head)
      previous = undefined
      return
    }
    try {
      parse(text, locale.value)
    } catch (e) {
      syntax.value = (e as Error).message
      return
    }
    search(text)
  }
  function type() {
    clearTimeout(timer)
    rpc.cancel('search')
    searching.value = false
    timer = setTimeout(() => submit(), 200)
  }
  function mode() {
    find.value = !find.value
    matches.value = new Set(find.value ? hits.value.map((r) => r.commit.id) : [])
    version.value++
    findIndex = -1
    if (query.value) restore(find.value ? previous : undefined)
  }
  function step(dir: number) {
    if (!hits.value.length) return
    if (folded.value.size) {
      folded.value.clear()
      rebuild()
    }
    findIndex =
      findIndex < 0 && dir < 0
        ? hits.value.length - 1
        : (findIndex + dir + hits.value.length) % hits.value.length
    jump(hits.value[findIndex].commit.id)
  }
  function locate(id: string) {
    if (flat.value) {
      results = snapshot()
      showBack.value = true
    }
    if (folded.value.size) {
      folded.value.clear()
      rebuild()
    }
    if (scope.value !== 'all' || prefs.value.first) {
      scope.value = 'all'
      prefs.value.first = false
      page(undefined, id, true)
    } else jump(id)
  }
  function back() {
    const v = results
    showBack.value = false
    if (v && (scope.value !== v.scope || prefs.value.first !== v.first || busy.value)) {
      scope.value = v.scope
      prefs.value.first = v.first
      requested = previous ? Math.ceil(previous.top / prefs.value.row) + 300 : 300
      page(previous, undefined, true)
    }
    restore(v)
  }
  function fold(id: string) {
    if (!folded.value.delete(id)) folded.value.add(id)
    rebuild()
  }
  function changeScope(s: string) {
    scope.value = s
    requested = loaded.length
    page(snapshot(), undefined, true)
    if (desiredQuery) search(desiredQuery)
  }
  function loadAuthors() {
    if (!names.value.length)
      call({ op: 'authors' }, (r) => {
        if (r.type === 'authors') names.value = r.names
        else notify(r)
      })
  }
  function close() {
    inspecting.value = false
    if (ids.value.length <= 1) clearReview()
    else if (data.value) {
      rpc.cancel('diff')
      checking.value = false
      file.value = undefined
      patch.value = undefined
    }
  }
  function open() {
    if (!ids.value.length) return
    inspecting.value = true
    inspect()
    nextTick(() => table.value?.go(rows.value.findIndex((r) => r.commit.id === ids.value.at(-1))))
  }
  function copy(text: string) {
    call({ op: 'copy', text })
  }
  watch(
    () => prefs.value.ignore,
    () => {
      if (file.value) preview(file.value)
    }
  )
  function start() {
    call({ op: 'init' })
  }
  function stop() {
    clearTimeout(timer)
    clearTimeout(delay)
    clearTimeout(messageTimer)
    rpc.close()
  }
  return {
    root,
    repos,
    meta,
    table,
    width,
    height,
    small,
    prefs,
    scope,
    input,
    query,
    filters,
    draft,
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
    say,
    start,
    stop,
    notify,
  }
}
