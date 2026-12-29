// Synthetic browser fixture only. Never loads a vault or a native Obsidian window.
export class Component {
  load(): void {}
  cleanups: Array<() => void> = [];
  children = new Set<Component>();
  addChild<T extends Component>(child: T): T { this.children.add(child); return child; }
  removeChild(child: Component): void { child.unload(); this.children.delete(child); }
  register(fn: () => void): void { this.cleanups.push(fn); }
  registerDomEvent(target: EventTarget, event: string, fn: EventListener): void {
    target.addEventListener(event, fn); this.register(() => target.removeEventListener(event, fn));
  }
  registerInterval(id: number): void { this.register(() => clearInterval(id)); }
  registerEvent(ref: { off: () => void }): void { this.register(() => ref.off()); }
  unload(): void { for (const child of this.children) child.unload(); for (const fn of this.cleanups.splice(0)) fn(); }
}
export class FileView extends Component {
  app: unknown;
  containerEl: HTMLElement;
  contentEl: HTMLElement;
  file: unknown;
  constructor(public leaf: { app: unknown }) {
    super(); this.app = leaf.app;
    this.containerEl = document.querySelector("#host")!;
    this.contentEl = this.containerEl.createDiv();
    this.contentEl.classList.add("view-content");
  }
  addAction(_icon: string, label: string, callback: () => void): HTMLElement {
    const action = this.containerEl.createEl("button", { attr: { "aria-label": label } });
    action.addEventListener("click", callback);
    return action;
  }
}
export class ItemView extends FileView {}
export class TFile {}
export class FuzzySuggestModal { setPlaceholder(): void {} open(): void {} }
export const Platform = { isMobile: false };
export class Notice { constructor(message: string) { (window as unknown as { notices: string[] }).notices.push(message); } }
export function setIcon(element: HTMLElement, name: string): void { element.dataset.icon = name; element.textContent = name === "chevron-left" ? "‹" : name === "chevron-right" ? "›" : "·"; }

const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
prototype.createEl = function(this: HTMLElement, tag: string, options: Record<string, unknown> = {}) {
  const element = document.createElement(tag);
  if (options.cls) element.className = String(options.cls);
  if (options.text) element.textContent = String(options.text);
  if (options.type) element.setAttribute("type", String(options.type));
  for (const [key, value] of Object.entries(options.attr ?? {})) element.setAttribute(key, String(value));
  this.append(element); return element;
};
prototype.createDiv = function(this: HTMLElement, options: unknown = {}) { return this.createEl("div", typeof options === "string" ? { cls: options } : options); };
prototype.createSpan = function(this: HTMLElement, options: unknown = {}) { return this.createEl("span", typeof options === "string" ? { cls: options } : options); };
prototype.empty = function(this: HTMLElement) { this.replaceChildren(); };
prototype.addClass = function(this: HTMLElement, ...classes: string[]) { this.classList.add(...classes); };
prototype.hasClass = function(this: HTMLElement, cls: string) { return this.classList.contains(cls); };
prototype.removeClass = function(this: HTMLElement, ...classes: string[]) { this.classList.remove(...classes); };
prototype.toggleClass = function(this: HTMLElement, cls: string, value: boolean) { this.classList.toggle(cls, value); };
prototype.setCssProps = function(this: HTMLElement, values: Record<string, string>) { for (const [key, value] of Object.entries(values)) this.style.setProperty(key, value); };
(window as unknown as Record<string, unknown>).createEl = (tag: string) => document.createElement(tag);

export class Modal {
  contentEl = document.createElement("div");
  constructor(_app: unknown) { this.contentEl.style.cssText = "position:fixed;inset:12px;z-index:200;background:white"; }
  setTitle(title: string): void { this.contentEl.setAttribute("aria-label", title); }
  onOpen(): void {}
  open(): void { this.onOpen(); document.body.append(this.contentEl); }
  onClose(): void {}
  close(): void { this.onClose(); this.contentEl.remove(); }
}

