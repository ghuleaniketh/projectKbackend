import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { requireSession } from '../middleware/requireSession'
import { requireRole } from '../middleware/requireRole'
import { prisma } from '../lib/prisma'

const router = Router()

// All client routes require a valid session + CLIENT role
router.use(requireSession, requireRole('CLIENT'))

// Every route needs the requesting user's ClientProfile — resolve it once
// and attach it to the request so handlers don't repeat the lookup.
async function getClientProfileOrFail(req: Request, res: Response) {
  const clientProfile = await prisma.clientProfile.findUnique({
    where: { userId: req.user!.id },
  })
  if (!clientProfile) {
    res.status(404).json({ error: 'No client profile found for this account' })
    return null
  }
  return clientProfile
}

const recordSchema = z.object({
  customerName: z.string().min(1),
  phone: z.string().min(1),
  email: z.string().email().optional(),
  serviceDetail: z.string().min(1),
  visitDate: z.string().datetime().optional(), // ISO string from the frontend
})

/**
 * @openapi
 * /client/dashboard:
 *   get:
 *     tags: [Client]
 *     summary: Client dashboard stats
 *     responses:
 *       200:
 *         description: Record and feedback stats for the logged-in client
 */
router.get('/dashboard', async (req: Request, res: Response) => {
  const clientProfile = await getClientProfileOrFail(req, res)
  if (!clientProfile) return

  const records = await prisma.customerRecord.findMany({
    where: { clientId: clientProfile.id },
    include: { job: { include: { feedback: true } } },
  })

  const totalUploaded = records.length
  const inProgress = records.filter((r) =>
    ['ASSIGNED', 'IN_PROGRESS'].includes(r.status)
  ).length
  const completed = records.filter((r) => r.job?.status === 'APPROVED').length

  const ratings = records
    .map((r) => r.job?.feedback?.rating)
    .filter((r): r is number => typeof r === 'number')
  const avgRating = ratings.length
    ? Number((ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2))
    : null

  res.json({ totalUploaded, inProgress, completed, avgRating })
})

/**
 * @openapi
 * /client/records:
 *   post:
 *     tags: [Client]
 *     summary: Upload one or more customer records
 *     description: Accepts an array to support both a single manual add and a bulk spreadsheet-parsed upload. Records start at PENDING_VALIDATION.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [records]
 *             properties:
 *               records:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [customerName, phone, serviceDetail]
 *                   properties:
 *                     customerName: { type: string }
 *                     phone: { type: string }
 *                     email: { type: string }
 *                     serviceDetail: { type: string }
 *                     visitDate: { type: string, format: date-time }
 *     responses:
 *       201:
 *         description: Records created
 *       400:
 *         description: Invalid request body
 */
router.post('/records', async (req: Request, res: Response) => {
  const clientProfile = await getClientProfileOrFail(req, res)
  if (!clientProfile) return

  const bodySchema = z.object({ records: z.array(recordSchema).min(1) })
  const parsed = bodySchema.safeParse(req.body)

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const created = await prisma.customerRecord.createMany({
    data: parsed.data.records.map((r) => ({
      clientId: clientProfile.id,
      customerName: r.customerName,
      phone: r.phone,
      email: r.email,
      serviceDetail: r.serviceDetail,
      visitDate: r.visitDate ? new Date(r.visitDate) : undefined,
      status: 'PENDING_VALIDATION',
    })),
  })

  res.status(201).json({ count: created.count })
})

/**
 * @openapi
 * /client/records:
 *   get:
 *     tags: [Client]
 *     summary: List the client's own uploaded records
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Paginated record list
 */
router.get('/records', async (req: Request, res: Response) => {
  const clientProfile = await getClientProfileOrFail(req, res)
  if (!clientProfile) return

  const page = parseInt((req.query.page as string) || '1', 10)
  const pageSize = 20
  const status = req.query.status as string | undefined

  const where = {
    clientId: clientProfile.id,
    ...(status ? { status: status as any } : {}),
  }

  const [records, total] = await Promise.all([
    prisma.customerRecord.findMany({
      where,
      include: { job: true },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.customerRecord.count({ where }),
  ])

  res.json({ records, total, page, pageSize })
})

/**
 * @openapi
 * /client/records/{id}:
 *   patch:
 *     tags: [Client]
 *     summary: Edit a record before it's picked up by an Operator
 *     description: Only allowed while the record's status is still PENDING_VALIDATION.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               customerName: { type: string }
 *               phone: { type: string }
 *               email: { type: string }
 *               serviceDetail: { type: string }
 *               visitDate: { type: string, format: date-time }
 *     responses:
 *       200:
 *         description: Updated record
 *       403:
 *         description: Record no longer editable (already picked up)
 *       404:
 *         description: Record not found
 */
router.patch('/records/:id', async (req: Request, res: Response) => {
  const clientProfile = await getClientProfileOrFail(req, res)
  if (!clientProfile) return

  const { id } = req.params as { id: string }
  const record = await prisma.customerRecord.findFirst({
    where: { id, clientId: clientProfile.id },
  })

  if (!record) {
    res.status(404).json({ error: 'Record not found' })
    return
  }

  if (record.status !== 'PENDING_VALIDATION') {
    res.status(403).json({ error: 'Record can no longer be edited — it has already been picked up for processing' })
    return
  }

  const updateSchema = recordSchema.partial()
  const parsed = updateSchema.safeParse(req.body)

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const updated = await prisma.customerRecord.update({
    where: { id },
    data: {
      ...parsed.data,
      visitDate: parsed.data.visitDate ? new Date(parsed.data.visitDate) : undefined,
    },
  })

  res.json({ record: updated })
})

/**
 * @openapi
 * /client/records/{id}:
 *   delete:
 *     tags: [Client]
 *     summary: Delete a record uploaded by mistake
 *     description: Only allowed while the record's status is still PENDING_VALIDATION.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Deleted
 *       403:
 *         description: Record no longer deletable (already picked up)
 *       404:
 *         description: Record not found
 */
router.delete('/records/:id', async (req: Request, res: Response) => {
  const clientProfile = await getClientProfileOrFail(req, res)
  if (!clientProfile) return

  const { id } = req.params
  const record = await prisma.customerRecord.findFirst({
    where: { id: Array.isArray(id) ? id[0] : id, clientId: clientProfile.id },
  })

  if (!record) {
    res.status(404).json({ error: 'Record not found' })
    return
  }

  if (record.status !== 'PENDING_VALIDATION') {
    res.status(403).json({ error: 'Record can no longer be deleted — it has already been picked up for processing' })
    return
  }

  await prisma.customerRecord.delete({ where: { id: record.id } })
  res.json({ message: 'Record deleted' })
})

/**
 * @openapi
 * /client/feedback:
 *   get:
 *     tags: [Client]
 *     summary: Feedback collected for the client's customers
 *     description: Only includes feedback for jobs that have been reviewed and approved by an Operator.
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Paginated feedback list
 */
router.get('/feedback', async (req: Request, res: Response) => {
  const clientProfile = await getClientProfileOrFail(req, res)
  if (!clientProfile) return

  const page = parseInt((req.query.page as string) || '1', 10)
  const pageSize = 20

  const where = {
    status: 'APPROVED' as const,
    customerRecord: { clientId: clientProfile.id },
  }

  const [jobs, total] = await Promise.all([
    prisma.job.findMany({
      where,
      include: { customerRecord: true, feedback: true, caller: true },
      orderBy: { reviewedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.job.count({ where }),
  ])

  res.json({ feedback: jobs, total, page, pageSize })
})

export default router