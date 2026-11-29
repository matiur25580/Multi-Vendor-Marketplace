const crypto = require('crypto');
const AuthRateLimit = require('../models/AuthRateLimit');

function bucketKey(scope, identifier, windowMs, now = Date.now()) {
  const bucket = Math.floor(now / windowMs);
  const digest = crypto.createHash('sha256').update(`${scope}:${identifier}:${bucket}`).digest('hex');
  return { key: digest, expiresAt: new Date((bucket + 1) * windowMs), retryAfter: Math.max(1, Math.ceil(((bucket + 1) * windowMs - now) / 1000)) };
}

function authRateLimit({ scope, maxRequests, windowMs = 15 * 60 * 1000 }) {
  if (!scope || !Number.isInteger(maxRequests) || maxRequests < 1 || !Number.isFinite(windowMs) || windowMs < 1000) {
    throw new Error('Invalid authentication rate-limit configuration.');
  }
  return async (req, res, next) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const identifiers = [`ip:${ip}`];
    if (email) identifiers.push(`email:${email}`);
    try {
      let retryAfter = 0;
      for (const identifier of identifiers) {
        const bucket = bucketKey(scope, identifier, windowMs);
        let record;
        try {
          record = await AuthRateLimit.findOneAndUpdate(
            { key: bucket.key },
            { $inc: { count: 1 }, $setOnInsert: { expiresAt: bucket.expiresAt } },
            { upsert: true, new: true, setDefaultsOnInsert: true }
          );
        } catch (error) {
          if (error?.code !== 11000) throw error;
          record = await AuthRateLimit.findOneAndUpdate(
            { key: bucket.key }, { $inc: { count: 1 } }, { new: true }
          );
        }
        if (!record || record.count > maxRequests) retryAfter = Math.max(retryAfter, bucket.retryAfter);
      }
      if (retryAfter) {
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({ msg: 'Too many authentication requests. Please try again later.' });
      }
      return next();
    } catch (error) {
      console.error('Authentication rate limiter unavailable:', error.message);
      return res.status(503).json({ msg: 'Authentication service temporarily unavailable. Please retry shortly.' });
    }
  };
}

module.exports = { authRateLimit, bucketKey };