export function getLanguage(): string {
  return new URLSearchParams(location.search).get("language") ?? "zh";
}

export class Plugin extends Component {
  commands: Array<{ id: string; name: string; callback?: () => void }> = [];
  settingsTabs: PluginSettingTab[] = [];
  ribbons: string[] = [];
  constructor(public app: unknown, public manifest: unknown) { super(); }
  async loadData(): Promise<unknown> { return structuredClone(this.savedData ?? {}); }
  savedData: unknown;
  async saveData(value: unknown): Promise<void> { this.savedData = structuredClone(value); }
  addCommand(command: { id: string; name: string }): void { this.commands.push(command); }
  addSettingTab(tab: PluginSettingTab): void { this.settingsTabs.push(tab); }
  addRibbonIcon(_icon: string, name: string): void { this.ribbons.push(name); }
  registerView(): void {}
  registerExtensions(): void {}
}
export class TFolder {}
export class PluginSettingTab {
  containerEl = document.createElement("div");
  constructor(public app: unknown, public plugin: unknown) {}
}
export class AbstractInputSuggest {
  limit = 0;
  constructor(_app: unknown, _input: HTMLInputElement) {}
}
export function normalizePath(value: string): string { return value.replace(/\/+/g, "/"); }

class TestInput {
  constructor(public inputEl: HTMLInputElement | HTMLSelectElement) {}
  setValue(value: string | number | boolean): this {
    if (this.inputEl instanceof HTMLInputElement && this.inputEl.type === "checkbox") this.inputEl.checked = !!value;
    else this.inputEl.value = String(value);
    return this;
  }
  getValue(): string { return this.inputEl.value; }
  setPlaceholder(value: string): this { this.inputEl.setAttribute("placeholder", value); return this; }
  setDisabled(value: boolean): this { this.inputEl.disabled = value; return this; }
  onChange(callback: (value: unknown) => void): this {
    this.inputEl.addEventListener("change", () => callback(this.inputEl instanceof HTMLInputElement && this.inputEl.type === "checkbox" ? this.inputEl.checked : this.inputEl.value));
    return this;
  }
  addOption(value: string, label: string): this {
    this.inputEl.append(new Option(label, value)); return this;
  }
  setLimits(min: number, max: number, step: number): this {
    for (const [name, value] of Object.entries({ min, max, step })) this.inputEl.setAttribute(name, String(value));
    return this;
  }
}
export class Setting {
  settingEl: HTMLElement;
  private nameEl: HTMLElement;
  private descriptionEl: HTMLElement;
  private controlEl: HTMLElement;
  constructor(container: HTMLElement) {
    this.settingEl = container.createDiv("setting-item");
    this.nameEl = this.settingEl.createDiv("setting-item-name");
    this.descriptionEl = this.settingEl.createDiv("setting-item-description");
    this.controlEl = this.settingEl.createDiv("setting-item-control");
  }
  setName(value: string): this { this.nameEl.textContent = value; return this; }
  setDesc(value: string): this { this.descriptionEl.textContent = value; return this; }
  addButton(build: (button: { setButtonText(value: string): { onClick(callback: () => void): void } }) => void): this {
    const button = this.controlEl.createEl("button");
    build({ setButtonText: (value) => { button.textContent = value; return { onClick: (callback) => button.addEventListener("click", callback) }; } });
    return this;
  }
  addText(build: (input: TestInput) => void): this { build(new TestInput(this.controlEl.createEl("input"))); return this; }
  addToggle(build: (input: TestInput) => void): this { build(new TestInput(this.controlEl.createEl("input", { type: "checkbox" }))); return this; }
  addDropdown(build: (input: TestInput) => void): this { build(new TestInput(this.controlEl.createEl("select"))); return this; }
  addSlider(build: (input: TestInput) => void): this { build(new TestInput(this.controlEl.createEl("input", { type: "range" }))); return this; }
}
prototype.setAttr = function(this: HTMLElement, name: string, value: string) { this.setAttribute(name, value); };
