import { readFileSync } from 'node:fs'
import { parse } from 'csv-parse/sync'
import { z } from 'zod'

export function readCsv(path: string, schema: z.ZodObject) {
  try {
    const [header, ...rows] = parse(readFileSync(path), { bom: true, trim: true })
    const fields = Object.keys(schema.shape)
    if (!header || header.length !== fields.length || !fields.every(key => header.includes(key))) {
      throw new Error('row 1: unexpected CSV header')
    }
    if (!rows.length) throw new Error('no data rows')
    return rows.map(row => Object.fromEntries(row.map((value, i) => {
      const key = header[i]
      const field = schema.shape[key]
      if (field instanceof z.ZodBoolean && (value === 'true' || value === 'false')) {
        return [key, value === 'true']
      }
      if (field instanceof z.ZodNumber && value.trim() !== '') return [key, Number(value)]
      return [key, value]
    })))
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`, { cause: error })
  }
}
