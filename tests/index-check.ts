import { fixture } from './repo'
import { visibleIndex } from '../src/git/safety'
import { mkdir, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
async function run() {
  const g = await fixture()
  try {
    const oid = await g.line(['hash-object', '-w', '--stdin'], { write: true, input: 'unchanged\n' })
    const n = 100000
    const paths = Array.from(
      { length: n },
      (_, i) => 'src/module-' + String(i).padStart(6, '0') + '/user data.ts'
    )
    await g.run(['update-index', '-z', '--index-info'], {
      write: true,
      input: paths.map((p) => '100644 ' + oid + '\t' + p + '\0').join(''),
    })
    const times = []
    for (let i = 0; i < 7; i++) {
      const start = performance.now()
      await visibleIndex(g)
      times.push(Math.round(performance.now() - start))
    }
    const file = paths.at(-1)!
    await g.exec('update-index', '--skip-worktree', file)
    await assert.rejects(visibleIndex(g), /skip-worktree/)
    const report = { n, times, lastSkippedBlocked: true }
    console.log(report)
    await mkdir('artifacts', { recursive: true })
    await writeFile('artifacts/qa-index.json', JSON.stringify(report))
  } finally {
    await g.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
