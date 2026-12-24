import { createApp } from 'vue'
import '@vscode/codicons/dist/codicon.css'
import './style.css'
import App from './App.vue'
import Icon from './Icon.vue'
import Split from './Split.vue'
import type { Bridge } from '../src/protocol'
export function mount(bridge: Bridge) {
  return createApp(App, { bridge }).component('Icon', Icon).component('Split', Split).mount('#app')
}
