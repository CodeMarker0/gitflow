import type { Commit } from './protocol'

interface Lane {
  id: string
  color: number
}
export interface Edge {
  from: number
  to: number
  color: number
}
export interface Node {
  lane: number
  color: number
  edges: Edge[]
  incoming: boolean
}
export class Graph {
  private lanes: Lane[] = []
  private straight?: Edge[]
  private nextColor = 0
  private hidden = new Set<string>()
  constructor(
    private pins = new Set<string>(),
    private refs = new Set<string>(),
    private folded = new Set<string>(),
    private first = false
  ) {}
  append(c: Commit): Node | undefined {
    const previous = this.lanes
    const incoming = previous.findIndex((l) => l.id === c.id)
    if (this.hidden.delete(c.id) && incoming < 0 && !this.refs.has(c.id)) {
      for (const id of c.parents) this.hidden.add(id)
      return
    }
    const folded = this.folded.has(c.id)
    if (folded) for (const id of c.parents.slice(1)) this.hidden.add(id)
    const parents = folded || this.first ? c.parents.slice(0, 1) : c.parents
    // Most rows just advance one lane. Only the pending object ID changes,
    // so consecutive rows share immutable geometry, including wide histories.
    if (
      incoming >= 0 &&
      parents.length === 1 &&
      (!incoming || !this.pins.has(c.id)) &&
      !previous.some((l) => l.id === parents[0])
    ) {
      const line = previous[incoming]
      line.id = parents[0]
      this.straight ??= previous.map((l, i) => ({ from: i, to: i, color: l.color }))
      return { lane: incoming, color: line.color, edges: this.straight, incoming: true }
    }
    this.straight = undefined
    const lanes = previous.slice()
    const lane = incoming >= 0 ? incoming : lanes.length
    const node = incoming >= 0 ? lanes[lane] : { id: c.id, color: this.nextColor++ }
    if (incoming >= 0) lanes.splice(lane, 1)
    const edges: Edge[] = []
    parents.forEach((id, i) => {
      if (!lanes.some((l) => l.id === id)) {
        lanes.splice(Math.min(lane + i, lanes.length), 0, {
          id,
          color: i === 0 ? node.color : this.nextColor++,
        })
      }
    })
    // Continue the leftmost first-parent line when two lanes meet.
    const trunk = lanes.findIndex((l) => l.id === parents[0])
    if (trunk >= 0 && (lane < trunk || this.pins.has(c.id))) {
      const [line] = lanes.splice(trunk, 1)
      if (lane < trunk) line.color = node.color
      lanes.splice(this.pins.has(c.id) ? 0 : lane, 0, line)
    }
    const positions = new Map(lanes.map((line, i) => [line.id, i]))
    previous.forEach((l, i) => {
      if (i !== incoming) edges.push({ from: i, to: positions.get(l.id)!, color: l.color })
    })
    parents.forEach((id, i) => {
      const to = positions.get(id)!
      edges.push({ from: lane, to, color: i === 0 ? node.color : lanes[to].color })
    })
    this.lanes = lanes
    return { lane, color: node.color, edges, incoming: incoming >= 0 }
  }
}
