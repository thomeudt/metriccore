const sqlite3 = require("sqlite3");
const health = require("../services/healthObservationStore");
const { syntheticRecoveryHistory } = require("./fixtures/healthRecovery");

describe("additive recovery context with synthetic 28-day history", () => {
  let db, epoch;
  const user = "synthetic-recovery-user", provider = "apple_health";
  async function upload(observations) {
    for (let start = 0; start < observations.length; start += 100) {
      await health.batch(db, user, provider, {
        schema_version: "1.0", provider, sync_epoch: epoch,
        events: observations.slice(start, start + 100).map((observation) => ({ operation: "upsert", observation })),
      });
    }
  }
  const summary = (timezone = "Europe/Berlin") => health.dailySummary(db, user, provider,
    { from: "2027-03-28", to: "2027-03-28", timezone }, new Date("2027-03-28T12:00:00Z"));
  beforeEach(async () => {
    db = new sqlite3.Database(":memory:");
    await health.initialize(db);
    epoch = (await health.consent(db, user, provider, { upload_enabled: true })).sync_epoch;
    await upload(syntheticRecoveryHistory());
  });
  afterEach(() => new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve())));

  test("keeps legacy coverage, listing, measurements and idempotent replay intact", async () => {
    const status = await health.status(db, user, provider);
    const legacy = ["sleep_analysis", "hrv_sdnn", "resting_heart_rate", "respiratory_rate", "body_mass"];
    expect(status.observation_coverage.every((item) => legacy.includes(item.metric))).toBe(true);
    expect(status.extended_observation_coverage).toHaveLength(10);
    expect(status.supported_metrics).toHaveLength(17);
    const listing = await health.observations(db, user, provider, {});
    expect(listing.items.every((item) => legacy.includes(item.metric))).toBe(true);
    await upload(syntheticRecoveryHistory());
    expect((await health.status(db, user, provider)).observation_coverage).toEqual(status.observation_coverage);
    expect((await summary()).items[0].measurements.every((item) => legacy.includes(item.metric))).toBe(true);
  });

  test("uses actual overnight sleep intervals through DST and excludes daytime heart rate", async () => {
    const result = await summary();
    expect(result.items).toHaveLength(1);
    expect(result.recovery).toMatchObject({
      sleeping_heart_rate_median_bpm: 64, sleeping_heart_rate_p10_bpm: 64,
      sleeping_heart_rate_sample_count: 1, sleeping_spo2_median_percent: 96,
    });
    expect(result.sleep).toMatchObject({
      total_sleep_minutes: 420, core_sleep_minutes: 240, deep_sleep_minutes: 60,
      rem_sleep_minutes: 60, unspecified_sleep_minutes: 60,
      awake_after_sleep_onset_minutes: null, awakening_count: null,
      sleep_deficit_7d_minutes: null,
    });
    expect(result.sleep.sleep_efficiency_percent).toBe(87.5);
    const overnight = result.items[0].measurements.find((item) => item.window_type === "overnight");
    expect(Date.parse(overnight.window_end) - Date.parse(overnight.window_start)).toBe(17 * 3600000);
    expect(result.data_quality.sources.sleeping_heart_rate_median_bpm).toEqual([
      syntheticRecoveryHistory().find((item) => item.metric === "heart_rate").source,
    ]);
    expect(result.data_quality.latest_by_metric.sleeping_heart_rate_p10_bpm)
      .toBe(result.data_quality.latest_by_metric.sleeping_heart_rate_median_bpm);
    const waking = { metric: "heart_rate", value: 200, unit: "bpm",
      start_at: result.sleep.sleep_end_at,
      source: { name: "Synthetic watch", bundle_identifier: "example.synthetic.watch" } };
    await upload([
      { ...waking, external_id: "synthetic-waking-point", end_at: waking.start_at },
      { ...waking, external_id: "synthetic-waking-interval",
        end_at: new Date(Date.parse(waking.start_at) + 60000).toISOString() },
    ]);
    expect((await summary()).recovery.sleeping_heart_rate_sample_count).toBe(1);
  });

  test("preserves source and timestamp for a fully captured DST activity day", async () => {
    const source = { name: "Synthetic full-day source", bundle_identifier: "example.synthetic.full-day" };
    const end = "2027-03-28T22:00:00Z";
    await upload([{ external_id: "synthetic-full-day-steps", metric: "step_count", value: 100, unit: "count",
      start_at: "2027-03-27T23:00:00Z", end_at: end, source }]);
    const result = await summary();
    expect(result.activity.steps_total).toMatchObject({ value: 100, coverage: "complete",
      captured_interval_fraction: 1, sources: [source] });
    expect(result.baselines.steps_total[0].latest_measurement_at).toBe(end);
    expect(result.data_quality.latest_by_metric.steps_total).toBe(end);
    expect(JSON.stringify(result.data_quality)).not.toContain("external_id");
  });

  test("does not count conflicting sleep phases twice or fabricate activity totals for night-only wear", async () => {
    await upload([{
      external_id: "synthetic-conflicting-stage", metric: "sleep_analysis",
      start_at: "2027-03-28T01:30:00Z", end_at: "2027-03-28T02:30:00Z", category: "asleep_deep",
      source: { name: "Synthetic second source", bundle_identifier: "example.synthetic.second" },
    }]);
    const result = await summary();
    expect(result.sleep).toMatchObject({ total_sleep_minutes: 420, conflicting_stage_minutes: 30,
      core_sleep_minutes: 210, deep_sleep_minutes: 60 });
    expect(result.data_quality.sleep_stage_conflict).toBe(true);
    expect(result.activity.steps_total).toMatchObject({ value: null, observed_value: 30,
      coverage: "partial", sample_count: 1, excluded_sample_count: 1 });
  });

  test("excludes current-day outliers from robust references and leaves insufficient references null", async () => {
    const result = await summary();
    const reference = result.baselines.sleeping_hrv_sdnn_median_ms.find((item) => item.baseline_window_days === 28);
    expect(reference.valid_days).toBe(27);
    expect(reference.current_value).toBe(200);
    expect(reference.baseline_value).toBe(42);
    expect(reference.median_absolute_deviation).toBe(1);
    expect(reference.deviation_absolute).toBe(158);
    expect(result.baselines.steps_total.every((item) => item.baseline_value === null && item.confidence === "building")).toBe(true);
    const empty = await health.dailySummary(db, "synthetic-empty", provider,
      { from: "2027-03-28", to: "2027-03-28", timezone: "UTC" });
    expect(empty.sleep.total_sleep_minutes).toBeNull();
    expect(empty.recovery.sleeping_hrv_sdnn_median_ms).toBeNull();
  });

  test("rejects non-percent units and values over 100 while preserving unusual valid temperatures", () => {
    const observation = syntheticRecoveryHistory().find((item) => item.metric === "oxygen_saturation");
    expect(health.validateObservation({ ...observation, unit: "fraction" }).error).toBeDefined();
    expect(health.validateObservation({ ...observation, value: 101 }).error).toBeDefined();
    expect(health.validateObservation({ ...observation, metric: "sleeping_wrist_temperature", unit: "degC", value: -1 }).observation.value).toBe(-1);
  });

  test("calculates net seven-day deficit only from an explicit user-scoped goal and seven measured nights", async () => {
    await health.preferences(db, user, { sleep_goal_minutes: 480 });
    expect((await summary()).sleep).toMatchObject({
      sleep_deficit_7d_minutes: 420, sleep_duration_7d_valid_nights: 7,
    });
    expect((await health.preferences(db, "synthetic-other")).sleep_goal_minutes).toBeNull();
    await health.preferences(db, user, { sleep_goal_minutes: null });
    expect((await summary()).sleep.sleep_deficit_7d_minutes).toBeNull();
    await expect(health.preferences(db, user, { sleep_goal_minutes: 0 })).rejects.toMatchObject({ status: 400 });
  });
});
