// Runs added-style.ts on a throwaway repo: only added lines are judged, `?.`/`??`/`?:` never
// count, `as const` passes, a test file keeps its `as`. The script parses with its own
// TypeScript (`npm install --prefix deliver/scripts`), so the throwaway repo has none.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const script = path.join(import.meta.dirname, "..", "added-style.ts");
const repo = mkdtempSync(path.join(tmpdir(), "added-style-"));
after(() => rmSync(repo, { recursive: true, force: true }));

// Every git call runs inside the throwaway repo, never in the caller's checkout.
function git(...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

function put(file: string, text: string): void {
  writeFileSync(path.join(repo, file), text);
}

test("only added lines are judged against the style rules", () => {
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  put("package.json", "{}\n");
  put("kept.ts", "export const old = true ? 1 : 2;\n");
  put(
    "moved.ts",
    'export function label(on: boolean) {\n  return (\n    on ? "yes" : "no"\n  );\n}\n',
  );
  git("add", ".");
  git("commit", "-qm", "base");

  // Only re-indented inside a new wrapper line: the old ternary is not added code.
  put(
    "moved.ts",
    'export function label(on: boolean) {\n  return (\n    [\n      on ? "yes" : "no"\n    ]\n  );\n}\n',
  );

  put(
    "kept.ts",
    "export const old = true ? 1 : 2;\nexport const a = (x?: { y?: number }) => x?.y ?? 0;\nexport const b = [1] as const;\n",
  );
  mkdirSync(path.join(repo, "src/__tests__"), { recursive: true });
  put(
    "src/new.ts",
    'export const c = 1 > 0 ? "a" : "b";\nexport const d = { ...(1 > 0 ? { e: 1 } : {}) };\nexport const f = JSON.parse("1") as number;\n',
  );
  put(
    "src/__tests__/new.test.ts",
    'export const g = JSON.parse("1") as number;\nexport const h = process.env.H ?? "";\nit.skip("i", () => {});\ntest("j", () => { test.skip(!process.env.URL, "needs the dashboard"); });\n',
  );
  put(
    "src/branches.ts",
    "export function m(x?: number) {\n  if (!x) return 0;\n  if (x > 1) {\n    return 2;\n  }\n  if (x > 2) {\n    return 3;\n  } else return 4;\n  if (x > 3) {\n    return 5;\n  } else if (x > 4) {\n    return 6;\n  }\n  return x;\n}\n",
  );
  put(
    "src/errors.ts",
    'try { run(); } catch {}\nvoid run().catch(() => {});\nvoid run().catch((error) => { log(error); });\nexport const k = process.env.K ?? "value";\nexport const l = options.timeout ?? 1000;\n',
  );
  put(
    "src/env.ts",
    [
      'export const n = process.env.N?.trim() || "value";',
      'export const o = process.env.O?.trim().toLowerCase() ?? "value";',
      "export const p = { ...(process.env.P ? { q: process.env.P } : {}) };",
      'export const r = process.env["R"] ? process.env["R"] : "value";',
      'export const s = readEnv("S") ?? "value";',
      "export const t = process.env.T?.trim() || undefined;",
      "export const u = process.env.U ?? undefined;",
      'export const v = process.env.V === "prod" && run();',
      "",
    ].join("\n"),
  );

  const result = spawnSync("node", [script, "--cwd", repo, "--base", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  });

  const expected = [
    'src/new.ts:1 ternary | export const c = 1 > 0 ? "a" : "b";',
    "src/new.ts:2 ternary | export const d = { ...(1 > 0 ? { e: 1 } : {}) };",
    'src/new.ts:3 type assertion | export const f = JSON.parse("1") as number;',
    'src/__tests__/new.test.ts:3 disabled test | it.skip("i", () => {});',
    "src/errors.ts:1 swallowed error | try { run(); } catch {}",
    "src/errors.ts:2 swallowed error | void run().catch(() => {});",
    'src/errors.ts:4 env fallback | export const k = process.env.K ?? "value";',
    'src/env.ts:1 env fallback | export const n = process.env.N?.trim() || "value";',
    'src/env.ts:2 env fallback | export const o = process.env.O?.trim().toLowerCase() ?? "value";',
    "src/env.ts:3 env fallback | export const p = { ...(process.env.P ? { q: process.env.P } : {}) };",
    'src/env.ts:4 env fallback | export const r = process.env["R"] ? process.env["R"] : "value";',
    'src/env.ts:5 env fallback | export const s = readEnv("S") ?? "value";',
    "src/branches.ts:2 unbraced if | if (!x) return 0;",
    "src/branches.ts:6 unbraced if | if (x > 2) {",
  ];
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split("\n").sort(), expected.sort());
});
