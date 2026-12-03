// Offline check with a fake gh, one read per `pr view` call.
// Default: a review thread flips on the second read; the watcher must report it and stop.
// --settled: check moves (queued, in progress, a skipped job) stay silent; the run stops when the required check settles,
// or on the thread flip while the required check is still pending.
// A conflict (mergeStateStatus DIRTY) ends the run at once, at launch or when GitHub reports it later.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const script = path.join(import.meta.dirname, "..", "pr-watch.ts");
const fake = mkdtempSync(path.join(tmpdir(), "pr-watch-"));
after(() => rmSync(fake, { recursive: true, force: true }));

const FAKE_GH = String.raw`#!/usr/bin/env bash
read_file="$FAKE_DIR/reads"; n=$(cat "$read_file" 2>/dev/null || echo 0)
case "$*" in
  "pr view"*)
    n=$((n + 1)); echo "$n" > "$read_file"
    if [ "$SCENARIO" = checks ] && [ "$n" -ge 3 ]; then rollup='{"name":"tests","status":"COMPLETED","conclusion":"SUCCESS"},{"name":"lint","status":"COMPLETED","conclusion":"SKIPPED"}'
    elif [ "$SCENARIO" = checks ] && [ "$n" = 2 ]; then rollup='{"name":"tests","status":"IN_PROGRESS","conclusion":""},{"name":"lint","status":"COMPLETED","conclusion":"SKIPPED"}'
    elif [ "$SCENARIO" = checks ]; then rollup='{"name":"tests","status":"QUEUED","conclusion":""}'
    else rollup='{"name":"tests","status":"IN_PROGRESS","conclusion":""},{"context":"vercel","state":"SUCCESS"}'; fi
    merge=BLOCKED
    if [ "$SCENARIO" = dirty ] || { [ "$SCENARIO" = conflict ] && [ "$n" -ge 2 ]; }; then merge=DIRTY; fi
    echo "{\"headRefOid\":\"abc\",\"state\":\"OPEN\",\"reviewDecision\":null,\"mergeStateStatus\":\"$merge\",\"statusCheckRollup\":[$rollup],\"reviews\":[],\"comments\":[]}" ;;
  "api --paginate repos/"*) echo '[]' ;;
  "api graphql"*) if [ "$SCENARIO" = threads ] && [ "$n" -ge 2 ]; then echo '{"data":{"isResolved":true}}'; else echo '{"data":{"isResolved":false}}'; fi ;;
  "pr checks"*"--required"*)
    if [ "$SCENARIO" = checks ] && [ "$n" -ge 3 ]; then echo '[{"name":"tests","bucket":"pass"}]'
    else echo '[{"name":"tests","bucket":"pending"}]'; exit 8; fi ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
writeFileSync(path.join(fake, "gh"), FAKE_GH);
chmodSync(path.join(fake, "gh"), 0o755);

function watch(scenario: string, ...extra: string[]) {
  rmSync(path.join(fake, "reads"), { force: true });
  const result = spawnSync(
    "node",
    [
      script,
      "--repo",
      "o/r",
      "--pr",
      "1",
      "--seconds",
      "30",
      "--interval",
      "1",
      ...extra,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        FAKE_DIR: fake,
        SCENARIO: scenario,
        PATH: `${fake}:${process.env.PATH}`,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trimEnd().split("\n");
  return {
    out: result.stdout,
    lines,
    events: lines.map((line) => JSON.parse(line)),
  };
}

function reads(): string {
  return readFileSync(path.join(fake, "reads"), "utf8").trim();
}

test("a thread flip on the second read is reported, bodies stay out", () => {
  const { out, lines, events } = watch("threads");
  assert.equal(lines.length, 2);
  assert.equal(events[0].event, "snapshot");
  assert.deepEqual(events[0].state.checks, [
    "tests: IN_PROGRESS",
    "vercel: SUCCESS",
  ]);
  assert.equal("required_checks" in events[0].state, false);
  assert.equal(events[1].event, "changed");
  assert.deepEqual(events[1].changed_fields, ["threads"]);
  assert.equal(out.includes("isResolved"), false);
});

test("without --settled, a check move wakes the run", () => {
  const { events } = watch("checks");
  assert.equal(events[1].event, "changed");
  assert.deepEqual(events[1].changed_fields, ["checks"]);
  assert.equal(reads(), "2");
});

test("--settled stays silent until the required check settles", () => {
  const { lines, events } = watch("checks", "--settled");
  assert.equal(lines.length, 2);
  assert.equal(reads(), "3");
  assert.equal(events[0].event, "snapshot");
  assert.equal(events[0].state.required_checks, "unsettled");
  assert.equal(events[1].event, "changed");
  assert.deepEqual(events[1].changed_fields, ["required_checks"]);
  assert.deepEqual(events[1].state.required_checks, ["tests: pass"]);
});

test("--settled still wakes on a thread flip while the required check is pending", () => {
  const { events } = watch("threads", "--settled");
  assert.equal(events[1].event, "changed");
  assert.deepEqual(events[1].changed_fields, ["threads"]);
  assert.equal(events[1].state.required_checks, "unsettled");
});

test("--settled wakes when GitHub reports a conflict, though no check moved", () => {
  const { events } = watch("conflict", "--settled");
  assert.equal(events[1].event, "changed");
  assert.deepEqual(events[1].changed_fields, ["mergeStateStatus"]);
  assert.equal(events[1].state.mergeStateStatus, "DIRTY");
});

test("a PR that already conflicts at launch ends the run at once", () => {
  const { lines, events } = watch("dirty", "--settled");
  assert.equal(lines.length, 2);
  assert.equal(reads(), "1");
  assert.equal(events[1].event, "conflict");
});
