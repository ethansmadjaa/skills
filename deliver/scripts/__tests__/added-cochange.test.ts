// Runs added-cochange.ts on a throwaway repo: schema.ts and fixture.ts always change
// together, other.ts once with them. A change to schema.ts alone lists fixture.ts only; a
// change that already holds fixture.ts lists nothing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const script = path.join(import.meta.dirname, "..", "added-cochange.ts");
const repo = mkdtempSync(path.join(tmpdir(), "added-cochange-"));
after(() => rmSync(repo, { recursive: true, force: true }));

// Every git call runs inside the throwaway repo, never in the caller's checkout.
function git(...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

function append(file: string, text: string): void {
  appendFileSync(path.join(repo, file), `${text}\n`);
}

function cochange(): string {
  const result = spawnSync("node", [script, "--cwd", repo, "--base", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.replace(/\n+$/, "");
}

git("init", "-q");
git("config", "user.email", "test@example.com");
git("config", "user.name", "test");

for (const round of ["1", "2", "3", "4"]) {
  append("schema.ts", round);
  append("fixture.ts", round);
  if (round === "1") {
    append("other.ts", round);
  }

  if (Number(round) <= 2) {
    append("pair.ts", round);
    append("mate.ts", round);
  }

  git("add", ".");
  git("commit", "-qm", `round ${round}`);
}

test("schema.ts alone lists fixture.ts", () => {
  append("schema.ts", "change");
  assert.equal(
    cochange(),
    "schema.ts changed with fixture.ts in 4 of its 4 commits (100%)",
  );
});

test("schema.ts with fixture.ts lists nothing", () => {
  append("fixture.ts", "change");
  assert.equal(cochange(), "");
});

test("two commits together are too few to call a link", () => {
  git("checkout", "-q", "--", ".");
  append("pair.ts", "change");
  assert.equal(cochange(), "");
});
