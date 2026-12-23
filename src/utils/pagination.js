/**
 * @file Pagination Utility
 * @description Helper functions for parsing request pagination parameters and building metadata
 */

const { calculatePagination } = require('./helpers');

/**
 * Extract and sanitize pagination query parameters
 * @param {import('express').Request|Object} query - Express req or req.query
 * @param {number} [defaultLimit=20]
 * @param {number} [maxLimit=100]
 * @returns {{ page: number, limit: number, skip: number }}
 */
const getPagination = (query = {}, defaultLimit = 20, maxLimit = 100) => {
  const params = query.query ? query.query : query;
  const page = Math.max(1, parseInt(params.page, 10) || 1);
  const rawLimit = parseInt(params.limit, 10) || defaultLimit;
  const limit = Math.max(1, Math.min(maxLimit, rawLimit));
  const skip = (page - 1) * limit;

  return { page, limit, skip };
};

module.exports = {
  getPagination,
  calculatePagination
};
