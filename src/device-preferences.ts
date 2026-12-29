import type { App } from "obsidian";
import { t } from "./i18n.ts";

export interface DevicePreferences {
  mobileLogBottomPadding: number;
  pdfTapPaging: boolean;
}

const KEY = "pdf-pager-hz:reader-device-v1";

export function deviceDefaults(source: Partial<DevicePreferences>): DevicePreferences {
  const padding = source.mobileLogBottomPadding;
  return {
    mobileLogBottomPadding: typeof padding === "number" && Number.isFinite(padding)
      ? Math.max(0, Math.min(160, Math.round(padding / 8) * 8)) : 72,
    pdfTapPaging: source.pdfTapPaging === true,
  };
}

function valid(value: unknown): value is DevicePreferences {
  if (!value || typeof value !== "object") return false;
  const settings = value as Partial<DevicePreferences>;
  return typeof settings.pdfTapPaging === "boolean"
    && settings.mobileLogBottomPadding === deviceDefaults(settings).mobileLogBottomPadding;
}

export class DeviceStore {
  private readonly app: Pick<App, "loadLocalStorage" | "saveLocalStorage">;
  private readonly initial: DevicePreferences;
  private current: DevicePreferences;
  private ready = false;

  constructor(app: Pick<App, "loadLocalStorage" | "saveLocalStorage">, legacy: Partial<DevicePreferences>) {
    this.app = app;
    this.initial = deviceDefaults(legacy);
    this.current = this.initial;
  }

  get values(): DevicePreferences { return { ...this.current }; }

  initialize(): void {
    if (this.ready) return;
    const local: unknown = this.app.loadLocalStorage(KEY);
    if (local == null) this.persist(this.initial);
    else {
      if (!valid(local)) throw new Error(t("无法读取本机阅读设置"));
      this.current = deviceDefaults(local);
    }
    this.ready = true;
  }

  update(changes: Partial<DevicePreferences>): void {
    this.initialize();
    this.persist(deviceDefaults({ ...this.current, ...changes }));
  }

  private persist(next: DevicePreferences): void {
    this.app.saveLocalStorage(KEY, next);
    const saved: unknown = this.app.loadLocalStorage(KEY);
    if (!valid(saved) || saved.pdfTapPaging !== next.pdfTapPaging
      || saved.mobileLogBottomPadding !== next.mobileLogBottomPadding) {
      throw new Error(t("无法确认本机阅读设置已保存"));
    }
    this.current = next;
  }
}
