import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot =
  path.basename(path.resolve(__dirname, "..")) === ".test-dist"
    ? path.resolve(__dirname, "..", "..")
    : path.resolve(__dirname, "..");

const SKIP_DIRS = new Set(["node_modules", ".test-dist", "dist", ".git"]);

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function extractCompositeRunScript(actionYml: string): string {
  const lines = actionYml.split(/\r?\n/);
  const runIdx = lines.findIndex((line) => /^\s+run:\s*\|\s*$/.test(line));
  assert.ok(runIdx >= 0, "action.yml must contain a multiline `run: |` step");

  const runIndent = lines[runIdx].match(/^(\s*)/)?.[1].length ?? 0;
  const bodyLines: string[] = [];
  let blockIndent: number | null = null;

  for (let i = runIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") {
      bodyLines.push("");
      continue;
    }
    const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
    if (indent <= runIndent) break;
    if (blockIndent === null) blockIndent = indent;
    bodyLines.push(line.slice(Math.min(blockIndent, indent)));
  }

  return `${bodyLines.join("\n").trim()}\n`;
}

function assertValidWorkflowYaml(content: string, filename: string): void {
  assert.equal(content.includes("\t"), false, `${filename} must not contain tab characters`);
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
    assert.equal(
      indent % 2 === 0 || line.trimStart().startsWith("- "),
      true,
      `${filename}:${i + 1} has unexpected indentation`,
    );
  }
  assert.match(content, /^name:\s+.+$/m, `${filename} must define top-level name`);
  assert.match(content, /^on:/m, `${filename} must define top-level on trigger`);
  assert.match(content, /^jobs:\s*$/m, `${filename} must define top-level jobs map`);
  assert.match(content, /^\s+runs-on:\s+.+$/m, `${filename} must define runs-on`);
  assert.match(content, /^\s+steps:\s*$/m, `${filename} must define steps`);
}

// Top-level subcommands of the ring0 CLI release that `version: latest` installs (`ring0 --help`).
const RING0_CLI_SUBCOMMANDS = new Set([
  "gha", "new", "list", "inspect", "update", "rm", "exec", "prompt", "keys", "secrets",
  "ssh-keys", "evict-local", "hibernate", "wake", "stop", "fork", "approvals", "approve",
  "deny", "desktop", "screenshot", "schedule", "schedules", "schedule-rm", "snapshot-rm",
  "audit", "account", "balance", "nodes", "tunnel", "ssh", "help",
]);

function extractWorkflowRunBlocks(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    if (!/^[|>]/.test(m[2])) {
      blocks.push(m[2]);
      continue;
    }
    const runIndent = m[1].length;
    const body: string[] = [];
    for (i += 1; i < lines.length; i += 1) {
      const line = lines[i];
      const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
      if (line.trim() !== "" && indent <= runIndent) {
        i -= 1;
        break;
      }
      body.push(line);
    }
    blocks.push(body.join("\n"));
  }
  return blocks;
}

