import swaggerUi from 'swagger-ui-express'
import { swaggerSpec } from './lib/swagger'
import express from 'express'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import dotenv from 'dotenv'
import authRoutes from './routes/auth'
import adminRoutes from './routes/admin'
import clientRoutes from './routes/client'
import operatorRoutes from './routes/operator'
import callerRoutes from './routes/caller'

dotenv.config()

const app = express()

// FRONTEND_URL must be set correctly per environment (localhost in dev,
// the real deployed frontend domain in production) — hardcoding this
// breaks CORS the moment the frontend isn't on localhost anymore.
app.use(cors({ origin: process.env.FRONTEND_URL, credentials: true }))
app.use(express.json())
app.use(cookieParser())
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec))

app.use('/api/auth', authRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/client', clientRoutes)
app.use('/api/operator', operatorRoutes)
app.use('/api/caller', callerRoutes)

/**
 * @openapi
 * /health:
 *   get:
 *     tags: [Health]
 *     summary: Health check
 *     responses:
 *       200:
 *         description: Server is healthy
 */
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))

const PORT = process.env.PORT || 5000
app.listen(PORT, () => console.log(`CallSync backend running on port ${PORT}`))