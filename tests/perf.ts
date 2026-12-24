import { writeFile, mkdir } from 'node:fs/promises'
import { Graph } from '../src/graph'
import type { Commit } from '../src/protocol'
import { fixture } from './repo'
import { history, metadata } from '../src/git/history'
import { Inspection } from '../src/git/inspection'
import { Git } from '../src/git/cli'
import { strict as assert } from 'node:assert'

async function trial() {
  const g = await fixture()
  try {
    await g.generate(100000)
    const m = await metadata(g)
    async function page(skip: number, query = '') {
      let first = 0,
        count = 0
      const start = performance.now()
      await history(
        g,
        m,
        { op: 'log', query, scope: 'all', first: false, skip },
        new AbortController().signal,
        (r) => {
          if (!count && r.rows.length) first = Math.round(performance.now() - start)
          count += r.rows.length
        }
      )
      assert.equal(count, query ? 10000 : 300)
      return { first, total: Math.round(performance.now() - start) }
    }
    const initial = await page(0)
    const pages = []
    for (let n = 1; n < 6; n++) pages.push((await page(300 * n)).total)
    const message = await page(0, 'redis')
    const path = await page(0, 'path:src/ redis')
    const repeat = []
    const session = new Inspection(g)
    const signal = new AbortController().signal
    for (let n = 0; n < 6; n++) {
      const start = performance.now()
      const f = (await session.review([m.head], 0, signal)).files[0]
      await session.diff(f, false, false, signal)
      repeat.push(Math.round(performance.now() - start))
    }
    const graph = new Graph()
    const start = performance.now()
    for (let n = 0; n < 180; n++) graph.append({ id: 'head' + n, parents: ['base' + n] } as Commit)
    for (let i = 0; i < 4000; i++) graph.append({ id: 'base' + i, parents: ['base' + (i + 180)] } as Commit)
    const laneMs = Math.round(performance.now() - start)
    const size = 4000000
    class Chunks extends Git {
      async *stream() {
        for (let n = 0; n < size; n += 8192) yield Buffer.alloc(Math.min(size - n, 8192), 65)
        yield Buffer.from([0])
      }
    }
    const tick = performance.now()
    for await (const fields of new Chunks('.').records([], 1)) assert.equal(fields[0].length, size)
    return {
      initial,
      pages,
      message,
      path,
      repeat,
      laneMs,
      largeRecordMs: Math.round(performance.now() - tick),
    }
  } finally {
    await g.close()
  }
}
trial()
  .then(async (result) => {
    console.log(result)
    await mkdir('artifacts', { recursive: true })
    await writeFile('artifacts/perf-after.json', JSON.stringify(result, null, 2))
  })
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
