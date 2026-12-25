import { createApp } from 'vue'
import '@vscode/codicons/dist/codicon.css'
import './style.css'
import App from './App.vue'
import Icon from './Icon.vue'
import Split from './Split.vue'
import type { Bridge } from '../src/protocol'
import { localeFor } from '../src/i18n'
import { locale } from './client'
export function mount(bridge: Bridge) {
  locale.value = localeFor(document.documentElement.lang)
  return createApp(App, { bridge }).component('Icon', Icon).component('Split', Split).mount('#app')
}
