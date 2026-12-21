const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs } = require("node:util");

function run(cwd, command, args, codes = [0]) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!codes.includes(result.status))
    throw new Error(
      command + " " + args[0] + " failed: " + result.stderr.trim(),
    );
  return result.stdout;
}

function runNpm(cwd, args) {
  if (process.platform === "win32") {
    const npm = path.join(
      path.dirname(process.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    return run(cwd, process.execPath, [npm, ...args], [0, 1]);
  }
  return run(cwd, "npm", args, [0, 1]);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function npmFindings(report, lock, project, scope) {
  if (
    report.error ||
    !report.vulnerabilities ||
    typeof report.vulnerabilities !== "object" ||
    Array.isArray(report.vulnerabilities) ||
    report.metadata?.vulnerabilities?.total !==
      Object.keys(report.vulnerabilities).length ||
    !lock.packages
  ) {
    throw new Error(
      "Invalid npm audit or lockfile output: " + project + " (" + scope + ")",
    );
  }
  const findings = [];
  for (const entry of Object.values(report.vulnerabilities)) {
    if (
      !nonEmptyString(entry.name) ||
      !Array.isArray(entry.via) ||
      !entry.via.length
    )
      throw new Error("Missing npm advisory for " + project);
    let versions;
    for (const advisory of entry.via) {
      // npm counts parent packages too. Only skip a reference if its dependency is in the report.
      if (typeof advisory === "string") {
        if (!Object.hasOwn(report.vulnerabilities, advisory))
          throw new Error("Missing npm dependency advisory for " + project);
        continue;
      }
      if (
        !advisory.source ||
        !["info", "low", "moderate", "high", "critical"].includes(
          advisory.severity,
        )
      ) {
        throw new Error("Malformed npm advisory for " + project);
      }
      if (!versions) {
        const installed = entry.nodes.map(
          (name) => lock.packages[name]?.version,
        );
        if (!installed.length || !installed.every(nonEmptyString))
          throw new Error("Cannot identify npm advisory package version");
        versions = new Set(installed);
      }
      for (const version of versions) {
        findings.push({
          id: String(advisory.source),
          package: project + ":" + entry.name,
          version,
          severity: advisory.severity,
          scope,
        });
      }
    }
  }
  if (report.metadata.vulnerabilities.total && !findings.length)
    throw new Error("No direct npm advisories found for " + project);
  return findings;
}

function rustFindings(report, sarif, runtimeTree) {
  const { list, count, found } = report.vulnerabilities ?? {};
  if (
    !Array.isArray(list) ||
    (count !== undefined && count !== list.length) ||
    (found !== undefined && found !== Boolean(list.length)) ||
    !Array.isArray(sarif.runs)
  ) {
    throw new Error("Invalid cargo audit output");
  }
  const runtime = new Set();
  for (const line of runtimeTree.split(/\r?\n/)) {
    const dependency = /^([A-Za-z0-9_-]+) v([^\s]+)/.exec(line);
    if (dependency) runtime.add(dependency[1] + "@" + dependency[2]);
  }
  if (runtime.size === 0)
    throw new Error("Cargo Windows runtime dependency graph is empty");
  const scores = new Map();
  for (const run of sarif.runs) {
    for (const rule of run.tool?.driver?.rules ?? []) {
      const raw = rule.properties?.["security-severity"];
      // Number() alone turns blanks, false and empty arrays into a low score.
      const score =
        typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim())
          ? Number(raw)
          : raw;
      if (Number.isFinite(score) && score >= 0 && score <= 10)
        scores.set(rule.id, score);
    }
  }
  return list.map(({ advisory, package: pkg }) => {
    if (![advisory?.id, pkg?.name, pkg?.version].every(nonEmptyString))
      throw new Error("Missing cargo audit advisory or package identity");
    const score = scores.get(advisory.id);
    const severity = !Number.isFinite(score)
      ? "unrated"
      : score >= 9
        ? "critical"
        : score >= 7
          ? "high"
          : score >= 4
            ? "moderate"
            : "low";
    return {
      id: advisory.id,
      package: "cargo:" + pkg.name,
      version: pkg.version,
      severity,
      scope: runtime.has(pkg.name + "@" + pkg.version)
        ? "runtime"
        : "development-or-other-target",
    };
  });
}

function key(finding) {
  return [finding.package, finding.id, finding.version].join("|");
}

function isBlocking(finding) {
  return (
    finding.scope === "runtime" &&
    ["high", "critical"].includes(finding.severity)
  );
}

function newBlockingFindings(current, baseline) {
  const known = new Set(baseline.filter(isBlocking).map(key));
  return current.filter(
    (finding) => isBlocking(finding) && !known.has(key(finding)),
  );
}

// A release cannot rely on the last PR or a previous main audit. Unrated
// runtime RustSec advisories also block: lack of a score is not a clearance.
function releaseBlockingFindings(current) {
  return current.filter(
    (finding) =>
      isBlocking(finding) ||
      (finding.scope === "runtime" && finding.severity === "unrated"),
  );
}

function collect(repo, development) {
  const findings = [];
  const raw = {};
  for (const project of [".", "tauri-ui"]) {
    const cwd = path.resolve(repo, project);
    const lock = JSON.parse(
      fs.readFileSync(path.join(cwd, "package-lock.json"), "utf8"),
    );
    const args = ["audit", "--json", "--package-lock-only", "--ignore-scripts"];
    const prod = JSON.parse(runNpm(cwd, [...args, "--omit=dev"]));
    raw[project + "-npm-runtime"] = prod;
    const runtime = npmFindings(prod, lock, project, "runtime");
    findings.push(...runtime);
    if (development) {
      const all = JSON.parse(runNpm(cwd, args));
      raw[project + "-npm-all"] = all;
      const prodKeys = new Set(runtime.map(key));
      findings.push(
        ...npmFindings(all, lock, project, "development").filter(
          (row) => !prodKeys.has(key(row)),
        ),
      );
    }
  }
  const lock = "tauri-ui/src-tauri/Cargo.lock";
  const cargoArgs = ["audit", "--no-fetch", "--file", lock];
  raw.cargo = JSON.parse(run(repo, "cargo", [...cargoArgs, "--json"], [0, 1]));
  const sarif = JSON.parse(
    run(repo, "cargo", [...cargoArgs, "--format", "sarif"], [0, 1]),
  );
  const tree = run(repo, "cargo", [
    "tree",
    "--locked",
    "--manifest-path",
    "tauri-ui/src-tauri/Cargo.toml",
    "--target",
    "x86_64-pc-windows-msvc",
    "--edges",
    "normal",
    "--prefix",
    "none",
  ]);
  findings.push(...rustFindings(raw.cargo, sarif, tree));
  return { findings, raw };
}

function main() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      out: { type: "string" },
      release: { type: "boolean", default: false },
    },
  });
  const repo = run(process.cwd(), "git", [
    "rev-parse",
    "--show-toplevel",
  ]).trim();
  if (!values.out) throw new Error("--out is required");
  if (values.release && values.base)
    throw new Error("--release and --base are mutually exclusive");
  if (values.base && !/^[0-9a-f]{40}$/i.test(values.base))
    throw new Error("--base must be a full commit SHA");
  const output = path.resolve(repo, values.out);
  fs.mkdirSync(output, { recursive: true });
  run(repo, "cargo", ["audit", "update-db"]);
  const current = collect(repo, true);
  let baseline;
  if (values.base) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "onesync-audit-base-"));
    const checkout = path.join(temp, "base");
    run(repo, "git", ["worktree", "add", "--detach", checkout, values.base]);
    try {
      baseline = collect(checkout, false);
    } finally {
      run(repo, "git", ["worktree", "remove", checkout]);
      fs.rmdirSync(temp);
    }
  }
  const newBlocking = baseline
    ? newBlockingFindings(current.findings, baseline.findings)
    : [];
  const failures = values.release
    ? releaseBlockingFindings(current.findings)
    : newBlocking;
  const summary = {
    base: values.base ?? null,
    findings: current.findings,
    newBlocking,
    ...(values.release && { releaseBlocking: failures }),
    rustWarnings: Object.fromEntries(
      Object.entries(current.raw.cargo.warnings ?? {}).map(
        ([kind, entries]) => [kind, entries.length],
      ),
    ),
  };
  const json = (name, value) =>
    fs.writeFileSync(
      path.join(output, name),
      JSON.stringify(value, null, 2) + "\n",
    );
  json("dependency-security-summary.json", summary);
  json("dependency-security-current.json", current.raw);
  if (baseline) json("dependency-security-baseline.json", baseline.raw);
  const rollup = {};
  for (const finding of current.findings) {
    const group = finding.scope + "/" + finding.severity;
    rollup[group] = (rollup[group] ?? 0) + 1;
  }
  console.log(
    "Dependency audit: " +
      JSON.stringify(rollup) +
      "; Rust warnings: " +
      JSON.stringify(summary.rustWarnings),
  );
  for (const failure of failures)
    console.error(
      (values.release
        ? "Release-blocking advisory: "
        : "New blocking advisory: ") + JSON.stringify(failure),
    );
  if (failures.length > 0) process.exitCode = 1;
}

module.exports = {
  npmFindings,
  rustFindings,
  newBlockingFindings,
  releaseBlockingFindings,
};
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
