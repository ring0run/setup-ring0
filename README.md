# `ring0run/setup-ring0`

Official GitHub Action and ephemeral runner workflow templates for running CI jobs on dedicated [`ring0.run`](https://ring0.run) Linux microVMs on 1:1 US bare metal.

Your organization needs an active subscription to run jobs on Ring0 or create an API key.

## Using with AI Agents

If you are using an AI coding agent with this repository, point it to [`AGENTS.md`](./AGENTS.md) and the live platform reference rather than relying on static README lists:

- Concise index: [`https://ring0.run/llms.txt`](https://ring0.run/llms.txt)
- Full platform reference: [`https://ring0.run/llms-full.txt`](https://ring0.run/llms-full.txt)
- Interactive docs: [`https://ring0.run/docs`](https://ring0.run/docs)

## Two Ways to Integrate

1. **Drop-In Ephemeral Runners (`runs-on: [self-hosted, ring0, ...]`)**: Every queued GitHub Actions job boots a fresh, isolated Linux microVM with native Docker and optional `/dev/kvm`, runs the job, and destroys the microVM on completion with zero idle compute billing.
2. **CLI Setup Action (`uses: ring0run/setup-ring0@v1`)**: Installs the SHA-256 verified `ring0` CLI on any GitHub-hosted or self-hosted runner and configures masked credentials for scripting microVMs directly from workflow steps.

---

## Mode 1: Drop-In Ephemeral Runners (`runs-on`)

Connect your repositories in under a minute using the `ring0-ci` GitHub App:

1. Open [`https://ring0.run/console/ci-runners`](https://ring0.run/console/ci-runners) and click **Connect GitHub** -> **Install Ring0 CI on GitHub** ([`https://github.com/apps/ring0-ci/installations/new`](https://github.com/apps/ring0-ci/installations/new)).
2. Choose the repositories to enable and pick your default runner tier.
3. Update `runs-on` in your workflow YAML (see [`examples/ephemeral-runner.yml`](./examples/ephemeral-runner.yml)):

```yaml
jobs:
  test:
    runs-on: [self-hosted, ring0, large]
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm test
```

Prefer manual webhook or CLI setup with a PAT instead of the GitHub App? Follow the manual integration guide at [`https://ring0.run/docs`](https://ring0.run/docs).

### Label Overrides

Any job matching your integration's required labels can override compute tier, nested virtualization, or warm-cache snapshot per job:

| Workflow Label | Effect |
| :--- | :--- |
| `ring0-micro` (or `micro`) | 1 vCPU / 2 GiB RAM dedicated microVM |
| `ring0-small` (or `small`) | 2 vCPU / 4 GiB RAM dedicated microVM |
| `ring0-default` (or `default`) | 4 vCPU / 8 GiB RAM dedicated microVM |
| `ring0-large` (or `large`) | 8 vCPU / 16 GiB RAM dedicated microVM |
| `ring0-xlarge` (or `xlarge`) | 16 vCPU / 32 GiB RAM dedicated microVM |
| `ring0-kvm` | Enable opt-in hardware `/dev/kvm` nested virtualization |
| `ring0-snapshot:<id>` | Boot the ephemeral runner directly from a warm-cache snapshot |

See [`ring0.run`](https://ring0.run) for full hardware specs and current pricing.

### Warm-Cache Snapshot Tips

Instead of downloading toolchains, Docker layers, Cargo crates, or `node_modules` from scratch on every CI run:

1. Boot a template microVM (`ring0 new --name ci-cache-base --size large`), install dependencies, and pre-warm your build caches.
2. Take a persistent snapshot with the API (the CLI has no snapshot-create subcommand) and note the returned `snapshot_id`: `curl -fsS -X POST "https://api.ring0.run/api/v1/sandboxes/<sandbox-id>/snapshots" -H "Authorization: Bearer $RING0_API_KEY" -H "Content-Type: application/json" -d '{"label":"ci-cache-main"}'`.
3. Hibernate the template microVM (`ring0 hibernate <sandbox-id>`) so it sleeps with zero compute billing between periodic cache refreshes.
4. Set `cache_snapshot_id` on your CI integration (or add `ring0-snapshot:<id>` to `runs-on`) so every ephemeral runner boots warm with caches already on disk.

---

## Mode 2: CLI Setup Action (`ring0run/setup-ring0@v1`)

Install the `ring0` CLI on any GitHub-hosted or self-hosted runner (Linux `x86_64`, macOS `arm64`, or macOS `x86_64`). See [`examples/cli-workflow.yml`](./examples/cli-workflow.yml) for a full workflow.

```yaml
steps:
  - uses: ring0run/setup-ring0@v1
    with:
      api-key: ${{ secrets.RING0_API_KEY }}

  - run: ring0 balance
```

### Action Inputs

| Input | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `version` | No | `latest` | CLI release version (`latest` or release tag such as `v0.1.0`). |
| `api-key` | No | `""` | Optional API key exported to `RING0_API_KEY` in `GITHUB_ENV` with `::add-mask::` log redaction. |

### Action Outputs

| Output | Description |
| :--- | :--- |
| `cli-path` | Absolute path to the installed `ring0` binary (`$HOME/.local/bin/ring0`). |
| `version` | Resolved version reported by the installed `ring0` binary. |

### Security Guarantees

- **Strict SHA-256 verification:** Downloads `SHA256SUMS.txt` alongside the archive and verifies the digest before extracting or installing.
- **Automatic log masking:** Emits `::add-mask::` before writing `RING0_API_KEY` to `GITHUB_ENV`.
- **Safe input handling:** Passes action inputs strictly through step `env:` variables rather than raw shell interpolation.
- **Dedicated isolation per CI job:** Ephemeral runners execute inside single-use Linux microVMs on 1:1 US bare metal and tear down cleanly when the job finishes.

## Development

```bash
npm install
npm run typecheck
npm test
```
