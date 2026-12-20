export const exportText = {
  zh: {
    share: "分享 JPG",
    shareHint: "每张只生成一份普通 JPG，不含 EXIF、XMP 或定位信息。不会附带原片、旁车或视频。文件名和水印仍可见。",
    stripHint: "仅移除导出 JPG 的拍摄信息。随附的 RAW、旁车和视频仍可能包含拍摄地点。",
    frameHint: "移除 JPG 的拍摄信息。边框和水印上的文字会保留。",
    skipHint: "遇到同名文件会跳过，原文件保持不变。",
    emptySelection: "当前没有可见的选中照片。请调整筛选条件或重新选择。",
    hidden: (n: number) => `已排除筛选隐藏的 ${n} 张照片。`,
  },
  en: {
    share: "Share JPEG",
    shareHint: "One standard JPEG per photo, without EXIF, XMP or location data. No originals, sidecars or videos. File names and watermarks remain visible.",
    stripHint: "Applies to exported JPEGs only. Accompanying RAW files, sidecars and videos may still include the location.",
    frameHint: "Removes metadata from the JPEG. Text in the frame and watermark stays visible.",
    skipHint: "Existing files are skipped and left unchanged.",
    emptySelection: "No selected photos are visible. Change the filters or make a new selection.",
    hidden: (n: number) => `${n} hidden ${n === 1 ? "photo is" : "photos are"} excluded.`,
  },
};
