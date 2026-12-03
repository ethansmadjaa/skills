#!/usr/bin/env node
// Link every root skill (a directory holding a SKILL.md) into ~/.claude/skills (Claude Code)
// and ~/.agents/skills (Codex and the other agents). Idempotent; never writes inside the repo.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");

function isSymlink(file: string): boolean {
  return lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

const skillDirs = readdirSync(repoRoot)
  .filter((name) => !name.startsWith("."))
  .sort()
  .filter((name) => existsSync(path.join(repoRoot, name, "SKILL.md")))
  .map((name) => path.join(repoRoot, name));

let skipped = 0;

for (const targetDir of [
  path.join(homedir(), ".claude/skills"),
  path.join(homedir(), ".agents/skills"),
]) {
  mkdirSync(targetDir, { recursive: true });
  for (const skillDir of skillDirs) {
    const link = path.join(targetDir, path.basename(skillDir));
    if (!isSymlink(link) && existsSync(link)) {
      console.error(
        `SKIP    ${link} exists and is not a symlink; resolve it manually`,
      );
      skipped += 1;
      continue;
    }

    if (isSymlink(link)) {
      unlinkSync(link);
    }

    symlinkSync(skillDir, link);
    console.log(`link    ${link}`);
  }
}

if (skipped > 0) {
  process.exitCode = 1;
}
