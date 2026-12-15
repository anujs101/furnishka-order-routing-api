import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { drivers, openDatabase, trucks } from '../src/db.ts'
import { tempDir } from './fixtures.ts'

test('initialization loads the fleet once and retains changed hours on restart', () => {
  const path = tempDir() + '/db'
  let db = openDatabase(path)
  expect(drivers(db)).toHaveLength(30)
  expect(drivers(db).filter(d => d.available)).toHaveLength(28)
  expect(trucks(db)).toHaveLength(32)
  expect(trucks(db).filter(t => t.available)).toHaveLength(30)
  expect(drivers(db)[0].on_duty).toBe(false)
  expect(trucks(db)[0].refrigerated).toBe(false)
  expect(db.prepare('SELECT * FROM orders').all()).toEqual([])
  db.exec("UPDATE drivers SET hours_driven_today = 4 WHERE driver_id = 'D001'")
  db.close()
  db = openDatabase(path, 'missing-data-dir')
  expect(drivers(db)[0].hours_driven_today).toBe(4)
  expect(drivers(db)).toHaveLength(30)
  db.close()
})

test('invalid trucks abort the whole seed and report the offending record', () => {
  const dir = tempDir()
  const path = dir + '/db'
  copyFileSync('data/drivers.csv', dir + '/drivers.csv')
  const csv = readFileSync('data/trucks.csv', 'utf8')
  writeFileSync(dir + '/trucks.csv', csv.replace('false', 'no'))
  expect(() => openDatabase(path, dir)).toThrow(/trucks.csv row 2:.*boolean/s)
  writeFileSync(dir + '/trucks.csv', csv.replace('T002', 'T001'))
  expect(() => openDatabase(path, dir)).toThrow(/row 3: duplicate truck_id T001/)
  writeFileSync(dir + '/trucks.csv', csv.replace('750', ''))
  expect(() => openDatabase(path, dir)).toThrow(/row 2:.*capacity_kg/s)
  const db = openDatabase(path)
  expect(drivers(db)).toHaveLength(30)
  db.close()
})

test('SQLite rejects missing resources and each kind of double booking', () => {
  const db = openDatabase(':memory:')
  db.exec("INSERT INTO orders VALUES ('a','{}'),('b','{}')")
  const reserve = db.prepare("INSERT INTO assignments VALUES (?, ?, ?, 2, 1, 'test', 'ACTIVE')")
  reserve.run('a', 'D005', 'T001')
  expect(() => reserve.run('b', 'missing', 'T002')).toThrow(/FOREIGN KEY/)
  expect(() => reserve.run('b', 'D005', 'T002')).toThrow(/UNIQUE.*driver_id/)
  expect(() => reserve.run('b', 'D009', 'T001')).toThrow(/UNIQUE.*truck_id/)
  expect(drivers(db).find(d => d.driver_id === 'D005')?.available).toBe(false)
  db.exec("UPDATE assignments SET status = 'CANCELLED'")
  reserve.run('b', 'D005', 'T001')
  db.close()
})
