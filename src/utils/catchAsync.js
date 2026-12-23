/**
 * @file Async Controller Wrapper
 * @description Catches unhandled promise rejections in Express controllers and forwards them to next()
 */

/**
 * Wraps an asynchronous middleware/controller function
 * @param {Function} fn - Asynchronous express middleware or route handler
 * @returns {import('express').RequestHandler}
 */
const catchAsync = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = catchAsync;
