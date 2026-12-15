import { expect, test } from 'vitest'
import { readCsv } from '../src/csv.ts'
import { drivers, openDatabase, trucks } from '../src/db.ts'
import { orderSchema } from '../src/models.ts'
import { haversine, route } from '../src/routing.ts'
import { driver, order, truck } from './fixtures.ts'

test('haversine uses 6371 km and the 100 km approach limit is inclusive', () => {
  expect(haversine([0, 0], [0, 90])).toBeCloseTo(6371 * Math.PI / 2, 8)
  expect(haversine([0, 0], [0, 180])).toBeCloseTo(6371 * Math.PI, 8)
  const pickup_lat = order.pickup_lat + 100 / 6371 * 180 / Math.PI
  expect(route({ ...order, pickup_lat }, [driver], [truck])).toMatchObject({
    selection: { distance_km: expect.closeTo(200, 8), estimated_hours: expect.closeTo(5.5, 8) },
  })
  expect(route({ ...order, pickup_lat: pickup_lat + 0.000001 }, [driver], [truck]))
    .toMatchObject({ blockers: [{ rule: 'DISTANCE' }] })
})

test('only free, working resources at the same depot qualify', () => {
  for (const d of [{ ...driver, on_duty: false }, { ...driver, available: false }]) {
    expect(route(order, [d], [truck])).toMatchObject({ blockers: [{ rule: 'AVAILABILITY' }] })
  }
  for (const t of [{ ...truck, status: 'maintenance' as const }, { ...truck, available: false }]) {
    expect(route(order, [driver], [t])).toMatchObject({ blockers: [{ rule: 'AVAILABILITY' }] })
  }
  expect(route(order, [driver], [{ ...truck, depot: 'HYD' }])).toMatchObject({ blockers: [{ rule: 'DEPOT' }] })
})

test('capacity, licence and driving hours use exact thresholds before rounding', () => {
  const exact = { ...truck, capacity_kg: 500, capacity_m3: 2, gvw_kg: 7500 }
  const tired = { ...driver, hours_driven_today: 8.5 }
  expect(route(order, [tired], [exact])).toMatchObject({ selection: { estimated_hours: 0.5 } })
  for (const patch of [{ weight_kg: 500.01 }, { volume_m3: 2.01 }]) {
    expect(route({ ...order, ...patch }, [driver], [exact])).toMatchObject({ blockers: [{ rule: 'CAPACITY' }] })
  }
  const heavy = { ...exact, gvw_kg: 7501 }
  expect(route(order, [driver], [heavy])).toMatchObject({ blockers: [{ rule: 'LICENCE' }] })
  expect(route(order, [{ ...driver, licence_class: 'HMV' }], [heavy])).toHaveProperty('selection')
  expect(route({ ...order, drop_lat: order.drop_lat + 0.0001 }, [tired], [truck]))
    .toMatchObject({ blockers: [{ rule: 'HOURS', message: expect.stringContaining('less than a minute') }] })
})

test('cold hazmat requires both truck capabilities and a certified driver', () => {
  const cold = { ...order, temp_controlled: true, hazmat: true }
  const reefer = { ...truck, refrigerated: true }
  const approved = { ...reefer, hazmat_approved: true }
  expect(route(cold, [driver], [truck])).toMatchObject({ blockers: [{ rule: 'REFRIGERATION' }] })
  expect(route(cold, [driver], [reefer])).toMatchObject({ blockers: [{ rule: 'HAZMAT_TRUCK' }] })
  expect(route(cold, [driver], [approved])).toMatchObject({ blockers: [{ rule: 'HAZMAT_DRIVER' }] })
  expect(route(cold, [{ ...driver, hazmat_certified: true }], [approved])).toHaveProperty('selection')
})

test('ranking preserves scarce resources, prefers fit and gives express orders the best eligible driver', () => {
  const specialist = { ...driver, driver_id: 'S', rating: 4.9, hazmat_certified: true }
  const staff = [specialist, driver, { ...driver, driver_id: 'X', rating: 5, available: false }]
  const fleet = [{ ...truck, refrigerated: true, truck_id: 'R', capacity_kg: 500 },
    { ...truck, truck_id: 'L', capacity_kg: 2000 }, truck, { ...truck, truck_id: 'U' }]
  const result = route(order, staff, fleet)
  expect(result).toMatchObject({ selection: { driver, truck } })
  expect(route(order, staff.reverse(), fleet.reverse())).toEqual(result)
  expect(route({ ...order, priority: 'express' }, staff, fleet))
    .toMatchObject({ selection: { driver: specialist, truck } })
})

test('sample rows explain the actual limiting resource without unrelated failures', () => {
  const db = openDatabase(':memory:')
  const failures = new Map()
  for (const row of readCsv('data/orders.csv', orderSchema)) {
    const parsed = orderSchema.safeParse(row)
    if (!parsed.success) {
      expect(row.order_id).toBe('O0028')
      continue
    }
    const result = route(parsed.data, drivers(db), trucks(db))
    if ('blockers' in result) failures.set(row.order_id, result.blockers)
  }
  expect(Object.fromEntries(failures)).toEqual({
    O0020: [{ rule: 'CAPACITY', message: expect.stringMatching(/39.7 m³.*38 m³/) }],
    O0026: [{ rule: 'CAPACITY', message: expect.stringMatching(/9000 kg.*7000 kg/) }],
    O0027: [{ rule: 'HAZMAT_DRIVER', message: expect.stringMatching(/BOM.*driver.*certification/) }],
    O0029: [{ rule: 'HOURS', message: expect.stringMatching(/31.88 h.*7.50 h/) }],
  })
  db.close()
})
