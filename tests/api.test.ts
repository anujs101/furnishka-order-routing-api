import Database from 'better-sqlite3'
import { expect, onTestFinished, test } from 'vitest'
import { buildApp } from '../src/app.ts'
import { openDatabase } from '../src/db.ts'
import { order, tempDir } from './fixtures.ts'

function setup(db = openDatabase(':memory:')) {
  const app = buildApp(db)
  onTestFinished(async () => { await app.close() })
  return app
}

test('health, fleet availability, reservation, lookup, retries and cancellation', async () => {
  const app = setup()
  expect((await app.inject('/health')).json()).toEqual({ status: 'ok' })
  expect((await app.inject('/drivers?available=false')).json()).toHaveLength(30)
  expect((await app.inject('/trucks')).json()).toHaveLength(32)
  expect((await app.inject('/trucks?available=1')).statusCode).toBe(400)
  const request = { method: 'POST', url: '/orders/route', payload: order } as const
  const booked = await app.inject(request)
  expect(booked.statusCode).toBe(201)
  expect(booked.json()).toMatchObject({
    order_id: 'A', driver: { available: false }, truck: { available: false },
    distance_km: 0, estimated_hours: 0.5, status: 'ACTIVE', reason: expect.stringMatching(/rating/),
  })
  expect((await app.inject('/drivers?available=true')).json()).toHaveLength(27)
  expect((await app.inject('/trucks?available=true')).json()).toHaveLength(29)
  const retry = await app.inject(request)
  expect(retry.statusCode).toBe(200)
  expect(retry.json()).toEqual(booked.json())
  expect((await app.inject('/assignments')).json()).toEqual([booked.json()])
  expect((await app.inject('/assignments/A')).json()).toEqual(booked.json())
  expect((await app.inject({ ...request, payload: { ...order, customer: 'Changed' } })).statusCode).toBe(409)
  const cancel = { method: 'DELETE', url: '/assignments/A' } as const
  expect((await app.inject(cancel)).json().status).toBe('CANCELLED')
  expect((await app.inject(cancel)).statusCode).toBe(200)
  expect((await app.inject('/drivers?available=true')).json()).toHaveLength(28)
  expect((await app.inject('/trucks?available=true')).json()).toHaveLength(30)
  expect((await app.inject({ method: 'POST', url: '/assignments/A/complete' })).statusCode).toBe(409)
})

test('mixed batch has per-item status and completion is idempotent', async () => {
  const app = setup()
  const request = { method: 'POST', url: '/orders/route-batch' } as const
  for (const payload of [[], order]) expect((await app.inject({ ...request, payload })).statusCode).toBe(400)
  const res = await app.inject({ ...request, payload: [
    order, { ...order, priority: 'express' }, { ...order, order_id: 'B', weight_kg: 8000 }, {}, order,
  ] })
  expect(res.statusCode).toBe(200)
  expect(res.json().map((entry: { statusCode: number }) => entry.statusCode)).toEqual([201, 409, 422, 400, 200])
  const complete = { method: 'POST', url: '/assignments/A/complete' } as const
  const done = (await app.inject(complete)).json()
  expect(done.status).toBe('COMPLETED')
  expect((await app.inject(complete)).json()).toEqual(done)
  expect((await app.inject({ method: 'DELETE', url: '/assignments/A' })).statusCode).toBe(409)
})

test('bad requests, unknown assignments and impossible loads have distinct errors', async () => {
  const app = setup()
  const request = { method: 'POST', url: '/orders/route' } as const
  const malformed = await app.inject({ ...request, headers: { 'content-type': 'application/json' }, payload: '{' })
  expect(malformed.statusCode).toBe(400)
  const tooLong = await app.inject({ ...request, payload: { ...order, order_id: 'x'.repeat(101) } })
  expect(tooLong.statusCode).toBe(400)
  const invalid = await app.inject({ ...request, payload: { ...order, hazmat: 'false' } })
  expect(invalid.statusCode).toBe(400)
  expect(invalid.json().error.details[0].field).toBe('hazmat')
  const impossible = await app.inject({ ...request, payload: { ...order, weight_kg: 9000 } })
  expect(impossible.statusCode).toBe(422)
  expect(impossible.json().error.details[0].rule).toBe('CAPACITY')
  expect((await app.inject('/assignments/A')).statusCode).toBe(404)
  expect((await app.inject({ method: 'DELETE', url: '/assignments/A' })).statusCode).toBe(404)
  expect((await app.inject({ method: 'POST', url: '/assignments/A/complete' })).statusCode).toBe(404)
})

test('real lock contention is retryable and unexpected SQLite errors stay private', async () => {
  const path = tempDir() + '/db'
  const db = openDatabase(path)
  db.pragma('busy_timeout = 10')
  const app = setup(db)
  const other = new Database(path)
  other.exec('BEGIN IMMEDIATE')
  const request = { method: 'POST', url: '/orders/route', payload: order } as const
  try {
    expect((await app.inject(request)).statusCode).toBe(503)
  } finally {
    other.close()
  }
  expect((await app.inject(request)).statusCode).toBe(201)
  db.exec('DROP TABLE assignments')
  const failure = await app.inject('/assignments')
  expect(failure.statusCode).toBe(500)
  expect(failure.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } })
})
