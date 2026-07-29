import swaggerJsdoc from 'swagger-jsdoc'

const options: swaggerJsdoc.Options = {
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'CallSync API',
      version: '1.0.0',
      description: 'API for the CallSync customer feedback platform',
    },
    servers: [{ url: '/api', description: 'API base path' }],
    tags: [
      { name: 'Health', description: 'Server health checks' },
      { name: 'Auth', description: 'Authentication and user verification routes' },
      { name: 'Admin', description: 'Super Admin routes' },
      { name: 'Client', description: 'Client (business) routes — customer record upload and feedback' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'Firebase ID Token',
        },
      },
      schemas: {
        AuthUser: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'user_123' },
            email: { type: 'string', example: 'user@example.com' },
            role: {
              type: 'string',
              enum: ['SUPER_ADMIN', 'OPERATOR', 'CALLER', 'CLIENT'],
              example: 'CLIENT',
            },
          },
        },
        AuthResponse: {
          type: 'object',
          properties: {
            user: { $ref: '#/components/schemas/AuthUser' },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }],
  },
  apis: ['./src/**/*.ts'],
}

export const swaggerSpec = swaggerJsdoc(options)