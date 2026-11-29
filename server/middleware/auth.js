const jwt = require('jsonwebtoken');
const User = require('../models/User');

async function protect(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ msg: 'No token' });
  }
  try {
    const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    if (!payload || !payload.id || !payload.role) {
      return res.status(401).json({ msg: 'Invalid token' });
    }

    // Re-check mutable account security state instead of trusting a role snapshot
    // embedded in a seven-day JWT for the full lifetime of that token.
    const user = await User.findById(payload.id).select('_id role isBlocked isVerified');
    if (!user) return res.status(401).json({ msg: 'Account no longer exists' });
    if (user.isBlocked) return res.status(403).json({ msg: 'Account blocked by admin. Contact support.' });
    if (!user.isVerified) return res.status(403).json({ msg: 'Account verification is required.' });
    if (user.role !== payload.role) return res.status(401).json({ msg: 'Session role is no longer valid' });

    req.user = { id: String(user._id), role: user.role };
    return next();
  } catch {
    return res.status(401).json({ msg: 'Invalid token' });
  }
}

function allow(...roles) {
  const middleware = (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ msg: 'Access denied' });
    }
    return next();
  };
  middleware.allowedRoles = [...roles];
  return middleware;
}

module.exports = { protect, allow };
