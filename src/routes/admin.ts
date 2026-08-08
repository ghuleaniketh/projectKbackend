import { Router, Request, Response } from 'express'
import { requireSession } from '../middleware/requireSession'
import { requireRole } from '../middleware/requireRole'
import { prisma } from '../lib/prisma'

const router = Router()

// All admin routes require a valid session + SUPER_ADMIN role
router.use(requireSession, requireRole('SUPER_ADMIN'))

function getRangeStart(range: string): Date {
  const now = new Date()
  if (range === 'day') return new Date(now.setDate(now.getDate() - 1))
  if (range === 'month') return new Date(now.setMonth(now.getMonth() - 1))
  return new Date(now.setDate(now.getDate() - 7)) // default: week
}

/**
 * @openapi
 * /admin/dashboard:
 *   get:
 *     tags: [Admin]
 *     summary: Super Admin dashboard stats
 *     parameters:
 *       - in: query
 *         name: range
 *         schema:
 *           type: string
 *           enum: [day, week, month]
 *     responses:
 *       200:
 *         description: Dashboard stats and chart data
 */
router.get('/dashboard', async (req: Request, res: Response) => {
  const range = (req.query.range as string) || 'week'
  const since = getRangeStart(range)

  const jobs = await prisma.job.findMany({
    where: { assignedAt: { gte: since } },
  })

  const counts = {
    total: jobs.length,
    completed: jobs.filter((j) => j.status === 'APPROVED').length,
    pending: jobs.filter((j) => j.status === 'ASSIGNED' || j.status === 'IN_PROGRESS').length,
    failed: jobs.filter((j) => j.status === 'REASSIGNED').length,
  }

  const barMap: Record<string, number> = {}
  for (const job of jobs) {
    const day = job.assignedAt.toISOString().slice(0, 10)
    barMap[day] = (barMap[day] || 0) + 1
  }
  const barChart = Object.entries(barMap).map(([date, count]) => ({ date, count }))

  const donutMap: Record<string, number> = {}
  for (const job of jobs) {
    donutMap[job.status] = (donutMap[job.status] || 0) + 1
  }
  const donutChart = Object.entries(donutMap).map(([status, count]) => ({ status, count }))

  res.json({ counts, barChart, donutChart })
})

/**
 * @openapi
 * /admin/jobs:
 *   get:
 *     tags: [Admin]
 *     summary: List all jobs
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *       - in: query
 *         name: search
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
  const search = req.query.search as string | undefined

  const where = {
    ...(status ? { status: status as any } : {}),
    ...(search
      ? { customerRecord: { customerName: { contains: search, mode: 'insensitive' as const } } }
      : {}),
  }

  const [jobs, total] = await Promise.all([
    prisma.job.findMany({
      where,
      include: { customerRecord: true, caller: true, operator: true, feedback: true },
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { assignedAt: 'desc' },
    }),
    prisma.job.count({ where }),
  ])

  res.json({ jobs, total, page, pageSize })
})

/**
 * @openapi
 * /admin/reports:
 *   get:
 *     tags: [Admin]
 *     summary: Reports summary and time series (completed vs submitted)
 *     parameters:
 *       - in: query
 *         name: range
 *         schema:
 *           type: string
 *           enum: [day, week, month]
 *     responses:
 *       200:
 *         description: Report stats and a completed-vs-submitted time series
 */
router.get('/reports', async (req: Request, res: Response) => {
  const range = (req.query.range as string) || 'week'
  const since = getRangeStart(range)

  const jobs = await prisma.job.findMany({
    where: { assignedAt: { gte: since } },
  })

  type DayCounts = { completed: number; submitted: number }
  const seriesMap: Record<string, DayCounts> = {}

  const bump = (day: string, key: keyof DayCounts) => {
    if (!seriesMap[day]) seriesMap[day] = { completed: 0, submitted: 0 }
    seriesMap[day][key]++
  }

  for (const job of jobs) {
    if (job.submittedAt) {
      bump(job.submittedAt.toISOString().slice(0, 10), 'submitted')
    }
    if (job.status === 'APPROVED' && job.reviewedAt) {
      bump(job.reviewedAt.toISOString().slice(0, 10), 'completed')
    }
  }

  const timeSeries = Object.entries(seriesMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, ...counts }))

  const totalCompleted = jobs.filter((j) => j.status === 'APPROVED').length
  const totalSubmitted = jobs.filter((j) => j.submittedAt !== null).length
  const daysInRange = range === 'day' ? 1 : range === 'month' ? 30 : 7
  const avgPerDay = Number((totalCompleted / daysInRange).toFixed(2))

  res.json({
    stats: { totalCompleted, totalSubmitted, avgPerDay },
    timeSeries,
  })
})

