import { localeFor, translate, type Message } from '../src/i18n'
import { ref } from 'vue'
import type { Bridge, Response, Request, Commit } from '../src/protocol'
import type { Node } from '../src/graph'
export const locale = ref(localeFor(document.documentElement.lang))
export const t = (message: Message, ...args: (string | number)[]) => translate(locale.value, message, ...args)
export const short = (id: string) => id.slice(0, 8)
export interface Row {
  commit: Commit
  node?: Node
}
export function defaults() {
  return {
    nav: false,
    navWidth: 190,
    inspect: window.innerHeight >= 520,
    side: false,
    ratio: 0.6,
    listWidth: 260,
    row: 28,
    graph: 104,
    author: 140,
    date: 108,
    sha: 96,
    showAuthor: true,
    showDate: true,
    showSha: true,
    pins: ['main', 'master', 'develop'],
    favorites: [] as string[],
    first: false,
    tree: false,
    ignore: false,
  }
}
export type Prefs = ReturnType<typeof defaults>
export function client(bridge: Bridge, root: () => string, notify: (r: Response) => void) {
  let seq = 0
  const jobs = new Map<string, { id: number; run: (r: Response) => void }>()
  const cancel = (key: string) => {
    const job = jobs.get(key)
    if (job) {
      jobs.delete(key)
      bridge.post({ id: ++seq, root: root(), req: { op: 'cancel', key: job.id } })
    }
  }
  function call(req: Request, run = notify, key: string = req.op) {
    cancel(key)
    const id = ++seq
    jobs.set(key, { id, run })
    bridge.post({ id, root: root(), req })
  }
  const dispose = bridge.listen(({ id, res }) => {
    if (!id) return notify(res)
    for (const [key, job] of jobs)
      if (id === job.id) {
        if (res.type !== 'rows' || res.done) jobs.delete(key)
        job.run(res)
        return
      }
  })
  const reset = () => {
    for (const key of jobs.keys()) cancel(key)
  }
  return {
    call,
    cancel,
    reset,
    close() {
      reset()
      dispose()
    },
  }
}
