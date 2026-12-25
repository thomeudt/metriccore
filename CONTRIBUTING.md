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
npm test -- --run
npm run build
```

The frontend also has `npm run lint`; resolve relevant diagnostics and note
pre-existing failures when reporting results. See the [README](README.md) for
local configuration. Never run migrations against a real database while testing;
use an isolated copy or temporary database.

Keep pull requests focused, explain behavior changes, and add tests for
regressions. Do not include production URLs, credentials, or personal data in
logs or issue reports. By contributing, you agree that your contributions may
be distributed under the project's [MIT license](LICENSE).
