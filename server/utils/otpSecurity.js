const crypto = require('crypto');

const OTP_LENGTH = 6;
const OTP_MAX_ATTEMPTS = 5;

function createOtpHash(otp, secret = process.env.JWT_SECRET) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('A JWT_SECRET of at least 32 characters is required to protect OTP values.');
  }
  if (typeof otp !== 'string' || !new RegExp(`^[0-9]{${OTP_LENGTH}}$`).test(otp)) {
    throw new Error('OTP must contain exactly six digits.');
  }
  return crypto.createHmac('sha256', secret).update(otp).digest('hex');
}

function otpHashMatches(otp, storedHash, secret = process.env.JWT_SECRET) {
  if (typeof storedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  let candidate;
  try { candidate = createOtpHash(otp, secret); } catch { return false; }
  const expectedBuffer = Buffer.from(storedHash, 'hex');
  const candidateBuffer = Buffer.from(candidate, 'hex');
  return expectedBuffer.length === candidateBuffer.length && crypto.timingSafeEqual(expectedBuffer, candidateBuffer);
}

module.exports = { OTP_LENGTH, OTP_MAX_ATTEMPTS, createOtpHash, otpHashMatches };
