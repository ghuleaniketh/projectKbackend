import jwt from 'jsonwebtoken'

const SESSION_SECRET = process.env.SESSION_SECRET as string
const SESSION_EXPIRY = '7d' // how long a session stays valid

if (!SESSION_SECRET) {
  throw new Error('SESSION_SECRET is not set in .env')
}

export interface SessionPayload {
  id: string
  email: string
  role: string
}

export function signSession(payload: SessionPayload): string {
  return jwt.sign(payload, SESSION_SECRET, { expiresIn: SESSION_EXPIRY })
}

export function verifySession(token: string): SessionPayload {
  return jwt.verify(token, SESSION_SECRET) as SessionPayload
}

export const SESSION_COOKIE_NAME = 'callsync_session'

export const sessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' as const : 'lax' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000,
}