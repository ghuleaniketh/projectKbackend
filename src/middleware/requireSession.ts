import { Request, Response, NextFunction } from 'express'
import { verifySession, SESSION_COOKIE_NAME } from '../lib/session'
import { prisma } from '../lib/prisma'

/**
 * Protects routes using our own session cookie (issued after Firebase login).
 * Use this on every route EXCEPT /api/auth/verify, which uses Firebase token
 * verification directly since that's the one place a session doesn't exist yet.
 */
export async function requireSession(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE_NAME]

  if (!token) {
    res.status(401).json({ error: 'Not logged in' })
    return
  }

  try {
    const payload = verifySession(token)

    // Re-check the user still exists and is active — a session can be valid
    // for up to 7 days, but Super Admin may deactivate someone in the meantime.
    const user = await prisma.user.findUnique({ where: { id: payload.id } })

    if (!user || !user.active) {
      res.status(403).json({ error: 'Account is inactive or no longer exists' })
      return
    }

    req.user = { id: user.id, email: user.email, role: user.role }
    next()
  } catch {
    res.status(401).json({ error: 'Session expired or invalid, please log in again' })
  }
}