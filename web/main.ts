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
  load: () => api.getState() ?? JSON.parse(localStorage.getItem('gitflow-layout') ?? '{}'),
  save: (s) => {
    api.setState(s)
    localStorage.setItem('gitflow-layout', JSON.stringify(s))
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
