import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.env.MCP_REPO;
const { MetricCore } = await import(pathToFileURL(path.join(repo, "dist/adapters/metriccore.js")));
const plan = JSON.parse(await readFile(path.join(repo, "test/fixtures/day-plan.json"), "utf8"));
const client = (token, experimental = false) => new MetricCore(process.env.CONTRACT_URL, async () => token, experimental);
const first = client("contract-user-a", !!process.env.EXPECT_SESSION_V2);
const second = client("contract-user-b", !!process.env.EXPECT_SESSION_V2);
const date = plan.date;

const supportsActualRevisions = typeof first.actualsState === "function";
if (process.env.EXPECT_ACTUALS_REVISIONS) assert.ok(supportsActualRevisions, "The MCP build must require actuals revisions");
if (!supportsActualRevisions) {
  await assert.rejects(first.write(date, { sleep_h: 8 }), /HTTP 428|revision/i);
}
async function write(metric, token, targetDate, changes, revision, append = false) {
  if (supportsActualRevisions) return metric.write(targetDate, changes, revision, append);
  const res = await fetch(`${process.env.CONTRACT_URL}/api/actuals/by-date/${targetDate}`, {
    method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json",
      "If-Match": `"${revision}"` }, body: JSON.stringify({ changes, append }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}
const created = await write(first, "contract-user-a", date, { sleep_h: 8 }, "0");
assert.equal(created.after.sleep_h, 8);
const appended = await write(first, "contract-user-a", date, { gym: { sets: [{ exercise: "Row", reps: 8, load: 60 }] } }, created.revision, true);
await assert.rejects(write(first, "contract-user-a", date, { gym: { sets: [{ exercise: "Row", reps: 8 }] } }, created.revision, true), /conflict|changed/i);
const ride = await write(first, "contract-user-a", date, { ride: { RPE: 5 } }, appended.revision);
await write(second, "contract-user-b", date, { sleep_h: 7 }, "0");
const one = await first.day(date);
const two = await second.day(date);
assert.equal(one.data.sleep_h, 8);
assert.equal(one.data.gym.sets[0].reps, 8);
assert.equal(one.data.ride.RPE, 5);
assert.equal(two.data.sleep_h, 7);
assert.equal(two.data.gym, undefined);
await assert.rejects(write(first, "contract-user-a", date, { ride: { RPE: 11 } }, ride.revision), /Invalid value at ride.RPE|HTTP 400/);
assert.equal((await first.day(date)).data.ride.RPE, 5);

assert.equal((await first.getPlan(date)).revision, 0);
let saved = await first.savePlan(plan, 0);
assert.equal(saved.plan.ride.targets.NP_W, plan.ride.targets.NP_W);
const invalidPlan = { ...plan, ride: { ...plan.ride, targets: { ...plan.ride.targets, NP_W: -1 } } };
await assert.rejects(first.savePlan(invalidPlan, saved.revision), /Invalid value|Invalid daily plan/);
assert.equal((await second.getPlan(date)).plan, null);
await assert.rejects(first.savePlan(plan, 0), /conflict/i);
if (process.env.EXPECT_PLAN_TARGET_OPERATIONS) {
  const updated = structuredClone(plan);
  updated.gym.targets[0].load = "75 kg";
  saved = await first.savePlan(updated, saved.revision, [{ op: "update", index: 0, changes: { load: "75 kg" } }]);
  assert.equal((await first.getPlan(date)).plan.gym.targets[0].load, "75 kg");
  await assert.rejects(first.savePlan(updated, saved.revision, [{ op: "remove", index: 999 }]), /invalid/i);
}
if (process.env.EXPECT_COACHING_CONTEXT) {
  assert.equal(typeof first.coachingContext, "function", "The MCP build must include coaching context");
}
if (typeof first.coachingContext === "function") {
  const { Intervals } = await import(pathToFileURL(path.join(repo, "dist/adapters/intervals.js")));
  const { getCoachingContext } = await import(pathToFileURL(path.join(repo, "dist/engine/coachingContext.js")));
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  let todayRevision = saved.revision;
  if (today !== date) {
    await write(first, "contract-user-a", today, { sleep_h: 8 }, "0");
    await write(second, "contract-user-b", today, { sleep_h: 7 }, "0");
    todayRevision = (await first.savePlan({ ...plan, date: today }, 0)).revision;
  }
  const read = async (metric, referenceDate = today) => getCoachingContext(
    { metric, api: new Intervals(metric), c: { TZ: "Europe/Berlin" } },
    { date: referenceDate, history_days: 28, planning_days: 7 },
  );
  const a = await read(first), b = await read(second);
  assert.equal(a.schema_version, "1.0");
  assert.equal(a.readiness.sleep_h.value, 8);
  assert.equal(b.readiness.sleep_h.value, 7);
  assert.equal(a.planning.today.revision, todayRevision);
  assert.equal(b.planning.today, null);
  assert.equal(a.cycling.recent_rides, null);
  assert.equal(a.data_quality.unavailable_sources.length, 4);
  const historical = await read(first, "2020-01-01");
  assert.equal(historical.readiness.sleep_h, null);
  assert.equal(historical.strength.recent_sessions, null);
  assert.equal(historical.data_quality.metriccore_coverage.actuals_excluded_for_historical_reference, true);
} else {
  console.log("coaching context contract not run: MCP build predates this tool");
}
if (process.env.EXPECT_SESSION_V2) {
  const day = "2090-01-02";
  const v2Plan = { version: "DAY_PLAN v2", date: day, status: "planned", sessions: [
    { session_id: "one", sport: "strength", exercises: [] },
    { session_id: "two", sport: "strength", exercises: [] },
  ] };
  assert.equal((await first.sessionCapabilities()).import_idempotency, true);
  assert.equal((await first.sessionCapabilities()).write_access, "experimental");
  assert.equal((await first.sessionCapabilities()).cutover_date, "2090-01-01");
  assert.equal((await first.sessionCapabilities()).default_format, "v1");
  await assert.rejects(write(first, "contract-user-a", "2090-01-05", { sleep_h: 8 }, "0"), /v2|stichtag|cutover/i);
  const existingLegacy = await first.actualsState("2090-01-08");
  await assert.rejects(first.write("2090-01-08", { sleep_h: 8 }, existingLegacy.revision), /read-only/i);
  assert.equal((await first.day("2090-01-08")).data.sleep_h, 7);
  await assert.rejects(first.saveSessionDay("plans", { ...v2Plan, date: "2089-12-31" }, 0), /v1|stichtag|cutover/i);
  await assert.rejects(client("contract-user-a").saveSessionDay("plans", v2Plan, 0), /not approved/i);
  assert.equal((await first.sessionDay("plans", day)).revision, 0);
  const v2Saved = await first.saveSessionDay("plans", v2Plan, 0);
  assert.equal(v2Saved.day.sessions.length, 2);
  assert.equal((await second.sessionDay("plans", day)).day, null);
  await assert.rejects(first.saveSessionDay("plans", v2Plan, 0), /conflict/i);
  await assert.rejects(first.getPlan(day), /versioned session tools/i);
  const session = { session_id: "actual", sport: "strength", planned_session_id: "one", sets: [],
    provider_activity: { provider: "intervals", account_id: "account", external_id: "event" } };
  assert.equal((await first.importSession(day, session)).imported, true);
  assert.equal((await first.importSession(day, session)).imported, false);
  assert.equal((await first.sessionDay("actuals", day)).day.sessions[0].planned_session_id, "one");
  const strengthDay = "2090-01-04";
  const strength = { version: "DAILY_ACTUALS v2", date: strengthDay, sessions: [
    { session_id: "strength", sport: "strength", sets: [{ set_id: "set-1", recorded_name: "Presse", reps: 8 }] },
  ] };
  await first.saveSessionDay("actuals", strength, 0);
  assert.equal((await first.sessionDay("actuals", strengthDay)).day.sessions[0].sets[0].reps, 8);
  const timeline = await first.sessionTimeline("actual", date, day, 100, 0);
  assert(timeline.items.some((item) => item.source === "legacy" && item.date === date));
  assert(timeline.items.some((item) => item.source === "v2" && item.data.sessions[0].session_id === "actual"));
  assert.equal((await second.sessionTimeline("actual", day, day, 100, 0)).items.length, 0);
  await assert.rejects(first.importSession(day, { ...session, notes: "changed" }), /conflict/i);
  const preview = await first.previewSessionMove(day, "2090-01-03", v2Saved.revision, 0, false);
  assert.equal(preview.affectedLinks[0].linked_actuals[0].session_id, "actual");
  const moved = await first.moveSessionPlan(day, "2090-01-03", v2Saved.revision, 0, false, preview.affectedLinks);
  assert.equal(moved.day.sessions[0].session_id, "one");
  assert.equal((await first.sessionDay("actuals", day)).day.sessions[0].planned_session_id, "one");
  if (process.env.EXPECT_COACHING_CONTEXT) {
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    const previous = new Date(`${today}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    if (previous.toISOString().slice(0, 10) === date) previous.setUTCDate(previous.getUTCDate() - 1);
    const recent = previous.toISOString().slice(0, 10);
    await first.saveSessionDay("plans", {
      version: "DAY_PLAN v2", date: recent, status: "planned",
      sessions: [{ session_id: "coaching-plan", sport: "strength", exercises: [] }],
    }, 0);
    await first.saveSessionDay("actuals", {
      version: "DAILY_ACTUALS v2", date: recent, observations: { sleep_h: 7 }, sessions: [
        { session_id: "coaching-actual", sport: "strength", planned_session_id: "coaching-plan", sets: [] },
      ],
    }, 0);
    const { Intervals } = await import(pathToFileURL(path.join(repo, "dist/adapters/intervals.js")));
    const { getCoachingContext } = await import(pathToFileURL(path.join(repo, "dist/engine/coachingContext.js")));
    const combined = await getCoachingContext(
      { metric: first, api: new Intervals(first), c: { TZ: "Europe/Berlin" } },
      { date: today, history_days: 28, planning_days: 7 },
    );
    assert.equal(combined.strength.v2_sessions[0].planned_session_id, "coaching-plan");
    const comparison = combined.planning.recent_comparison.find((item) => item.date === recent);
    assert.deepEqual(comparison.sessions[0].linked_actuals, [{ date: recent, session_id: "coaching-actual" }]);
  }
}
console.log("contract passed");
