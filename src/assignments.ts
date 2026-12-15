import type Database from 'better-sqlite3'
import { assignments, drivers, trucks } from './db.ts'
import { orderSchema, type Assignment, type Blocker, type Order } from './models.ts'
import { route } from './routing.ts'

type Failure = {
  code: 'INVALID_ORDER' | 'CONFLICT' | 'UNROUTABLE' | 'NOT_FOUND'
  message: string
  details?: Blocker[] | { field: string; message: string }[]
}

export type Outcome = { assignment: Assignment; created: boolean } | { error: Failure }

export function assignmentService(db: Database.Database) {
  const list = db.transaction(() => assignments(db))
  function find(id: string): Outcome {
    const [assignment] = assignments(db, id)
    if (!assignment) return { error: { code: 'NOT_FOUND', message: 'Assignment not found.' } }
    return { assignment, created: false }
  }

  const reserve = db.transaction((order: Order, firstPayload: string): Outcome => {
    const id = order.order_id
    const payload = JSON.stringify(order)
    const saved = db.prepare<[string], { payload: string }>('SELECT payload FROM orders WHERE order_id = ?').get(id)
    if (payload !== (saved?.payload ?? firstPayload)) {
      return { error: { code: 'CONFLICT', message: 'This order ID belongs to a different payload.' } }
    }
    if (saved) {
      const existing = assignments(db, id)[0]
      if (existing) return { assignment: existing, created: false }
    } else {
      db.prepare('INSERT INTO orders (order_id, payload) VALUES (?, ?)').run(id, payload)
    }
    const result = route(order, drivers(db), trucks(db))
    if ('blockers' in result) {
      return { error: { code: 'UNROUTABLE', message: 'No eligible pair.', details: result.blockers } }
    }
    const { driver, truck, distance_km, estimated_hours, reason } = result.selection
    db.prepare(`INSERT INTO assignments
      (order_id, driver_id, truck_id, distance_km, estimated_hours, reason, status)
      VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE')`)
      .run(id, driver.driver_id, truck.truck_id, distance_km, estimated_hours, reason)
    return { assignment: assignments(db, id)[0], created: true }
  }).immediate

  function submit(inputs: unknown[]) {
    const results: Outcome[] = []
    const first = new Map<string, string>()
    const queue: { order: Order; index: number }[] = []
    inputs.forEach((input, index) => {
      const parsed = orderSchema.safeParse(input)
      if (!parsed.success) {
        const details = parsed.error.issues.map(issue => ({ field: issue.path.join('.'), message: issue.message }))
        results[index] = { error: { code: 'INVALID_ORDER', message: 'Invalid order fields.', details } }
        return
      }
      const order = parsed.data
      // Claim each new ID in input order before sorting. A persisted payload always wins.
      if (!first.has(order.order_id)) first.set(order.order_id, JSON.stringify(order))
      queue.push({ order, index })
    })
    queue.sort((a, b) => Number(b.order.priority === 'express') - Number(a.order.priority === 'express'))
    for (const { order, index } of queue) {
      results[index] = reserve(order, first.get(order.order_id)!)
    }
    return results
  }

  const transition = db.transaction((id: string, status: 'CANCELLED' | 'COMPLETED'): Outcome => {
    const result = find(id)
    if ('error' in result || result.assignment.status === status) return result
    const current = result.assignment
    if (current.status !== 'ACTIVE') {
      return { error: { code: 'CONFLICT', message: `Assignment is already ${current.status}.` } }
    }
    db.prepare('UPDATE assignments SET status = ? WHERE order_id = ?').run(status, id)
    if (status === 'COMPLETED') {
      db.prepare('UPDATE drivers SET hours_driven_today = hours_driven_today + ? WHERE driver_id = ?')
        .run(current.estimated_hours, current.driver.driver_id)
    }
    return find(id)
  }).immediate

  return { list, find: db.transaction(find), submit, transition }
}
