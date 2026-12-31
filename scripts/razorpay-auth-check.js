/**
 * Safe Razorpay authentication check.
 * Prints diagnostics only. Never prints the key secret.
 * Usage: npm run razorpay:check
 */
const { testRazorpayAuthentication } = require('../src/config/razorpay');

(async () => {
  const result = await testRazorpayAuthentication();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
})();
