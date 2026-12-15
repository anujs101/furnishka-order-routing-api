import { expect, test } from 'vitest'
import { assignmentService } from '../src/assignments.ts'
import { drivers, openDatabase, trucks } from '../src/db.ts'
import { order, tempDir } from './fixtures.ts'

test('first valid batch payload wins before priority sorting, unless already persisted', () => {
  const db = openDatabase(':memory:')
  const service = assignmentService(db)
  const express = { ...order, priority: 'express' }
  const results = service.submit([{ ...order, weight_kg: 0 }, order, express, order])
  expect(results).toMatchObject([
    { error: { code: 'INVALID_ORDER' } }, { created: true },
    { error: { code: 'CONFLICT' } }, { created: false },
  ])
  expect(service.submit([express, Object.fromEntries(Object.entries(order).reverse())])).toMatchObject([
    { error: { code: 'CONFLICT' } }, { created: false },
  ])
  expect(service.list()).toHaveLength(1)
  db.close()
})

test('express orders get scarce resources first, preserving ties and input result positions', () => {
  const db = openDatabase(':memory:')
  const service = assignmentService(db)
  const heavy = { ...order, weight_kg: 7000 }
  const express = { ...heavy, priority: 'express', order_id: 'B' }
  expect(service.submit([heavy, express, { ...express, order_id: 'C' }])).toMatchObject([
    { error: { code: 'UNROUTABLE' } }, { assignment: { order_id: 'B' } }, { error: { code: 'UNROUTABLE' } },
  ])
  expect(service.submit([order])).toMatchObject([{ error: { code: 'CONFLICT' } }])
  expect(service.list()).toHaveLength(1)
  const [active] = service.list()
  const cancelled = service.transition('B', 'CANCELLED')
  expect(service.transition('B', 'CANCELLED')).toEqual(cancelled)
  expect(service.transition('B', 'COMPLETED')).toMatchObject({ error: { code: 'CONFLICT' } })
  expect(service.submit([express])[0]).toEqual(cancelled)
  expect(service.list()[0].driver.hours_driven_today).toBe(active.driver.hours_driven_today)
  expect(service.list()[0].driver.available).toBe(true)
  expect(service.submit([heavy])[0]).toMatchObject({ created: true })
  db.close()
})

test('restart preserves reservations and completion charges unrounded hours once', () => {
  const path = tempDir() + '/db'
  let db = openDatabase(path)
  const trip = { ...order, drop_lon: 77.35 }
  const [booked] = assignmentService(db).submit([trip])
  if ('error' in booked) throw new Error(booked.error.message)
  const { driver, estimated_hours } = booked.assignment
  db.close()
  db = openDatabase(path)
  const service = assignmentService(db)
  expect(service.submit([trip])[0]).toEqual({ ...booked, created: false })
  expect(drivers(db).filter(d => d.available)).toHaveLength(27)
  expect(trucks(db).filter(t => t.available)).toHaveLength(29)
  const done = service.transition('A', 'COMPLETED')
  expect(service.transition('A', 'COMPLETED')).toEqual(done)
  expect(service.transition('A', 'CANCELLED')).toMatchObject({ error: { code: 'CONFLICT' } })
  expect(service.submit([trip])[0]).toEqual(done)
  db.close()
  db = openDatabase(path)
  expect(assignmentService(db).list()).toMatchObject([{
    status: 'COMPLETED', driver: { available: true, hours_driven_today: driver.hours_driven_today + estimated_hours },
    truck: { available: true },
  }])
  db.close()
})

test('an unexpected insert or hours failure rolls back the entire operation', () => {
  const db = openDatabase(':memory:')
  const service = assignmentService(db)
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON assignments BEGIN SELECT RAISE(ABORT, 'test failure'); END")
  expect(() => service.submit([order])).toThrow('test failure')
  expect(db.prepare('SELECT * FROM orders').all()).toEqual([])
  db.exec('DROP TRIGGER fail')
  service.submit([order])
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON drivers BEGIN SELECT RAISE(ABORT, 'test failure'); END")
  expect(() => service.transition('A', 'COMPLETED')).toThrow('test failure')
  expect(service.list()[0].status).toBe('ACTIVE')
  db.close()
})
