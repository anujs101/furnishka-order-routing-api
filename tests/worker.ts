import { parentPort, workerData } from 'node:worker_threads'
import { assignmentService } from '../src/assignments.ts'
import { openDatabase } from '../src/db.ts'

const db = openDatabase(workerData.path)
const service = assignmentService(db)
parentPort!.once('message', () => {
  const result = workerData.complete
    ? service.transition(workerData.order.order_id, 'COMPLETED')
    : service.submit([workerData.order])[0]
  db.close()
  parentPort!.postMessage(result)
})
parentPort!.postMessage('ready')
