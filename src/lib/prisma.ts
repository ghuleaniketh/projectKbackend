import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma-client/client'
import dotenv from 'dotenv'

dotenv.config()

let adapter
try{
    adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! })
    console.log('PrismaPg adapter initialized successfully')
}catch (error) {
    console.error('Error initializing PrismaPg adapter:', error)
    throw error
}

export const prisma = new PrismaClient({ adapter })
