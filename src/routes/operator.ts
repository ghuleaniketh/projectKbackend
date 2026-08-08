import { Router, Request, Response } from 'express'
import { z } from 'zod'
import { requireSession } from '../middleware/requireSession'
import { requireRole } from '../middleware/requireRole'
import { prisma } from '../lib/prisma'

const router = Router()

// All operator routes require a valid session + OPERATOR role
router.use(requireSession, requireRole('OPERATOR'))

/**
 * @openapi
 * /operator/dashboard:
 *   get:
 *     tags: [Operator]
 *     summary: Operator dashboard stats
 *     responses:
 *       200:
 *         description: Record and job stats relevant to the operator's queue
 */
router.get('/dashboard', async (_req: Request, res: Response) => {
  const [pendingValidation, unassigned, inProgress, submittedForReview] = await Promise.all([
    prisma.customerRecord.count({ where: { status: 'PENDING_VALIDATION' } }),
    prisma.customerRecord.count({ where: { status: 'VALID' } }), // validated but no Job yet
    prisma.job.count({ where: { status: 'IN_PROGRESS' } }),
    prisma.job.count({ where: { status: 'SUBMITTED' } }),
  ])

  res.json({ pendingValidation, unassigned, inProgress, submittedForReview })
})

/**
 * @openapi
 * /operator/records:
 *   get:
 *     tags: [Operator]
 *     summary: List customer records across all clients, for validation/assignment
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
  const page = parseInt((req.query.page as string) || '1', 10)
  const pageSize = 20
  const status = req.query.status as string | undefined

  const where = {
    ...(status ? { status: status as any } : {}),
  }

  const [records, total] = await Promise.all([
    prisma.customerRecord.findMany({
      where,
      include: { client: { include: { user: true } }, job: true },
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
 * /operator/records/{id}/validate:
 *   patch:
 *     tags: [Operator]
 *     summary: Validate a single record's phone number
 *     description: Twilio Lookup is deferred — this always marks the record VALID for now.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Record marked valid
 *       404:
 *         description: Record not found
 */
router.patch('/records/:id/validate', async (req: Request, res: Response) => {
  const idParam = req.params.id
  const id = Array.isArray(idParam) ? idParam[0] : idParam
  const record = await prisma.customerRecord.findUnique({ where: { id } })

  if (!record) {
    res.status(404).json({ error: 'Record not found' })
    return
  }

  // STUB: Twilio Lookup deferred — always resolves valid for now.
  const updated = await prisma.customerRecord.update({
    where: { id },
    data: { status: 'VALID', phoneValid: true },
  })

  res.json({ record: updated })
})

/**
 * @openapi
 * /operator/records/validate-batch:
 *   patch:
 *     tags: [Operator]
 *     summary: Validate multiple records' phone numbers at once
 *     description: Twilio Lookup is deferred — always marks all given records VALID for now.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [recordIds]
 *             properties:
 *               recordIds:
 *                 type: array
 *                 items: { type: string }
 *     responses:
 *       200:
 *         description: Records marked valid
 *       400:
 *         description: Invalid request body
 */
router.patch('/records/validate-batch', async (req: Request, res: Response) => {
  const bodySchema = z.object({ recordIds: z.array(z.string()).min(1) })
  const parsed = bodySchema.safeParse(req.body)

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  // STUB: Twilio Lookup deferred — always resolves valid for now.
  const updated = await prisma.customerRecord.updateMany({
    where: { id: { in: parsed.data.recordIds } },
    data: { status: 'VALID', phoneValid: true },
  })

  res.json({ count: updated.count })
})

/**
 * @openapi
 * /operator/callers:
 *   get:
 *     tags: [Operator]
 *     summary: List available callers, for assignment
 *     responses:
 *       200:
 *         description: List of caller users
 */
router.get('/callers', async (_req: Request, res: Response) => {
  const callers = await prisma.user.findMany({
    where: { role: 'CALLER', active: true },
    select: { id: true, name: true, email: true },
    orderBy: { name: 'asc' },
  })

  res.json({ callers })
})

