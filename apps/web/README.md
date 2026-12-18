# Web application

This directory contains the Next.js interface and same-origin data routes for Lexicon Atlas.

For setup, the PG-19 starter profile, development commands, and API configuration, see the [repository README](../../README.md). The frontend reads local generated artifacts by default. Set `LEXICON_API_URL` to route supported corpus requests through the Go API.

## Shared packages

The workspace provides reusable UI components, visualization scales and motion helpers, an OpenAPI client, and shared types under `packages/`. Run `pnpm api:generate` after changing `apps/api/openapi.yaml` and commit the generated types. Run `pnpm test:web` for the package tests.

See the [Semantic Atlas workspace guide](../../docs/semantic-atlas-workspace.md) for controls, exports and projection coverage.
