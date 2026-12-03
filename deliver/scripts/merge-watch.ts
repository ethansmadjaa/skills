#!/usr/bin/env node
// Usage: merge-watch.ts <pr> [interval-seconds]
// Prints one line when the PR ends, then exits: "MERGED <sha>" or "CLOSED".
// Run it with Monitor; the line is the event.
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const [pr, interval = "30"] = process.argv.slice(2);

// What `gh` printed, or "" when it failed.
function readState(): string {
  const view = spawnSync(
    "gh",
    [
      "pr",
      "view",
      pr,
      "--json",
      "state,mergeCommit",
      "--jq",
      '"\\(.state) \\(.mergeCommit.oid // "")"',
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  if (view.status !== 0) {
    return "";
  }

  return view.stdout.replace(/\n+$/, "");
}

async function watch(): Promise<number> {
  if (pr === undefined) {
    console.error("usage: merge-watch.ts <pr> [interval-seconds]");
    return 1;
  }

  while (true) {
    const out = readState();
    if (out.startsWith("MERGED")) {
      console.log(out);
      return 0;
    }

    if (out.startsWith("CLOSED")) {
      console.log("CLOSED");
      return 0;
    }

    await sleep(Number(interval) * 1000);
  }
}

process.exitCode = await watch();
