import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { expect, test } from 'vitest'
import { assignmentService, type Outcome } from '../src/assignments.ts'
import { openDatabase } from '../src/db.ts'
import { order, tempDir } from './fixtures.ts'

async function race(path: string, ids: string[], complete = false): Promise<Outcome[]> {
  const workers = ids.map(order_id => new Worker(new URL('./worker.ts', import.meta.url), {
    workerData: { path, order: { ...order, order_id }, complete },
  }))
  try {
    await Promise.all(workers.map(worker => once(worker, 'message')))
    const replies = workers.map(worker => once(worker, 'message'))
    for (const worker of workers) worker.postMessage('start')
    return (await Promise.all(replies)).map(([result]) => result)
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
  }
}

test('two connections competing for one pair cannot double-book either resource', async () => {
  const path = tempDir() + '/db'
  const db = openDatabase(path)
  db.exec("UPDATE drivers SET on_duty = (driver_id = 'D005')")
  db.exec("UPDATE trucks SET status = 'maintenance' WHERE truck_id != 'T001'")
  const results = await race(path, ['A', 'B'])
  expect(results).toContainEqual(expect.objectContaining({ created: true }))
  expect(results).toContainEqual(expect.objectContaining({ error: expect.objectContaining({ code: 'UNROUTABLE' }) }))
  expect(assignmentService(db).list()).toHaveLength(1)
  db.close()
})

test('racing identical retries and completions create one assignment and charge once', async () => {
  const path = tempDir() + '/db'
  const db = openDatabase(path)
  const service = assignmentService(db)
  const results = await race(path, ['A', 'A'])
  expect(results.map(r => 'assignment' in r ? r.created : r.error.code).sort()).toEqual([false, true])
  const [initial] = service.list()
  const completed = await race(path, ['A', 'A'], true)
  expect(completed).toMatchObject([{ assignment: { status: 'COMPLETED' } }, { assignment: { status: 'COMPLETED' } }])
  expect(service.list()).toHaveLength(1)
  expect(service.list()[0].driver.hours_driven_today).toBe(initial.driver.hours_driven_today + initial.estimated_hours)
  db.close()
})
