import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { configureLanguage, t, uiLocale, type MessageKey } from "../src/i18n.ts";
import { formatDuration, readingRange, settlementLine, type BookDaySummary } from "../src/reading-log.ts";

test("all UI messages have English text with matching interpolation values", () => {
  configureLanguage("en");
  const catalog = ts.createSourceFile("i18n.ts", readFileSync("src/i18n.ts", "utf8"), ts.ScriptTarget.Latest, true);
  let count = 0;
  function visit(node: ts.Node): void {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && ts.isStringLiteral(node.initializer)) {
      const key = node.name.text;
      const english = node.initializer.text;
      assert.ok(english.trim(), key);
      assert.doesNotMatch(english, /\p{Script=Han}/u, key);
      const placeholders = (value: string) => [...value.matchAll(/\{\d+\}/g)].map((match) => match[0]).sort();
      assert.deepEqual(placeholders(english), placeholders(key), key);
      assert.equal(t(key as MessageKey), english);
      count++;
    }
    ts.forEachChild(node, visit);
  }
  visit(catalog);
  assert.ok(count > 200);
});

test("UI text is localized across the reader, commands, notices, dialogs, logs, and settings", () => {
  // These strings are font probes or persisted filenames used by existing records.
  const dataStrings = new Set(["中文宋体", "未命名PDF", "{0}__{1}__设备-{2}.json", "__{0}__设备-"]);
  for (const file of readdirSync("src").filter((file) => file.endsWith(".ts") && file !== "i18n.ts")) {
    const source = ts.createSourceFile(file, readFileSync(`src/${file}`, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node): void {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
        const text = ts.isTemplateExpression(node)
          ? node.head.text + node.templateSpans.map((span, index) => `{${index}}${span.literal.text}`).join("")
          : node.text;
        if (/\p{Script=Han}/u.test(text) && !dataStrings.has(text)) {
          const parent = node.parent;
          assert.ok(ts.isCallExpression(parent) && parent.expression.getText(source) === "t" && parent.arguments[0] === node,
            `Untranslated UI in ${file}: ${text}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
});

test("Obsidian language selects Chinese or English while preserving reader data and settlement syntax", () => {
  const summary = {
    day: "2026-11-28", pdfPath: "书名.pdf", durationMs: 3_900_000,
    startPage: 2, endPage: 5, minPage: 2, maxPage: 5, sessions: [],
  } as BookDaySummary;
  configureLanguage("zh");
  const originalLine = settlementLine(summary);
  assert.equal(formatDuration(3_900_000), "1 小时 5 分钟");
  assert.equal(readingRange(summary), "2–5 页");
  configureLanguage("en-GB");
  assert.equal(uiLocale(), "en-US");
  assert.equal(formatDuration(0), "0 min");
  assert.equal(formatDuration(3_900_000), "1 hr 5 min");
  assert.equal(readingRange(summary), "Pages 2–5");
  assert.equal(settlementLine(summary), originalLine);
  assert.equal(t("为 {0} 选择书籍笔记", "书名 {1}"), "Choose a book note for 书名 {1}");
  assert.equal(t("打开 {0} 的 {1} 日志", "Book.md", "2026-11-28"), "Open the 2026-11-28 log in Book.md");
  for (const language of ["zh-CN", "zh-TW"]) {
    configureLanguage(language);
    assert.equal(t("阅读日志"), "阅读日志");
  }
  configureLanguage("fr");
  assert.equal(t("阅读日志"), "Reading log");
});
