# MetricCore

The strength half of your cycling training. Self-hosted, and your AI can read it.

![MetricCore training day with example data](docs/screenshot-redacted.png)

- Keep strength and cycling in one plan.
- Follow sets with movement, tempo, and voice cues.
- Keep your data on your own server and use it with your AI.

## Who is it for?

MetricCore is for cyclists who want to plan and record strength training and
are comfortable running their own software. It is an early project: the
interface is currently German only, and you need a sign-in provider.

It is not a ready-to-use hosted service or a substitute for a coach.
Movement illustrations are schematic, not personal exercise instruction.

## Try it

You'll need Node.js 24, npm, and a Google or OIDC sign-in provider.

1. Configure sign-in and create a new local database using the
   [local setup guide](docs/guide.md#quickstart-local-dev).
2. Start the backend: `cd workout-tracker-backend && npm ci && npm start`.
3. Configure the frontend as described in the guide, then start it in a second
   terminal: `cd daily-tracker && npm ci && npm run dev`.
4. Open `http://localhost:5173`.

## Use it with AI

[Zwift-MCP](https://github.com/thomeudt/zwift-mcp) connects an AI client to
your MetricCore training data and Intervals.icu. You can discuss your training
and review proposed changes before approving them.

## For users

- [Setup and user guide](docs/guide.md)
- [Documentation index](docs/README.md)
- [Movement guidance](docs/movement-visualization.md)

## For developers

- [Contributing and local checks](CONTRIBUTING.md)
- [Data model](docs/data-model.md) · [API specification](workout-tracker-backend/openapi.yaml)
- [Roadmap](docs/ROADMAP.md) · [Security](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE). Bundled Inter Tight fonts retain their separate
[OFL license](daily-tracker/src/assets/fonts/OFL-InterTight.txt).
Voice prompts are machine-generated with Supertonic 3 (Supertone Inc.).
See the [voice manifest](daily-tracker/audio-masters/de-f4/manifest.json).
