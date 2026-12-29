import { Modal, Notice, type App } from "obsidian";
import { t } from "./i18n";

const STORAGE_KEY = "pdf-pager-hz:diagnostics";
const MAX_ENTRIES = 20;

interface ReaderIssue {
  time: string;
  version: string;
  operation: string;
  detail: string;
}

function isIssue(value: unknown): value is ReaderIssue {
  if (!value || typeof value !== "object") return false;
  const issue = value as Partial<ReaderIssue>;
  return [issue.time, issue.version, issue.operation, issue.detail].every((field) => typeof field === "string");
}

export class ReaderDiagnostics {
  private issues: ReaderIssue[] = [];
  private currentCount = 0;

  constructor(private app: App, private version: string) {
    try {
      const saved: unknown = app.loadLocalStorage(STORAGE_KEY);
      if (Array.isArray(saved)) this.issues = saved.filter(isIssue).slice(0, MAX_ENTRIES);
    } catch { /* Diagnostics remain available in memory. */ }
  }

  record(operation: string, error: unknown): void {
    const errorMessage = error && typeof error === "object" && "message" in error ? error.message : undefined;
    const message = error instanceof Error ? `${error.name}: ${error.message}`
      : typeof errorMessage === "string" ? errorMessage
      : typeof error === "string" ? error : t("错误未附详细信息");
    const stack = error instanceof Error ? error.stack?.split("\n").slice(1, 5).join("\n") : undefined;
    const detail = [message, stack].filter(Boolean).join("\n").slice(0, 1800);
    this.issues.unshift({ time: new Date().toISOString(), version: this.version, operation, detail });
    this.issues = this.issues.slice(0, MAX_ENTRIES);
    this.currentCount = Math.min(this.issues.length, this.currentCount + 1);
    try { this.app.saveLocalStorage(STORAGE_KEY, this.issues); }
    catch { /* Logging must never stop the reader. */ }
  }

  open(): void {
    const modal = new Modal(this.app);
    modal.setTitle(t("阅读器诊断"));
    modal.contentEl.createEl("p", { text: t("这里显示本机记录的最近错误，日志不会同步。") });
    const entries = this.issues.map((issue) => `[${issue.time}] Pager HZ ${issue.version} · ${issue.operation}\n${issue.detail}`);
    const current = entries.slice(0, this.currentCount).join("\n\n") || t("没有记录到错误");
    const previous = entries.slice(this.currentCount).join("\n\n");
    const log = [
      t("本次启动 · Pager HZ {0}", this.version), current,
      ...(previous ? [t("历史记录"), previous] : []),
    ].join("\n\n");
    modal.contentEl.createEl("pre", { cls: "pager-reader-diagnostics", text: log });
    const actions = modal.contentEl.createDiv("pdf-pager-confirm-actions");
    const copy = actions.createEl("button", { text: t("复制诊断日志"), attr: { type: "button" } });
    copy.disabled = !entries.length;
    copy.addEventListener("click", () => {
      void Promise.resolve().then(() => navigator.clipboard.writeText(log)).then(() => {
        new Notice(t("已复制诊断日志"));
      }).catch(() => new Notice(t("无法复制，请手动选择日志文本")));
    });
    actions.createEl("button", { text: t("关闭诊断"), attr: { type: "button" } }).onclick = () => modal.close();
    modal.open();
  }
}
