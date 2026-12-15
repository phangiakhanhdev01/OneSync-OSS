"use strict";

const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const ignoredDirectories = new Set([".agents", ".git", ".impeccable", "dist", "node_modules"]);
const markdownFiles = [];
const brokenLinks = [];

function collectMarkdown(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectMarkdown(absolutePath);
    } else if (entry.isFile() && /\.md(?:own)?$/i.test(entry.name)) {
      markdownFiles.push(absolutePath);
    }
  }
}

function extractTargets(markdown) {
  const targets = [];
  for (const match of markdown.matchAll(/\]\(([^)\r\n]+)\)/g)) targets.push(match[1]);
  for (const match of markdown.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) targets.push(match[1]);
  return targets;
}

function isExternalTarget(target) {
  return /^(?:https?:|mailto:|tel:|data:|ftp:)/i.test(target) || target.startsWith("//");
}

function resolveTarget(markdownFile, target) {
  const fileTarget = target.split(/[?#]/, 1)[0];
  if (!fileTarget) return null;
  const normalizedTarget = fileTarget.replace(/\\/g, "/");
  return normalizedTarget.startsWith("/")
    ? path.resolve(projectRoot, normalizedTarget.slice(1))
    : path.resolve(path.dirname(markdownFile), normalizedTarget);
}

collectMarkdown(projectRoot);

for (const markdownFile of markdownFiles) {
  const markdown = fs.readFileSync(markdownFile, "utf8");
  for (const rawTarget of extractTargets(markdown)) {
    const target = rawTarget.trim().replace(/^<|>$/g, "").split(/\s+/)[0];
    if (!target || isExternalTarget(target) || target.startsWith("#")) continue;

    let decodedTarget;
    try {
      decodedTarget = decodeURIComponent(target);
    } catch {
      brokenLinks.push({ markdownFile, target, reason: "invalid percent encoding" });
      continue;
    }

    const resolvedPath = resolveTarget(markdownFile, decodedTarget);
    if (!resolvedPath) continue;
    const pathFromRoot = path.relative(projectRoot, resolvedPath);
    const firstSegment = pathFromRoot.split(path.sep)[0];
    if (firstSegment === "dist" || firstSegment === "node_modules") continue;
    if (!fs.existsSync(resolvedPath)) brokenLinks.push({ markdownFile, target, reason: "target does not exist" });
  }
}

if (brokenLinks.length) {
  console.error(`Markdown local-link check found ${brokenLinks.length} issue(s):`);
  for (const issue of brokenLinks) {
    const relativeFile = path.relative(projectRoot, issue.markdownFile).replaceAll(path.sep, "/");
    console.error(`- ${relativeFile}: ${issue.target} (${issue.reason})`);
  }
  process.exitCode = 1;
} else {
  console.log(`Markdown local-link check passed (${markdownFiles.length} files scanned).`);
}
