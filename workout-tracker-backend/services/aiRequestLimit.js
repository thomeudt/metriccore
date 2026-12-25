const windowMs = 10 * 60 * 1000;
const requestsPerUser = 12;
const requestsPerProcess = 120;

let resetAt = 0;
let total = 0;
const requestsByUser = new Map();

function allowAiRequest(userId, res) {
  const now = Date.now();
  if (now >= resetAt) {
    requestsByUser.clear();
    total = 0;
    resetAt = now + windowMs;
  }

  const count = requestsByUser.get(userId) || 0;
  if (count >= requestsPerUser || total >= requestsPerProcess) {
    res.set("Retry-After", String(Math.ceil((resetAt - now) / 1000)));
    res.status(429).json({ error: "AI request limit reached. Try again later." });
    return false;
  }

  requestsByUser.set(userId, count + 1);
  total++;
  return true;
}

module.exports = { allowAiRequest };
