# MetricCore

[![CI](https://github.com/thomeudt/metriccore/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/thomeudt/metriccore/actions/workflows/ci.yml?query=branch%3Amain)

MetricCore is a self-hosted training tracker for gym sessions, cycling, and
the context around them. Plan a day, record what actually happened, and follow
your progress over time.

- **Plan:** keep a masterplan and save daily plans, including rest days.
- **Record:** log sets, rides, sleep, nutrition, and body measurements.
- **Review:** see the dashboard and history, or compare plans with actuals.
- **Share context:** let a connected MCP client read a compact, user-scoped
  coaching overview without changing training data.

The React app and Express API live here. The optional
[Zwift-MCP](https://github.com/thomeudt/zwift-mcp) connects an AI client to
MetricCore and Intervals.icu using user-delegated access. MetricCore also works
without that connection.

## How it fits together

| Component | Purpose |
| --- | --- |
| [`daily-tracker/`](daily-tracker/) | Mobile-friendly React frontend |
| [`workout-tracker-backend/`](workout-tracker-backend/) | Express API, authentication, plans, and SQLite data |
| [Zwift-MCP](https://github.com/thomeudt/zwift-mcp) | Optional MCP tools for training workflows and Intervals.icu |

A **masterplan** describes longer-term goals and training phases. A
**DAY_PLAN** describes one day's intent; **DAILY_ACTUALS** records what
happened. Saving a daily plan and scheduling an external workout are separate
actions.

## Get started locally

Use Node.js 24 and npm. Authentication needs a configured Google or OIDC
identity provider; starting the app alone does not bypass sign-in.

1. Install backend dependencies and configure
   `workout-tracker-backend/.env`. The
   [local setup guide](docs/guide.md#quickstart-local-dev) includes a Google
   example and OIDC configuration links.

   ```sh
   cd workout-tracker-backend
   npm ci
   ```

2. For a **new, empty local installation only**, create the SQLite schema in
   the location the backend uses:

   ```sh
   cd db
   if [ -e database.db ]; then
     echo "database.db already exists; not changing it"
   else
     node database.js
   fi
   cd ..
   npm start
   ```

   Never use this as a restore procedure. Back up existing data first; see
   [backup and recovery](docs/identity-and-integrations-rollout.md#backups-and-wal-safe-restore-point).

3. In another terminal, configure `daily-tracker/.env.local`, then start the
   frontend:

   ```sh
   cd daily-tracker
   npm ci
   npm run dev
   ```

   Open `http://localhost:5173`. For local development set `PORT=3001` in the
   backend environment to match the frontend's default API URL. The backend
   itself otherwise defaults to port `8000`.

## Documentation

- [Data model](docs/data-model.md)
- [Setup, configuration, plans, API notes, and troubleshooting](docs/guide.md)
- [OpenAPI specification](workout-tracker-backend/openapi.yaml)
- [Movement visualization pilot and review workflow](docs/movement-visualization.md)
- [Identity, integrations, backup, and recovery](docs/identity-and-integrations-rollout.md)
- [Reliability roadmap](docs/ROADMAP.md) shared with Zwift-MCP
- [Contributing and local checks](CONTRIBUTING.md) · [Security](SECURITY.md) ·
  [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE). Bundled Inter Tight fonts retain their separate
[OFL license](daily-tracker/src/assets/fonts/OFL-InterTight.txt).
Voice prompts are machine-generated with Supertonic 3 (Supertone Inc.).
See the [voice manifest](daily-tracker/audio-masters/de-f4/manifest.json).
