import type { Review, Change } from '../protocol'
import type { Git } from './cli'
import { review, diff } from './review'

type Delta = Awaited<ReturnType<typeof diff>>

// Only immutable commit comparisons are eligible. Replace the whole instance on a
// metadata refresh so changed Git attributes and repository settings take effect.
class BoundedCache<T> {
  private entries = new Map<string, { value: T; bytes: number }>()
  private used = 0
  constructor(
    private budget: number,
    private capacity: number
  ) {}
  async read(key: string, fetch: () => Promise<T>, sizeOf: (v: T) => number, signal: AbortSignal) {
    signal.throwIfAborted()
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit.value
    }
    const value = await fetch()
    signal.throwIfAborted()
    const bytes = sizeOf(value) + 2 * key.length
    if (bytes > this.budget / 2 || this.entries.has(key)) return value
    while (this.used + bytes > this.budget || this.entries.size >= this.capacity) {
      const first = this.entries.keys().next().value!
      this.used -= this.entries.get(first)!.bytes
      this.entries.delete(first)
    }
    this.used += bytes
    this.entries.set(key, { value, bytes })
    return value
  }
}
export class Inspection {
  private reviews = new BoundedCache<Review>(2 * 1024 * 1024, 32)
  private deltas = new BoundedCache<Delta>(6 * 1024 * 1024, 32)
  constructor(private g: Git) {}
  review(ids: string[], parent: number, signal: AbortSignal) {
    return this.reviews.read(
      JSON.stringify([ids, parent]),
      () => review(this.g, ids, parent, signal),
      (r) =>
        512 +
        r.messages.reduce((n, m) => n + 256 + m.length * 2, 0) +
        r.files.reduce((n, f) => n + 600 + (f.path.length + f.old.length) * 2, 0),
      signal
    )
  }
  diff(file: Change, ignore: boolean, large: boolean, signal: AbortSignal) {
    const fetch = () => diff(this.g, file, ignore, large, signal)
    if (large) return fetch()
    return this.deltas.read(
      JSON.stringify([file.base, file.tip, file.old, file.path, ignore]),
      fetch,
      (d) => 256 + d.text.length * 2,
      signal
    )
  }
}
