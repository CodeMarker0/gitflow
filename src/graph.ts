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
    const lanes = previous.slice()
    const lane = incoming >= 0 ? incoming : lanes.length
    const node = incoming >= 0 ? lanes[lane] : { id: c.id, color: this.nextColor++ }
    if (incoming >= 0) lanes.splice(lane, 1)
    const edges: Edge[] = []
    const folded = this.folded.has(c.id)
    if (folded) for (const id of c.parents.slice(1)) this.hidden.add(id)
    const parents = folded || this.first ? c.parents.slice(0, 1) : c.parents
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
    previous.forEach((l, i) => {
      if (i !== incoming) edges.push({ from: i, to: lanes.indexOf(l), color: l.color })
    })
    parents.forEach((id, i) => {
      const to = lanes.findIndex((l) => l.id === id)
      edges.push({ from: lane, to, color: i === 0 ? node.color : lanes[to].color })
    })
    this.lanes = lanes
    return { lane, color: node.color, edges, incoming: incoming >= 0 }
  }
}
