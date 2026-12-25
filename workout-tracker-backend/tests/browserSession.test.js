const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const {
  consumeOidcFlowCookie,
  createBrowserSession,
  destroyBrowserSession,
  getBrowserSession,
  setOidcFlowCookie,
  verifyCsrfToken,
} = require("../services/browserSession");
const { resolveOrCreateIdentity } = require("../services/identityStore");

function makeRequest(cookie = "") {
  return {
    headers: { cookie },
    secure: true,
    get(name) {
      return name.toLowerCase() === "x-forwarded-proto" ? "https" : undefined;
    },
  };
}

function makeResponse() {
  const headers = [];
  return {
    headers,
    set(name, value) { headers.push([name, value]); },
    append(name, value) { headers.push([name, value]); },
  };
}

function cookieValue(response, name) {
  return response.headers.find(([, value]) => value.startsWith(`${name}=`))[1].split(";")[0];
}

describe("encrypted OIDC browser sessions", () => {
  let db;
  const secret = "test-only-session-secret-that-is-at-least-32-bytes-long";

  beforeEach(async () => {
    db = new sqlite3.Database(":memory:");
    await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "subject",
      legacyUserId: "uuid",
    });
  });

  afterEach(async () => {
    await promisify(db.close.bind(db))();
  });

  test("creates an opaque cookie session, derives CSRF tokens, and invalidates logout", async () => {
    const response = makeResponse();
    const identity = { userId: "uuid", issuer: "https://issuer.example", subject: "subject" };
    await createBrowserSession(db, makeRequest(), response, identity, { name: "Test" }, {
      secret, nowSeconds: 1000,
    });
    const sessionCookie = cookieValue(response, "metriccore_session");
    expect(sessionCookie).toMatch(/^metriccore_session=[A-Za-z0-9_-]+$/);
    expect(response.headers[0][1]).toContain("HttpOnly");
    expect(response.headers[0][1]).toContain("SameSite=Lax");
    expect(response.headers[0][1]).toContain("Secure");

    const req = makeRequest(sessionCookie);
    const session = await getBrowserSession(db, req, { secret, nowSeconds: 1001 });
    expect(session.user).toMatchObject({
      userId: "uuid",
      identity: { issuer: "https://issuer.example", subject: "subject" },
      name: "Test",
    });
    expect(verifyCsrfToken(session, session.csrfToken)).toBe(true);
    expect(verifyCsrfToken(session, "wrong")).toBe(false);

    const logoutResponse = makeResponse();
    await destroyBrowserSession(db, req, logoutResponse, { secret });
    expect(await getBrowserSession(db, req, { secret, nowSeconds: 1002 })).toBeNull();
  });

  test("rejects expired sessions and protects OIDC flow state in an authenticated cookie", async () => {
    const response = makeResponse();
    await createBrowserSession(db, makeRequest(), response, {
      userId: "uuid", issuer: "https://issuer.example", subject: "subject",
    }, {}, { secret, nowSeconds: 1000 });
    expect(await getBrowserSession(db, makeRequest(cookieValue(response, "metriccore_session")),
      { secret, nowSeconds: 1000 + 8 * 60 * 60 })).toBeNull();

    const flowResponse = makeResponse();
    setOidcFlowCookie(makeRequest(), flowResponse, { state: "random", nonce: "nonce" }, secret);
    const flowCookie = cookieValue(flowResponse, "metriccore_oidc_flow");
    const flowRequest = makeRequest(flowCookie);
    const flow = consumeOidcFlowCookie(flowRequest, makeResponse(), secret);
    expect(flow).toEqual({ state: "random", nonce: "nonce" });
    expect(consumeOidcFlowCookie(makeRequest(`${flowCookie}tampered`), makeResponse(), secret)).toBeNull();
  });
});
