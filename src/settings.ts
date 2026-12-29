import { DEFAULT_RECORD_FOLDER } from "./state-store";
import type { DevicePreferences } from "./device-preferences";
import { t, uiLocale } from "./i18n.ts";
import {
  AbstractInputSuggest, Notice, Platform, PluginSettingTab, Setting, normalizePath, type App, type Plugin,
} from "obsidian";

export function openPagerSettings(app: App, pluginId: string): void {
  // Obsidian uses this settings controller for its own plugin gear buttons.
  const setting = (app as App & { setting?: { open?: () => void; openTabById?: (id: string) => void } }).setting;
  if (typeof setting?.open !== "function" || typeof setting.openTabById !== "function") {
    new Notice(t("请从 Obsidian 设置中打开 Pager HZ"));
    return;
  }
  try {
    setting.open();
    setting.openTabById(pluginId);
  } catch {
    new Notice(t("请从 Obsidian 设置中打开 Pager HZ"));
  }
}

export interface SharedSettings {
  version: 6;
  readingTypes: string[];
  recordFolder: string;
  idleMinutes: number;
  sessionMergeMinutes: number;
  dayEndMinutes: number;
}

export type PdfPagerSettings = SharedSettings & DevicePreferences;

export interface PdfPagerSettingsController {
  getPdfPagerSettings(): PdfPagerSettings;
  openReaderDiagnostics(): void;
  updateRecordFolder(path: string): Promise<void>;
  updateIdleMinutes(minutes: number): Promise<void>;
  updateSessionMergeMinutes(minutes: number): Promise<void>;
  updateDayEndMinutes(minutes: number): Promise<void>;
  updateMobileLogBottomPadding(pixels: number): Promise<void>;
  updatePdfTapPaging(enabled: boolean): Promise<void>;
}

type FolderChoice = { path: string } | { empty: true };

class FolderSuggest extends AbstractInputSuggest<FolderChoice> {
  constructor(app: App, input: HTMLInputElement, private choose: (path: string) => void) {
    super(app, input);
    this.limit = 30;
  }

  protected getSuggestions(query: string): FolderChoice[] {
    const needle = query.trim().toLocaleLowerCase();
    const paths = this.app.vault.getAllFolders()
      .map((folder) => folder.path)
      .filter(Boolean)
      .filter((path) => !needle || path.toLocaleLowerCase().includes(needle))
      .sort((a, b) => a.localeCompare(b, uiLocale()))
      .slice(0, this.limit);
    return paths.length ? paths.map((path) => ({ path })) : [{ empty: true }];
  }

  renderSuggestion(choice: FolderChoice, element: HTMLElement): void {
    if ("empty" in choice) {
      element.createDiv({ cls: "suggestion-note", text: t("没有匹配目录；可直接输入新的 Vault 内路径") });
      return;
    }
    element.createDiv({ text: choice.path.slice(choice.path.lastIndexOf("/") + 1) });
    element.createDiv({ cls: "suggestion-note", text: choice.path });
  }

  selectSuggestion(choice: FolderChoice): void {
    if ("empty" in choice) return;
    this.setValue(choice.path);
    this.choose(choice.path);
    this.close();
  }
}

export function normalizeRecordFolder(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (/^(?:[/\\]|[a-z][a-z0-9+.-]*:|~(?:[/\\]|$))/i.test(trimmed)
    || trimmed.split(/[/\\]/).some((part) => part === "..")) {
    throw new Error(t("记录目录必须是 Vault 内的相对文件夹路径"));
  }
  return normalizePath(trimmed.replace(/\\/g, "/").replace(/\/+$/g, ""));
}

export function formatDayEndTime(minutes: number): string {
  const bounded = Math.max(0, Math.min(1439, Math.round(minutes)));
  return `${String(Math.floor(bounded / 60)).padStart(2, "0")}:${String(bounded % 60).padStart(2, "0")}`;
}

