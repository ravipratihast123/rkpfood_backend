/**
 * @file Custom API Error Class
 * @description Standardized operational error class with HTTP status codes and error taxonomy
 */

class ApiError extends Error {
  /**
   * @param {number} statusCode - HTTP status code
   * @param {string} message - Error description
   * @param {string} [code='INTERNAL_SERVER_ERROR'] - Machine-readable error code
   * @param {Array<any>} [errors=[]] - Specific error details
   * @param {boolean} [isOperational=true] - Distinguishes operational errors from programmer errors
   * @param {string} [stack=''] - Custom stack trace
   */
  constructor(
    statusCode = 500,
    message = 'Internal Server Error',
    code = 'INTERNAL_SERVER_ERROR',
    errors = [],
    isOperational = true,
    stack = ''
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.errors = Array.isArray(errors) ? errors : [errors];
    this.isOperational = isOperational;

    if (stack) {
      this.stack = stack;
    } else {
      Error.captureStackTrace(this, this.constructor);
    }
  }

  /**
   * 400 Bad Request
   */
  static badRequest(message = 'Bad Request', errors = [], code = 'BAD_REQUEST') {
    return new ApiError(400, message, code, errors);
  }

  /**
   * 401 Unauthorized
   */
  static unauthorized(message = 'Unauthorized access', code = 'UNAUTHORIZED') {
    return new ApiError(401, message, code);
  }

  /**
   * 403 Forbidden
   */
  static forbidden(message = 'Forbidden access', code = 'FORBIDDEN') {
    return new ApiError(403, message, code);
  }

  /**
   * 404 Not Found
   */
  static notFound(message = 'Resource not found', code = 'NOT_FOUND') {
    return new ApiError(404, message, code);
  }

  /**
   * 409 Conflict
   */
  static conflict(message = 'Resource already exists', code = 'CONFLICT') {
    return new ApiError(409, message, code);
  }

  /**
   * 422 Unprocessable Entity
   */
  static unprocessableEntity(message = 'Validation failed', errors = [], code = 'VALIDATION_ERROR') {
    return new ApiError(422, message, code, errors);
  }

  /**
   * 429 Too Many Requests
   */
  static tooManyRequests(message = 'Too many requests, please try again later', code = 'TOO_MANY_REQUESTS') {
    return new ApiError(429, message, code);
  }

  /**
   * 500 Internal Server Error
   */
  static internal(message = 'Internal server error', code = 'INTERNAL_SERVER_ERROR') {
    return new ApiError(500, message, code, [], false);
  }
}

module.exports = ApiError;
