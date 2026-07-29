import { Router, Request, Response } from 'express'
import { authenticate } from '../middleware/authenticate'
import { requireSession } from '../middleware/requireSession'
import { signSession, SESSION_COOKIE_NAME, sessionCookieOptions } from '../lib/session'

const authRoutes = Router()

/**
 * @openapi
 * /auth/verify:
 *   post:
 *     tags: [Auth]
 *     summary: Verify Firebase ID token, resolve role, and start a session
 *     description: Verifies the Firebase ID token in the Authorization header, looks up the user, and issues an httpOnly session cookie for subsequent requests.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Session started, returns the authenticated user
 *       401:
 *         description: Invalid or expired token
 *       403:
 *         description: Email not pre-approved or account inactive
 */
authRoutes.post('/verify', authenticate, (req: Request, res: Response) => {
  const sessionToken = signSession({
    id: req.user!.id,
    email: req.user!.email,
    role: req.user!.role,
  })

  res.cookie(SESSION_COOKIE_NAME, sessionToken, sessionCookieOptions)
  res.json({ user: req.user })
})

/**
 * @openapi
 * /auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Get the currently logged-in user from the session cookie
 *     security:
 *       - cookieAuth: []
 *     responses:
 *       200:
 *         description: The current session's user
 *       401:
 *         description: Not logged in
 */
authRoutes.get('/me', requireSession, (req: Request, res: Response) => {
  res.json({ user: req.user })
})

/**
 * @openapi
 * /auth/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Log out and clear the session cookie
 *     responses:
 *       200:
 *         description: Logged out
 */
authRoutes.post('/logout', (_req: Request, res: Response) => {
  res.clearCookie(SESSION_COOKIE_NAME, sessionCookieOptions)
  res.json({ message: 'Logged out' })
})

authRoutes.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' })
})

export default authRoutes