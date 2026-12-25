import type { Plan, Review } from './protocol'

// Return a snapshot with the plan, even when the inspector was closed.
// A refresh must not swap the review underneath an open write dialog.
export function summarize(plan: Plan, review: Review) {
  const messages = new Map(review.order.map((id, i) => [id, review.messages[i].split('\n', 1)[0]]))
  return {
    titles: plan.order.map((id) => messages.get(id) ?? ''),
    paths: [...new Set(review.files.map((f) => f.path))],
    add: review.files.reduce((n, f) => n + Math.max(0, f.add), 0),
    del: review.files.reduce((n, f) => n + Math.max(0, f.del), 0),
  }
}
