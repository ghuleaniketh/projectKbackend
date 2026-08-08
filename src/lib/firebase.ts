import { initializeApp, cert } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import dotenv from 'dotenv'

dotenv.config()

const hasFirebaseConfig = process.env.FIREBASE_PROJECT_ID &&
  process.env.FIREBASE_CLIENT_EMAIL &&
  process.env.FIREBASE_PRIVATE_KEY

const privateKey = process.env.FIREBASE_PRIVATE_KEY
  ?.replace(/^"|"$/g, "") // Remove surrounding quotes
  .replace(/\\n/g, "\n");  // Convert \n into actual newlines


let auth: ReturnType<typeof getAuth> | undefined
if (hasFirebaseConfig) {
  const app = initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: privateKey,
    }),
  })
  auth = getAuth(app)
} else {
  console.warn('Firebase credentials not set — auth endpoints will be unavailable')
}

export { auth }
export default auth
