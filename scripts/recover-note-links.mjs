// Offline recovery only. Read copies and create a new file with exclusive access.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { replayNoteLinks } from "../src/note-links.ts";

const [settingsFile, folder, output] = process.argv.slice(2);
if (!output || process.argv.length !== 5) throw Error("Usage: node scripts/recover-note-links.mjs <settings-copy> <links-copy> <new-output>");
const config = JSON.parse(await readFile(settingsFile, "utf8"));
if (![5, 6].includes(config?.version)) throw Error("Expected a version 5 or 6 settings copy.");
const files = new Map();
for (const file of await readdir(folder, { withFileTypes: true })) {
  if (file.isFile() && file.name.startsWith("links-") && file.name.endsWith(".json")) {
    files.set(file.name, await readFile(join(folder, file.name), "utf8"));
  }
}
if (!files.size) throw Error("No link history found. Check the copied folder.");
const noteLinks = replayNoteLinks(files);
const restored = { ...config, version: 5, noteLinks };
await writeFile(output, JSON.stringify(restored, null, 2) + "\n", { flag: "wx", mode: 0o600 });
console.log("Created a separate compatibility file with %d links. Check it before use.", Object.keys(noteLinks).length);
