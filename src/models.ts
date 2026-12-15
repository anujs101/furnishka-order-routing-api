import { z } from 'zod'

export const depots = {
  DEL: [28.6139, 77.2090],
  BOM: [19.0760, 72.8777],
  BLR: [12.9716, 77.5946],
  HYD: [17.3850, 78.4867],
} as const

const depot = z.enum(['DEL', 'BOM', 'BLR', 'HYD'])
const text = z.string().trim().min(1)
const positive = z.number().positive()
const latitude = z.number().min(-90).max(90)
const longitude = z.number().min(-180).max(180)

export const driverSchema = z.strictObject({
  driver_id: text,
  name: text,
  licence_class: z.enum(['LMV', 'HMV']),
  hazmat_certified: z.boolean(),
  depot,
  hours_driven_today: z.number().nonnegative(),
  on_duty: z.boolean(),
  rating: z.number().min(1).max(5),
})

export const truckSchema = z.strictObject({
  truck_id: text,
  type: z.enum(['mini', 'lcv', '14ft', '20ft', 'reefer', 'reefer_hv']),
  capacity_kg: positive,
  capacity_m3: positive,
  gvw_kg: positive,
  refrigerated: z.boolean(),
  hazmat_approved: z.boolean(),
  depot,
  status: z.enum(['available', 'maintenance']),
})

export const orderSchema = z.strictObject({
  // IDs must round-trip through the assignment URL and SQLite's UTF-8 encoding.
  order_id: text.max(100).refine(id => id !== '.' && id !== '..' && id.isWellFormed(), 'Invalid order ID'),
  customer: text,
  pickup_lat: latitude,
  pickup_lon: longitude,
  drop_lat: latitude,
  drop_lon: longitude,
  weight_kg: positive,
  volume_m3: positive,
  temp_controlled: z.boolean(),
  hazmat: z.boolean(),
  priority: z.enum(['express', 'standard']),
})

export type Order = z.infer<typeof orderSchema>
export type Driver = z.infer<typeof driverSchema> & { available: boolean }
export type Truck = z.infer<typeof truckSchema> & { available: boolean }

type Selection = {
  driver: Driver
  truck: Truck
  distance_km: number
  estimated_hours: number
  reason: string
}

export type Assignment = Selection & {
  order_id: string
  status: 'ACTIVE' | 'CANCELLED' | 'COMPLETED'
}

export type Blocker = { rule: string; message: string }
export type RoutingResult = { selection: Selection } | { blockers: Blocker[] }
