import { mount } from '../web/mount'
import type { Commit, Reply } from '../src/protocol'
Object.assign(window, {
  load(rows: Commit[]) {
    let reply: (m: Reply) => void
    mount({
      load: () => ({}),
      save() {},
      listen(cb) {
        reply = cb
        return () => {}
      },
      post({ id, req }) {
        if (req.op === 'init')
          reply({ id, res: { type: 'init', locale: 'en', repos: [{ key: 'bench', name: 'benchmark' }] } })
        if (req.op === 'meta')
          reply({
            id,
            res: {
              type: 'meta',
              meta: { head: rows[0].id, branch: 'main', me: '', refs: [], shallow: false },
            },
          })
        if (req.op === 'log') reply({ id, res: { type: 'rows', rows, more: false, done: true } })
      },
    })
  },
})
