# Session v2: Rollout und Rückweg

**Voraussetzung:** Beide Korrekturen zur Stichtagsregel müssen vor einem
Rollout geprüft und übernommen sein. Vorhandene v1-Tage am oder nach dem
Stichtag bleiben lesbar, sind aber schreibgeschützt; sie werden nicht konvertiert.

1. **Backup:** Direkt vor der Aktivierung zusätzlich zum nächtlichen
   VM-Backup ein manuelles, wiederherstellbares Backup des gesamten
   Deployments einschließlich Datenbank, WAL und Uploads erstellen.
   Wiederherstellung und Zugriff auf das Backup sicherstellen.
2. **Reihenfolge:** Schreibzugriffe und Hintergrundprozesse während des
   Updates stoppen. Zuerst MetricCore aktualisieren, anschließend Zwift-MCP.
   Bei bestehenden Installationen den inklusiven ersten v2-Trainingstag als
   `METRICCORE_SESSION_V2_CUTOVER_DATE=YYYY-MM-DD` in MetricCore konfigurieren.
   Leere Neuinstallationen verwenden v2 ohne Stichtag; bestehende
   Installationen mit v1 ohne Stichtag bleiben bei v1 für neue Tage.
3. **Einstellungen prüfen:** Das Backend meldet v2-Schreiboperationen derzeit
   als `experimental`. Zwift-MCP lehnt sie standardmäßig ab; das im
   synthetischen Test verwendete Opt-in
   `SESSION_V2_ALLOW_EXPERIMENTAL_WRITES=true` ersetzt keine ausdrückliche
   Freigabe der experimentellen Nutzung oder einzelne Benutzerbestätigungen.
   Der optionale v2-Editor unter „Daten und Import“ benötigt beim Frontend-Build
   `VITE_SESSION_V2_EXPERIMENTAL=true`.
4. **Kurztest:** Erst nach Freigabe des Rollouts Plan per MCP bestätigen und
   in der App prüfen, mehrere Kraftsätze erfassen, eine Radeinheit nach
   Vorschau ausdrücklich übertragen, Woche/Verlauf/Kraftentwicklung über
   den Stichtag prüfen und die v1-Schreibablehnung kontrollieren. Bei
   unklarem Intervals-Ergebnis zuerst den Vorgang und das Anbieter-Konto
   prüfen; nicht blind erneut übertragen.
5. **Rückweg:** Bei Problemen Zugriff und alle Schreiber stoppen,
   Wartungsmodus einschalten und den aktuellen Stand sichern. Alte
   Programmversionen nicht gegen Daten mit v2-Einträgen betreiben; die
   Rollback-Sperre bleibt bestehen. Eine Rücksicherung nur nach ausdrücklicher
   Entscheidung des Betreibers durchführen: **Alle nach dem Backup
   entstandenen Einträge gehen dabei verloren.** Vor erneuter Freigabe
   Wiederherstellung, Zuordnung und Zugriffe prüfen und alte Sitzungen
   ungültig machen. Details:
   [Rollback-Verfahren](session-model-proposal.md#compatibility-cutover-and-rollback).

## Release blockers and operating limits

- The operator confirms that nightly VM backups cover deployment restoration
  and that restoration has worked. Create an additional manual backup
  immediately before v2 activation. Restoring it after activation loses
  every entry made after that backup. Session export is not a restorable backup.
- Do not activate the cutover until MCP plan, set-recording and workout
  workflows and cross-version strength progression have been verified.
- Old binaries are not safe to expose after v2 activation. The rollback gate
  is defense in depth; rollback requires maintenance mode and the documented
  coordinated procedure.
- V1 revisions and explicit set/target operations intentionally change API
  behavior; incompatible clients must be updated. Referenced v2 workouts and
  unresolved provider writes can cause legacy write endpoints to return 409.
- In an approved coordinated rollout, update MetricCore before Zwift-MCP.
  MCP changes are not automatically exercised against MetricCore until its CI
  runs. Older clients may retain unsafe behavior against newer backends.
- Local plan moves do not update provider events. Explicit synchronization can
  overwrite manual provider edits. Manual release of an interrupted write
  leaves its external outcome unknown; delayed or concurrent provider writes
  and existing duplicates cannot be ruled out.
- History and exercise comparisons do not infer missing identities or recover
  historical edit times. Muscle-group totals remain incomplete where catalog
  identity or classification is ambiguous.
- Provider activities without unambiguous timestamps are excluded from
  coaching aggregates; affected weekly totals are unknown. Current plans,
  strategy, FTP and provider profiles are not historical snapshots.

Cross-repository contract tests use synthetic users and a test-only auth stub;
they do not replace OIDC integration tests. See
[identity and integrations rollout](identity-and-integrations-rollout.md)
for backup, key retention and rollout guidance.
