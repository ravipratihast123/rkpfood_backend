const crypto = require('crypto');
const config = require('../config');

const getKey = () => crypto
  .createHash('sha256')
  .update(String(config.jwt.secret || 'delivery-otp-dev-secret'))
  .digest();

/** Encrypt the active delivery OTP for customer display only while arrived. */
const encryptDeliveryOtp = (subOrderId, otp) => {
  if (!otp) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  cipher.setAAD(Buffer.from(String(subOrderId)));
  const encrypted = Buffer.concat([cipher.update(String(otp), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
};

/** Decrypt the active OTP. Returns null on missing/invalid data. */
const decryptDeliveryOtp = (subOrderId, payload) => {
  if (!payload || typeof payload !== 'string') return null;
  try {
    const [ivB64, tagB64, dataB64] = payload.split('.');
    if (!ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getKey(),
      Buffer.from(ivB64, 'base64')
    );
    decipher.setAAD(Buffer.from(String(subOrderId)));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final()
    ]).toString('utf8');
  } catch (_) {
    return null;
  }
};

module.exports = { encryptDeliveryOtp, decryptDeliveryOtp };
