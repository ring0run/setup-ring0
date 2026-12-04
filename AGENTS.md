# AGENTS.md

Official GitHub Action (`ring0run/setup-ring0`) and ephemeral microVM runner workflow templates for running GitHub Actions jobs on `ring0.run`.

## Canonical Reference
- Concise index: https://ring0.run/llms.txt
- Full platform reference: https://ring0.run/llms-full.txt
- Human and interactive docs: https://ring0.run/docs

## Environment
- Required: `RING0_API_KEY` (passed as `api-key` input for Mode 2 CLI setup, or configured via the `ring0-ci` GitHub App at https://ring0.run/console/ci-runners for Mode 1 runners)
- Optional overrides: `RING0_API_URL` (defaults to `https://api.ring0.run`) and `RING0_EDGE_URL` (defaults to `https://on.ring0.run`)

## Local Verification
```bash
npm run typecheck && npm test
```

## Conventions
- `ring0.run` is a US bare-metal platform with automatic server-side placement; do not expose or fabricate multi-region selectors.
- Keep tests in strict TypeScript and preserve SHA-256 verification and `::add-mask::` redaction in `action.yml`.
- Never use em dashes in copy, comments, docs, or tests.