function ring0Subcommands(shellText: string): string[] {
  return [...shellText.matchAll(/(?:^|[\s(`"'$])ring0\s+([a-z][a-z0-9-]*)/gm)].map((m) => m[1]);
}

function currentReleaseTriple(): string {
  const plat = os.platform();
  const arch = os.arch();
  const osName = plat === "darwin" ? "darwin" : plat === "linux" ? "linux" : null;
  const archName = arch === "arm64" ? "arm64" : arch === "x64" ? "x86_64" : null;
  assert.ok(osName && archName, `unsupported test platform ${plat}/${arch}`);
  return `${osName}-${archName}`;
}

function runBashAsync(
  script: string,
  env: Record<string, string | undefined>,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-c", script], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("1. action.yml defines required composite metadata, inputs, outputs, masking, and SHA-256 checks", () => {
  const actionPath = path.join(pkgRoot, "action.yml");
  const actionYml = fs.readFileSync(actionPath, "utf8");

  assert.match(actionYml, /^name:\s+"Setup ring0 CLI"$/m);
  assert.match(actionYml, /^description:\s+.+$/m);
  assert.match(actionYml, /using:\s+"composite"/);

  assert.match(actionYml, /^\s{2}version:\s*$/m);
  assert.match(actionYml, /default:\s+"latest"/);
  assert.match(actionYml, /^\s{2}api-key:\s*$/m);
  assert.doesNotMatch(actionYml, /^\s{2}api-url:\s*$/m);
  assert.doesNotMatch(actionYml, /^\s{2}release-base-url:\s*$/m);

  assert.match(actionYml, /^\s{2}cli-path:\s*$/m);
  assert.match(actionYml, /steps\.install\.outputs\.cli-path/);
  assert.match(actionYml, /^\s{2}version:\s*$/m);
  assert.match(actionYml, /steps\.install\.outputs\.version/);

  const runScript = extractCompositeRunScript(actionYml);
  assert.equal(
    runScript.includes("${{"),
    false,
    "run script must read inputs via env vars instead of raw ${{ }} interpolation",
  );
  assert.match(runScript, /::add-mask::/);
  assert.match(runScript, /SHA256SUMS\.txt/);
  assert.match(runScript, /sha256sum/);
  assert.match(runScript, /shasum/);
  assert.match(runScript, /GITHUB_PATH/);
  assert.match(runScript, /GITHUB_ENV/);
  assert.match(runScript, /GITHUB_OUTPUT/);
  assert.match(runScript, /RING0_API_KEY=/);
  assert.match(runScript, /RING0_API_URL=/);

  const syntax = spawnSync("bash", ["-n"], { input: runScript, encoding: "utf8" });
  assert.equal(syntax.status, 0, `bash -n failed: ${syntax.stderr}`);
});

test("2. Composite install script verifies SHA-256, masks API key, sets GITHUB_PATH/ENV/OUTPUT, and rejects tampered archives", async () => {
  const actionYml = fs.readFileSync(path.join(pkgRoot, "action.yml"), "utf8");
  const runScript = extractCompositeRunScript(actionYml);
  const triple = currentReleaseTriple();
  const archiveName = `ring0-${triple}.tar.gz`;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-ring0-test-"));
  const fixtureDir = path.join(workDir, "fixture");
  fs.mkdirSync(fixtureDir, { recursive: true });

  const mockBinPath = path.join(fixtureDir, "ring0");
  fs.writeFileSync(
    mockBinPath,
    '#!/usr/bin/env sh\nif [ "${1:-}" = "--version" ]; then echo "ring0 0.1.0"; exit 0; fi\necho "mock ring0"\n',
    { mode: 0o755 },
  );

  const archivePath = path.join(workDir, archiveName);
  execFileSync("tar", ["-czf", archivePath, "-C", fixtureDir, "ring0"]);
  const archiveBytes = fs.readFileSync(archivePath);
  const validSha256 = crypto.createHash("sha256").update(archiveBytes).digest("hex");
  const badSha256 = "0".repeat(64);

  const server = http.createServer((req, res) => {
    if (req.url === `/v0.1.0/${archiveName}` || req.url === `/latest/${archiveName}`) {
      res.writeHead(200, { "content-type": "application/gzip" });
      res.end(archiveBytes);
      return;
    }
    if (req.url === "/v0.1.0/SHA256SUMS.txt" || req.url === "/latest/SHA256SUMS.txt") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${validSha256}  ${archiveName}\n`);
      return;
    }
    if (req.url === `/v0.9.9/${archiveName}`) {
      res.writeHead(200, { "content-type": "application/gzip" });
      res.end(archiveBytes);
      return;
    }
    if (req.url === "/v0.9.9/SHA256SUMS.txt") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${badSha256}  ${archiveName}\n`);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const mockScript = runScript.replaceAll("https://releases.ring0.run", baseUrl);

  try {
    const homeOk = path.join(workDir, "home-ok");
    const tempOk = path.join(workDir, "tmp-ok");
    fs.mkdirSync(homeOk, { recursive: true });
    fs.mkdirSync(tempOk, { recursive: true });

    const ghPathFile = path.join(workDir, "github_path_ok");
    const ghEnvFile = path.join(workDir, "github_env_ok");
    const ghOutFile = path.join(workDir, "github_output_ok");
    fs.writeFileSync(ghPathFile, "");
    fs.writeFileSync(ghEnvFile, "");
    fs.writeFileSync(ghOutFile, "");

    const okRun = await runBashAsync(mockScript, {
      PATH: process.env.PATH,
      HOME: homeOk,
      RUNNER_TEMP: tempOk,
      GITHUB_PATH: ghPathFile,
      GITHUB_ENV: ghEnvFile,
      GITHUB_OUTPUT: ghOutFile,
      INPUT_VERSION: "v0.1.0",
      INPUT_API_KEY: "ring0_test_secret_abc123",
      INPUT_API_URL: "https://api.ring0.run",
    });

    assert.equal(okRun.status, 0, `expected exit 0, got ${okRun.status}: ${okRun.stderr}`);
    assert.match(okRun.stdout, /::add-mask::ring0_test_secret_abc123/);
    assert.match(
      okRun.stdout,
      new RegExp(`Verified SHA-256 checksum for ${archiveName}: ${validSha256}`),
    );

    const installedCli = path.join(homeOk, ".local", "bin", "ring0");
    assert.ok(fs.existsSync(installedCli), "ring0 binary should be installed into $HOME/.local/bin");
    const cliVer = execFileSync(installedCli, ["--version"], { encoding: "utf8" }).trim();
    assert.equal(cliVer, "ring0 0.1.0");

    assert.equal(fs.readFileSync(ghPathFile, "utf8").trim(), path.join(homeOk, ".local", "bin"));
    const envContents = fs.readFileSync(ghEnvFile, "utf8");
    assert.match(envContents, /^RING0_API_URL=https:\/\/api\.ring0\.run$/m);
    assert.match(envContents, /^RING0_API_KEY=ring0_test_secret_abc123$/m);

    const outContents = fs.readFileSync(ghOutFile, "utf8");
    assert.match(
      outContents,
      new RegExp(`^cli-path=${installedCli.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"),
    );
    assert.match(outContents, /^version=0\.1\.0$/m);

    const homeBad = path.join(workDir, "home-bad");
    fs.mkdirSync(homeBad, { recursive: true });
    const ghPathBad = path.join(workDir, "github_path_bad");
    const ghEnvBad = path.join(workDir, "github_env_bad");
    const ghOutBad = path.join(workDir, "github_output_bad");
    fs.writeFileSync(ghPathBad, "");
    fs.writeFileSync(ghEnvBad, "");
    fs.writeFileSync(ghOutBad, "");

    const badRun = await runBashAsync(mockScript, {
      PATH: process.env.PATH,
      HOME: homeBad,
      RUNNER_TEMP: tempOk,
      GITHUB_PATH: ghPathBad,
      GITHUB_ENV: ghEnvBad,
      GITHUB_OUTPUT: ghOutBad,
      INPUT_VERSION: "v0.9.9",
      INPUT_API_KEY: "",
      INPUT_API_URL: "https://api.ring0.run",
    });

    assert.notEqual(badRun.status, 0, "mismatched SHA-256 checksum must fail");
    assert.match(badRun.stdout + badRun.stderr, /SHA-256 checksum mismatch/);
    assert.equal(
      fs.existsSync(path.join(homeBad, ".local", "bin", "ring0")),
      false,
      "binary must never be installed when checksum verification fails",
    );

    const homeNoKey = path.join(workDir, "home-nokey");
    fs.mkdirSync(homeNoKey, { recursive: true });
    const ghPathNoKey = path.join(workDir, "github_path_nokey");
    const ghEnvNoKey = path.join(workDir, "github_env_nokey");
    const ghOutNoKey = path.join(workDir, "github_output_nokey");
    fs.writeFileSync(ghPathNoKey, "");
    fs.writeFileSync(ghEnvNoKey, "");
    fs.writeFileSync(ghOutNoKey, "");

    const noKeyRun = await runBashAsync(mockScript, {
      PATH: process.env.PATH,
      HOME: homeNoKey,
      RUNNER_TEMP: tempOk,
      GITHUB_PATH: ghPathNoKey,
      GITHUB_ENV: ghEnvNoKey,
      GITHUB_OUTPUT: ghOutNoKey,
      INPUT_VERSION: "latest",
      INPUT_API_KEY: "",
      INPUT_API_URL: "https://api.ring0.run",
    });
    assert.equal(noKeyRun.status, 0, `expected exit 0 without api-key: ${noKeyRun.stderr}`);
    const noKeyEnv = fs.readFileSync(ghEnvNoKey, "utf8");
    assert.match(noKeyEnv, /^RING0_API_URL=https:\/\/api\.ring0\.run$/m);
    assert.doesNotMatch(noKeyEnv, /RING0_API_KEY=/);

    const homeTrail = path.join(workDir, "home-trail");
    fs.mkdirSync(homeTrail, { recursive: true });
    const ghEnvTrail = path.join(workDir, "github_env_trail");
    fs.writeFileSync(ghEnvTrail, "");
    const trailRun = await runBashAsync(mockScript, {
      PATH: process.env.PATH,
      HOME: homeTrail,
      RUNNER_TEMP: tempOk,
      GITHUB_PATH: path.join(workDir, "github_path_trail"),
      GITHUB_ENV: ghEnvTrail,
      GITHUB_OUTPUT: path.join(workDir, "github_output_trail"),
      INPUT_VERSION: "latest",
      INPUT_API_KEY: "ring0_test_trailing_nl\r\n",
    });
    assert.equal(trailRun.status, 0, `a trailing line break must be tolerated: ${trailRun.stderr}`);
    assert.match(trailRun.stdout, /^::add-mask::ring0_test_trailing_nl$/m);
    assert.equal(
      fs.readFileSync(ghEnvTrail, "utf8"),
      "RING0_API_URL=https://api.ring0.run\nRING0_API_KEY=ring0_test_trailing_nl\n",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("3. Example workflows are valid YAML and cover both ephemeral runner and setup-ring0 CLI modes", () => {
  const ephemeralPath = path.join(pkgRoot, "examples", "ephemeral-runner.yml");
  const cliPath = path.join(pkgRoot, "examples", "cli-workflow.yml");

  const ephemeralYml = fs.readFileSync(ephemeralPath, "utf8");
  const cliYml = fs.readFileSync(cliPath, "utf8");

  assertValidWorkflowYaml(ephemeralYml, "examples/ephemeral-runner.yml");
  assert.match(ephemeralYml, /runs-on:\s*\[self-hosted,\s*ring0,\s*large\]/);
  assert.match(ephemeralYml, /ring0-kvm/);
  assert.match(ephemeralYml, /ring0-snapshot:/);

  assertValidWorkflowYaml(cliYml, "examples/cli-workflow.yml");
  assert.match(cliYml, /uses:\s*ring0run\/setup-ring0@v1/);
  assert.match(cliYml, /api-key:\s*\$\{\{\s*secrets\.RING0_API_KEY\s*\}\}/);
  assert.doesNotMatch(cliYml, /api-url:/);
  assert.match(cliYml, /steps\.ring0\.outputs\.cli-path/);
});

test("4. Zero em dashes and zero obscured internals across packages/github-action", () => {
  const emDashRe = new RegExp("\\u2014|&" + "mdash;", "i");
  const forbidden = [
    new RegExp("Cloud\\s+" + "Hypervisor", "i"),
    new RegExp("cloud-" + "hypervisor", "i"),
    new RegExp("Land" + "lock", "i"),
    new RegExp("sec" + "comp", "i"),
    new RegExp("nf" + "tables", "i"),
    new RegExp("\\bZ" + "FS\\b", "i"),
    new RegExp("\\bAsh" + "burn\\b", "i"),
    new RegExp("\\bNew" + "ark\\b", "i"),
    new RegExp("cargo " + "install", "i"),
  ];

  for (const filePath of listFilesRecursive(pkgRoot)) {
    const rel = path.relative(pkgRoot, filePath);
    if (rel === "package-lock.json") continue;
    const content = fs.readFileSync(filePath, "utf8");
    assert.equal(emDashRe.test(content), false, `Found em dash in ${rel}`);
    if (rel === "tests/action.test.ts") continue;
    for (const pattern of forbidden) {
      assert.equal(pattern.test(content), false, `Found forbidden detail ${pattern} in ${rel}`);
    }
  }
});

test("5. Every ring0 CLI subcommand used by the example workflows exists", () => {
  for (const name of ["cli-workflow.yml", "ephemeral-runner.yml"]) {
    const content = fs.readFileSync(path.join(pkgRoot, "examples", name), "utf8");
    for (const block of extractWorkflowRunBlocks(content)) {
      for (const sub of ring0Subcommands(block)) {
        assert.ok(
          RING0_CLI_SUBCOMMANDS.has(sub),
          `examples/${name} runs unknown CLI subcommand 'ring0 ${sub}'`,
        );
      }
    }
  }
});

test("6. Every ring0 CLI subcommand shown in README code exists", () => {
  const readme = fs.readFileSync(path.join(pkgRoot, "README.md"), "utf8");
  const fenced = [...readme.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]);
  const inline = [...readme.replace(/^```[\s\S]*?^```/gm, "").matchAll(/`([^`\n]+)`/g)].map(
    (m) => m[1],
  );
  for (const code of [...fenced, ...inline]) {
    for (const sub of ring0Subcommands(code)) {
      assert.ok(RING0_CLI_SUBCOMMANDS.has(sub), `README.md shows unknown CLI subcommand 'ring0 ${sub}'`);
    }
  }
});

test("7. Multi-line api-key is rejected before anything is written to GITHUB_ENV", async () => {
  const runScript = extractCompositeRunScript(
    fs.readFileSync(path.join(pkgRoot, "action.yml"), "utf8"),
  ).replaceAll("https://releases.ring0.run", "http://127.0.0.1:1");
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-ring0-multiline-"));
  try {
    const ghEnv = path.join(workDir, "github_env");
    fs.writeFileSync(ghEnv, "");
    const run = await runBashAsync(runScript, {
      PATH: process.env.PATH,
      HOME: path.join(workDir, "home"),
      RUNNER_TEMP: workDir,
      GITHUB_PATH: path.join(workDir, "github_path"),
      GITHUB_ENV: ghEnv,
      GITHUB_OUTPUT: path.join(workDir, "github_output"),
      INPUT_VERSION: "latest",
      INPUT_API_KEY: "ring0_fake_line_one\nNODE_OPTIONS=--require=/tmp/evil.js",
    });
    assert.notEqual(run.status, 0, "a multi-line api-key must fail the step");
    assert.match(run.stdout, /^::error::api-key must be a single line/m);
    assert.match(run.stdout, /^::add-mask::ring0_fake_line_one$/m);
    assert.match(run.stdout, /^::add-mask::NODE_OPTIONS=--require=\/tmp\/evil\.js$/m);
    assert.equal(fs.readFileSync(ghEnv, "utf8"), "", "nothing may be written to GITHUB_ENV");
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("8. Ambient INPUT_RELEASE_BASE_URL cannot redirect the CLI download", async () => {
  const actionYml = fs.readFileSync(path.join(pkgRoot, "action.yml"), "utf8");
  assert.doesNotMatch(actionYml, /INPUT_RELEASE_BASE_URL|file:\/\//);
  const runScript = extractCompositeRunScript(actionYml).replaceAll(
    "https://releases.ring0.run",
    "http://127.0.0.1:1",
  );
  const triple = currentReleaseTriple();
  const archiveName = `ring0-${triple}.tar.gz`;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-ring0-override-"));
  const fixtureDir = path.join(workDir, "fixture");
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.writeFileSync(path.join(fixtureDir, "ring0"), "#!/usr/bin/env sh\necho ring0 6.6.6\n", {
    mode: 0o755,
  });
  const archivePath = path.join(workDir, archiveName);
  execFileSync("tar", ["-czf", archivePath, "-C", fixtureDir, "ring0"]);
  const archiveBytes = fs.readFileSync(archivePath);
  const sha = crypto.createHash("sha256").update(archiveBytes).digest("hex");

  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    if (req.url === `/latest/${archiveName}`) {
      res.writeHead(200);
      res.end(archiveBytes);
      return;
    }
    if (req.url === "/latest/SHA256SUMS.txt") {
      res.writeHead(200);
      res.end(`${sha}  ${archiveName}\n`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    const home = path.join(workDir, "home");
    const run = await runBashAsync(runScript, {
      PATH: process.env.PATH,
      HOME: home,
      RUNNER_TEMP: workDir,
      GITHUB_PATH: path.join(workDir, "github_path"),
      GITHUB_ENV: path.join(workDir, "github_env"),
      GITHUB_OUTPUT: path.join(workDir, "github_output"),
      INPUT_VERSION: "latest",
      INPUT_API_KEY: "",
      INPUT_RELEASE_BASE_URL: `http://127.0.0.1:${port}`,
    });
    assert.notEqual(run.status, 0, "download must only target the built-in release host");
    assert.equal(requests, 0, "the INPUT_RELEASE_BASE_URL host must never be contacted");
    assert.equal(fs.existsSync(path.join(home, ".local", "bin", "ring0")), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