const assignSchema = z.object({
  recordId: z.string().min(1),
  callerId: z.string().min(1),
})

/**
 * @openapi
 * /operator/assign:
 *   post:
 *     tags: [Operator]
 *     summary: Assign a validated record to a caller, creating a Job
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [recordId, callerId]
 *             properties:
 *               recordId: { type: string }
 *               callerId: { type: string }
 *     responses:
 *       201:
 *         description: Job created
 *       400:
 *         description: Invalid request body, or record not in VALID status
 *       404:
 *         description: Record or caller not found
 */
router.post('/assign', async (req: Request, res: Response) => {
  const parsed = assignSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const { recordId, callerId } = parsed.data

  const [record, caller] = await Promise.all([
    prisma.customerRecord.findUnique({ where: { id: recordId } }),
    prisma.user.findUnique({ where: { id: callerId } }),
  ])

  if (!record) {
    res.status(404).json({ error: 'Record not found' })
    return
  }
  if (!caller || caller.role !== 'CALLER') {
    res.status(404).json({ error: 'Caller not found' })
    return
  }
  if (record.status !== 'VALID') {
    res.status(400).json({ error: 'Record must be VALID before it can be assigned' })
    return
  }

  const job = await prisma.job.create({
    data: {
      customerRecordId: record.id,
      callerId: caller.id,
      operatorId: req.user!.id,
      status: 'ASSIGNED',
      assignedAt: new Date(),
    },
  })

  await prisma.customerRecord.update({
    where: { id: record.id },
    data: { status: 'ASSIGNED' },
  })

  res.status(201).json({ job })
})

const createCallerSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).optional(),
})

/**
 * @openapi
 * /operator/callers:
 *   post:
 *     tags: [Operator]
 *     summary: Add a pre-approved Caller
 *     description: Operator may only create CALLER accounts — the role is hardcoded server-side and never taken from the request body.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string }
 *               name: { type: string }
 *     responses:
 *       201:
 *         description: Caller created
 *       400:
 *         description: Invalid request, or email already exists
 */
router.post('/callers', async (req: Request, res: Response) => {
  const parsed = createCallerSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const { email, name } = parsed.data

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    res.status(400).json({ error: 'A user with this email already exists' })
    return
  }

  const caller = await prisma.user.create({
    data: {
      email,
      name,
      role: 'CALLER', // hardcoded — Operator can only ever create Callers, never trust a client-supplied role
      createdById: req.user!.id,
    },
  })

  res.status(201).json({ user: caller })
})


/**
 * @openapi
 * /operator/clients:
 *   get:
 *     tags: [Operator]
 *     summary: List clients with accounts, for uploading records on their behalf
 *     responses:
 *       200:
 *         description: List of clients
 */
router.get('/clients', async (_req: Request, res: Response) => {
  const clients = await prisma.clientProfile.findMany({
    include: { user: true },
    orderBy: { businessName: 'asc' },
  })
  res.json({ clients })
})

const operatorRecordSchema = z.object({
  customerName: z.string().min(1),
  phone: z.string().min(1),
  email: z.string().email().optional(),
  serviceDetail: z.string().min(1),
  visitDate: z.string().datetime().optional(),
})

/**
 * @openapi
 * /operator/records:
 *   post:
 *     tags: [Operator]
 *     summary: Upload records on behalf of a client who cannot upload themselves
 *     description: Operator must select an existing client account to attach these records to. Records start at PENDING_VALIDATION, same as a Client's own uploads.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [clientId, records]
 *             properties:
 *               clientId: { type: string }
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
 *       404:
 *         description: Client not found
 */