export function parseDayEndTime(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

export class PdfPagerSettingTab extends PluginSettingTab {
  constructor(app: App, plugin: Plugin & PdfPagerSettingsController) {
    super(app, plugin);
    this.controller = plugin;
  }

  private controller: PdfPagerSettingsController;

  getSettingDefinitions(): [] { return []; }

  display(): void {
    const { containerEl } = this;
    const settings = this.controller.getPdfPagerSettings();
    containerEl.empty();

    new Setting(containerEl)
      .setName(t("阅读器诊断"))
      .addButton((button) => button.setButtonText(t("查看诊断")).onClick(() => this.controller.openReaderDiagnostics()));

    if (Platform.isMobile) {
      new Setting(containerEl)
        .setName(t("PDF 轻点左右翻页"))
        .setDesc(t("轻点 PDF 阅读区左右各 40% 翻页，中间 20% 开关阅读面板。默认关闭，方便点击查词。"))
        .addToggle((toggle) => {
          toggle.setValue(settings.pdfTapPaging).onChange(async (enabled) => {
            toggle.setDisabled(true);
            try {
              await this.controller.updatePdfTapPaging(enabled);
            } catch (error) {
              toggle.setValue(this.controller.getPdfPagerSettings().pdfTapPaging);
              new Notice(t("无法保存 PDF 翻页设置：{0}", String(error)));
            } finally {
              toggle.setDisabled(false);
            }
          });
        });
    }

    const folderSetting = new Setting(containerEl)
      .setName(t("阅读记录目录"))
      .setDesc(t("相对于 Vault 根目录的文件夹路径，例如 99_assets/plugin-data/pdf-pager。整库搬迁时保留此目录和插件设置，即可继续读取记录。修改目录会复制现有记录；多设备应使用相同相对路径并同步此目录。"));
    folderSetting.addText((text) => {
      text.setValue(settings.recordFolder).setPlaceholder(DEFAULT_RECORD_FOLDER);
      text.inputEl.setAttr("aria-label", t("阅读记录文件夹路径"));
      const apply = async (value: string) => {
        try {
          await this.controller.updateRecordFolder(value);
          text.setValue(this.controller.getPdfPagerSettings().recordFolder);
          text.inputEl.removeAttribute("aria-invalid");
        } catch (error) {
          text.inputEl.setAttribute("aria-invalid", "true");
          text.setValue(this.controller.getPdfPagerSettings().recordFolder);
          new Notice(String(error instanceof Error ? error.message : error));
        }
      };
      text.inputEl.addEventListener("blur", () => void apply(text.getValue()));
      new FolderSuggest(this.app, text.inputEl, (path) => void apply(path));
    });

    new Setting(containerEl)
      .setName(t("无操作暂停计时"))
      .setDesc(t("停留在同一页且没有触控、滚动或翻页达到此时间后暂停。切到后台会立即暂停。"))
      .addDropdown((dropdown) => {
        dropdown
          .addOption("5", t("5 分钟"))
          .addOption("10", t("10 分钟"))
          .addOption("15", t("15 分钟"))
          .addOption("30", t("30 分钟"))
          .setValue(String(settings.idleMinutes))
          .onChange(async (value) => {
            await this.controller.updateIdleMinutes(Number(value));
            new Notice(t("阅读计时会在无操作 {0} 分钟后暂停", value));
          });
      });

    new Setting(containerEl)
      .setName(t("相邻阅读记录合并"))
      .setDesc(t("同一天、同一本书的相邻记录在日志中合并显示。间隔时间不计入阅读时长，原始记录仍会保留。"))
      .addDropdown((dropdown) => {
        dropdown
          .addOption("0", t("不合并"))
          .addOption("5", t("不超过 5 分钟"))
          .addOption("10", t("不超过 10 分钟"))
          .addOption("15", t("不超过 15 分钟"))
          .addOption("30", t("不超过 30 分钟"))
          .addOption("60", t("不超过 60 分钟"))
          .setValue(String(settings.sessionMergeMinutes))
          .onChange(async (value) => {
            await this.controller.updateSessionMergeMinutes(Number(value));
          });
      });

    new Setting(containerEl)
      .setName(t("一天的结束时间"))
      .setDesc(t("例如 04:00：凌晨 00:00–03:59 仍计入前一天，04:00 起计入新一天。修改后只影响之后新建的阅读记录。"))
      .addText((text) => {
        text.setValue(formatDayEndTime(settings.dayEndMinutes));
        text.inputEl.type = "time";
        text.inputEl.step = "60";
        text.inputEl.setAttr("aria-label", t("PDF 阅读日结束时间"));
        text.inputEl.addEventListener("change", () => {
          const minutes = parseDayEndTime(text.getValue());
          if (minutes === null) {
            text.inputEl.setAttribute("aria-invalid", "true");
            text.setValue(formatDayEndTime(this.controller.getPdfPagerSettings().dayEndMinutes));
            new Notice(t("请输入有效的一天结束时间"));
            return;
          }
          text.inputEl.removeAttribute("aria-invalid");
          void this.controller.updateDayEndMinutes(minutes).catch((error) => {
            text.setValue(formatDayEndTime(this.controller.getPdfPagerSettings().dayEndMinutes));
            new Notice(String(error instanceof Error ? error.message : error));
          });
        });
      });

    new Setting(containerEl)
      .setName(t("移动端日志底部留白"))
      .setDesc(t("日志页底部被 Obsidian 工具栏遮挡时调大。"))
      .addSlider((slider) => {
        let saveTimer: number | null = null;
        slider
          .setLimits(0, 160, 8)
          .setValue(settings.mobileLogBottomPadding)
          .onChange((value) => {
            if (saveTimer !== null) window.clearTimeout(saveTimer);
            saveTimer = window.setTimeout(() => {
              saveTimer = null;
              void this.controller.updateMobileLogBottomPadding(value).catch(() => {
                slider.setValue(this.controller.getPdfPagerSettings().mobileLogBottomPadding);
                new Notice(t("无法确认本机阅读设置已保存"));
              });
            }, 150);
          });
      });
  }
}
