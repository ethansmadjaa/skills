#!/usr/bin/env node
// Poll a PR until its head, checks, threads, reviews or comments change, then exit.
// JSON lines: snapshot, then changed | timeout | error. Exit 0 on change/timeout, 1 on error.
// Bodies never leave this script: each surface is reduced to a sha256, so a background run stays quiet.
// --settled: exit only when every required check has settled, on feedback, head or PR state change, or on timeout.
// A conflict with the base (mergeStateStatus DIRTY) always ends the run: GitHub starts no CI on a conflicting PR,
// so a watcher waiting for checks would sit silent until its timeout.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

interface Options {
  repo: string;
  pr: string;
  seconds: number;
  interval: number;
  settled: boolean;
}

interface RollupItem {
  name?: string | null;
  context?: string | null;
  conclusion?: unknown;
  state?: unknown;
  status?: unknown;
}

interface PrView {
  headRefOid?: string | null;
  state?: string | null;
  reviewDecision?: string | null;
  mergeStateStatus?: string | null;
  statusCheckRollup?: RollupItem[] | null;
  reviews?: unknown;
  comments?: unknown;
}

interface RequiredCheck {
  name?: string | null;
  bucket?: string | null;
}

type Snapshot = Record<string, unknown>;

const REQUIRED_ARGS =
  '{"event":"error","message":"--repo OWNER/REPO and --pr N are required"}';

// Fields that wake a --settled run on any move; required_checks wakes it only once settled.
const SETTLED_WAKE_FIELDS = [
  "head",
  "state",
  "inline",
  "threads",
  "reviews",
  "conversation_comments",
];

const THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$endCursor:String){
 repository(owner:$owner,name:$name){pullRequest(number:$number){
 reviewThreads(first:100,after:$endCursor){pageInfo{hasNextPage endCursor}
 nodes{id isResolved isOutdated comments(first:100){totalCount nodes{id updatedAt}}}}}}}`;

// The parsed options, or the error line to print.
function parseOptions(argv: string[]): Options | string {
  const options: Options = {
    repo: "",
    pr: "",
    seconds: 1800,
    interval: 30,
    settled: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1] ?? "";
    if (arg === "--repo") {
      options.repo = value;
      index += 1;
      continue;
    }

    if (arg === "--pr") {
      options.pr = value;
      index += 1;
      continue;
    }

    if (arg === "--seconds") {
      options.seconds = Number(value);
      index += 1;
      continue;
    }

    if (arg === "--interval") {
      options.interval = Number(value);
      index += 1;
      continue;
    }

    if (arg === "--settled") {
      options.settled = true;
      continue;
    }

    return `{"event":"error","message":"unknown argument ${arg}"}`;
  }

  if (!options.repo.includes("/")) {
    return REQUIRED_ARGS;
  }

  if (!/^[0-9]+$/.test(options.pr)) {
    return REQUIRED_ARGS;
  }

  return options;
}

// stdout without its trailing newlines, as `$(gh ...)` gave it. Throws when gh fails.
function gh(args: string[]): string {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`gh ${args[0]} exited ${result.status}`);
  }

  return result.stdout.replace(/\n+$/, "");
}

// gh exits 1 on a failed check and 8 while one is pending; the JSON is what counts.
function readRequired(options: Options): string {
  const result = spawnSync(
    "gh",
    [
      "pr",
      "checks",
      options.pr,
      "--repo",
      options.repo,
      "--required",
      "--json",
      "name,bucket",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  return result.stdout.replace(/\n+$/, "");
}

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

// jq's `.name // .context`: the first value that is not null, or "null".
function checkLine(check: RollupItem): string {
  const name = check.name ?? check.context ?? null;
  const state = [check.conclusion, check.state, check.status].find(
    (value) => typeof value === "string" && value.length > 0,
  );
  return `${name}: ${state ?? null}`;
}

function parseRequired(raw: string): RequiredCheck[] | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// No required check reported, or a failed read, counts as unsettled: it never wakes the agent.
function requiredChecks(raw: string): string | string[] {
  const checks = parseRequired(raw);
  if (!Array.isArray(checks) || checks.length === 0) {
    return "unsettled";
  }

  if (checks.some((check) => check.bucket === "pending")) {
    return "unsettled";
  }

  return checks
    .map((check) => `${check.name ?? null}: ${check.bucket ?? null}`)
    .sort();
}

