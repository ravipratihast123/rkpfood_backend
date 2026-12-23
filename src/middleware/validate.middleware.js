const ApiResponse = require('../utils/apiResponse');

/**
 * Validate request data against a Joi schema
 * Handles both:
 * 1. Direct Joi object schema (validates req.body)
 * 2. Object with { body, query, params } keys
 * @param {Object} schema - Joi schema or container object
 */
const validate = (schema) => {
  return (req, res, next) => {
    if (!schema) return next();

    const validationErrors = [];

    // Case 1: Direct Joi schema (applies to req.body)
    if (typeof schema.validate === 'function') {
      const { error, value } = schema.validate(req.body || {}, {
        abortEarly: false,
        stripUnknown: true
      });
      if (error) {
        error.details.forEach((detail) => {
          validationErrors.push({
            field: detail.path.join('.'),
            message: detail.message.replace(/"/g, '')
          });
        });
      } else {
        req.body = value;
      }
    } else {
      // Case 2: Schema wrapper with body / query / params keys
      ['body', 'query', 'params'].forEach((source) => {
        if (schema[source] && typeof schema[source].validate === 'function') {
          const { error, value } = schema[source].validate(req[source] || {}, {
            abortEarly: false,
            allowUnknown: source === 'query',
            stripUnknown: true
          });
          if (error) {
            error.details.forEach((detail) => {
              validationErrors.push({
                field: detail.path.join('.'),
                message: detail.message.replace(/"/g, '')
              });
            });
          } else {
            req[source] = value;
          }
        }
      });
    }

    if (validationErrors.length > 0) {
      return ApiResponse.error(
        res,
        'Validation failed. Please check your input.',
        422,
        'VALIDATION_ERROR',
        validationErrors
      );
    }

    next();
  };
};

module.exports = validate;
