import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { readCsv } from './csv.ts'
import { driverSchema, truckSchema, type Assignment, type Driver, type Truck } from './models.ts'

const schema = `
  CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY) STRICT;
  CREATE TABLE IF NOT EXISTS drivers (
    driver_id TEXT PRIMARY KEY, name TEXT NOT NULL,
    licence_class TEXT NOT NULL CHECK (licence_class IN ('LMV','HMV')),
    hazmat_certified INTEGER NOT NULL CHECK (hazmat_certified IN (0,1)),
    depot TEXT NOT NULL CHECK (depot IN ('DEL','BOM','BLR','HYD')),
    hours_driven_today REAL NOT NULL CHECK (hours_driven_today >= 0),
    on_duty INTEGER NOT NULL CHECK (on_duty IN (0,1)),
    rating REAL NOT NULL CHECK (rating BETWEEN 1 AND 5)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS trucks (
    truck_id TEXT PRIMARY KEY, type TEXT NOT NULL,
    capacity_kg REAL NOT NULL CHECK (capacity_kg > 0),
    capacity_m3 REAL NOT NULL CHECK (capacity_m3 > 0),
    gvw_kg REAL NOT NULL CHECK (gvw_kg > 0),
    refrigerated INTEGER NOT NULL CHECK (refrigerated IN (0,1)),
    hazmat_approved INTEGER NOT NULL CHECK (hazmat_approved IN (0,1)),
    depot TEXT NOT NULL CHECK (depot IN ('DEL','BOM','BLR','HYD')),
    status TEXT NOT NULL CHECK (status IN ('available','maintenance'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS assignments (
    order_id TEXT PRIMARY KEY REFERENCES orders,
    driver_id TEXT NOT NULL REFERENCES drivers,
    truck_id TEXT NOT NULL REFERENCES trucks,
    distance_km REAL NOT NULL CHECK (distance_km >= 0),
    estimated_hours REAL NOT NULL CHECK (estimated_hours >= 0.5),
    reason TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED'))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS active_driver ON assignments(driver_id) WHERE status = 'ACTIVE';
  CREATE UNIQUE INDEX IF NOT EXISTS active_truck ON assignments(truck_id) WHERE status = 'ACTIVE';
`

function seed(db: Database.Database, dir: string) {
  for (const [table, model, id] of [
    ['drivers', driverSchema, 'driver_id'], ['trucks', truckSchema, 'truck_id'],
  ] as const) {
    const path = join(dir, table + '.csv')
    const keys = Object.keys(model.shape)
    const insert = db.prepare(`INSERT INTO ${table} (${keys.join()}) VALUES (${keys.map(() => '?').join()})`)
    const seen = new Set<string>()
    readCsv(path, model).forEach((row, index) => {
      const result = model.safeParse(row)
      const location = `${path} row ${index + 2}`
      if (!result.success) throw new Error(`${location}: ${z.prettifyError(result.error)}`)
      const data: Record<string, string | number | boolean> = result.data
      const key = String(data[id])
      if (seen.has(key)) throw new Error(`${location}: duplicate ${id} ${key}`)
      seen.add(key)
      insert.run(...keys.map(k => typeof data[k] === 'boolean' ? Number(data[k]) : data[k]))
    })
  }
}

export function openDatabase(path = 'runtime/routing.db', dataDir = 'data') {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { timeout: 5000 })
  try {
    db.pragma('foreign_keys = ON')
    db.transaction(() => {
      db.exec(schema)
      if (db.prepare("SELECT 1 FROM metadata WHERE key = 'initialized'").get()) return
      seed(db, dataDir)
      db.exec("INSERT INTO metadata VALUES ('initialized')")
    }).immediate()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function drivers(db: Database.Database): Driver[] {
  return db.prepare<[], Driver>(`
    SELECT d.*, (on_duty AND a.order_id IS NULL) AS available FROM drivers d
    LEFT JOIN assignments a ON a.driver_id = d.driver_id AND a.status = 'ACTIVE'
    ORDER BY d.driver_id
  `).all().map(d => ({
    ...d, on_duty: !!d.on_duty, hazmat_certified: !!d.hazmat_certified, available: !!d.available,
  }))
}

export function trucks(db: Database.Database): Truck[] {
  return db.prepare<[], Truck>(`
    SELECT t.*, (t.status = 'available' AND a.order_id IS NULL) AS available FROM trucks t
    LEFT JOIN assignments a ON a.truck_id = t.truck_id AND a.status = 'ACTIVE'
    ORDER BY t.truck_id
  `).all().map(t => ({
    ...t, refrigerated: !!t.refrigerated, hazmat_approved: !!t.hazmat_approved, available: !!t.available,
  }))
}

type StoredAssignment = Omit<Assignment, 'driver' | 'truck'> & { driver_id: string; truck_id: string }

export function assignments(db: Database.Database, orderId?: string): Assignment[] {
  const rows = orderId === undefined
    ? db.prepare<[], StoredAssignment>('SELECT * FROM assignments ORDER BY order_id').all()
    : db.prepare<[string], StoredAssignment>('SELECT * FROM assignments WHERE order_id = ?').all(orderId)
  if (!rows.length) return []
  const staff = new Map(drivers(db).map(d => [d.driver_id, d]))
  const fleet = new Map(trucks(db).map(t => [t.truck_id, t]))
  return rows.map(({ driver_id, truck_id, ...row }) => ({
    ...row, driver: staff.get(driver_id)!, truck: fleet.get(truck_id)!,
  }))
}
