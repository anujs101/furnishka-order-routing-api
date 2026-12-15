import Fastify, { type FastifyReply } from 'fastify'
import { z } from 'zod'
import { assignmentService, type Outcome } from './assignments.ts'
import { drivers, openDatabase, trucks } from './db.ts'
import type { Assignment } from './models.ts'

const filter = z.strictObject({ available: z.enum(['true', 'false']).optional() })
const errorStatus = { INVALID_ORDER: 400, NOT_FOUND: 404, CONFLICT: 409, UNROUTABLE: 422 }

function present(assignment: Assignment) {
  return {
    ...assignment,
    distance_km: Number(assignment.distance_km.toFixed(2)),
    estimated_hours: Number(assignment.estimated_hours.toFixed(2)),
  }
}

function response(result: Outcome) {
  if ('error' in result) return { statusCode: errorStatus[result.error.code], body: result }
  return { statusCode: result.created ? 201 : 200, body: present(result.assignment) }
}

function send(reply: FastifyReply, result: Outcome) {
  const { statusCode, body } = response(result)
  return reply.code(statusCode).send(body)
}

export function buildApp(db = openDatabase(), logger = false) {
  const app = Fastify({ logger })
  const service = assignmentService(db)
  app.addHook('onClose', async () => db.close())

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof Error && 'code' in error && error.code === 'SQLITE_BUSY') {
      return reply.code(503).send({ error: { code: 'BUSY', message: 'Database busy. Retry this request.' } })
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
        && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: { code: 'BAD_REQUEST', message: error.message } })
    }
    request.log.error({ err: error }, 'Request failed')
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } })
  })

  app.get('/health', () => ({ status: 'ok' }))
  for (const [path, load] of [['/drivers', drivers], ['/trucks', trucks]] as const) {
    app.get(path, (request, reply) => {
      const query = filter.safeParse(request.query)
      if (!query.success) {
        return reply.code(400).send({ error: { code: 'BAD_REQUEST', message: 'Use available=true or available=false.' } })
      }
      const resources = load(db)
      return query.data.available === 'true' ? resources.filter(r => r.available) : resources
    })
  }

  app.post('/orders/route', (request, reply) => send(reply, service.submit([request.body])[0]))
  app.post('/orders/route-batch', (request, reply) => {
    if (!Array.isArray(request.body) || !request.body.length) {
      return reply.code(400).send({ error: { code: 'BAD_REQUEST', message: 'Expected a nonempty array of orders.' } })
    }
    return service.submit(request.body).map(response)
  })

  type ByOrder = { Params: { order_id: string } }
  app.get('/assignments', () => service.list().map(present))
  app.get<ByOrder>('/assignments/:order_id', (request, reply) => {
    const [assignment] = service.list(request.params.order_id)
    if (!assignment) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Assignment not found.' } })
    return present(assignment)
  })
  app.delete<ByOrder>('/assignments/:order_id', (request, reply) =>
    send(reply, service.transition(request.params.order_id, 'CANCELLED')))
  app.post<ByOrder>('/assignments/:order_id/complete', (request, reply) =>
    send(reply, service.transition(request.params.order_id, 'COMPLETED')))
  return app
}
