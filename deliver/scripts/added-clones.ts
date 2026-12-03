#!/usr/bin/env node
// Lists the copy-pasted blocks a change adds: clones (found by jscpd over the whole repo)
// where at least one side overlaps a line the change adds. Old clones stay out.
//
// Usage: node added-clones.ts --cwd <repo> --base <ref>
// Judges committed, staged, unstaged and untracked .ts/.tsx content against <ref>; test files are ignored.
// Exit 0: nothing found. Exit 1: findings printed as `path:start-end duplicates path:start-end`.
// jscpd only sees copied text. A function that exists elsewhere in another shape is the reviewer's job.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

interface CloneFile {
  name: string;
  startLoc: { line: number };
  endLoc: { line: number };
}

interface Clone {
  firstFile: CloneFile;
  secondFile: CloneFile;
}

interface JscpdReport {
  duplicates: Clone[];
}

interface CloneSide {
  name: string;
  start: number;
  end: number;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;

  return process.argv[index + 1];
}

const cwd = path.resolve(argValue("--cwd") ?? ".");

const base = argValue("--base") ?? "origin/main";

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
}

const TS_FILES = ["*.ts", "*.tsx"];

/** path → set of added line numbers; `null` means every line (an untracked file). */
function addedLines(): Map<string, Set<number> | null> {
  const added = new Map<string, Set<number> | null>();

  let current: string | undefined;
  for (const line of git(
    "diff",
    "-U0",
    "-w",
    "--no-color",
    base,
    "--",
    ...TS_FILES,
  ).split("\n")) {
    if (line.startsWith("+++ ")) {
      current = undefined;
      if (line.startsWith("+++ b/")) current = line.slice(6);

      if (current) added.set(current, new Set());

      continue;
    }

    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || !current) continue;

    const currentLines = added.get(current);
    if (!currentLines) continue;

    const start = Number(hunk[1]);

    let count = 1;
    if (hunk[2] !== undefined) count = Number(hunk[2]);

    for (let offset = 0; offset < count; offset += 1)
      currentLines.add(start + offset);
  }

  for (const file of git(
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    ...TS_FILES,
  ).split("\n")) {
    if (file) added.set(file, null);
  }

  return added;
}

const added = addedLines();

function touchesAddedLines({ name, start, end }: CloneSide): boolean {
  const file = path.relative(cwd, path.resolve(cwd, name));
  const lines = added.get(file);
  if (lines === undefined) return false;

  if (lines === null) return true;

  for (let line = start; line <= end; line += 1) {
    if (lines.has(line)) return true;
  }

  return false;
}

function describe({ name, start, end }: CloneSide): string {
  return `${path.relative(cwd, path.resolve(cwd, name))}:${start}-${end}`;
}

if (added.size === 0) process.exit(0);

const output = mkdtempSync(path.join(tmpdir(), "jscpd-"));

execFileSync(
  "npx",
  [
    "--yes",
    "jscpd@4",
    cwd,
    "--reporters",
    "json",
    "--output",
    output,
    "--format",
    "typescript,tsx",
    "--min-lines",
    "6",
    "--min-tokens",
    "60",
    "--ignore",
    "**/node_modules/**,**/dist/**,**/build/**,**/.next/**,**/.sst/**,**/.turbo/**,**/__tests__/**,**/*.test.*,**/*.spec.*",
    "--silent",
  ],
  { cwd, stdio: "ignore", maxBuffer: 256 * 1024 * 1024 },
);

const report: JscpdReport = JSON.parse(
  readFileSync(path.join(output, "jscpd-report.json"), "utf8"),
);

const sides = ({ firstFile, secondFile }: Clone): [CloneSide, CloneSide] => [
  {
    name: firstFile.name,
    start: firstFile.startLoc.line,
    end: firstFile.endLoc.line,
  },
  {
    name: secondFile.name,
    start: secondFile.startLoc.line,
    end: secondFile.endLoc.line,
  },
];

const findings: string[] = [];

for (const clone of report.duplicates) {
  const [first, second] = sides(clone);
  if (touchesAddedLines(first) || touchesAddedLines(second))
    findings.push(`${describe(first)} duplicates ${describe(second)}`);
}

for (const finding of findings) console.log(finding);

if (findings.length > 0) process.exit(1);
