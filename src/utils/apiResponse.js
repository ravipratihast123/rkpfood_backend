/**
 * @file Standardized API Response Handler
 * @description Provides consistent JSON response formatting for success and error states
 */

class ApiResponse {
  /**
   * Send a standardized success response
   * @param {import('express').Response} res - Express response object
   * @param {string} message - Descriptive success message
   * @param {Object|Array} [data={}] - Response payload
   * @param {number} [statusCode=200] - HTTP status code
   * @param {Object} [pagination=null] - Optional pagination metadata
   * @returns {import('express').Response}
   */
  static success(res, message = 'Success', data = {}, statusCode = 200, pagination = null) {
    const payload = {
      success: true,
      message,
      data: data !== null && data !== undefined ? data : {}
    };

    if (pagination !== null && pagination !== undefined) {
      payload.pagination = pagination;
    }

    return res.status(statusCode).json(payload);
  }

  /**
   * Send a standardized error response
   * @param {import('express').Response} res - Express response object
   * @param {string} message - Descriptive error message
   * @param {number} [statusCode=500] - HTTP status code
   * @param {string} [code='INTERNAL_SERVER_ERROR'] - Machine-readable error code
   * @param {Array<any>} [errors=[]] - Array of specific error details or validation errors
   * @returns {import('express').Response}
   */
  static error(res, message = 'An error occurred', statusCode = 500, code = 'INTERNAL_SERVER_ERROR', errors = []) {
    return res.status(statusCode).json({
      success: false,
      message,
      code,
      errors: Array.isArray(errors) ? errors : [errors]
    });
  }
}

module.exports = ApiResponse;