// One snapshot: a summary object plus one hash per feedback surface.
function readState(options: Options): Snapshot {
  const { repo, pr } = options;
  const viewText = gh([
    "pr",
    "view",
    pr,
    "--repo",
    repo,
    "--json",
    "headRefOid,state,reviewDecision,mergeStateStatus,statusCheckRollup,reviews,comments",
  ]);
  const inline = gh([
    "api",
    "--paginate",
    `repos/${repo}/pulls/${pr}/comments?per_page=100`,
  ]);
  const threads = gh([
    "api",
    "graphql",
    "--paginate",
    "-f",
    `query=${THREADS_QUERY}`,
    "-f",
    `owner=${repo.slice(0, repo.lastIndexOf("/"))}`,
    "-f",
    `name=${repo.slice(repo.indexOf("/") + 1)}`,
    "-F",
    `number=${pr}`,
  ]);
  let required = "";
  if (options.settled) {
    required = readRequired(options);
  }

  const view: PrView = JSON.parse(viewText);
  let rollup: RollupItem[] = [];
  if (Array.isArray(view.statusCheckRollup)) {
    rollup = view.statusCheckRollup;
  }

  const snapshot: Snapshot = {
    head: view.headRefOid ?? null,
    state: view.state ?? null,
    reviewDecision: view.reviewDecision ?? null,
    mergeStateStatus: view.mergeStateStatus ?? null,
    checks: [...new Set(rollup.map(checkLine))].sort(),
    inline: sha(inline),
    threads: sha(threads),
    // `jq -c` ends its output with a newline, so the hash covers it too.
    reviews: sha(`${JSON.stringify(view.reviews ?? null)}\n`),
    conversation_comments: sha(`${JSON.stringify(view.comments ?? null)}\n`),
  };
  if (options.settled) {
    snapshot.required_checks = requiredChecks(required);
  }

  return snapshot;
}

// ponytail: 3 flat retries cover a gh hiccup; a real outage still ends the run.
async function readWithRetry(options: Options): Promise<Snapshot | undefined> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const snapshot = await Promise.resolve()
      .then(() => readState(options))
      .catch(() => undefined);
    if (snapshot) {
      return snapshot;
    }

    await sleep(5000);
  }

  return undefined;
}

function changedFields(
  previous: Snapshot,
  current: Snapshot,
  settled: boolean,
): string[] {
  const changed = Object.keys(current)
    .sort()
    .filter(
      (key) => JSON.stringify(previous[key]) !== JSON.stringify(current[key]),
    );
  if (!settled) {
    return changed;
  }

  return changed.filter((key) => {
    if (SETTLED_WAKE_FIELDS.includes(key)) {
      return true;
    }

    if (key === "mergeStateStatus") {
      return current.mergeStateStatus === "DIRTY";
    }

    return key === "required_checks" && current.required_checks !== "unsettled";
  });
}

async function watch(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  if (typeof options === "string") {
    console.log(options);
    return 1;
  }

  let previous = await readWithRetry(options);
  if (!previous) {
    console.log('{"event":"error","message":"gh read failed 3 times"}');
    return 1;
  }

  console.log(JSON.stringify({ event: "snapshot", state: previous }));
  if (previous.mergeStateStatus === "DIRTY") {
    console.log(
      '{"event":"conflict","message":"The PR conflicts with its base: CI will not start. Merge the base, then watch again."}',
    );
    return 0;
  }

  const deadline = Date.now() + options.seconds * 1000;
  while (Date.now() < deadline) {
    await sleep(options.interval * 1000);
    const current = await readWithRetry(options);
    if (!current) {
      console.log('{"event":"error","message":"gh read failed 3 times"}');
      return 1;
    }

    if (JSON.stringify(current) === JSON.stringify(previous)) {
      continue;
    }

    const changed = changedFields(previous, current, options.settled);
    if (changed.length > 0) {
      console.log(
        JSON.stringify({
          event: "changed",
          changed_fields: changed,
          state: current,
        }),
      );
      return 0;
    }

    // Only --settled reaches here: a silent move becomes the new baseline, so a rerun that settles again still wakes.
    previous = current;
  }

  console.log(
    '{"event":"timeout","message":"No observed change; run again to keep watching."}',
  );
  return 0;
}

process.exitCode = await watch();
