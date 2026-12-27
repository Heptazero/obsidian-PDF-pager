import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { preview, renderNotes } from "../scripts/release-notes.mjs";

test("release previews use a single title and only populated sections in reading order", () => {
  assert.deepEqual(renderNotes({ title: "Reading controls", fixes: ["Resume on the same page."], upgrade: [], features: ["Search chapters."] }), {
    title: "Reading controls",
    body: "## What's New\n\n- Search chapters.\n\n## Bug Fixes\n\n- Resume on the same page.",
  });
  assert.match(preview("--example"), /^Pager HZ \(example\) - .+\n\n## /);
});

test("release previews reject malformed versions, headings and bullets", () => {
  for (const version of ["v1.2.3", "main", "../template", "--publish"]) {
    assert.throws(() => preview(version), /numeric version/);
  }
  for (const entry of [
    { title: " ", fixes: ["Fix paging."] },
    { title: "Two\nlines", fixes: ["Fix paging."] },
    { title: "Paging", fixes: ["\u4e2d\u6587"] },
    { title: "Paging", fixes: ["\u{1F4D6}"] },
    { title: "Paging", fixes: [] },
    { title: "Paging", fixes: "Fix paging." },
    { title: "Paging", fixes: ["Fix paging."], typo: [] },
  ]) assert.throws(() => renderNotes(entry));
});

for (const name of readdirSync(new URL("../releases/", import.meta.url))) {
  if (name === "template.json" || !name.endsWith(".json")) continue;
  const version = name.slice(0, -5);
  test("validate release notes for " + version, () => {
    assert.ok(preview(version).startsWith("Pager HZ " + version + " - "));
  });
}
