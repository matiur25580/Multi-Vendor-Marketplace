const jwt = require('jsonwebtoken');

function protect(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ msg: 'No token' });
  }
  try {
    req.user = jwt.verify(header.slice(7), process.env.JWT_SECRET);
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
