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
