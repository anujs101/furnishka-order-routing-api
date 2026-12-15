import { buildApp } from './app.ts'
import { openDatabase } from './db.ts'

const app = buildApp(openDatabase(process.env.DB_PATH), true)
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '127.0.0.1' })