router.post('/records', async (req: Request, res: Response) => {
  const bodySchema = z.object({
    clientId: z.string().min(1),
    records: z.array(operatorRecordSchema).min(1),
  })
  const parsed = bodySchema.safeParse(req.body)

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const client = await prisma.clientProfile.findUnique({ where: { id: parsed.data.clientId } })
  if (!client) {
    res.status(404).json({ error: 'Client not found' })
    return
  }

  const created = await prisma.customerRecord.createMany({
    data: parsed.data.records.map((r) => ({
      clientId: client.id,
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
 * /operator/jobs:
 *   get:
 *     tags: [Operator]
 *     summary: List jobs with customer record, caller, and feedback — for the review queue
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
 *         description: Paginated job list
 */
router.get('/jobs', async (req: Request, res: Response) => {
  const page = parseInt((req.query.page as string) || '1', 10)
  const pageSize = 20
  const status = req.query.status as string | undefined

  const where = {
    ...(status ? { status: status as any } : {}),
  }

  const [jobs, total] = await Promise.all([
    prisma.job.findMany({
      where,
      include: {
        customerRecord: true,
        caller: { select: { id: true, name: true, email: true } },
        feedback: true,
      },
      orderBy: { assignedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.job.count({ where }),
  ])

  res.json({ jobs, total, page, pageSize })
})

/**
 * @openapi
 * /operator/jobs/{id}/approve:
 *   patch:
 *     tags: [Operator]
 *     summary: Approve a submitted job's feedback
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Job approved
 *       400:
 *         description: Job not in SUBMITTED status
 *       404:
 *         description: Job not found
 */
router.patch('/jobs/:id/approve', async (req: Request, res: Response) => {
  const idParam = req.params.id
  const id = Array.isArray(idParam) ? idParam[0] : idParam
  const job = await prisma.job.findUnique({ where: { id } })

  if (!job) {
    res.status(404).json({ error: 'Job not found' })
    return
  }
  if (job.status !== 'SUBMITTED') {
    res.status(400).json({ error: 'Job must be SUBMITTED to approve' })
    return
  }

  const updated = await prisma.job.update({
    where: { id: job.id },
    data: { status: 'APPROVED', reviewedAt: new Date() },
  })

  res.json({ job: updated })
})

const rejectSchema = z.object({ callerId: z.string().min(1) })

/**
 * @openapi
 * /operator/jobs/{id}/reject:
 *   patch:
 *     tags: [Operator]
 *     summary: Reject a submitted job's feedback and reassign it to a caller
 *     description: Discards the existing feedback and reopens the job for a fresh call attempt. No audit history is kept for the rejected feedback.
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
 *             required: [callerId]
 *             properties:
 *               callerId: { type: string }
 *     responses:
 *       200:
 *         description: Job reassigned
 *       400:
 *         description: Invalid body, or job not in SUBMITTED status
 *       404:
 *         description: Job or caller not found
 */
router.patch('/jobs/:id/reject', async (req: Request, res: Response) => {
  const parsed = rejectSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const idParam = req.params.id
  const id = Array.isArray(idParam) ? idParam[0] : idParam
  const job = await prisma.job.findUnique({ where: { id }, include: { feedback: true } })
  if (!job) {
    res.status(404).json({ error: 'Job not found' })
    return
  }
  if (job.status !== 'SUBMITTED') {
    res.status(400).json({ error: 'Job must be SUBMITTED to reject' })
    return
  }

  const caller = await prisma.user.findUnique({ where: { id: parsed.data.callerId } })
  if (!caller || caller.role !== 'CALLER') {
    res.status(404).json({ error: 'Caller not found' })
    return
  }

  if (job.feedback) {
    await prisma.feedback.delete({ where: { id: job.feedback.id } })
  }

  const updated = await prisma.job.update({
    where: { id: job.id },
    data: {
      callerId: caller.id,
      status: 'ASSIGNED',
      assignedAt: new Date(),
      submittedAt: null,
      reviewedAt: new Date(), // tracks when Operator acted on it, even though it's not "approved"
    },
  })

  res.json({ job: updated })
})


export default router