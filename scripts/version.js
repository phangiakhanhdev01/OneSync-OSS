"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

async function writeAtomic(filePath, contents) {
  const temporaryPath = path.join(path.dirname(filePath), `.onesync-${randomUUID()}.tmp`);
  const file = await fs.open(temporaryPath, "wx");
  try {
    try {
      await file.writeFile(contents, "utf8");
    } finally {
      await file.close();
    }
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.unlink(temporaryPath).catch(() => {});
  }
}

function nextVersion(current, level) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(current)) {
    throw new Error("Version bumps require a stable MAJOR.MINOR.PATCH version.");
  }
  const index = ["major", "minor", "patch"].indexOf(level);
  if (index < 0) throw new Error("Use patch, minor or major.");
  const parts = current.split(".").map(Number);
  parts[index] += 1;
  for (let position = index + 1; position < parts.length; position += 1) parts[position] = 0;
  if (!parts.every(Number.isSafeInteger)) throw new Error("Version component exceeds the safe integer range.");
  return parts.join(".");
}

async function bumpVersion(root, level, note = "", date = new Date()) {
  const output = path.join(root, "dist");
  await fs.mkdir(output, { recursive: true });
  const lockPath = path.join(output, ".version.lock");
  const lock = await fs.open(lockPath, "wx");
  const names = ["package.json", "package-lock.json", "config/release-notes.json", "RELEASE_NOTES.md"];
  const originals = new Map();
  const changed = [];
  try {
    for (const name of names) originals.set(name, await fs.readFile(path.join(root, name), "utf8"));
    const metadata = JSON.parse(originals.get("package.json"));
    const packageLock = JSON.parse(originals.get("package-lock.json"));
    const releaseMetadata = JSON.parse(originals.get("config/release-notes.json"));
    if (packageLock.version !== metadata.version || packageLock.packages?.[""]?.version !== metadata.version) {
      throw new Error("Package and lockfile versions disagree; repair them before bumping.");
    }
    if (typeof releaseMetadata.developer !== "string" || !Array.isArray(releaseMetadata.releases)) {
      throw new Error("Shared release metadata was not found or is invalid.");
    }

    const version = nextVersion(metadata.version, level);
    if (releaseMetadata.releases.some((release) => release.version === version)) {
      throw new Error(`Release notes already exist for ${version}.`);
    }
    metadata.version = version;
    packageLock.version = version;
    packageLock.packages[""].version = version;

    const hasCustomNote = typeof note === "string" && note.length > 0;
    const dateString = date.toISOString().slice(0, 10);
    const entry = {
      version,
      date: dateString,
      draft: !hasCustomNote,
      title: { en: `Update ${version}`, vi: `Cập nhật ${version}` },
      items: hasCustomNote
        ? { en: [note], vi: [note] }
        : {
          en: ["Add release notes before building."],
          vi: ["Bổ sung ghi chú phát hành trước khi build."],
        },
    };
    releaseMetadata.releases.unshift(entry);

    const heading = "# OneSync Release Notes";
    const markdown = originals.get("RELEASE_NOTES.md").trim() || heading;
    if (!markdown.startsWith(heading)) throw new Error("Release notes Markdown heading was not found.");
    const markdownItems = `- ${entry.items.en[0]}`;
    const notesMarkdown = markdown.replace(heading, () =>
      `${heading}\n\n## ${version} - ${dateString}\n\n### ${entry.title.en}${entry.draft ? " (DRAFT)" : ""}\n\n${markdownItems}`);

    const updates = [
      JSON.stringify(metadata, null, 2) + "\n",
      JSON.stringify(packageLock, null, 2) + "\n",
      JSON.stringify(releaseMetadata, null, 2) + "\n",
      notesMarkdown + "\n",
    ];
    for (const [index, name] of names.entries()) {
      await writeAtomic(path.join(root, name), updates[index]);
      changed.push(name);
    }
    return { version, draft: entry.draft };
  } catch (error) {
    const failed = [];
    for (const name of changed.reverse()) {
      try {
        await writeAtomic(path.join(root, name), originals.get(name));
      } catch (rollbackError) {
        failed.push(`${name} (${rollbackError.message})`);
      }
    }
    if (failed.length) {
      throw new Error(`${error.message}. Could not restore ${failed.join(", ")}.`, { cause: error });
    }
    throw error;
  } finally {
    await lock.close();
    await fs.unlink(lockPath);
  }
}

if (require.main === module) {
  bumpVersion(path.resolve(__dirname, ".."), process.argv[2], process.argv.slice(3).join(" "))
    .then(({ version, draft }) => {
      console.log(`Version: ${version}${draft ? " — edit shared JSON and Markdown release notes before building." : ""}`);
    })
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { nextVersion, bumpVersion };
