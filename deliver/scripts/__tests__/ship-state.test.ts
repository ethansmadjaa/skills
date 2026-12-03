import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  type CommandResult,
  feedback,
  files,
  pr,
  summary,
} from "../ship-state.ts";

const SCRIPT = path.join(import.meta.dirname, "..", "ship-state.ts");

function readFixture() {
  return JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "fixtures/pr-3620.json"),
      "utf8",
    ),
  );
}

function withTempDir(body: (directory: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), "ship-state-"));
  try {
    body(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function response(value: unknown, code = 0, error = ""): CommandResult {
  return { returncode: code, stdout: JSON.stringify(value), stderr: error };
}

// Stands in for `run`: hands back the queued results in order and records each call.
function queue(responses: CommandResult[]) {
  const calls: string[][] = [];
  const runner = (args: string[]): CommandResult => {
    calls.push(args);
    const next = responses.shift();
    if (!next) {
      throw new Error(`unexpected call: ${args.join(" ")}`);
    }

    return next;
  };
  return { calls, runner };
}

function shipState(...args: string[]) {
  const result = spawnSync("node", [SCRIPT, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

test("real git: rename, dirty file and unusual untracked name", () => {
  withTempDir((directory) => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" });
    git("init", "-b", "feature");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Test");
    writeFileSync(path.join(directory, "original.txt"), "original\n");
    git("add", "original.txt");
    git("commit", "-m", "base");
    git("branch", "base");
    git("mv", "original.txt", "renamed file.txt");
    writeFileSync(path.join(directory, "renamed file.txt"), "changed\n");
    writeFileSync(path.join(directory, "new\nfile.txt"), "untracked\n");
    const data = shipState("--cwd", directory, "status", "--base", "base");
    assert.equal(data.files.staged[0].from, "original.txt");
    assert.equal(data.files.unstaged[0].path, "renamed file.txt");
    assert.equal(data.files.untracked[0].path, "new\nfile.txt");
    assert.equal(data.outgoing_commits, null);
    assert.deepEqual(data.branch_commits, []);
    assert.equal(
      git("diff", "--cached", "--name-status"),
      "R100\toriginal.txt\trenamed file.txt\n",
    );
  });
});

test("conflicts and a detached or unborn head are not clean", () => {
  assert.equal(files("UU conflict\0AA both\0").conflicts.length, 2);
  withTempDir((directory) => {
    execFileSync("git", ["init", directory], { stdio: "ignore" });
    assert.equal(shipState("--cwd", directory, "status").head, null);
  });
});

test("PR 3620 keeps the CodeRabbit finding, its replies, reviews and conversation", () => {
  const fixture = readFixture();
  const threads = structuredClone(fixture.threads);
  const inline = threads.flatMap((thread: any) => thread.comments.nodes);
  for (const thread of threads) {
    const root = thread.comments.nodes[0];
    thread.comments.nodes = [{ id: root.node_id, databaseId: root.id }];
  }

  const rest = (items: any[]) =>
    items.map((item) => ({ ...item, user: { login: item.author } }));
  const pages = [
    {
      data: {
        repository: {
          pullRequest: {
            headRefOid: fixture.headRefOid,
            number: 3620,
            reviewThreads: { nodes: threads },
          },
        },
      },
    },
  ];
  const { calls, runner } = queue([
    response(pages),
    response([rest(inline.slice(0, 1)), rest(inline.slice(1))]),
    response([rest(fixture.reviews)]),
    response([rest(fixture.conversation_comments)]),
    response([{ name: "tests", bucket: "pending", state: "QUEUED" }], 8),
    { returncode: 1, stdout: "", stderr: "no required checks reported" },
    response({ headRefOid: fixture.headRefOid }),
  ]);
  const result = pr("example-org/example-repo", 3620, runner);
  for (const call of calls.slice(0, 4)) {
    assert.ok(call.includes("--paginate"));
  }

  assert.deepEqual(result.threads, fixture.threads);
  assert.deepEqual(result.reviews, fixture.reviews);
  assert.deepEqual(result.conversation_comments, fixture.conversation_comments);
  assert.equal(result.coderabbit_in_progress, false);
  const comments = result.threads[0].comments.nodes;
  assert.equal(comments.length, 3);
  assert.match(String(comments[0].body), /Guard the URL construction/);
  assert.match(String(comments[1].body), /Fixed in bdb7885/);
  assert.equal(result.threads[0].isResolved, true);
  assert.equal(result.required_checks.items, null);
  assert.equal((result.checks as any).items[0].bucket, "pending");
});

test("a comment race fails instead of silently dropping feedback", () => {
  const thread = { comments: { totalCount: 2, nodes: [{ databaseId: 1 }] } };
  const root = { id: 1, body: "Finding", user: { login: "reviewer" } };
  const { runner } = queue([response([[root]]), response([]), response([])]);
  assert.throws(
    () => feedback("owner/repo", 42, [thread as any], runner),
    /comments changed/,
  );
});

test("feedback without inline threads is still returned", () => {
  const review = {
    id: 1,
    body: "Out-of-diff finding",
    user: { login: "coderabbitai[bot]" },
  };
  const comment = {
    id: 2,
    body: "Pre-merge warning",
    user: { login: "coderabbitai[bot]" },
  };
  const { runner } = queue([
    response([]),
    response([[review]]),
    response([[comment]]),
  ]);
  const before = feedback("owner/repo", 42, [], runner);
  assert.equal(before.reviews[0].body, "Out-of-diff finding");
  assert.equal(before.conversation_comments[0].body, "Pre-merge warning");
});

test("summary lists open threads, required checks and bot review counts", () => {
  const fixture = readFixture();
  const root = {
    id: 7,
    author: "coderabbitai[bot]",
    body: "\n_Potential issue_\n\nSecond line",
  };
  const reply = { id: 8, author: "pr-author", body: "Fixed" };
  const openThread = {
    id: "PRRT_open",
    isResolved: false,
    isOutdated: false,
    path: "src/a.ts",
    line: 12,
    originalLine: 10,
    comments: { nodes: [root, reply] },
  };
  const snapshot: any = {
    headRefOid: "abc123",
    state: "OPEN",
    reviewDecision: null,
    required_checks: {
      items: [{ name: "tests", state: "IN_PROGRESS" }],
      error: null,
    },
    threads: [...fixture.threads, openThread],
    reviews: fixture.reviews,
    conversation_comments: fixture.conversation_comments,
  };
  assert.deepEqual(summary(snapshot).split("\n"), [
    "head abc123 state OPEN review none",
    "required checks: 1",
    "  tests: IN_PROGRESS",
    "unresolved threads: 1",
    "  PRRT_open src/a.ts:12 coderabbitai[bot]: _Potential issue_ (1 replies)",
    "reviews: 4 (coderabbitai[bot] x3, pr-author x1)",
    `  ${fixture.reviews[0].id} coderabbitai[bot]: Actionable comments posted: 1`,
    "conversation_comments: 2 (tracker[bot] x1, coderabbitai[bot] x1)",
  ]);
  snapshot.required_checks = {
    items: null,
    error: "no required checks reported",
  };
  assert.ok(
    summary(snapshot).includes(
      "required checks: unavailable (no required checks reported)",
    ),
  );
});

test("summary flags a CodeRabbit review in progress and skips its placeholder", () => {
  const placeholder = {
    id: 9,
    author: "coderabbitai[bot]",
    body: "<!-- This is an auto-generated comment: review in progress by coderabbit.ai -->\n\nCurrently processing",
  };
  const human = { id: 10, author: "pr-author", body: "Ready for review" };
  const snapshot: any = {
    headRefOid: "abc123",
    state: "OPEN",
    reviewDecision: null,
    required_checks: { items: [], error: null },
    threads: [],
    reviews: [],
    conversation_comments: [placeholder, human],
  };
  const lines = summary(snapshot).split("\n");
  assert.ok(lines.includes("conversation_comments: 1 (pr-author x1)"));
  assert.equal(lines.at(-1), "coderabbit: review in progress");
  snapshot.conversation_comments = [human];
  assert.equal(
    summary(snapshot).includes("coderabbit: review in progress"),
    false,
  );
});

test("a head race is an error", () => {
  const pages = ["old", "new"].map((head) => ({
    data: { repository: { pullRequest: { headRefOid: head } } },
  }));
  const runner = (): CommandResult => response(pages);
  assert.throws(() => pr("owner/repo", 42, runner), /head changed/);
});
