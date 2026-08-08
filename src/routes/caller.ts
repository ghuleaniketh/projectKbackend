import { Router, Request, Response } from 'express'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { requireSession } from '../middleware/requireSession'
import { requireRole } from '../middleware/requireRole'
import { prisma } from '../lib/prisma'

const router = Router()

// All caller routes require a valid session + CALLER role
router.use(requireSession, requireRole('CALLER'))

/**
 * @openapi
 * /caller/dashboard:
 *   get:
 *     tags: [Caller]
 *     summary: Caller dashboard stats
 *     responses:
 *       200:
 *         description: Job stats for the logged-in caller
 */
router.get('/dashboard', async (req: Request, res: Response) => {
  const callerId = req.user!.id

  const [assigned, inProgress, submitted, approved] = await Promise.all([
    prisma.job.count({ where: { callerId, status: 'ASSIGNED' } }),
    prisma.job.count({ where: { callerId, status: 'IN_PROGRESS' } }),
    prisma.job.count({ where: { callerId, status: 'SUBMITTED' } }),
    prisma.job.count({ where: { callerId, status: 'APPROVED' } }),
  ])

  res.json({ assigned, inProgress, awaitingReview: submitted, completed: approved })
})

/**
 * @openapi
 * /caller/jobs:
 *   get:
 *     tags: [Caller]
 *     summary: List jobs assigned to the logged-in caller
 *     description: Defaults to active jobs (ASSIGNED/IN_PROGRESS) unless a status filter is given.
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
  const callerId = req.user!.id
  const page = parseInt((req.query.page as string) || '1', 10)
  const pageSize = 20
  const status = req.query.status as string | undefined

  const where = {
    callerId,
    status: (status as any) ?? { in: ['ASSIGNED', 'IN_PROGRESS'] },
  }

  const [jobs, total] = await Promise.all([
    prisma.job.findMany({
      where,
      include: { customerRecord: { include: { client: true } } },
      orderBy: { assignedAt: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.job.count({ where }),
  ])

  res.json({ jobs, total, page, pageSize })
})

/**
 * @openapi
 * /caller/jobs/{id}:
 *   get:
 *     tags: [Caller]
 *     summary: Get a single job's detail
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Job detail
 *       403:
 *         description: Not assigned to this caller
 *       404:
 *         description: Job not found
 */
router.get('/jobs/:id', async (req: Request, res: Response) => {
  const jobId = req.params.id as string
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    include: { customerRecord: { include: { client: true } }, feedback: true },
  })

  if (!job) {
    res.status(404).json({ error: 'Job not found' })
    return
  }
  if (job.callerId !== req.user!.id) {
    res.status(403).json({ error: 'This job is not assigned to you' })
    return
  }

  res.json({ job })
})

/**
 * @openapi
 * /caller/jobs/{id}/start:
 *   patch:
 *     tags: [Caller]
 *     summary: Mark a job as in progress (call started)
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Job marked in progress
 *       400:
 *         description: Job not in a startable state
 *       403:
 *         description: Not assigned to this caller
 *       404:
 *         description: Job not found
 */
router.patch('/jobs/:id/start', async (req: Request, res: Response) => {
  const job = await prisma.job.findUnique({ where: { id: String(req.params.id) } })

  if (!job) {
    res.status(404).json({ error: 'Job not found' })
    return
  }
  if (job.callerId !== req.user!.id) {
    res.status(403).json({ error: 'This job is not assigned to you' })
    return
  }
  if (job.status !== 'ASSIGNED') {
    res.status(400).json({ error: 'Job must be ASSIGNED to start a call' })
    return
  }

  const updated = await prisma.job.update({
    where: { id: job.id },
    data: { status: 'IN_PROGRESS' },
  })

  res.json({ job: updated })
})

const feedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comments: z.string().optional(),
})

/**
 * @openapi
 * /caller/jobs/{id}/feedback:
 *   post:
 *     tags: [Caller]
 *     summary: Submit feedback for a completed call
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
 *             required: [rating]
 *             properties:
 *               rating: { type: integer, minimum: 1, maximum: 5 }
 *               comments: { type: string }
 *     responses:
 *       201:
 *         description: Feedback submitted, job moved to SUBMITTED
 *       400:
 *         description: Invalid body, or job not in a submittable state
 *       403:
 *         description: Not assigned to this caller
 *       404:
 *         description: Job not found
 */
router.post('/jobs/:id/feedback', async (req: Request, res: Response) => {
  const parsed = feedbackSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body', details: parsed.error.flatten() })
    return
  }

  const job = await prisma.job.findUnique({ where: { id: Array.isArray(req.params.id) ? req.params.id[0] : req.params.id }, include: { feedback: true } })

  if (!job) {
    res.status(404).json({ error: 'Job not found' })
    return
  }
  if (job.callerId !== req.user!.id) {
    res.status(403).json({ error: 'This job is not assigned to you' })
    return
  }
  if (!['ASSIGNED', 'IN_PROGRESS'].includes(job.status)) {
    res.status(400).json({ error: 'Job is not in a state that accepts feedback' })
    return
  }
  if (job.feedback) {
    res.status(400).json({ error: 'Feedback has already been submitted for this job' })
    return
  }

  const feedback = await prisma.feedback.create({
    data: {
      jobId: job.id,
      rating: parsed.data.rating,
      comments: parsed.data.comments,
    },
  })

  const updatedJob = await prisma.job.update({
    where: { id: job.id },
    data: { status: 'SUBMITTED', submittedAt: new Date() },
  })

  res.status(201).json({ job: updatedJob, feedback })
})

/**
 * @openapi
 * /caller/completed:
 *   get:
 *     tags: [Caller]
 *     summary: List the caller's completed (submitted or reviewed) jobs
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Paginated completed job list
 */
router.get('/completed', async (req: Request, res: Response) => {
  const callerId = req.user!.id
  const page = parseInt((req.query.page as string) || '1', 10)
  const pageSize = 20

  const where = { callerId, status: { in: ['SUBMITTED', 'APPROVED'] as any } }

  const [jobs, total] = await Promise.all([
    prisma.job.findMany({
      where,
      include: { customerRecord: true, feedback: true },
      orderBy: { submittedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.job.count({ where }),
  ])

  res.json({ jobs, total, page, pageSize })
})

export default router