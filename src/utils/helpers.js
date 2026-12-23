/**
 * @file Application Helper Functions
 * @description Common utility functions for formatting, ID generation, date arithmetic, and slugs
 */

const crypto = require('crypto');
const slugify = require('slugify');

/**
 * Generate a unique order identifier
 * Format: ORD-YYYYMMDD-XXXXXX
 * @returns {string} Unique order ID
 */
const generateOrderId = () => {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();

  return `ORD-${year}${month}${day}-${randomSuffix}`;
};

/**
 * Generate a unique invoice number
 * Format: INV-YYYYMMDD-XXXXXX
 * @returns {string} Unique invoice number
 */
const generateInvoiceNumber = () => {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();

  return `INV-${year}${month}${day}-${randomSuffix}`;
};

/**
 * Generate a clean URL-friendly slug
 * @param {string} text - Input text
 * @returns {string} Slugified string
 */
const generateSlug = (text) => {
  if (!text || typeof text !== 'string') return '';
  return slugify(text, {
    lower: true,
    strict: true,
    trim: true,
    remove: /[*+~.()'"!:@]/g
  });
};

/**
 * Calculate pagination metadata
 * @param {number} page - Current page (1-based)
 * @param {number} limit - Items per page
 * @param {number} total - Total records count
 * @returns {Object} Pagination details
 */
const calculatePagination = (page, limit, total) => {
  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const parsedLimit = Math.max(1, parseInt(limit, 10) || 20);
  const totalCount = Math.max(0, parseInt(total, 10) || 0);
  const totalPages = Math.ceil(totalCount / parsedLimit) || 1;

  return {
    page: parsedPage,
    limit: parsedLimit,
    total: totalCount,
    totalPages,
    hasNextPage: parsedPage < totalPages,
    hasPreviousPage: parsedPage > 1
  };
};

/**
 * Format currency from paise to display string
 * @param {number} amountInPaise - Amount in smallest currency unit (paise)
 * @param {string} [currency='INR'] - Currency code
 * @returns {string} Formatted currency string
 */
const formatCurrency = (amountInPaise, currency = 'INR') => {
  const rupees = (Number(amountInPaise || 0) / 100).toFixed(2);
  if (currency === 'INR') {
    return `₹${Number(rupees).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${currency} ${rupees}`;
};

/**
 * Generate a cryptographically secure random string
 * @param {number} [length=32] - String length
 * @param {string} [type='alphanumeric'] - 'alphanumeric', 'hex', 'numeric'
 * @returns {string} Random string
 */
const generateRandomString = (length = 32, type = 'alphanumeric') => {
  if (type === 'hex') {
    return crypto.randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);
  }

  if (type === 'numeric') {
    let result = '';
    const bytes = crypto.randomBytes(length);
    for (let i = 0; i < length; i++) {
      result += bytes[i] % 10;
    }
    return result;
  }

  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += charset[bytes[i] % charset.length];
  }
  return result;
};

/**
 * Calculate difference between two dates in UTC
 * @param {Date|string|number} startDate
 * @param {Date|string|number} endDate
 * @param {string} [unit='days'] - 'days', 'hours', 'minutes', 'seconds'
 * @returns {number} Difference in specified units
 */
const calculateDateDiff = (startDate, endDate, unit = 'days') => {
  const start = new Date(startDate).getTime();
  const end = new Date(endDate).getTime();
  const diffMs = end - start;

  switch (unit) {
    case 'seconds':
      return Math.floor(diffMs / 1000);
    case 'minutes':
      return Math.floor(diffMs / (1000 * 60));
    case 'hours':
      return Math.floor(diffMs / (1000 * 60 * 60));
    case 'days':
    default:
      return Math.floor(diffMs / (1000 * 60 * 60 * 24));
  }
};

/**
 * Add specified number of months to a date in UTC
 * @param {Date|string|number} date - Starting date
 * @param {number} months - Number of months to add
 * @returns {Date} New UTC Date
 */
const addMonths = (date, months) => {
  const result = new Date(date);
  const currentMonth = result.getUTCMonth();
  result.setUTCMonth(currentMonth + Number(months));
  return result;
};

/**
 * Add specified number of years to a date in UTC
 * @param {Date|string|number} date - Starting date
 * @param {number} years - Number of years to add
 * @returns {Date} New UTC Date
 */
const addYears = (date, years) => {
  const result = new Date(date);
  const currentYear = result.getUTCFullYear();
  result.setUTCFullYear(currentYear + Number(years));
  return result;
};

module.exports = {
  generateOrderId,
  generateInvoiceNumber,
  generateSlug,
  calculatePagination,
  formatCurrency,
  generateRandomString,
  calculateDateDiff,
  addMonths,
  addYears
};
