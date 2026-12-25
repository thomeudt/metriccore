const INTERVALS_API = "https://intervals.icu/api/v1";

async function requestIntervals(fetchImpl, config, path, { method = "GET", query, body } = {}) {
  const url = new URL(`${INTERVALS_API}${path}`);
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const options = {
    method,
    headers: {
      Authorization: `Basic ${Buffer.from(`API_KEY:${config.apiKey}`).toString("base64")}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  return fetchImpl(url.toString(), options);
}

module.exports = { requestIntervals };
