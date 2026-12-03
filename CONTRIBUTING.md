# Contributing

Contributions to Lexicon Atlas are welcome. Before starting substantial work, open an issue to discuss the proposed change and its research or product implications.

## Development setup

Install Node.js 22, pnpm 10, Python 3.12, uv, stable Rust, Go 1.27, and Make. From the repository root:

```sh
make setup
make data-sample
make dev
```

The starter build downloads a deterministic sample of PG-19 books. Generated corpus data, models, and analysis artifacts are excluded from version control.

## Checks

Run the checks relevant to a change before opening a pull request:

```sh
pnpm lint
pnpm build
make test-data
make test-api
make rust-test
```

Changes to analytical methods should include tests for the calculations and updates to the relevant methodology and limitations documentation. Keep results traceable to source data, and do not present exploratory sample measurements as population-level findings.

## Pull requests

Describe the user-facing or research change, the evidence supporting it, and the commands used to validate it. Include screenshots for visual changes. Update the README or method documentation when setup, data handling, API behavior, or interpretation changes.

Do not include downloaded corpus texts, model checkpoints, generated databases, credentials, or API keys in a pull request. Follow the [Security Policy](.github/SECURITY.md) for vulnerability reports and the [Code of Conduct](CODE_OF_CONDUCT.md) for community expectations.
