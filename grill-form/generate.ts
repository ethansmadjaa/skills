#!/usr/bin/env node
// Generate a grill-form HTML page from a questions JSON config.
//
// usage: node generate.ts <config.json> <output.html>
//
// Config shape (all keys required except "multi"):
// {
//   "title": "browser-tab and visual title",
//   "eyebrow": "Wayfinder XXX · Ticket TN (XXX-000) · Grill round 1",
//   "heading": "Ticket / decision title",
//   "lede": "N décisions… + what the copy button produces",
//   "storeKey": "new for every ticket and round, e.g. abc123-grill-r1",
//   "questions": [
//     { "id": "Q1", "title": "…", "body": "…", "reco": "…", "multi": true,
//       "options": [ { "v": "a", "label": "(a) …", "reco": true },
//                    { "v": "b", "label": "(b) …" } ] }
//   ]
// }
// Exactly one option per question carries "reco": true, "multi" included.
// Optional "multi": true renders checkboxes instead of radios (several answers).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface Option {
  reco?: boolean;
}

interface Question {
  id?: string;
  options: Option[];
}

interface Config {
  title: string;
  questions: Question[];
}

const REQUIRED = [
  "title",
  "eyebrow",
  "heading",
  "lede",
  "storeKey",
  "questions",
];

const QUESTION_KEYS = ["id", "title", "body", "reco", "options"];

// Same characters as Python's html.escape(quote=True).
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    fail("usage: generate.ts <config.json> <output.html>");
  }

  const [configPath, outPath] = args;
  const config: Config = JSON.parse(readFileSync(configPath, "utf8"));

  const missing = REQUIRED.filter((key) => !(key in config)).sort();
  if (missing.length > 0) {
    fail(`config missing keys: ${missing.join(", ")}`);
  }

  for (const question of config.questions) {
    for (const key of QUESTION_KEYS) {
      if (!(key in question)) {
        fail(`question ${question.id ?? "?"}: missing '${key}'`);
      }
    }

    const recos = question.options.filter((option) => option.reco);
    if (recos.length !== 1) {
      fail(`${question.id}: exactly one option must carry "reco": true`);
    }
  }

  // "</" escaped so a "</script>" inside a string cannot close the script block.
  const configJson = JSON.stringify(config, null, 2).replaceAll("</", "<\\/");
  const template = readFileSync(
    path.join(import.meta.dirname, "template.html"),
    "utf8",
  );
  const html = template
    .replaceAll("__TITLE__", () => escapeHtml(config.title))
    .replaceAll('"__CONFIG_JSON__"', () => configJson);
  writeFileSync(outPath, html);
  // Characters, not bytes: the count Python's len() gave.
  console.log(`wrote ${outPath} (${[...html].length} bytes)`);
}

main();
