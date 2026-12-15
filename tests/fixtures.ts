import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { Driver, Order, Truck } from '../src/models.ts'

export const order: Order = {
  order_id: 'A', customer: 'Store', pickup_lat: 28.6139, pickup_lon: 77.209,
  drop_lat: 28.6139, drop_lon: 77.209, weight_kg: 500, volume_m3: 2,
  temp_controlled: false, hazmat: false, priority: 'standard',
}

export const driver: Driver = {
  driver_id: 'D', name: 'Sam', depot: 'DEL', licence_class: 'LMV',
  hazmat_certified: false, on_duty: true, hours_driven_today: 0, rating: 4, available: true,
}

export const truck: Truck = {
  truck_id: 'T', type: 'mini', depot: 'DEL', capacity_kg: 750, capacity_m3: 4,
  gvw_kg: 1800, refrigerated: false, hazmat_approved: false, status: 'available', available: true,
}

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
