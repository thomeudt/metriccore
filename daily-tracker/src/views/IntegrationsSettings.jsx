import React, { useEffect, useState } from "react";
import GoogleLoginButton from "../components/GoogleLoginButton.jsx";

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

  async function load() {
    const result = await getJson("/integrations/intervals");
    setConfig(result);
    setAthleteId(result.athleteId || "");
    setWorkoutType(result.workoutType || "WORKOUT");
  }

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
