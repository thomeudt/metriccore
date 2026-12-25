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
console.log("contract passed");
