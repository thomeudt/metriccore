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
console.log("contract passed");
