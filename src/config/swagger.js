/**
 * @file Swagger OpenAPI 3.0 Configuration
 * @description API documentation specifications, security schemes, and route discovery
 */

const path = require('path');
const swaggerJsdoc = require('swagger-jsdoc');
const config = require('./index');

const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: `${config.platform.name} API`,
      version: '1.0.0',
      description: 'Production-ready RESTful API for Multi-Vendor E-Commerce Platform with Seller Subscriptions, Razorpay payments, and Firebase authentication.',
      contact: {
        name: 'API Support',
        email: 'support@ecommerceplatform.com'
      },
      license: {
        name: 'MIT',
        url: 'https://opensource.org/licenses/MIT'
      }
    },
    servers: [
      {
        url: `${config.urls.backend}/api/v1`,
        description: 'Current Environment Server'
      },
      {
        url: 'http://localhost:5000/api/v1',
        description: 'Local Development Server'
      }
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Provide your JWT bearer token in format: Bearer <token>'
        },
        FirebaseAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: 'Provide your Firebase ID token in header: Bearer <firebase_id_token>'
        }
      },
      responses: {
        UnauthorizedError: {
          description: 'Access token is missing or invalid',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  success: { type: 'boolean', example: false },
                  message: { type: 'string', example: 'Unauthorized access' },
                  code: { type: 'string', example: 'UNAUTHORIZED' },
                  errors: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          }
        },
        ForbiddenError: {
          description: 'Permission denied or subscription tier limitation',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  success: { type: 'boolean', example: false },
                  message: { type: 'string', example: 'Forbidden access' },
                  code: { type: 'string', example: 'FORBIDDEN' },
                  errors: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          }
        },
        NotFoundError: {
          description: 'Resource not found',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  success: { type: 'boolean', example: false },
                  message: { type: 'string', example: 'Resource not found' },
                  code: { type: 'string', example: 'NOT_FOUND' },
                  errors: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          }
        }
      }
    }
  },
  apis: [
    path.join(__dirname, '../routes/*.js'),
    path.join(__dirname, '../routes/**/*.js'),
    path.join(__dirname, '../docs/*.yaml')
  ]
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);

module.exports = swaggerSpec;
