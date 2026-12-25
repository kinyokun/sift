import type { Dict } from "./i18n";
import type { SettingsTab } from "./store";

/** One set of destinations for the settings navigation and command palette. */
export function settingsTabs(t: Dict, mobile: boolean): { value: SettingsTab; label: string; icon: string; keywords: string }[] {
  return [
    { value: "general", label: t.general, icon: "gear", keywords: "language appearance theme grid 语言 外观 主题 网格" },
    { value: "library", label: t.settingsLibrary, icon: "gridSquare", keywords: "two pass 两轮选片 待定 pair RAW JPG subfolders auto advance selection filter 配对 合并 子文件夹 自动跳转 保留选择 筛选" },
    { value: "viewer", label: t.settingsViewer, icon: "photo", keywords: "HDR upscale develop mouse wheel trackpad double click slideshow 显影 放大 鼠标 滚轮 触控板 双击 幻灯片" },
    { value: "inspector", label: t.inspectorTab, icon: "inspector", keywords: "inspector EXIF fields metadata 字段 信息栏 元数据" },
    ...(mobile ? [] : [{ value: "keys" as const, label: t.shortcuts, icon: "keyboard", keywords: "bindings keyboard hotkeys preset Lightroom Photo Mechanic 键位 快捷键方案" }]),
    { value: "looks", label: t.looks, icon: "look", keywords: "presets Nikon SDK 滤镜库 尼康" },
    ...(mobile ? [] : [{ value: "editors" as const, label: t.settingsEditors, icon: "openIn", keywords: "external editor default app extension suffix file type association 外部编辑器 默认软件 后缀 扩展名 文件关联" }]),
    { value: "storage", label: t.settingsStorage, icon: "save", keywords: "cache clear space local only sync XMP ratings write back 清除缓存 本机空间 仅在本机选片 同步 星级 写回" },
    { value: "about", label: t.about, icon: "info", keywords: "version update changelog privacy source licenses 版本 更新 日志 隐私 源码 许可" },
  ];
}
