#!/usr/bin/env node
// Proves the form survives the Orca inline frame (storage and clipboard denied)
// and that the generator refuses a config without exactly one reco.
// usage: ./check.ts
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const here = import.meta.dirname;
const generate = path.join(here, "generate.ts");
const tmp = mkdtempSync(path.join(tmpdir(), "grill-form-check-"));

// The page's script runs in a fake frame: storage and the clipboard both throw.
const FAKE_FRAME = `
const script = require("fs").readFileSync(process.argv[1], "utf8").match(/<script>([\\s\\S]*)<\\/script>/)[1];
const listeners = {};
let selected, copied;
const el = (id) => ({
  value: "",
  addEventListener(type, fn) { listeners[\`\${id} \${type}\`] = fn; },
  appendChild() {},
  select() { selected = this.value; },
  remove() {},
});
globalThis.document = { getElementById: el, createElement: () => el(), querySelector: () => null, body: el(), execCommand() { copied = selected; } };
const denied = (name) => { throw new DOMException("denied", name); };
Object.defineProperty(globalThis, "localStorage", { get: () => denied("SecurityError") });
Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async () => denied("NotAllowedError") } } });
new Function(script)();
listeners["copyBtn click"]().then(() => require("assert").match(copied, /^- Q1 \\(Storage\\): - no option selected -$/));
`;

const OK_CONFIG = `{
  "title": "Check", "eyebrow": "Check", "heading": "Check", "lede": "Check",
  "storeKey": "grill-form-check-r1",
  "questions": [
    { "id": "Q1", "title": "Storage", "body": "Where? </script>", "reco": "a",
      "options": [ { "v": "a", "label": "(a) Dynamo", "reco": true }, { "v": "b", "label": "(b) Aurora" } ] }
  ]
}
`;

function check(): number {
  const okJson = path.join(tmp, "ok.json");
  const okHtml = path.join(tmp, "ok.html");
  writeFileSync(okJson, OK_CONFIG);
  execFileSync("node", [generate, okJson, okHtml], {
    stdio: ["inherit", "ignore", "inherit"],
  });

  execFileSync("node", ["-e", FAKE_FRAME, okHtml], { stdio: "inherit" });
  console.log("ok: copy works with storage and clipboard denied");

  const badJson = path.join(tmp, "bad.json");
  const badHtml = path.join(tmp, "bad.html");
  writeFileSync(
    badJson,
    readFileSync(okJson, "utf8").replace('"reco": true', '"reco": false'),
  );
  const bad = spawnSync("node", [generate, badJson, badHtml], {
    stdio: ["inherit", "inherit", "ignore"],
  });
  if (bad.status === 0) {
    console.error("FAIL: generator accepted a question with no reco");
    return 1;
  }

  if (existsSync(badHtml)) {
    console.error("FAIL: generator wrote output for an invalid config");
    return 1;
  }

  console.log("ok: no-reco config refused, nothing written");
  return 0;
}

try {
  process.exitCode = check();
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
