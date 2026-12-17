const { spawnSync } = require("node:child_process");
const TEST = "software_update::tests::verifies_the_release_setup_artifact";

function requireSinglePass(result) {
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("The signed Setup verifier failed.");
  const lines = result.stdout.split(/\r?\n/);
  const summaries = lines.filter((line) => line.startsWith("test result:"));
  if (
    lines.filter((line) => line === `test ${TEST} ... ok`).length !== 1 ||
    summaries.length !== 1 ||
    !/^test result: ok\. 1 passed; 0 failed; 0 ignored;/.test(summaries[0])
  ) {
    throw new Error(
      "Expected exactly one passing signed Setup verifier: " + TEST,
    );
  }
}

function main() {
  // Ordinary Rust unit runs can skip artifact verification. Release runs cannot.
  if (
    !process.env.ONESYNC_VERIFY_SIGNED_SETUP_PATH ||
    !process.env.ONESYNC_OSS_UPDATER_PUBLIC_KEY?.trim()
  )
    throw new Error("Signed Setup path and updater public key are required.");
  const result = spawnSync(
    "cargo",
    [
      "test",
      "--locked",
      "--manifest-path",
      "tauri-ui/src-tauri/Cargo.toml",
      "--lib",
      TEST,
      "--",
      "--exact",
      "--format",
      "pretty",
      "--color",
      "never",
    ],
    {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, CARGO_TERM_COLOR: "never" },
    },
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  requireSinglePass(result);
}

module.exports = { requireSinglePass };
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
