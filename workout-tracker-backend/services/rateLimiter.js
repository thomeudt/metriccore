const { rateLimit } = require("express-rate-limit");

function createRateLimiter({ limit = 100, windowMs = 15 * 60 * 1000 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests" },
  });
}

module.exports = createRateLimiter;
