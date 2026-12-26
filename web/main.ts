import { mount } from './mount'
import { reply, type Bridge } from '../src/protocol'
declare function acquireVsCodeApi(): {
  getState(): Record<string, unknown>
  setState(s: Record<string, unknown>): void
  postMessage(v: unknown): void
}
const api = acquireVsCodeApi()
const bridge: Bridge = {
  post: (m) => api.postMessage(m),
  load: () => {
    try {
      const state = api.getState() ?? JSON.parse(localStorage.getItem('git-stave-layout') ?? '{}')
      return state && typeof state === 'object' && !Array.isArray(state) ? state : {}
    } catch {
      return {}
    }
  },
  save: (s) => {
    api.setState(s)
    try {
      localStorage.setItem('git-stave-layout', JSON.stringify(s))
    } catch {
      /* The panel state remains available. */
    }
  },
  listen: (cb) => {
    const onMessage = (e: MessageEvent) => {
      const m = reply.safeParse(e.data)
      if (m.success) cb(m.data)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  },
}
mount(bridge)
