import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.env.MCP_REPO;
const { MetricCore } = await import(pathToFileURL(path.join(repo, "dist/adapters/metriccore.js")));
const plan = JSON.parse(await readFile(path.join(repo, "test/fixtures/day-plan.json"), "utf8"));
const client = (token) => new MetricCore(process.env.CONTRACT_URL, async () => token);
const first = client("contract-user-a");
const second = client("contract-user-b");
const date = plan.date;

const created = await first.write(date, { sleep_h: 8 });
assert.equal(created.after.sleep_h, 8);
await first.write(date, { gym: { sets: [{ exercise: "Row", reps: 8, load: 60 }] } }, true);
await first.write(date, { ride: { RPE: 5 } });
await second.write(date, { sleep_h: 7 });
const one = await first.day(date);
const two = await second.day(date);
assert.equal(one.data.sleep_h, 8);
assert.equal(one.data.gym.sets[0].reps, 8);
assert.equal(one.data.ride.RPE, 5);
assert.equal(two.data.sleep_h, 7);
assert.equal(two.data.gym, undefined);
await assert.rejects(first.write(date, { ride: { RPE: 11 } }), /Invalid value at ride.RPE|HTTP 400/);
assert.equal((await first.day(date)).data.ride.RPE, 5);

assert.equal((await first.getPlan(date)).revision, 0);
const saved = await first.savePlan(plan, 0);
assert.equal(saved.plan.ride.targets.NP_W, plan.ride.targets.NP_W);
const invalidPlan = { ...plan, ride: { ...plan.ride, targets: { ...plan.ride.targets, NP_W: -1 } } };
await assert.rejects(first.savePlan(invalidPlan, saved.revision), /Invalid value|Invalid daily plan/);
assert.equal((await second.getPlan(date)).plan, null);
await assert.rejects(first.savePlan(plan, 0), /conflict/i);
if (process.env.EXPECT_COACHING_CONTEXT) {
  assert.equal(typeof first.coachingContext, "function", "The MCP build must include coaching context");
}
if (typeof first.coachingContext === "function") {
  const { Intervals } = await import(pathToFileURL(path.join(repo, "dist/adapters/intervals.js")));
  const { getCoachingContext } = await import(pathToFileURL(path.join(repo, "dist/engine/coachingContext.js")));
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  let todayRevision = saved.revision;
  if (today !== date) {
    await first.write(today, { sleep_h: 8 });
    await second.write(today, { sleep_h: 7 });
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
}
console.log("contract passed");
