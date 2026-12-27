import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const sections = {
  features: "What's New",
  improvements: "Improvements",
  fixes: "Bug Fixes",
  upgrade: "Upgrade Notes",
  credits: "Acknowledgments",
};

function line(value) {
  if (typeof value !== "string" || !/^[ -~]+$/.test(value) || !value.trim()) {
    throw new Error("Use one nonempty line of plain ASCII English per title or bullet.");
  }
  return value.trim();
}

export function renderNotes(entry) {
  const title = line(entry?.title);
  for (const key of Object.keys(entry)) {
    if (key !== "title" && !Object.hasOwn(sections, key)) throw new Error("Unknown section: " + key);
  }
  const blocks = [];
  for (const [key, heading] of Object.entries(sections)) {
    if (!Object.hasOwn(entry, key)) continue;
    const items = entry[key];
    if (!Array.isArray(items)) throw new Error("Expected a list for " + key);
    if (items.length) blocks.push("## " + heading + "\n\n" + items.map(item => "- " + line(item)).join("\n"));
  }
  if (!blocks.length) throw new Error("Add at least one release note.");
  return { title, body: blocks.join("\n\n") };
}

export function preview(version) {
  const example = version === "--example";
  if (!example && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a numeric version X.Y.Z.");
  const file = new URL("../releases/" + (example ? "template" : version) + ".json", import.meta.url);
  const { title, body } = renderNotes(JSON.parse(readFileSync(file, "utf8")));
  return `Pager HZ ${example ? "(example)" : version} - ${title}\n\n${body}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error("Usage: node scripts/release-notes.mjs X.Y.Z | --example");
    console.log(preview(process.argv[2]));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
