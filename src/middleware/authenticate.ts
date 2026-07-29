import { Request, Response, NextFunction } from 'express'
import { auth } from '../lib/firebase'
import { prisma } from '../lib/prisma'

/**
 * Verifies a Firebase ID token directly. Used ONLY on /api/auth/verify —
 * the one moment a session cookie doesn't exist yet. Every other protected
 * route should use requireSession instead.
 */
export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!auth) {
    res.status(500).json({ error: 'Authentication not configured' })
    return
  }

  const authHeader = req.headers.authorization

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' })
    return
  }

  const idToken = authHeader.split(' ')[1]

  try {
    const decodedToken = await auth.verifyIdToken(idToken)

    if (!decodedToken.email) {
      res.status(400).json({ error: 'Token does not contain an email' })
      return
    }

    const user = await prisma.user.findUnique({
      where: { email: decodedToken.email },
    })

    if (!user) {
      res.status(403).json({
        error: 'Email is not pre-approved. Contact your administrator.',
      })
      return
    }

    if (!user.active) {
      res.status(403).json({
        error: 'Your account has been deactivated. Contact your administrator.',
      })
      return
    }

    req.user = { id: user.id, email: user.email, role: user.role }
    next()
  } catch (err) {
    console.error('Authentication error:', err)
    res.status(401).json({ error: 'Invalid or expired authentication token' })
  }
}