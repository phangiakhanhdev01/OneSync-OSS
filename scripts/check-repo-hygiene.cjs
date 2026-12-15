"use strict";

const { execFileSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const tracked = execFileSync("git", ["ls-files", "--cached", "-z"], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 8 * 1024 * 1024,
}).split("\0");

const localRoot = /^(?:\.agents|\.impeccable|\.superpowers)\/|^skills-lock\.json$/i;
const generated = /(?:^|\/)(?:node_modules|dist(?:-ssr)?|target|coverage|\.vite|\.vitest|playwright-report|test-results|OneSyncData)(?:\/|$)|^assets\/brand\/generated\//i;
const privateFile = /\.(?:pfx|p12|key|sqlite(?:3)?|db)(?:-(?:shm|wal|journal))?$|(?:^|\/)(?:id_rsa|id_ed25519|OneSyncPortable\.flag)$/i;
const windowsInstaller = /\.(?:exe|msi)$|(?:^|\/)OneSync-[^/]*-win-[^/]*\.zip$/i;
const envTemplate = /^\.env\.(?:example|sample|template)$/i;

const violations = tracked.filter((file) => {
  const name = file.split("/").at(-1);
  return (
    localRoot.test(file) ||
    generated.test(file) ||
    privateFile.test(file) ||
    windowsInstaller.test(file) ||
    (/^\.env(?:\.|$)/i.test(name) && !envTemplate.test(name))
  );
});

if (violations.length) {
  console.error("Local-only files found in the Git index (see docs/REPOSITORY-HYGIENE.md):");
  for (const file of violations) console.error(`- ${file}`);
  process.exitCode = 1;
} else {
  console.log("Repository hygiene: no local-only files in the Git index.");
}
