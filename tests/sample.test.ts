import { expect, test } from 'vitest'
import { assignmentService } from '../src/assignments.ts'
import { readCsv } from '../src/csv.ts'
import { drivers, openDatabase, trucks } from '../src/db.ts'
import { depots, orderSchema } from '../src/models.ts'
import { haversine } from '../src/routing.ts'
import { tempDir } from './fixtures.ts'

test('the supplied batch makes only valid, distinct reservations and survives retries and restart', () => {
  const path = tempDir() + '/db'
  const rows = readCsv('data/orders.csv', orderSchema)
  const db = openDatabase(path)
  const service = assignmentService(db)
  const results = service.submit(rows)
  expect(results).toHaveLength(30)
  const staff = new Set<string>()
  const fleet = new Set<string>()
  for (const [index, result] of results.entries()) {
    const row = rows[index]
    if ('error' in result) {
      const expected = index === 29 ? 'CONFLICT' : row.order_id === 'O0028' ? 'INVALID_ORDER' : 'UNROUTABLE'
      expect(result.error.code).toBe(expected)
      continue
    }
    const order = orderSchema.parse(row)
    const { driver, truck, order_id, estimated_hours, distance_km } = result.assignment
    expect(order_id).toBe(order.order_id)
    expect(driver.on_duty && truck.status === 'available').toBe(true)
    expect(driver.depot).toBe(truck.depot)
    expect(truck.capacity_kg).toBeGreaterThanOrEqual(order.weight_kg)
    expect(truck.capacity_m3).toBeGreaterThanOrEqual(order.volume_m3)
    if (order.temp_controlled) expect(truck.refrigerated).toBe(true)
    if (order.hazmat) expect(truck.hazmat_approved && driver.hazmat_certified).toBe(true)
    if (truck.gvw_kg > 7500) expect(driver.licence_class).toBe('HMV')
    const pickup = [order.pickup_lat, order.pickup_lon] as const
    const approach = haversine(depots[driver.depot], pickup)
    expect(approach).toBeLessThanOrEqual(100)
    expect(distance_km).toBeCloseTo(approach + haversine(pickup, [order.drop_lat, order.drop_lon]), 10)
    expect(estimated_hours).toBeCloseTo(distance_km / 40 + 0.5, 10)
    expect(driver.hours_driven_today + estimated_hours).toBeLessThanOrEqual(9)
    staff.add(driver.driver_id)
    fleet.add(truck.truck_id)
  }
  const saved = service.list()
  expect(saved.length).toBe(16)
  expect(staff.size).toBe(saved.length)
  expect(fleet.size).toBe(saved.length)
  expect(drivers(db).filter(d => d.available)).toHaveLength(28 - saved.length)
  expect(trucks(db).filter(t => t.available)).toHaveLength(30 - saved.length)
  db.close()

  const reopened = openDatabase(path)
  const restarted = assignmentService(reopened)
  expect(restarted.list()).toEqual(saved)
  expect(restarted.submit(rows).some(r => 'created' in r && r.created)).toBe(false)
  expect(restarted.list()).toEqual(saved)
  reopened.close()
})
