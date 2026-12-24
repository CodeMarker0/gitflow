// Run with --expose-gc. Compare the same graph inputs and retain all layouts
// until the measurement, exactly as the history view does while scrolling.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'
import { Graph } from '../src/graph.ts'

const release = '384903dc959884296d43584aed71f2b18fbdd481'
await mkdir('artifacts', { recursive: true })
const temp = await mkdtemp(resolve('artifacts', 'layout-'))
const historical = join(temp, 'old.ts')
try {
  const source = execFileSync('git', ['show', release + ':src/graph.ts'], { encoding: 'utf8' })
  await writeFile(historical, source, { flag: 'wx' })
  const { Graph: Baseline } = await import(pathToFileURL(historical).href)
  const count = 5000
  function sample(Ctor, width) {
    const graph = new Ctor()
    const nodes = []
    global.gc()
    const start = process.memoryUsage().heapUsed
    const tick = performance.now()
    for (let n = 0; n < count; n++) {
      const node = graph.append({ id: String(n), parents: [String(n + width)] })
      nodes.push(node)
    }
    const ms = performance.now() - tick
    global.gc()
    const delta = process.memoryUsage().heapUsed - start
    assert.equal(nodes.length, count)
    assert.equal(nodes.at(-1).edges.length, width)
    return {
      heapKiB: Math.round(delta / 1024),
      ms: Math.round(ms),
      arrays: new Set(nodes.map((n) => n.edges)).size,
    }
  }
  const samples = []
  for (const width of [1, 16, 180]) {
    samples.push({ width, before: sample(Baseline, width), after: sample(Graph, width) })
  }
  console.log(samples)
  await writeFile('artifacts/footprint.json', JSON.stringify({ release, count, samples }, null, 2))
} finally {
  await rm(temp, { recursive: true, force: true })
}
