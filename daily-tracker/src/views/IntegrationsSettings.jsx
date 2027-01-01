import React, { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import GoogleLoginButton from "../components/GoogleLoginButton.jsx";
import { todayIso } from "../helpers/todayIso.js";
import { API_BASE_URL } from "../apiConfig.js";

export default function IntegrationsSettings({
  getJson, putJson, postJson, deleteJson,
  user, googleEnabled, googleClientId, onLinkGoogle,
}) {
  const [config, setConfig] = useState(null);
  const [athleteId, setAthleteId] = useState("");
  const [workoutType, setWorkoutType] = useState("WORKOUT");
  const [apiKey, setApiKey] = useState("");
  const [masterplanFingerprint, setMasterplanFingerprint] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [healthStatus, setHealthStatus] = useState(null);
  const [healthObservations, setHealthObservations] = useState([]);
  const [healthSummary, setHealthSummary] = useState(null);
  const [connect, setConnect] = useState({ state: "loading" });
  const [copyMessage, setCopyMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadConnect() {
      try {
        const response = await fetch(`${API_BASE_URL}/.well-known/metriccore-connect`, {
          signal: controller.signal,
          credentials: "omit",
        });
        const data = await response.json();
        if (!response.ok) {
          setConnect({ state: data.code === "connect_not_configured" ? "unconfigured" : "error" });
          return;
        }
        const url = new URL(data.server_url);
        if (!["http:", "https:"].includes(url.protocol) || url.origin !== data.server_url) {
          throw new Error("Invalid server address");
        }
        setConnect({ state: "ready", serverUrl: data.server_url });
      } catch (loadError) {
        if (loadError.name !== "AbortError") setConnect({ state: "error" });
      }
    }
    loadConnect();
    return () => controller.abort();
  }, []);

  async function copyServerAddress() {
    try {
      await navigator.clipboard.writeText(connect.serverUrl);
      setCopyMessage("Server address copied.");
    } catch {
      setCopyMessage("Could not copy the server address.");
    }
  }
  const healthLoadId = useRef(0);

  async function load() {
    const result = await getJson("/integrations/intervals");
    setConfig(result);
    setAthleteId(result.athleteId || "");
    setWorkoutType(result.workoutType || "WORKOUT");
  }

  const loadHealth = useCallback(async () => {
    const loadId = ++healthLoadId.current;
    setHealthStatus(null);
    setHealthObservations([]);
    setHealthSummary(null);
    try {
      const status = await getJson("/v1/health/status");
      if (loadId !== healthLoadId.current) return;
      const observations = await getJson("/v1/health/observations?provider=apple_health&limit=10&order=desc");
      if (loadId !== healthLoadId.current) return;
      const date = todayIso();
      const summary = await getJson(`/v1/health/daily-summary?provider=apple_health&from=${date}&to=${date}&timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")}`);
      if (loadId === healthLoadId.current) {
        setHealthStatus(status);
        setHealthObservations(observations.items || []);
        setHealthSummary(summary);
      }
    } catch (error) {
      if (loadId === healthLoadId.current) {
        setHealthStatus(null);
        setHealthObservations([]);
        setHealthSummary(null);
      }
      throw error;
    }
  }, [getJson]);

  useEffect(() => {
    let active = true;
    getJson("/integrations/intervals").then((result) => {
      if (!active) return;
      setConfig(result);
      setAthleteId(result.athleteId || "");
      setWorkoutType(result.workoutType || "WORKOUT");
    }).catch(() => {
      if (active) setError("Could not load integration settings.");
    });
    return () => { active = false; };
  }, [getJson]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) return loadHealth();
    }).catch(() => {});
    return () => {
      active = false;
      healthLoadId.current += 1;
    };
  }, [loadHealth, user?.userId]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await putJson("/integrations/intervals", { athleteId, apiKey, workoutType });
      setApiKey("");
      await load();
      setMessage("Intervals.icu settings saved. The API key is stored encrypted and is never displayed.");
    } catch (saveError) {
      setError(saveError.message || "Could not save settings.");
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await postJson("/integrations/intervals/test", {});
      setMessage("Connection to Intervals.icu succeeded.");
    } catch (testError) {
      setError(testError.message || "Connection test failed.");
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError("");
    try {
      await deleteJson("/integrations/intervals");
      setApiKey("");
      await load();
      setMessage("Intervals.icu has been disconnected.");
    } catch (disconnectError) {
      setError(disconnectError.message || "Could not remove integration.");
    } finally {
      setBusy(false);
    }
  }

  async function linkGoogle(credential) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await onLinkGoogle(credential, masterplanFingerprint.trim() || undefined);
      setMasterplanFingerprint("");
      setMessage("Google identity linked to this account.");
    } catch (linkError) {
      setError(linkError.message || "Could not link the Google identity.");
    } finally {
      setBusy(false);
    }
  }

  async function saveHealthConsent(patch) {
    const loadId = healthLoadId.current;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await putJson("/v1/health/consent", {
        provider: "apple_health",
        ...patch,
      });
      if (loadId !== healthLoadId.current) return;
      await loadHealth();
      setMessage("Health consent settings saved.");
    } catch (saveError) {
      setError(saveError.message || "Could not save health consent.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteHealthProvider() {
    if (!healthStatus?.sync_epoch || !window.confirm(
      "All synchronized Apple Health observations for this account will be deleted. Continue?",
    )) return;
    const loadId = healthLoadId.current;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await deleteJson("/v1/health/providers/apple_health", {
        confirmed: true,
        expected_sync_epoch: healthStatus.sync_epoch,
      });
      if (loadId !== healthLoadId.current) return;
      await loadHealth();
      setMessage("Synchronized Apple Health observations deleted.");
    } catch (deleteError) {
      setError(deleteError.message || "Could not delete health observations.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page">
      <header className="page-head"><h1>Integrations</h1></header>
      <section className="block" aria-labelledby="intervals-heading">
        <h2 id="intervals-heading">Intervals.icu</h2>
        <div className="block-body">
          <p>Connect your Intervals.icu athlete account. Your API key is encrypted at rest and is never returned by the API.</p>
          {config && !config.encryptionConfigured ? (
            <p className="notice is-error" role="alert">Credential encryption is not configured on the server.</p>
          ) : null}
          <p role="status">{config?.connected ? `Connected · Athlete ${config.athleteId}` : "Not connected"}</p>
          <form onSubmit={save} className="form-section integration-form">
            <label>
              Athlete ID
              <input value={athleteId} onChange={(event) => setAthleteId(event.target.value)} required maxLength={80} autoComplete="off" />
            </label>
            <label>
              Scheduled event type
              <select value={workoutType} onChange={(event) => setWorkoutType(event.target.value)}>
                <option value="WORKOUT">Workout</option>
                <option value="RACE">Race</option>
                <option value="NOTE">Note</option>
                <option value="OTHER">Other</option>
              </select>
            </label>
            <label>
              API key
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                required
                maxLength={512}
                autoComplete="new-password"
                placeholder={config?.connected ? "Enter a new key to replace the saved key" : ""}
              />
            </label>
            <button className="primary" type="submit" disabled={busy || !config?.encryptionConfigured}>Save integration</button>
          </form>
          {config?.connected ? (
            <div className="button-row">
              <button type="button" disabled={busy} onClick={testConnection}>Test connection</button>
              <button type="button" disabled={busy} onClick={disconnect}>Disconnect</button>
            </div>
          ) : null}
          {message ? <p className="notice" role="status">{message}</p> : null}
          {error ? <p className="notice is-error" role="alert">{error}</p> : null}
        </div>
      </section>
      <section className="block" aria-labelledby="health-heading">
        <h2 id="health-heading">Apple Health</h2>
        <div className="block-body">
          <h3>Connect iPhone</h3>
          {connect.state === "loading" ? <p role="status">Loading Connect settings...</p> : null}
          {connect.state === "unconfigured" ? (
            <p>Ask your server administrator to set up MetricCore Connect.</p>
          ) : null}
          {connect.state === "error" ? (
            <p className="notice is-error" role="alert">Could not load Connect settings.</p>
          ) : null}
          {connect.state === "ready" ? (
            <div>
              <QRCodeSVG
                value={`com.metriccore.connect:/connect?server=${encodeURIComponent(connect.serverUrl)}`}
                title="Scan to connect your iPhone to this MetricCore server"
                size={200}
                marginSize={4}
                bgColor="#ffffff"
                fgColor="#000000"
                role="img"
              />
              <p>{connect.serverUrl}</p>
              <div className="button-row">
                <button type="button" onClick={copyServerAddress}>Copy server address</button>
                {/iPhone/i.test(navigator.userAgent) ? (
                  <a href={`com.metriccore.connect:/connect?server=${encodeURIComponent(connect.serverUrl)}`}>Open in Connect</a>
                ) : null}
              </div>
              {copyMessage ? <p role="status">{copyMessage}</p> : null}
            </div>
          ) : null}
          <p>Apple Health observations stay separate from manual training entries. Upload and coaching sharing are controlled independently.</p>
          <p role="status">
            {healthStatus
              ? `${healthStatus.upload_enabled ? "Uploads enabled" : "Uploads disabled"} · ${healthStatus.coaching_share_enabled ? "Coaching sharing enabled" : "Coaching sharing disabled"}`
              : "Health data unavailable"}
          </p>
          <div className="button-row">
            <button type="button" disabled={busy} onClick={() => saveHealthConsent({
              upload_enabled: !healthStatus?.upload_enabled,
            })}>{healthStatus?.upload_enabled ? "Disable uploads" : "Enable uploads"}</button>
            <button type="button" disabled={busy} onClick={() => saveHealthConsent({
              coaching_share_enabled: !healthStatus?.coaching_share_enabled,
            })}>{healthStatus?.coaching_share_enabled ? "Disable coaching sharing" : "Enable coaching sharing"}</button>
          </div>
          {healthStatus?.latest_successful_import ? (
            <p className="quiet">Latest successful import: {healthStatus.latest_successful_import}</p>
          ) : <p className="quiet">No successful health import.</p>}
          {healthStatus?.observation_coverage?.length ? (
            <ul>
              {healthStatus.observation_coverage.map((item) => (
                <li key={item.metric}>{item.metric}: {item.count} observations · latest {item.latest_at}</li>
              ))}
            </ul>
          ) : <p className="quiet">No observation coverage.</p>}
          {healthObservations.length ? (
            <details>
              <summary>Latest imported observations</summary>
              <ul>
                {healthObservations.slice(0, 10).map((item) => (
                  <li key={`${item.external_id}-${item.start_at}`}>
                    {item.metric} · {item.value ?? item.category ?? "available"} · {item.start_at}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {healthSummary?.items?.length ? (
            <details>
              <summary>Daily summary</summary>
              {healthSummary.items.map((day) => (
                <div key={day.date}>
                  <strong>{day.date}</strong>
                  {day.measurements.map((item) => (
                    <p key={`${item.metric}-${item.window_type || "day"}`}>
                      {item.metric}: {item.value == null ? "missing" : item.value} {item.unit}
                      {item.window_type ? ` · ${item.window_type}` : ""}
                    </p>
                  ))}
                  {day.missing.length ? <p className="quiet">Missing: {day.missing.join(", ")}</p> : null}
                </div>
              ))}
            </details>
          ) : null}
          <button type="button" className="text-button" disabled={busy || !healthStatus} onClick={deleteHealthProvider}>
            Delete synchronized health data
          </button>
        </div>
      </section>
      {user?.authMethod === "oidc_browser" && googleEnabled ? (
        <section className="block" aria-labelledby="account-link-heading">
          <h2 id="account-link-heading">Account linking</h2>
          <div className="block-body">
            <p>Verify a Google account to explicitly link that identity. Email addresses are not used to match accounts.</p>
            <label>
              Fingerprint of the Pocket ID masterplan to discard (optional)
              <input
                value={masterplanFingerprint}
                onChange={(event) => setMasterplanFingerprint(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
              />
            </label>
            <p>Only enter a verified fingerprint if you explicitly want to discard that single version-1 Pocket ID masterplan. Other data blocks linking.</p>
            <GoogleLoginButton clientId={googleClientId} onLogin={linkGoogle} autoPrompt={false} />
          </div>
        </section>
      ) : null}
    </section>
  );
}
