import { fixture } from './repo'
import { history, metadata } from '../src/git/history'
import { Graph } from '../src/graph'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { writeFile, mkdir } from 'node:fs/promises'
import { cpus, release } from 'node:os'
import { execFileSync } from 'node:child_process'
import type { Commit } from '../src/protocol'
const elapsed = (start: number) => Math.round(performance.now() - start)
async function repoBench(n: number) {
  const g = await fixture()
  try {
    await g.generate(n)
    const t0 = performance.now()
    const m = await metadata(g)
    const metaMs = elapsed(t0)
    async function read(query: string) {
      const start = performance.now()
      let count = 0,
        first = -1,
        graphMs = 0
      const graph = new Graph()
      const page: Commit[] = []
      await history(
        g,
        m,
        { op: 'log', scope: 'all', query, first: false, skip: 0 },
        new AbortController().signal,
        (r) => {
          if (first < 0 && r.rows.length) first = elapsed(start)
          count += r.rows.length
          if (!query) {
            const tick = performance.now()
            for (const c of r.rows) {
              graph.append(c)
              page.push(c)
            }
            graphMs = elapsed(tick)
          }
        }
      )
      return { query, count, first, total: elapsed(start), graphMs, page }
    }
    const cold = await read('')
    const initial = elapsed(t0)
    const warm = await read('')
    const search = await read('redis')
    const miss = await read('no-such-word')
    const path = await read('path:src/ redis')
    await g.exec('commit-graph', 'write', '--reachable', '--changed-paths')
    const indexedPage = await read('')
    const indexedSearch = await read('redis')
    const indexedPath = await read('path:src/ redis')
    const result = {
      n,
      metaMs,
      initial,
      indexed: [indexedPage, indexedSearch, indexedPath].map(({ query, count, first, total }) => ({
        query,
        count,
        first,
        total,
      })),
      runs: [cold, warm, search, miss, path].map(({ query, count, first, total, graphMs }) => ({
        query,
        count,
        first,
        total,
        graphMs,
      })),
    }
    console.log(JSON.stringify(result))
    return { ...result, rows: cold.page }
  } finally {
    await g.close()
  }
}
async function run() {
  const data = []
  for (const n of [10000, 100000]) data.push(await repoBench(n))
  const server = await createServer({ server: { host: '127.0.0.1', port: 5257 } })
  await server.listen()
  const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const cdp = await page.context().newCDPSession(page)
    await page.goto(server.resolvedUrls!.local[0])
    await page.waitForSelector('.commit')
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      return Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1024)
    }
    const result = []
    for (const { rows, ...sample } of data) {
      const mounted = async () => {
        await page.goto(server.resolvedUrls!.local[0] + 'bench.html')
        return await page.evaluate(async (rows) => {
          const start = performance.now()
          const load = (window as unknown as { load: (rows: Commit[]) => void }).load
          load(rows)
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          if (!document.querySelector('.commit')) throw Error('Rows not visible')
          return Math.round(performance.now() - start)
        }, rows)
      }
      const renderMs = await mounted()
      const scroll = await page.evaluate(async () => {
        const el = document.querySelector<HTMLElement>('.scroll')!
        const deltas: number[] = []
        let last = performance.now()
        for (let i = 0; i < 120; i++) {
          el.scrollTop = (i * 251) % 7800
          await new Promise(requestAnimationFrame)
          const now = performance.now()
          deltas.push(now - last)
          last = now
        }
        return {
          frames: deltas.length,
          over33ms: deltas.filter((x) => x > 33.4).length,
          p95: Math.round(deltas.sort((a, b) => a - b)[113]),
          domRows: document.querySelectorAll('.commit').length,
        }
      })
      await mounted()
      const before = await heap()
      for (let i = 0; i < 10; i++) await mounted()
      const after = await heap()
      result.push({ ...sample, renderMs, scroll, heapKiB: { before, after } })
    }
    const report = {
      os: process.platform + ' ' + release(),
      cpu: cpus()[0]?.model,
      git: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(),
      node: process.version,
      chrome: browser.version(),
      result,
    }
    console.log(JSON.stringify(report, null, 2))
    await mkdir('artifacts', { recursive: true })
    await writeFile('artifacts/bench.json', JSON.stringify(report, null, 2))
  } finally {
    await browser.close()
    await server.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
