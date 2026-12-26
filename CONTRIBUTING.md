# Contributing

Please discuss significant changes in an issue before implementation. Use
synthetic data for development, tests, screenshots, and reports. Never commit
database files, check-in photos, personal plans, access tokens, or `.env`
files.

## Local checks

Use Node.js 24 and install dependencies separately in each project:

```sh
cd workout-tracker-backend
npm ci
npm test
cd ../daily-tracker
npm ci
npm run lint
npm test -- --run
npm run build
```

CI runs these checks on pushes and pull requests. The backend currently defines
no lint, type-check, or production-build script; the JavaScript frontend has no
type-check script. The frontend lint baseline retains narrowly documented
effect exceptions. See the [README](README.md) for local configuration. Never
run migrations against a real database while testing; use an isolated copy or
temporary database. The test suites include synthetic SQLite backup and restore
checks; the operator procedure is in [the rollout guide](docs/identity-and-integrations-rollout.md).

Keep pull requests focused, explain behavior changes, and add tests for
regressions. Changes to the data model must update the
[data model page](docs/data-model.md) in the same pull request. Do not include
production URLs, credentials, or personal data in logs or issue reports. By
contributing, you agree that your contributions may be distributed under the
project's [MIT license](LICENSE).
