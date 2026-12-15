import { expect, test } from 'vitest'
import { driverSchema, orderSchema, truckSchema } from '../src/models.ts'
import { driver, order, truck } from './fixtures.ts'

test('orders require typed, complete dictionary fields and valid coordinates', () => {
  expect(orderSchema.parse({ ...order, pickup_lat: -90, drop_lon: 180 })).toBeDefined()
  for (const patch of [
    { order_id: ' ' }, { order_id: '..' }, { order_id: 'x'.repeat(101) }, { order_id: '\ud800' },
    { customer: undefined }, { pickup_lat: 91 }, { drop_lon: -181 },
    { pickup_lon: Infinity }, { drop_lat: NaN }, { priority: 'rush' }, { hazmat: 'false' },
    { weight_kg: '1' }, { weight_kg: 0 }, { weight_kg: -1 }, { volume_m3: 0 }, { volume_m3: -1 },
  ]) {
    expect(orderSchema.safeParse({ ...order, ...patch }).success).toBe(false)
  }
})

test('fleet validation separates malformed fields from unavailable resources', () => {
  const { available: _d, ...d } = driver
  const { available: _t, ...t } = truck
  expect(driverSchema.parse({ ...d, on_duty: false }).on_duty).toBe(false)
  expect(truckSchema.parse({ ...t, status: 'maintenance' }).status).toBe('maintenance')
  for (const patch of [{ rating: 0 }, { rating: 6 }, { hours_driven_today: -1 }, { licence_class: 'X' }]) {
    expect(driverSchema.safeParse({ ...d, ...patch }).success).toBe(false)
  }
  for (const patch of [{ capacity_kg: 0 }, { capacity_m3: -1 }, { gvw_kg: NaN }, { depot: 'XYZ' }]) {
    expect(truckSchema.safeParse({ ...t, ...patch }).success).toBe(false)
  }
})