/**
 * @openapi
 * /admin/clients:
 *   get:
 *     tags: [Admin]
 *     summary: List all clients
 *     responses:
 *       200:
 *         description: Client list with business info and record counts
 */
router.get('/clients', async (_req: Request, res: Response) => {
  const clients = await prisma.clientProfile.findMany({
    include: {
      user: true,
      _count: { select: { customerRecords: true } },
    },
    orderBy: { createdAt: 'desc' },
  })

  res.json({ clients })
})

/**
 * @openapi
 * /admin/members:
 *   get:
 *     tags: [Admin]
 *     summary: List all members (users of every role)
 *     description: >
 *       Returns every user regardless of role, with their active status and
 *       (for CLIENT users) their business info and customer-record count.
 *       Intended for the Super Admin Members page, which does role filtering
 *       and search client-side.
 *     responses:
 *       200:
 *         description: Flat list of all members with role and status
 */
router.get('/members', async (_req: Request, res: Response) => {
  const users = await prisma.user.findMany({
    include: {
      clientProfile: {
        include: { _count: { select: { customerRecords: true } } },
      },
    },
    orderBy: { createdAt: 'desc' },
  })

  // Flatten to a shape the Members table can render directly. Business fields
  // are only present for CLIENT users; everything else gets nulls.
  const members = users.map((u) => ({
    id: u.id,
    name: u.name ?? null,
    email: u.email,
    role: u.role,
    active: u.active,
    createdAt: u.createdAt,
    businessName: u.clientProfile?.businessName ?? null,
    businessType: u.clientProfile?.businessType ?? null,
    recordCount: u.clientProfile?._count.customerRecords ?? 0,
  }))

  res.json({ members })
})

/**
 * @openapi
 * /admin/users:
 *   post:
 *     tags: [Admin]
 *     summary: Add a new employee or client
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, role]
 *             properties:
 *               email: { type: string }
 *               role: { type: string, enum: [OPERATOR, CALLER, CLIENT] }
 *               name: { type: string }
 *               businessName: { type: string }
 *               businessType: { type: string, enum: [HOTEL, RESTAURANT, PHARMACY, OTHER] }
 *     responses:
 *       201:
 *         description: User created
 *       400:
 *         description: Invalid request
 */
router.post('/users', async (req: Request, res: Response) => {
  const { email, role, name, businessName, businessType } = req.body

  if (!email || !role) {
    res.status(400).json({ error: 'email and role are required' })
    return
  }

  if (role === 'CLIENT' && (!businessName || !businessType)) {
    res.status(400).json({ error: 'businessName and businessType are required for CLIENT role' })
    return
  }

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    res.status(400).json({ error: 'A user with this email already exists' })
    return
  }

  const newUser = await prisma.user.create({
    data: {
      email,
      role,
      name,
      createdById: req.user!.id,
      ...(role === 'CLIENT'
        ? { clientProfile: { create: { businessName, businessType } } }
        : {}),
    },
    include: { clientProfile: true },
  })

  res.status(201).json({ user: newUser })
})

/**
 * @openapi
 * /admin/users/{id}/status:
 *   patch:
 *     tags: [Admin]
 *     summary: Toggle a user's active status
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
 *             required: [active]
 *             properties:
 *               active: { type: boolean }
 *     responses:
 *       200:
 *         description: Updated user
 *       404:
 *         description: User not found
 */
router.patch('/users/:id/status', async (req: Request, res: Response) => {
  const idParam = req.params.id
  const id = Array.isArray(idParam) ? idParam[0] : idParam
  if (!id) {
    res.status(400).json({ error: 'Invalid user id' })
    return
  }
  const { active } = req.body

  if (typeof active !== 'boolean') {
    res.status(400).json({ error: 'active must be a boolean' })
    return
  }

  try {
    const updated = await prisma.user.update({
      where: { id },
      data: { active },
    })
    res.json({ user: updated })
  } catch {
    res.status(404).json({ error: 'User not found' })
  }
})

export default router