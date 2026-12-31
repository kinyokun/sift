# Changelog

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。发版时把 “未发布” 下的条目移到新版本号下面，release 工作流会把那一节作为 GitHub Release 的说明。

## [Unreleased]

## [0.23.2] - 2026-12-31

### 连拍与延时摄影

- 延时摄影有了独立的时钟标记。在「排序与分组」中，可以分别开关「折叠连拍照片」与「折叠延时摄影」。升级时，延时摄影沿用原来的连拍折叠设置。
- 同一文件夹、同一相机拍摄的照片，文件编号连续、拍摄间隔稳定且至少有 3 张时，可识别为延时序列。每隔几分钟拍一张也能分组。
- 减少跨文件夹、多机同时拍摄和批量导出照片的连拍误分组。部分富士、松下、徕卡和索尼相机缺少标准机身序列号时，可使用厂商记录的内部机身编号。感谢 [@gz16szh](https://github.com/gz16szh) 反馈连拍误分组问题（[#62](https://github.com/kinyokun/sift/issues/62)）。

### English

- Time-lapse sequences now have a clock badge. In **Sort & group**, switch **Stack bursts** and **Stack time-lapse sequences** on or off independently. The new switch starts with your previous burst setting.
- Sift can group three or more consecutively numbered photos taken at a steady interval by the same camera in the same folder, even when frames are minutes apart.
- Fewer unrelated photos are grouped across folders, simultaneous shoots and batch exports. For some Fujifilm, Panasonic, Leica and Sony cameras, Sift can use an internal body identifier when the standard serial number is missing. Thanks to [@gz16szh](https://github.com/gz16szh) for reporting [#62](https://github.com/kinyokun/sift/issues/62).

## [0.23.1] - 2026-12-31

### 界面

- 文件夹可切换拼图封面和紧凑列表。在侧栏搜索子文件夹，用方向键选择、回车打开。照片上方的文件夹也可以收起。
- 桌面端的原比例视图会在保留完整画面的同时缩小照片行距。调整了深浅色主题、工具栏、照片信息栏、大图浏览、设置和最近打开列表。

### 修复

- 从快捷命令跨目录预览照片后返回，工具栏高度变化不会再把网格滚回顶部。
- 复制处理后的 JPEG 文件时，发现渲染所用的原片或生成的文件有变化会中止整批复制。裁剪范围越界时也会停止复制，避免带出裁剪区外的画面。
- 在区分大小写的磁盘上，修复了目录名仅大小写不同导致的 RAW、JPEG 和实况视频跨目录误配。
- 从欢迎页返回仍打开的标签页时，网格会恢复到原来的滚动位置。
- 设置快捷键不会打断删除确认。把 Tab、回车或空格绑定到标记操作后，按键不会同时移动焦点或触发按钮。输入法选字时，方向键和 Esc 留给输入法处理。

### English

- Switch between folder covers and a compact list, or collapse the folders above your photos. Search the folder tree in the sidebar, then use the arrow keys and Enter to open a match.
- Desktop Fit mode shows more rows while keeping the full photo visible. Updated both themes, the toolbar, inspector, viewer, settings and recent folders.
- Returning from a command palette preview in another folder keeps your scroll position when the toolbar changes height.
- Copying edited JPEG files stops if Sift detects a change to a source photo or a generated file. Copying also stops on an out-of-bounds crop.
- Fixed RAW, JPEG and Live Photo files being paired across folders whose names differ only in case.
- Returning to an open tab from the welcome screen restores the grid's scroll position.
- The Settings shortcut leaves confirmation dialogs open. Reassigned marking keys no longer move focus or activate buttons. Arrow keys and Escape stay with the input method during composition.

## [0.23.0] - 2026-12-31

### 文件夹导航

- 用工具栏的前进、后退按钮或鼠标侧键切换最近浏览的文件夹。每个标签页单独保留浏览历史，返回时恢复光标和滚动位置。点击文件夹名称可以查看完整路径、跳转到上级或关闭文件夹。
- 从上次打开的子目录继续浏览时，可以逐级后退，再沿原路前进。已移动或改名的目录会被跳过，鼠标侧键不会关闭标签页。

### 复制照片

- `⌘C` / `Ctrl+C` 默认仍只复制当前画面，保留已确认的裁剪和调色。要粘贴到文件夹，可以在「设置 → 快捷键」中选择复制处理后的 JPEG 文件，或同时附带原片。
- 在 macOS 用 `⌘⌥C`，在 Windows 和 Linux 用 `Ctrl+Alt+C` 单独复制原文件。也可以使用网格右键菜单或大图的「更多」菜单。配对文件、实况视频和 XMP 旁车分别开启，默认都不附带。原片可能含位置信息和裁剪外的画面。
- 检查发现文件缺失或变化时会中止整批复制。配对照片的文件名大小写不一致时，也会查找各自的 XMP。

### 快捷键

- 每个操作可设主键和备用键，支持单键、组合键和鼠标侧键。遇到冲突时可交换或取消。自定义方案可命名、导入、导出，恢复默认时仍会保留。
- 修复德语键盘撤销和重做、检查器快捷键以及弹窗焦点问题。弹窗或菜单打开时，鼠标侧键不会对背后的照片执行操作。

感谢 @Sangt-Lucifer 贡献文件夹导航与跨平台原文件复制。

### English

- Go back and forward with the toolbar or mouse side buttons. Each tab keeps its own folder history and restores your grid position. Click the folder name to jump to a parent or close the folder.
- `Cmd+C` / `Ctrl+C` still copies the current edited picture by default. In Settings → Shortcuts, choose edited JPEG files or include originals for pasting into a folder.
- Copy original files separately with `Cmd+Option+C` on macOS or `Ctrl+Alt+C` on Windows and Linux. Paired files, Live Photo videos and XMP sidecars are separate opt-ins. Originals may include location data and areas outside your crop.
- Assign primary and alternate keys, combinations and mouse buttons. Save and share named presets as JSON. Resetting to defaults keeps your custom presets.
- Fixed QWERTZ undo and redo, inspector shortcuts, focus in dialogs, mouse buttons affecting photos behind menus, and XMP lookup for pairs with different filename case.

## [0.22.1] - 2026-12-29

### 星级与旁车

- 关闭 RAW 与 JPEG 配对后，给同名的可写 JPEG 打星或清零会保留 RAW 的 XMP 星级。无法独立保存的照片会提示写入失败。
- 写回前检查同一组照片和旁车。遇到无法识别的 XMP、被占用的临时文件或检查期间被其他软件修改的旁车时，停止写入。若后续同步出错，已确认改变的主图星级仍可撤销。
- 修复尼康配对旁车同步失败后刷新又显示旧星级的问题。两张照片有相同的本机星级时整组写回，单独标记的照片仍分别处理。
- 德语界面的 RAW 高光、暗部和 RGB 通道统一使用小数逗号。更新了图像检测和平台依赖。

### English

- When RAW and JPEG files are shown separately, rating or clearing a writable JPEG preserves the matching RAW's XMP rating. Sift reports a failure if a separate grade cannot be stored safely.
- Sift checks the shot and prepares sidecars before editing originals. Unrecognized XMP, busy staging files and concurrent sidecar edits can stop a write. If a later sync fails, a confirmed change to the primary rating remains undoable.
- Failed Nikon sidecar updates on either member of a pair can be retried. Local ratings are written together when both files have the same grade, and separately when they differ.
- German RAW clipping percentages now use decimal commas consistently. Updated image detection and platform dependencies.

## [0.22.0] - 2026-12-28

### 德语界面和 RAW 星级

- 新增德语界面和 macOS 菜单。窄窗口下，快捷键面板只列出已绑定的按键，长说明可以换行。
- 在「设置 → 存储与同步」可开启「将 RAW 星级写入同名 .xmp 文件」。默认关闭。开启后，打星和清零都保留 RAW 原图。已有的尼康、Capture One 和 DxO 旁车仍会同步。「仅在本机选片」仍优先。
- 切换星级写入位置后需要重新确认写回。写入前检查配对文件，遇到链接或被占用的临时文件时保护已有内容。更新了 URL 和 Cookie 相关依赖。
- 感谢 [Sangt-Lucifer](https://github.com/Sangt-Lucifer) 贡献德语翻译和 RAW 评级选项（#49、#50）。

### English

- German is available for the interface and macOS menus. The keyboard map wraps longer labels and shows only assigned keys in narrow windows.
- Turn on “Keep RAW star ratings in .xmp files” under Settings → Storage & Sync to rate and clear stars without changing the RAW. This option is off by default. Existing Nikon, Capture One and DxO sidecars still sync. Local-only culling still takes precedence.
- Changing the rating destination resets the write-back confirmation. Sift checks paired files before writing and protects existing staging files and linked metadata. Updated URL and cookie dependencies.
- Thanks to [Sangt-Lucifer](https://github.com/Sangt-Lucifer) for the German translation and RAW rating option (#49, #50).

## [0.21.1] - 2026-12-28

### 文件夹标签页

- 切换标签时，左侧栏保留原有布局，等新文件夹就绪后再更新。照片数量不再短暂变成 0，进度条和筛选项不再上下跳动。
- 快速切换多个文件夹时，较早发出的读取请求不会覆盖后来打开的标签。切换前刚输入的曝光调整也会保存。
- 如果离开标签时本地保存失败，Sift 会提示并在本次运行中保留未保存的记录。重新打开该文件夹可以继续编辑，退出时会重试。

### 多语言和照片元数据

- 界面、导出选项和 macOS 菜单使用统一的语言包。新增语言可以逐步翻译，缺少的文字会显示英文。本版仍提供中文和英文。
- 整理星级写入逻辑。遇到无法识别的 XMP 旁车时，Sift 会报告写入失败，避免用空白记录覆盖已有内容。清空星级时保留其他软件添加的调整。
- RAW 星级仍按原有方式自动选择写入位置。本版没有新增强制写入旁车的开关。

### English

- The sidebar stays in place until the next folder is ready. Fast tab switches no longer let stale scans replace the current view. Pending exposure edits are saved before switching.
- Sift retains failed local saves in memory for the current run and retries them before quitting.
- Language packs now cover the main interface, export controls and the macOS menu, with English fallback. Chinese and English remain the available languages.
- Sift protects unrecognized XMP sidecars and unrelated adjustments when updating ratings. The default RAW rating behavior is unchanged.

## [0.21.0] - 2026-12-25

### 文件夹标签页

- 桌面版可以同时开着几个文件夹，在图库上方点标签直接切换，不用先回欢迎页。每个文件夹保留自己的筛选、勾选和位置，下次启动标签还在。只开一个文件夹时不显示标签栏。
- `Ctrl+Tab` 和 `Ctrl+Shift+Tab` 切换标签。开着多个标签时，`⌘W`（Windows 用 `Ctrl+W`）关闭当前标签，只剩一个时仍是关闭窗口。
- 点返回按钮会关闭当前文件夹的标签并回到欢迎页，其他标签保留在欢迎页上。

### 从程序坞打开文件夹

- macOS 上不必先打开 Sift，把文件夹拖到程序坞的 Sift 图标就能直接浏览。一次拖入几个文件夹，会各开一个标签。双击文件夹仍由访达打开。

### 两轮选片可以关掉

- 不用两轮选片时，在「设置 → 图库」或「更多 → 图库显示」关闭「两轮选片」，侧栏的「未浏览」「待定」、相关菜单和 `H` 键都会隐藏。已有记录会保留，重新打开后接着用。

### English

- **Folder tabs.** Keep several folders open on desktop and switch between them above the grid. Each keeps its filters, selection and position, and the tabs are there again at the next launch. `Ctrl+Tab` goes to the next one. With more than one tab, `⌘W` (`Ctrl+W` on Windows) closes the tab instead of the window. The back button closes the folder’s own tab and leaves the others on the welcome screen.
- **Drop a folder on the Dock icon.** On macOS, Sift opens it even when it is not running. Several folders each get a tab. Finder still opens folders you double-click.
- **Two-pass culling can be switched off** in **Settings → Library** or **More → Library view**. Unseen, Set aside and `H` are hidden. What was recorded is kept for when you switch it on again.

## [0.20.1] - 2026-12-23

### 选片记录与退出

- 修复两台电脑打开同一共享文件夹时，只浏览照片的一端退出再打开，可能覆盖另一端新标记和裁剪的问题。使用共享选片时，建议两台电脑都升级。
- 本机保存失败时，退出前会让你选择留在 Sift 重试或放弃未保存的改动。安装更新前也会检查保存是否成功。
- 在「待定」中选中整组连拍，查看大图再返回时保留整组选片。

### 查看与对时

- 分析「最清晰」期间手动切换或多选，分析完成后只标出最佳帧，保留你的操作。
- 双机对时使用折叠连拍当前显示的封面帧。只调整本机排序，不修改拍摄时间。
- 从菜单选择裁剪比例后，按回车即可确认。

### 局域网传输

- 同一次发送中，能一一对应的实况照片和 MOV 遇到重名时使用相同编号。两部分都接收完整后再保存。
- 修复从区分大小写的文件夹下载 ZIP 时，仅大小写不同的同名文件解压冲突的问题。

## [0.20.0] - 2026-12-22

### 连拍挑出最清晰的一张

- 打开一组连拍，点底部的「最清晰」，Sift 会逐张比较清晰度，跳到最好的一张，并标出其他张的接近程度。有眼睛时比较眼睛，否则比较对焦点，再不行就比较整张照片。
- 它只看合焦和抖动，不判断闭眼和表情，也不会替你打星或标记。

### 换台电脑接着选

- 看过的照片和放进「待定」的照片会一起存进照片旁的 `.sift.json`。在另一台电脑上打开同一个共享文件夹，初选能从停下的地方继续。
- 只看不标记时，不会凭空生成 `.sift.json`。两台电脑都升级到 0.20.0 才能同步这两项。旧版本改动过的文件不会清掉已有进度。
- [隐私声明](https://github.com/kinyokun/sift/blob/main/PRIVACY.md)已更新。在「设置 → 存储与同步」关闭「把筛选结果存进照片文件夹」后，这些记录只留在本机。

### 两台相机按同一时间排序

- 按拍摄时间排序时，从两台相机各选一张同一时刻的照片，点「排序与分组 → 对齐两台相机的时间」，整个文件夹就按同一个时钟排列。只影响本机的排序，不修改照片，可随时取消。

### 局域网传输

- 打包下载改为边读边发，不再先在磁盘上生成整个 ZIP，开始得更快，也不占额外空间，并能显示下载进度。
- 不同文件夹里的同名照片打包时会自动编号，RAW 与 JPEG、实况照片的图片与视频保持同名。
- 上传中断不再留下残缺文件。多台设备同时发来同名照片时也不会互相覆盖。

### 更稳妥的保存

- macOS 上按 `⌘Q`、从程序坞退出或注销时，Sift 会等星级和进度写完再退出。共享盘长时间没有响应时会提示，再次退出即可强制关闭。
- 给许多照片一起打星、同步 XMP 时批量写入，减少在网络硬盘上的等待。
- 保存、打星、删除等操作失败时，提示会停留更久并说明原因，例如磁盘已满、没有权限或连接中断。

### 按键与速度

- 按住 `X`、`F`、数字或删除键不放，只处理当前这一张。此前在大图里按住 `X` 会连续排除后面的照片。翻页和缩放仍可按住连续操作。
- 照片很多的文件夹里，筛选、排序和标记更快。

### English

- **Find the sharpest frame.** Open a burst and choose **Sharpest**. Sift compares the eyes, the focus area or the whole picture, goes to the best frame and shows how close the others come. It does not judge closed eyes or expressions, and rates nothing by itself.
- **Continue on another computer.** Photos you viewed or set aside now travel in `.sift.json` beside the photos. Both computers need 0.20.0. Viewing alone never creates the file. See the updated [privacy notice](https://github.com/kinyokun/sift/blob/main/PRIVACY.en.md).
- **One clock for two cameras.** Sorted by capture time, select one photo from each camera taken at the same moment and choose **Sort & group → Align two cameras’ clocks**. Only the order on this computer changes.
- Local Transfer sends ZIPs while reading the photos, without a temporary copy on disk. Photos named alike get a number, and interrupted uploads leave nothing behind.
- On macOS, quitting with `Cmd+Q` waits for ratings and progress to be written. Quit again to leave anyway when a share does not respond.
- Ratings and XMP for many photos are written in batches. Failures stay on screen longer and say why.
- Holding `X`, `F`, a number or Delete now acts on one photo only. Filtering, sorting and marking are faster in large folders.

## [0.19.2] - 2026-12-21

### 按文件后缀打开外部编辑软件

- 打开「设置 → 编辑软件」，选择默认程序，也可为每款软件关联多个后缀。输入 `.NEF, NRW` 等后缀并按回车即可，不区分大小写。更改已有后缀的归属时会先提示确认。
- 混选照片后按 `⌘E`（Windows 用 `Ctrl+E`），Sift 会按后缀分别打开对应的软件。未关联的文件交给默认程序。右键手动指定软件只对本次生效。
- 修复配对照片优先显示 RAW 预览时，关闭「有 RAW 时打开 RAW」仍可能把 RAW 交给编辑软件的问题。现在先选出实际文件，再匹配后缀。
- 补齐文件选择器的 AVIF、JXL 及部分 RAW 后缀，让格式识别与图库扫描保持一致。

## [0.19.1] - 2026-12-21

### 连拍选片

- 打开「排序与分组」，取消勾选「折叠连拍照片」，就能逐张查看连拍和各自的星级。包围曝光和像素偏移序列有独立开关。升级时沿用原来的设置。感谢 [@wpy-sketch](https://github.com/wpy-sketch) 提出建议（[#32](https://github.com/kinyokun/sift/issues/32)）。
- 修复切换折叠状态时选中范围变化的问题。展开已选整组时保留全部选择。只选了组内部分照片时，该组会保持展开并显示提示，避免把打星、导出或删除的范围扩大到整组。

### 菜单与设置

- 图库「更多」和右键菜单按用途分组，打星、标记和导出仍在右键首层。用左右方向键进出子菜单，按 Esc 逐层返回。长列表支持搜索标签、滤镜、文件夹和组合筛选。
- 在「更多 → 图库显示」管理文件名、缩略图信息和工具栏。大图的构图线、竖幅裁剪比例和最近使用的比例各有子菜单。
- 设置按图库、查看与操作、编辑软件、存储与同步等分类。点进度状态可进入同步设置，按 `⌘K` 或 `Ctrl+K` 搜索「缓存」「滚轮」等关键词可直达对应页面。
- 导出选项按文件与命名、边框和图像输出分组。优化中英文界面、窄窗口和手机触控布局。

## [0.19.0] - 2026-12-21

### 选片和复核

- 用「第一轮 · 初选」查看未浏览的照片。按 `H` 把一张留到第二轮，看过但没有打星或标记的照片也会进入待定。再次打开文件夹时恢复本机进度、筛选、选中范围和位置。
- 双图对比可固定一侧，另一侧连续换图。逐轮对比能暂停、恢复和撤回上一轮。确认后可以单独导出或编辑入选的这一张，也能复核原组。
- 合照按 `E` 定位眼睛，用 `[` 和 `]` 逐人检查，或点开人脸一览。换图时按画面位置寻找附近的人脸。
- 快速指令可搜索配对照片的两个文件名，支持翻页、跨目录打开和返回原筛选位置。

### 工作台和交付

- 图库新增五个常用键提示、同步状态、自定义工具栏、常用组合筛选和缩略图拍摄参数。最近打开的项目显示封面、数量、进度和时间。
- 可配置多个外部编辑器、设置默认程序，并选择 Sift、Lightroom 风格或 Photo Mechanic 风格键位。自定义键位可保留。
- 按 `⌘Shift+C` 复制参考照片的编辑参数，再按 `⌘Shift+V` 选择要同步的项目。Windows 使用 Ctrl 代替 ⌘。默认保留各张的构图，整批可撤销。
- 复制原片、生成 JPG、分享 JPG 和参数边框分别记忆设置。可以保存自己的预设，一次导出多套规格，包括小红书 3:4。开始前可查看文件数和同名冲突。
- 水印为空、加载中或图片不可用时会提示，仍可直接导出。完成后可打开目录、复制本次生成的文件或继续导出。

### English

- **Two-pass culling.** Review unseen photos first. Press `H` to set one aside. Viewed photos without ratings or flags also go to the second pass. Reopen the folder to resume filters, selections, position and progress.
- Pin a reference in a two-photo comparison. Pause and resume longer reviews, undo a round, edit or export just the winner, or revisit the original candidates.
- Press `E` on a group shot. Use `[` and `]` or the face grid to inspect each face. Sift uses nearby positions when you switch photos.
- Find either file of a RAW + JPEG pair. Page through search results, open a photo in another folder and return to your previous filters and scroll position.
- Customize the toolbar and thumbnail metadata, save filter combinations, and check folder sync status. Recent folders now show a cover, progress and last activity.
- Keep multiple external editors and a default app. Switch between Sift, Lightroom-style and Photo Mechanic-style shortcuts, or use custom bindings.
- Copy edits with `Cmd+Shift+C` and paste selected adjustments with `Cmd+Shift+V` (Ctrl on Windows). Crop and rotation stay unchanged by default. Undo the batch in one step.
- Save export presets, deliver several versions to separate folders, and preview counts and conflicts. Each export mode remembers its settings. The Portrait 3:4 preset crops only the exported image.
- Unavailable watermarks show a warning without blocking export. Open the destination, copy just the new files, or keep exporting.

## [0.18.0] - 2026-12-21

### 新增

- 选择 5 张以上按 `C`，逐轮保留更喜欢的一张，最后确认入选。2–4 张并排对比时，可在所选照片中切换或恢复自由换图。
- 在当前文件夹内用 `⌘Z` / `Ctrl+Z` 撤销星级、旗标、标签分配、滤镜、曝光、曲线、旋转和裁剪。加按 Shift 可重做。逐轮对比时撤销回到上一轮。
- 在「设置 → 通用」开启「仅在本机选片」，可暂停文件夹和 XMP 同步，星级只记在本机。关闭后可单独确认写回星级。
- 导出新增「分享 JPG」，每张只输出一份无拍摄元数据的 JPG。文件名和水印仍可见。

### 修复和改进

- 复制、调整大小、裁剪、加框等导出遇到同名文件一律跳过，保护原片和已有成片。
- 修复切换父子目录或共享盘响应较慢时可能清空选片记录的问题。保存失败会提示并重试。
- 打星、标记或打标签造成筛选结果改变时，同步更新选择。导出所选只处理可见的勾选照片。
- 批量评分部分失败后继续处理其他照片，保留成功项并支持重试。刷新时能识别外部清除的星级。
- 清除缓存保留苹果照片工作副本，设置中单独列出空间占用。分批读取大目录时复用旁车索引。

## [0.16.2] - 2026-12-18

### 修复

- 桌面版看大图时，按空格隐藏界面后可以直接拖动适屏照片或黑边来移动窗口。放大后，拖动照片仍可平移查看细节，拖动窗口顶部可以移动窗口。

## [0.16.1] - 2026-12-17

### 新增

- **Windows 可直接复制原文件**。在网格中选中一张或多张照片，右键选择「复制原文件」，再到资源管理器按 `Ctrl+V` 粘贴。大图的「更多」菜单也有这个选项。原文件保留拍摄信息，不应用编辑。RAW 与 JPEG 配对显示时，每对只复制当前主文件。
- 欢迎页和「设置 → 关于」可离线阅读中英文隐私说明，了解照片、选片记录和缓存保存在哪里，以及哪些功能会联网。

### 修复

- 改进 Windows 剪贴板兼容性。`Ctrl+C` 仍用于拷贝当前图片，方便粘贴到聊天软件或文档。复制大图时会显示进度提示，连续复制时按操作顺序写入。复制文件名和拍摄参数失败时会提示重试。
- 网格和大图拷贝图片时都会应用已确认的裁剪、旋转、滤镜、曝光和曲线。折叠连拍组后，快捷键会拷贝网格上显示的封面照片。

## [0.16.0] - 2026-12-15

### 新增

- **切换筛选时保留选择**。筛选后选中几张照片，再清除筛选，这几张会继续选中。暂时隐藏的照片重新显示时会恢复选中。按 `Esc` 可取消全部选择，也可以在「设置 → 通用 → 照片」里关闭这项功能。
- 选中连拍中的一部分再取消筛选时，会自动展开这组连拍。按选择批量处理时，只操作当前筛选结果里的选中照片，避免把新显示的其他帧一起导出或删除。

### 改进

- **大图库浏览**。优先加载屏幕上的缩略图，随后只预加载附近的照片。跳到另一处或打开大图时会停止之前的预加载。再次打开文件夹时，分批读取的照片共用同一份索引。
- 控制滤镜和预览缓存的内存占用。退出编辑界面后，空闲的 RAW 显影缓存和尼康显影进程会在约 30 秒后释放。打开「关于」时才统计磁盘缓存大小。
- **滤镜还原**。改进 `.cube` 输入范围与曲线、`.3dl` 非均匀网格、松下 `.vlt` 和高位深 HaldCLUT 的处理。尼康引擎不支持某个 NP3 配方时，优先用它显影底图，再近似还原配方。改善部分 RAW 套用滤镜时预览与导出的差异。
- 更新内置 HEIF 解码器，减少大图解码时的内存占用，改进旋转、裁切和 HDR 识别。感谢 [@HarpeLm](https://github.com/HarpeLm) 提交 [#25](https://github.com/kinyokun/sift/pull/25)。

### 修复

- 拖动拉直滑杆时，角度数字变宽或变窄不再带动滑杆移动。偏心裁剪后继续旋转，裁剪框会沿边缘平滑调整，不再突然跳回画面中央。
- 导入同名滤镜时先验证新文件。无效文件不会覆盖原滤镜，成功替换后预览会立即更新。
- 修复窄屏对比时部分工具和四图按钮超出屏幕的问题。

## [0.15.3] - 2026-12-14

### 修复

- 修复 OM-1 的 ORF 照片对焦框总是显示在画面中央附近的问题。现在按相机记录的实际对焦区域显示位置和大小，未记录有效区域时仍按原有方式读取对焦点。感谢 [@sy264115809](https://github.com/sy264115809) 提供样片并提交修复（[#17](https://github.com/kinyokun/sift/issues/17)、[#21](https://github.com/kinyokun/sift/pull/21)）

## [0.15.2] - 2026-12-12

### 修复

- 拉直（旋转）照片后调整裁剪框不再卡住：裁剪框碰到照片边缘时，拖角仍能沿没碰到的方向放大或缩小，拖动整个框会沿着斜边滑动而不是停住，鼠标拖出照片外也不会把框拉回去；拖动时只重绘裁剪框，不再整页重绘，跟手不卡顿
- macOS 安装包 `Sift_<版本>_universal.dmg` 是通用版本，Apple 芯片和 Intel 芯片的 Mac 都用这一个安装包

## [0.15.1] - 2026-12-10

### 修复

- 尼康 D300S、D90、D3、D700 等较早机型的 NEF 套用滤镜时不再提示“RAW 解码失败”：换用标准、鲜艳、单色等优化校准，以及 NP3 滤镜里的对比度、亮度设置现在都能由尼康 SDK 正常显影（开了动态 D-Lighting 的照片按相机的规则忽略对比度和亮度）
- 灵活色彩、自动等相机本身没有的优化校准，套用在较早机型（包括 Z6、Z50 这类不支持灵活色彩的 Z 机身）的 NEF 上时，改用 Sift 自己的近似效果显影，不再悄悄显示成拍摄时的风格

## [0.15.0] - 2026-12-10

### 新增

- **识别相机里锁定（保护）的照片**：在相机上设了保护的照片（存储卡上是只读文件，macOS 上显示为“已锁定”），网格和信息栏会显示锁形标记，侧边栏“参数与类型”可以只看已锁定的照片。锁定的照片照常可以打星、标记，星级、旗标（以及开启 XMP 同步时的标签）写进同名 `.xmp` 附属文件，不改动原文件；删除时会跳过锁定的照片并提示保留了几张
- **批量解锁**：在右键菜单、“更多”菜单或信息栏的锁形标记上可以解锁所选照片，确认后才会解锁；解锁 JPG 时，之前写进 `.xmp` 的星级、旗标和标签会写回照片本身（RAW 仍只用附属文件）

### 修复

- 两台同型号相机（例如两台尼康 Z8）同时连拍时，两组连拍不再混在一起：相机按机身序列号区分；文件里没有序列号时，按文件编号把时间上交错的两组连拍分开

## [0.14.0] - 2026-12-09

### 新增

- **文件夹树**：打开带子文件夹的文件夹时，默认像访达一样一层一层地浏览：网格只显示当前文件夹里的照片，里面的子文件夹以带封面的卡片排在照片上方；侧边栏的“文件夹”变成可展开的树，标题栏显示路径，点击上层即可返回，⌘↑ 回到上一层；隐藏侧边栏或窗口较窄时，工具栏有文件夹菜单，可以逐层进入或直接搜索文件夹名。筛选、计数、大图浏览和“删除排除的照片”都只针对当前文件夹，当前文件夹被删掉时自动回到上一层。设置 › 子文件夹（或排序菜单里的“文件夹树”）可以改回“平铺”，把所有子文件夹里的照片显示在一起。原来的“包含子文件夹里的照片”开关已移除，子文件夹现在总会被读取

## [0.13.1] - 2026-12-07

### 修复

- JPG 等非 RAW 照片的曝光现在会保存，和 RAW 一样作用于直方图、过曝提示、导出、复制和实况照片；在连拍条里选中多帧后调曝光，所有选中的帧都会改，不再只改当前这一张

## [0.13.0] - 2026-12-07

### 新增

- **滤镜库**：新的滤镜库面板按“全部 / 星标 / 最近使用”、类型、来源和自建分组分层管理滤镜，可以加星标、置顶、写备注、移动分组、搜索和排序，也能多选后批量操作。置顶的滤镜总排在最前；大图和网格里的滤镜菜单改为分层菜单（置顶、星标、最近使用、各分组、全部），并可直接搜索；⌘A / ⌘D 切换滤镜时只在星标滤镜中轮换（没有星标时轮换全部）
- **机内优化校准**：可以一键添加相机自带的 8 种优化校准（标准、自然、鲜艳、单色、人像、风景、自动、灵活色彩）作为滤镜，在 NEF 上由尼康 SDK 显影
- **从照片提取优化校准**：大图页面可以把这张照片拍摄时用的优化校准存入滤镜库；网格里可以一次存入所选照片用过的所有优化校准，已经在库里的会跳过
- **滤镜对比墙**：可以按星标或分组筛选；缩放到最大时一行只放一张；按空格或放大镜按钮单独查看一个滤镜，←/→ 切换、回车套用；⌘/Ctrl 单击标记 2–4 个滤镜并排对比，缩放和拖动同步；每个滤镜都带上这张照片调过的曝光和曲线，和套用后看到的一致

### 修复

- 拖动 RAW 曝光滑块不再卡顿：拖动时只做即时预览，松手后才重新显影；照片未放大时，非尼康 RAW 按屏幕尺寸显影，不再每次都显影全尺寸

## [0.12.0] - 2026-12-04

### 新增

- **连拍多选与批量编辑**：大图页面的连拍条支持 ⌘/Ctrl 单击多选、Shift 单击连选和“全选”；选中多张时，曝光、滤镜、裁剪和旋转会同时应用到所有选中的帧（星级、旗标和标签仍只作用于当前这张），方便制作实况照片
- **色调曲线**：大图页面的程序坞新增“曲线”面板，可以加点、拖动，双击或拖出边界删除点，并提供“线性 / 中对比 / 强对比”预设。尼康 NEF 由尼康 SDK 作为 Picture Control 自定义曲线原生显影；其他 RAW 从线性数据重新显影；JPG / HEIC 直接作用于像素。拖动时即时预览，松手后渲染最终画质。曲线自动保存，并同步到直方图、过曝警告、导出、复制和实况照片；开启 XMP 同步时，RAW 的曲线写入 XMP（`crs:ToneCurvePV2012`），Lightroom 等软件可以读取
- **其他品牌 RAW 也能调曝光**：索尼、富士等非尼康 RAW 同样支持 -5 至 +5 EV 曝光补偿，从 RAW 线性数据重新显影，高光可以拉回来；曝光自动保存，并同步到直方图、过曝警告和导出
- **实况照片带上编辑效果**：制作实况照片时，每一帧的曝光、滤镜和裁剪都会应用到视频和封面上；有 RAW 的连拍可以选择从 RAW 显影或直接使用预览图（更快），保存时显示进度

### 修复

- JPG 调整曝光后直方图不再出现锯齿状的空档

## [0.11.3] - 2026-12-04

### 新增

- **尼康 RAW 曝光补偿**：大图页面新增“RAW 曝光”滑块，由尼康 SDK 对 NEF 做真实 RAW 曝光补偿（-5 至 +5 EV），自动无损保存，并同步到直方图、过曝警告与导出

### 性能

- **带 Look / RAW EV 的照片导出时按输出尺寸显影**：导出尺寸不是“原始”时，尼康 SDK 直接以所需尺寸显影（有裁剪时按裁剪比例放大），不再先显影全尺寸再缩小；实测 6 张 2400 万像素 NEF（+0.7 EV，长边 2048）从 39.7 秒降到 12.3 秒
- 选中一张 RAW+JPG 照片时，两份元数据同时读取，NAS 上信息面板出现得更快

### 修复

- 图库只选中一张照片时也显示选择栏；再次单击已选中的那张照片会取消选择，Esc 清空任何选择；打开文件夹不再自动选中第一张
- 双击打开照片不再改变图库里原有的选择
- 图库里点中一张照片后滚动到别处，再用缩略图右上角的按钮标记另一张，页面不再跳回点中的那张
- 大图页面可以直接导出当前照片（顶栏导出按钮和“更多”菜单），导出面板默认范围为“当前照片”

## [0.11.2] - 2026-12-04

### 性能

- **大幅提速文件夹（尤其是 NAS / SMB 共享目录）首次与二次进入速度**：
  - 移除目录扫描 `scan_folder` 中对每张 JPEG / HEIC 的同步动态照片（Motion Photo）文件头/尾探测，改为复用元数据读取阶段已打开的容器并持久化至向后兼容的 `briefs4` 本地缓存，消除千张级 NAS 目录进入时的数千次同步 SMB 往返与上百 MB 无效读盘（伴随 `.mov` 实况照片依旧即时识别）
  - `kept_briefs` 优先命中 `scan_folder` 刚刚写入的内存 `stat_cache`，彻底省去进入目录后的整目录二次 SMB `stat()` 往返
  - 移除打开目录主链路上的冗余同步 `folder_changes` 二次列目录；`.sift.json` 会话同步改用 `350ms` 限时竞速（本地 SSD 依旧瞬时合并，慢速 NAS 改为异步合入不卡首屏）；冷目录首屏等待上限由 `15s` 缩短至 `900ms` 并按 `120` 张更细粒度批次流式返回；后台 XMP 复核延后 `2.5s` 并降为低并发温和调度，遇前台出图自动礼让，优先保障首屏缩略图满速加载

### 修复

- **彻底修复持续滚动底部胶片条（及连拍条 / 图库网格）时部分缩略图一直加载不出的问题**：
  - 后端 `sift://` 协议调度器升级为双优先级 `ImageScheduler`：主图（`screen`/`full`/`dev`/`orig`/`look`/`clip`/`live`）始终优先且永不丢弃；缩略图队列改为 **LIFO 最新视口优先** 与有界队列（上限 `48`），自动淘汰已滚出屏幕的陈旧请求并返回 `503 (Cache-Control: no-store)`，防止上百条过期请求堵死队列或被 WebView 缓存失败状态；同时在 `mem_hit` / `fast_hit` / 解码路径上支持复用已缓存的 `1024px` 缩略图响应 `512px` 请求，消除进入大图后胶片条的重复 NAS 读取
  - 新增抗抖动自愈缩略图组件 `ThumbImg`，统一接入底部胶片条、连拍条与图库网格：已解码缩略图零闪烁直出，遇 `503` 限流或 WebView 中断自动指数退避带 `&r=N` 重试；高速甩动（`> 2.6 px/ms`）期间暂缓拉取未缓存项并在减速（`< 0.8 px/ms`）或停稳后（`90ms`）立即补齐并自愈所有未完成缩略图，同时在停稳后以视口为中心向外轻并发预热前后 50 张缩略图

## [0.11.1] - 2026-12-03

### 优化

- **Windows 无边框融合标题栏**：Windows 桌面端移除系统默认原生标题栏，采用与 macOS 一体化 Liquid Glass 风格一致的 32px 无边框融合标题栏与标准 46×32px Fluent 矢量最小化 / 最大化还原 / 关闭按钮，同时保留 Windows 11 原生圆角、阴影、Aero Snap 分屏、顶边缩放与 DWM 浅/深色边框同步；图库工具栏同步适配 `Ctrl+F` / `Ctrl K` 提示并优化双栏展开时的顶部排版
- **底部胶片条与连拍条缓存统一及虚拟滚动加速**：大图胶片条、连拍条、命令面板照片搜索与多选检查器统一复用图库网格的 `512px` 内存/磁盘热缓存（告别切入大图后全量重新解码）；扩大预渲染缓冲、挂载即同步定位目标帧并按 `rAF` 节流滚动事件，消除加载慢、卡顿与闪烁问题

### 修复

- **修复大连拍时底部连拍条溢出导致无法点击「实况照片」按钮的问题**：将 `StackStrip` 重写为水平虚拟滚动列表（支持滚轮横向滚动与左右渐隐遮罩），约束宽度不超过视口并固定右侧操作按钮，40–200+ 张长连拍下仍可顺畅浏览并一键生成实况；同时限制实况编辑器时间轴缩略条最多采样 24 帧，避免长连拍并发解码拥堵
- **修复放大 RAW 照片时未触发全尺寸解析与高清缩放发糊的问题**：从富士 RAF、奥林巴斯/OM ORF、松下 RW2、通用 DNG 等容器读取真实传感器有效尺寸并准确判定 `low_res`，在适配屏幕时保持秒出内嵌预览，放大查看时自动触发 `sift://dev` 全尺寸 RAW 解码并通过 `img.decode()` 实现无闪黑平滑切换；同时移除 `.canvas` / `.tier` 上导致高像素纹理降采样的强制合成属性，确保 100% 放大锐利清晰
- **全面修复实况照片预览体验（`LiveMovie` 与连拍 `LivePreview`）**：修复 `.live-stage` 遮挡顶栏、底栏及实况编辑器按钮的层叠顺序问题；放大状态点击实况前先同步复位至适屏；首帧解码完成后再淡入消除黑屏闪烁；按 WebView 解码能力选择 `video/quicktime` / `video/mp4` 并放行 `.mp4` 伴随视频；支持旋转后的实况视频对齐播放、有声优先+静音降级、点击画面或按 `Space`/`Esc` 停止播放，以及连拍预览 3 帧就绪即播与受控并发去重
- **修复发版 `packages` 工作流在 Winget 首次收录 PR 待审期间误报失败邮件的问题**：前置检查官方 `winget-pkgs` 清单是否存在，未合并前优雅跳过，合并后自动恢复提交

## [0.11.0] - 2026-12-03

### 新增

- **多品牌专业 RAW 厂商私有元数据深度解析**：右侧信息栏新增读取并展示多品牌 RAW 机内参数，包括快门机制（机械 / 电子 / 电子前帘 / 混合）与机身快门次数、对焦距离与景深（含超焦距与合焦范围）、防抖（IBIS / OIS 状态与模式）、动态范围优化（富士 DR / 索尼 DRO / 佳能 ALO / 尼康 Active D-Lighting / 松下 iDynamic / 奥巴 Gradation 等）、精调色温与白平衡偏移、机内裁切模式（支持一键按机内裁切框应用裁剪）、机身温度、RAW 位深与压缩格式（如 14-bit Lossless / Compressed / Uncompressed）、GPS 经纬度与海拔（支持一键在地图中打开），以及机身 / 镜头序列号与固件版本；覆盖 Sony（ARW）、Nikon（NEF / NRW）、Canon（CR2 / CR3）、Fujifilm（RAF）、Panasonic（RW2）、Leica（RWL / DNG）、Olympus / OM System（ORF）、Pentax / Ricoh（PEF / DNG）、Hasselblad（3FR）及通用 DNG 等主流机型
- **机内色彩配方卡片（In-Camera Recipe）**：在右侧信息栏独立展示机内色彩微调参数网格（高光、阴影、色彩、锐度、高感降噪、清晰度、颗粒、色彩效果、彩色克罗姆蓝、白平衡偏移、对比度、饱和度等），支持单项点击复制或一键复制全部配方参数
- **RAW 传感器线性高光诊断**：直方图下方为 RAW 照片新增按需触发的线性传感器级高光检测，直接对照机身 `WhiteLevel` 计算线性 RAW 真实高光余量（`+EV` headroom）、R/G/B 三通道硬溢出占比与暗部死黑占比，帮助准确区分“直出拉过但 RAW 可拉回”与传感器真实死白（尼康高效率 HE / HE* 压缩格式受底层解码器限制除外）
- **右侧信息栏自定义显示与拖动排序**：新增「设置 → 信息栏」页面（大图与图库检查器顶部右上角提供快捷入口），支持按住卡片自由拖动调整 7 组信息卡片顺序（同时支持手柄聚焦后使用方向键微调）、独立开关每张卡片，以及展开按参数粒度自由勾选显示或隐藏「直方图」（RAW 高光诊断）、「拍摄参数」（14 项）与「文件信息」（9 项），改动实时生效并支持一键恢复默认

## [0.10.0] - 2026-12-03

### 新增

- **全新 Apple 原生 Liquid Glass 界面与外观切换**：全面重构桌面与移动端视觉体系，采用悬浮毛玻璃高光边缘、校准暗房看图舞台与系统级弹簧动效；支持**自动 / 浅色 / 深色**主题实时切换（可在欢迎页底栏、命令面板或“设置 → 通用”一键切换）
- **Spotlight 风格全局命令面板（`⌘K` / `Ctrl+K`）**：随时模糊搜索并一键触发全部应用操作、外观与网格切换、筛选条件（标记、星级、HDR、RAW、标签、机身、镜头）、滤镜及看图工具，并支持带缩略图预览的文件名直达跳转
- **图库快速检查器（`Tab`）与多选批处理面板**：图库右侧新增可折叠快速检查器，单选时直接查看缩略图预览、快捷打星/标记、直方图与完整 EXIF；多选（2 张及以上）自动切换为扇形叠卡预览，汇总容量与 RAW 数量并提供一键对比、旋转与导出
- **原比例 / 方格铺满网格切换与悬停快捷选片**：图库工具栏支持在原比例与 Apple Photos 风格方格铺满视图间一键切换；鼠标悬停照片右上角即可直接点选选中 / 排除；顶部工具栏新增可逐项点击关闭的活跃筛选标签条
- **Apple 原生瞬态操作 HUD**：按键打星（`1`–`5`）、标记选中 / 排除（`F` / `X`）、切换眼部对焦、过曝警告、水平仪、构图线或旋转时，屏幕底部弹出半透明磨砂 HUD 反馈（沉浸模式下同样可见）
- **统一检查器与可交互直方图**：看图与图库共享专业检查器，自动计算像素数（MP）并新增迷你地平线水平仪；直方图加入 25%/50%/75% 影调参考线，左右欠曝 / 过曝角标支持直接点击开关画面高光阴影警告；收起看图侧栏时顶栏自动展示精简实时 EXIF 药丸，卷帘对比拖拽时实时显示分割百分比

### 变更

- **精确多选星级筛选**：左侧边栏、顶部筛选栏下拉菜单、活跃筛选条与命令面板均改为精确星级多选模式——点击 `1★` 仅显示 1 星照片，同时点选 `1★` 与 `2★` 则显示 1 星和 2 星照片；顶部星级下拉菜单勾选多项时保持展开，点击「不限星级」或「全部」一键重置（兼容读取旧版会话筛选）
- **欢迎页、滤镜墙、设置与快捷键总览升级**：欢迎页重构为 Studio Launchpad 居中启动台（支持最近文件夹 `⌘1`–`⌘6` 快捷键直达与底部悬浮工具胶囊）；滤镜墙新增悬浮顶栏与即时搜索；设置页侧栏采用 macOS 系统设置彩色圆角方标；快捷键总览页采用深空黑妙控键盘布局并在悬停键帽时于底部实时展示组合键详情

### 修复

- 修复大图模式下放大照片后点击实况照片预览（或连拍制作实况预览）时，放大超出未放大区域的静图仍会露在顶栏与底栏下方的问题：现用覆盖全舞台的不透明暗房遮罩隔离播放层，并在启动实况预览时自动复位缩放至适配窗口

## [0.9.0] - 2026-12-02

### 性能

- **macOS 苹果照片 / HEIC / HDR / Live Photo 浏览流畅度大幅提升**：Apple 平台 HEIF 缩放与全尺寸转码改走 `CGImageDestination` 硬件 JPEG 编码；HDR HEIC 改为单次 `CGImageSource` 句柄复用并全程 Rayon 并行计算增益图与编码；实况照片 `.mov` 改为悬停/点击播放时按需懒加载且不占图片解码并发槽；适配屏幕浏览 HEIC / HDR HEIC 时复用 2048px 屏幕预览，放大、裁剪或套用滤镜时再按需拉取全尺寸
- **`sift://` 协议内存热缓存与并发去重**：在磁盘缓存前加入 96 MiB 内存 LRU、按 cache key 的 single-flight 并发合并，以及基于 URL `mtime` 与内存文件 stamp 的 `stat_cache`，大幅减少重复磁盘读取与 NAS / SMB 上的 `fs::metadata` 往返
- **解码、滤镜与大目录索引优化**：修正 `preview::decode_embedded` 4× DCT 缩解码阈值并复用 JPEG header 解析；过曝/欠曝警告遮罩改用快速 PNG（`CompressionType::Fast` + `NoFilter`）并 Rayon 并行计算；3D LUT 新增预计算轴查找表与并行 `apply_copy` 免整图 clone；`briefs` 目录索引迁移为紧凑二进制追加日志（`briefs3`）；前端 `store.ts` 维护 `Map<string, Item>` 索引，`Viewer.tsx` 全局 `keydown` 监听改为 ref 托管

### 新增

- **XMP 双向同步**：支持将选中 / 排除映射为标准 `xmp:Label`、标签同步至 `dc:subject`（并在打开目录时自动导入已有 XMP 标记与关键词），与 Lightroom / Photo Mechanic 互通；RAW 文件严禁改写原图，统一写入 `.xmp` 伴随文件（可在“设置 → 照片”中开关）
- **左侧边栏 EXIF 快捷筛选**：支持按文件类型（RAW / JPG / Live）、焦段（`<35mm` / `35–70` / `70–135` / `≥135mm`）、相机机身与镜头快速筛选
- **局域网传输按标签或当前筛选选图**：局域网传输面板支持自由切换共享范围（已选 / 所选 / 当前筛选 / 按标签多选），实时更新扫码分享清单
- **大图对比与检片增强**：双图对比新增单画布左右拖动分割线的“卷帘对比”模式（自动同步缩放与平移，双击分割线居中）；新增非破坏性临时曝光补偿预览滑块（±2 EV，精确 sRGB 档位换算，0 EV 零开销保留 HDR，不改原图）

### 工程

- **统一桌面与移动端版本号同步**：`scripts/version.mjs` 同步并校验 iOS（`Info.plist`、`project.yml`）与 Android（`tauri.properties`）版本号
- **包管理器与镜像发布流水线**：新增 Homebrew Tap（直连 + 国内镜像 Cask）与 Winget 清单生成脚本及发布自动同步工作流

## [0.8.0] - 2026-12-02

### 性能

- **SIMD 图像管线加速**：缩略图与预览缩放切换至 SIMD `fast_image_resize`、JPEG 编码切换至 SIMD `jpeg-encoder`；嵌入式 JPEG 预览按目标尺寸智能选择全尺寸 SIMD `zune-jpeg` 或 1/2・1/4・1/8 DCT 缩解码；HDR 色调映射、线性 sRGB 转换、RAW 显影与 3D LUT 插值全面 Rayon 并行化并引入查找表加速。78 张真实多品牌 RAW 实测：512px 缩略图 8 线程仅需 0.30 s（3.9 ms/张），2048px 屏幕预览 16.6 ms/张
- **缓存优先后端与更流畅的前端浏览**：`sift://` 协议新增磁盘缓存命中快路径与 `Brief.hdr` 快速判断；Look 墙加入底图 LRU 缓存与动态并发控制；磁盘与内存缓存改为有界自动清理（3 GiB 上限，保留目录索引与人眼缓存）；macOS 苹果照片（PhotoKit）导出升级为 6 路并发；图库改为视口优先预热缩略图，大图页加入有界 LRU
- **原生 Apple Vision 人眼检测**：macOS / iOS 启用系统 Vision 框架硬件加速检测人脸与眼部（稳态约 4–5 ms/张）并按需延迟加载 YuNet；跨平台 YuNet 回退路径升级为对焦点引导 + Rayon 四象限并行，并将检测结果持久化到磁盘缓存

### 新增

- **更多相机对焦点与水平仪**：新增 Olympus / OM System（OM-1、OM-3、E-M1 Mark III 等）对焦点解码；新增 Nikon DSLR 11/39/51/153 点相位检测 AF 与 Z50 II / Z5 II 及多款单反（D810、D500、D5、D7500、D850、D780、D6）电子水平仪；扩展 Sony 对焦模式、追踪与旧机身自由点解析；Fujifilm 缺少 FocusPixel 时自动回退到人脸位置
- **新格式与动态媒体**：新增 JPEG XL（`.jxl`，支持 SDR 与 HDR）与 AVIF（`.avif`）解析与显示；支持 Canon CR3 HDR PQ 模式的 10-bit HEVC 预览与 HDR 增益图解码（含 EOS R8 等真机 `PRVW` 框，Apple 走 ImageIO 硬件解码、其他平台走内置解码器）；跨平台支持 ISO 21496-1 与 Apple 增益图 HEIC HDR 解码；识别并播放 Android / Samsung Motion Photos 内嵌视频；新增 `.fff`、`.x3f`、`.gpr`、`.arq`、`.crm` RAW 扩展名与系统“打开方式”关联
- **多品牌机内风格与 Panasonic `.vlt` LUT**：读取并展示 Fujifilm（含 Acros / 黑白）、Sony Creative Look（含加密 `0x9416` 区块）、Canon Picture Style（含自定义风格名）、Panasonic / Leica RWL（Photo Style / 实时 LUT）、Olympus / OM System（色彩配置与艺术滤镜）的机内风格信息；滤镜库支持导入松下 `.vlt` 3D LUT
- **包围曝光与多品牌摇摇乐堆叠**：新增 `bracket` 包围曝光堆叠角标，自动识别 Canon、Sony、Fujifilm、Panasonic / Leica、Olympus / OM System、Pentax 及通用 EXIF 的包围曝光、景深合成与高像素像素偏移系列
- **Capture One `.cos` 与 DxO `.dop` 星级互通**：在无 XMP 星级时自动读取 Capture One `.cos` 与 DxO PhotoLab `.dop` 中的星级，并在用户打星时同步写回已存在的 `.cos` / `.dop` 文件（不主动新建）

### 修复

- 修复 Olympus / OM System `.ORF` 未提取 MakerNote `CameraSettingsIFD (0x2020)` 内嵌 3200×2400 预览图的问题，预览耗时从慢速 RAW 显影降至 0.1 ms 直出

## [0.7.0] - 2026-12-01

### 新增

- **macOS 原生接入苹果照片（PhotoKit）**：欢迎页新增“从苹果照片打开”入口（图库右上角 `…` 菜单也已加入），首次使用触发 macOS 原生照片授权弹窗；支持搜索相簿、按“智能相簿 / 我的相簿”浏览、选择读取范围（最近 50 / 200 / 500 张或全部）、实时进度条与中途取消，只读拉取原图、配对 RAW 与 Live Photo 视频，不修改系统照片图库。直接选择 `.photoslibrary` 内文件时也会自动引导至此入口，不再报错
- **可折叠、可调宽的图库左侧边栏**：集中展示选片进度条、各筛选状态与星级 / 格式 / HDR 快捷筛选、子文件夹及标签列表；拖曳侧边栏右边缘可在 180–360 px 间自由调宽（双击还原默认宽度），`⌘\` / `Ctrl+\` 一键折叠或展开
- **图库即时文件名搜索与快捷键**：顶栏常驻搜索框，按 `⌘F` / `Ctrl+F` 自动展开侧边栏并聚焦搜索；新增 `⌘,` / `Ctrl+,` 全局打开/关闭设置
- **大图底部胶片条（Filmstrip）**：虚拟化横向缩略图条，可随时开关，两侧带滚动渐隐提示，选片切换更直观
- **专业 EXIF 信息面板一键复制**：重构信息栏布局（直方图卡片、2×2 焦段 / 光圈 / 快门 / ISO 宫格与分组机身/文件信息）；文件名、格式/曝光角标、四项曝光参数（含一键复制全部参数）、标签及所有相机/文件字段均可单独点击复制并给出即时反馈，“在访达中显示”内联到位置行
- **图库右键菜单增强**：在网格照片上右键可直接进行 5 星快捷打星和带色点的标签开关，菜单全面支持方向键导航
- **导出与重命名预设**：新增常用重命名模板快捷按钮，导出面板底部实时汇总将要导出的张数与目标规则

### 变更

- **原生 macOS 视觉与界面重构**：欢迎页改为双栏布局（快捷操作 + 最近打开文件夹列表与悬停移除 / 清空）；设置页改为左右分栏并支持快捷键实时搜索；所有弹窗、菜单、工具栏与浮层统一采用不透明实心表面，浅色与深色模式下文字对比更清晰
- **精简工具栏与操作区**：移除侧边栏底部和顶栏中的重复入口；大图右上角次要动作收进带快捷键提示的“更多”菜单，过曝 / 水平仪 / 构图线合并为统一的“叠加层”菜单，底部操作区整理为对称胶囊布局
- **提示条与快捷键总览优化**：Toast 提示移至顶部居中，避免遮挡底部胶片条、工具栏或多选操作栏；快捷键总览页避让 macOS 标题栏并支持窗口拖动、分类高亮筛选与直达“设置 → 快捷键”自定义

### 修复

- 修复顶栏、侧边栏标题区、大图顶栏及欢迎页空白区域无法拖动窗口的问题
- 修复图库筛选为空时缺少一键重置筛选入口、以及星级悬停预览与当前缩放状态提示不够直观的问题

## [0.6.8] - 2026-11-30

### 新增

- Sift 可以当作系统的看图软件：安装后出现在照片的“打开方式”里（JPG、PNG、WebP、GIF、BMP、TIFF、HEIF 和各家 RAW），也可以设成默认程序。双击一张照片直接在大图里打开它，左右翻看同一文件夹里的其他照片，按 Esc 回到这个文件夹的网格。Sift 已经开着时，新打开的照片在原来的窗口里显示，不会再开一个
- “打开照片…”：欢迎页的按钮、“更多”菜单和 `⌘O` / `Ctrl+O`。把一张照片拖进窗口也一样直接打开它，以前只打开它所在的文件夹
- 幻灯片放映（`P`，查看页顶栏的播放按钮）：全屏、隐藏界面，每张停留的时间在“设置 → 通用”里选（2、3、5、10 秒），放到最后一张从头再来；按 Esc 或 `P` 停止，翻页、打星、标记不会打断
- 拷贝图片（`⌘C` / `Ctrl+C`，查看页顶栏）：把照片按转过的方向放进剪贴板，可以直接粘贴到聊天软件或文档里；网格里拷贝光标所在的照片
- 键盘缩放：`=` / `-` 按常用比例逐级放大、缩小（`+` 也行），`⌘0` / `Ctrl+0` 回到适合窗口；`Home` / `End` 跳到第一张 / 最后一张
- 信息栏显示照片所在的文件夹，点一下在访达或资源管理器里显示这个文件（也可以在“设置 → 快捷键”里给它设个键）；没有 EXIF 的图片（截图、PNG 等）也显示尺寸，小于 1 MB 的文件按 KB 显示
- 窗口标题显示正在看的文件名（没在看大图时显示文件夹名），任务栏、程序坞菜单里能分清
- Windows 上 `F11` 切换全屏
- 换一台电脑接着选（[#11](https://github.com/kinyokun/sift/issues/11)）：选中、排除、标签、滤镜、裁剪和旋转会另存一份到照片所在文件夹的 `.sift.json`（隐藏文件），在另一台电脑上打开同一个文件夹（NAS、同步盘、移动硬盘）时自动读进来；两台电脑同时开着同一个文件夹，几秒内也会互相跟上，各自改的都保留。星级本来就写在照片里。不想在照片文件夹里留文件，可以在“设置 → 通用 → 把筛选结果存进照片文件夹”里关掉
- 星级筛选可以只看还没打星的照片（“未打星”）（[#14](https://github.com/kinyokun/sift/issues/14)）
- 自定义顺序：在排序菜单里选“自定义顺序”，然后在网格里拖动照片排成自己想要的顺序（选中了几张时拖其中一张，几张一起走）。顺序随文件夹的进度保存，也写进照片旁边的 `.sift.json`，在另一台电脑上打开同一个文件夹也是这个顺序；看大图、导出编号都按这个顺序，后来加进文件夹的照片排在最后。“清除自定义顺序”回到按文件名排。拖出窗口仍然是把文件交给别的程序。仅桌面版
- 重命名照片（“更多”菜单）：直接在原文件夹里按网格顺序给照片改名，规则和导出时的重命名一样（`{seq}` 序号、`{date}` 日期等）。RAW+JPG 用同一个名字，XMP 等附属文件、尼康 NX Studio 的 `.nksc` 和实况照片的视频一起改名；选中、排除、星级、标签、滤镜、裁剪、旋转都跟着照片走。新名字已被占用时什么都不改，中途有文件改不了时全部改回原名。改完可以在“更多”菜单里撤销。仅桌面版
- 网格里可以在照片下面显示文件名（排序菜单 → 显示文件名）
- 选中照片后，底部操作栏多了“导出所选”按钮；导出面板里只选中一张时也有“选中”这一项，选中多张时默认只导出选中的

### 变更

- 比窗口小的图片按原始尺寸显示，不再放大到铺满窗口而变糊；想要以前的样子，打开“设置 → 通用 → 放大小图片”。很小的图片也能放大到铺满窗口的 4 倍
- PNG、WebP、GIF、BMP（32 MB 以内）直接显示原文件：透明的部分显示为棋盘格，GIF 动图会动；放大到 200% 以上时每个像素显示成清晰的方块，不再糊成一片。缩略图里透明的部分垫白色
- 按 `Q` 关掉对焦点后会一直关着：翻到下一张、重新打开大图、下次启动都不再显示，再按一次 `Q` 才重新显示
- 放大后翻到下一张，保持同样的缩放比例和位置，方便逐张对比同一处细节；按 `Z` 或 `⌘0` / `Ctrl+0` 回到适合窗口后，再翻页就恢复适合窗口
- `=` / `-` 的缩放档位改为 25%、50%、75%、100%、150%、200%……（去掉了 33% 和 67%）

## [0.6.7] - 2026-11-22

### 修复

- 按 E 放大到眼睛时立刻打星，可能提示“星级写入失败”：找眼睛时 Sift 正在读这张照片，而在 Windows 上，照片在 SD 卡、移动硬盘（exFAT、FAT32）或网络共享上时，正被打开的文件不能被替换，给还没有星级信息的 JPG 打星正好要替换文件。现在读照片时先把数据读出来、关掉文件再解码，打星前也先关掉自己打开的文件；照片被别的程序（资源管理器、杀毒软件等）短暂占用时，会稍等一下再试，最多等 1.5 秒
- 连续快速按几次星级时，文件里最后留下的不一定是最后按的那个。现在按的顺序写入，最后按的为准；某次写入失败时，只撤回没被后来的操作改过的星级
- macOS 上全屏看大图时按 Esc，会同时关掉大图并退出全屏，之后所有快捷键都没反应，要点一下窗口才恢复。现在 Esc 一次只做一件事：先关大图（或菜单、面板），再按一次才退出全屏；退出全屏后键盘照常可用
- macOS 上看大图或对比时用触摸板双指缩放，刚开始缩放就跳到 200% 左右。现在从当前大小开始平滑缩放

## [0.6.6] - 2026-11-21

### 新增

- 佳能 R8 等相机拍的 CRAW 文件（预览图是 HEIF 而不是 JPG）全面可用：以前只有缩略图能显示，尺寸显示成 0×0，眼部检测、导出、拖到别的程序、做实况照片都会失败。现在凡是需要画面的地方都直接冲洗 RAW，尺寸按 EXIF 记录的显示

### 修复

- 偶尔有缩略图只显示一截或花屏：网格和后台提前生成缩略图时同时做同一张，写进缓存的数据会混在一起。现在每次写入都用自己的临时文件，不完整的缓存图会自动重新生成，以前留下的坏缩略图也会修好
- 手机上看大图时，滤镜名字较长的滤镜菜单会超出屏幕右边。现在所有菜单都待在窗口里面，往上弹的菜单对准自己的按钮居中，屏幕放不下的名称以省略号结尾
- 手机上底部工具栏、多选栏排成两行，或者上方还有连拍条、裁剪条时，弹出的提示条被挡住一半。现在提示条总在底部所有工具栏的上方
- 筛选时转过方向的连拍做成实况照片，编辑器里的预览、时间轴和存下来的照片、视频仍是相机原来的方向。现在都按封面那张转过的方向显示和保存：JPG 照片只改方向标记、画面不重新压缩，其他格式和视频按转过的方向写出

## [0.6.5] - 2026-11-21

### 变更

- 打开文件夹时网格只排一次版：先读完排序、筛选、叠放要用的信息，再一次性显示排好序、叠好组的照片，不再边读边跳好几次。读取时工具栏和网格中间显示“正在读取 X/Y 张…”。照片特别多、预计要读 15 秒以上的文件夹会先显示出来，读完再排一次
- 读取照片信息快了很多：同时读的文件数从 8 个提高到 64 个，每个文件只打开一次，每个文件夹只列一次目录找侧车文件。在 NAS 上一个约 1,400 张照片的文件夹，从前要约 13 秒、排 3 次版才稳定，现在约 7.5 秒一次排好
- 读过的信息会记下来：再次打开同一个文件夹时直接用记下的信息，NAS 上约 1,400 张的文件夹不到 1 秒就排好显示。星级随后在后台按原位置重新读一遍，所以在 NX Studio 等软件里改过的星级也会更新；文件改过（大小或修改时间变了）的照片会重新完整读取
- 缩略图提前做好：网格停稳 1.5 秒后，后台按从上到下的顺序把整个文件夹的缩略图做好（只占一半 CPU 核心），往下翻时不用再等
- 导出和加参数边框导出同时处理多张（最多 4 张）：33 张样片导出从约 9 秒缩短到约 3 秒，导出结果与以前逐字节相同

## [0.6.4] - 2026-11-21

### 新增

- HDR 照片：iPhone、安卓手机拍的带增益图的 HDR 照片（JPG、HEIC），以及相机机内直出的 HDR HEIF（PQ、HLG），列表里带“HDR”角标；在支持 HDR 的屏幕上看大图时按 HDR 亮度显示，高光比普通照片更亮，和系统“照片”里看到的一样。信息栏注明是哪种 HDR
- 星级菜单里可以“只看 HDR 照片”（文件夹里有 HDR 照片时才出现）
- “设置 → 查看 → 以 HDR 显示 HDR 照片”：关掉后 HDR 照片按普通照片的亮度显示
- 导出保留 HDR：原样复制、去掉拍摄信息、旋转时照片不重新压缩，HDR 原样保留；裁剪、缩小、加水印后导出带增益图的 JPG，在支持 HDR 的屏幕和软件里仍是 HDR，在其他地方显示为普通照片。水印本身按普通亮度显示，不会被提亮。HDR 的 HEIF 导出成带增益图的 JPG。套了滤镜或加参数边框的照片仍导出普通 JPG

### 说明

- Windows 上需要 WebView2 116 或更新的版本才能以 HDR 显示；Windows 和 Android 暂时读不了 HEIC 里的增益图，这类照片按普通照片显示

## [0.6.3] - 2026-11-20

### 新增

- 增量更新：只下载两个版本之间变了的部分，不再每次都下完整安装包。以 0.6.1 → 0.6.2 为例，macOS 约 7 MB（完整包 203 MB），Windows 约 3.5 MB（完整包 90 MB）。隔了好几个版本时，按顺序连着打几个补丁，挑总下载量最小的走法，全程自动，只提示一次、重启一次。补丁加起来不比完整安装包小，或者哪一步出了错，就自动改下完整安装包。每个补丁都经过签名校验，新版本的每个文件在替换前都核对过，中途出错不会动到已安装的版本
- 后台自动更新：打开“设置 → 关于 → 自动更新”（默认打开）时，启动时和之后每 6 小时检查一次，有新版本就在后台下载并准备好，然后弹窗：可以“立即重启”，也可以“以后再说”，退出 Sift 时自动装好。关掉后只在手动“检查更新”时检查，下载前会先问
- 更新窗口列出从当前版本到新版本之间每个版本的更新说明；“设置 → 关于 → 更新日志”可以查看所有历史版本的说明

### 说明

- 增量补丁从 0.6.3 开始提供：0.6.2 及更早的版本升级到 0.6.3 仍下载完整安装包，之后的更新就是增量的
- Windows 只有装在当前用户目录（默认安装方式）时才能增量更新；装在需要管理员权限的目录时，照旧下载完整安装包运行安装程序

## [0.6.2] - 2026-11-20

### 新增

- 调参数的滑杆旁边的数值都可以直接输入（水印的大小、不透明度、角度、间距和边距，导出的 JPG 质量，裁剪时的拉直角度）：点一下数值输入，回车或点别处生效，Esc 放弃；也可以按 ↑ / ↓ 微调，按住 Shift 一次走 10 步。输入的值不受滑杆步长限制，比如水印角度可以填 -12.5°

### 修复

- 相机设成 Adobe RGB 拍的照片，以及带 Adobe RGB、Display P3 等色彩配置文件的 JPG、PNG、TIFF，在缩略图、滤镜、直方图、导出预览和导出的照片里颜色偏淡：原先一律按 sRGB 读。现在按照片自己的色彩配置文件读，没有配置文件的按相机在 EXIF 或厂商信息里记下的色彩空间读（佳能、索尼、富士、松下、奥林巴斯写在 EXIF 里，尼康、宾得的 RAW 写在厂商信息里），统一转成 sRGB。结果和 macOS 的 ColorSync 换算相差不到 1 级。升级后缩略图会重新生成一次
- 看大图时，只在 EXIF 里注明 Adobe RGB、没带色彩配置文件的照片（佳能、索尼等相机直出的 JPG，以及 RAW 里的预览图）也偏淡：显示用的网页视图不读 EXIF。现在交给它之前补上 Adobe RGB 的配置文件，照片数据不重新压缩；导出时选了“去掉拍摄信息”的 JPG 也同样补上，不会因为去掉 EXIF 而变淡

## [0.6.1] - 2026-11-20

### 变更

- 界面整体整理了一遍，各处的样式统一起来：按钮、开关、滑杆、标签、浮动工具条用同一套圆角、尺寸和颜色，所有鼠标提示都用同一种样式（带快捷键的会标出按键）
- 列表页工具栏分成三组：看什么（缩略图大小、星级筛选、排序）、对照片做什么（滤镜、标签）、带走（导出、更多）。“包含子文件夹里的照片”和“连拍与像素偏移聚合成一格”移到排序菜单里，局域网传输移到“更多”菜单；窗口较窄时不再互相遮挡，手机上工具栏少占一行
- 多选时底部的选择栏更简洁：左边是关闭和数量，中间打星和标记，右边旋转、对比、外部编辑、删除；滤镜和标签统一用工具栏上的按钮（对所选照片生效）
- 查看页底栏按用途分成五组：打星、标记（选中、排除、标签）、检查（对焦点、眼部特写、过曝警告、水平仪、构图线）、调整（滤镜、裁剪、旋转）、对比，常见窗口宽度下排成一行；“用外部软件编辑”移到右上角，和删除、信息放在一起
- 设置分成“通用 / 快捷键 / 滤镜 / 关于”四页，不用再滚一长列；快捷键按用途分组，和键位图的颜色分组一致
- 导出面板把边框的选项收进一组，重命名可用的字段直接写在输入框下面；各处的说明文字精简了
- 欢迎页底部可以直接打开设置

### 移除

- 设置里的“看图时固定显示信息栏”：查看页右上角的信息按钮本来就会记住开关状态
- 裁剪菜单里的向左 / 向右旋转：用底栏的旋转按钮或快捷键

### 修复

- 对比时顶部的滤镜名称不再盖住第二格的标题条
- 信息栏里“裁剪前”的小图上下不再多出黑边

## [0.6.0] - 2026-11-20

### 新增

- 显示宾得和理光相机记录的对焦点（查看页按 `Q`）：K-1、K-3 系列、KP、K-70、K-S2、645Z 等单反画出取景器里选中的对焦点，合焦的点画成合焦样式；实时取景的反差对焦区域、K-3 Mark III 和理光 GR III / GR IIIx 记录的对焦区域按实际位置画出，较早的 GR 也能显示。宾得对焦点在画面上的位置参考了 Focus Points 插件（Apache-2.0）的测量数据。手动对焦的照片不画框
- 信息栏的色彩风格也显示宾得的“自定义图像”（自然、鲜艳、风景等）和理光 GR 的图像效果（标准、鲜艳、单色等）；宾得、理光连拍的照片也会聚合成一组
- 列表页的滤镜菜单和“设置 → 管理滤镜”里也能导入滤镜，不用先打开一张照片
- 键位图：按 `` ` ``（或 `?`），或从列表页的“更多”菜单、“使用 Sift”帮助里打开，在一张键盘图上看到每个键的作用，按用途分颜色，`Shift`、`Alt`、`⌘` 组合键也标在对应的键上，不用滚动；改了快捷键马上反映出来
- 鼠标停在查看页的按钮上时，提示里除了按钮名称还显示对应的快捷键
- 水印大幅增强，照顾摄影师交付时的常见做法：
  - 文字水印：直接输入文字（可以两行），一键插入 ©、年份、拍摄日期、作者、版权、相机、镜头、参数、文件名，作者和版权取自相机里设置的信息，每张照片各自填好。字重可选细 / 常规 / 粗，中文也能显示
  - 图片水印除了 PNG，还能用 JPG、WebP、SVG、TIFF 等；没有透明背景的 Logo（比如白底 JPG）可以一键去掉纯色背景
  - 颜色可选原色、白、黑、任意颜色，或“自动”按照片该处的明暗选白或黑；可以加柔和阴影，在亮暗不一的地方也看得清
  - 摆放：九个位置加可调边距，或在预览上点按、拖动放到任意位置；也可以倾斜任意角度，或“平铺满图”铺满整张照片（给客户看样片时防盗用），间距可调
  - 可以存多个水印，在导出面板里一点切换（比如样片用平铺、成片用角落 Logo）
  - 预览可以前后翻看这次要导出的每一张，竖拍横拍都能确认效果
- 信息栏显示相机里设置的作者和版权
- 更多品牌的连拍能准确聚合：索尼、富士、松下和徕卡、奥林巴斯和 OM System 按相机记录的驱动模式（包围曝光也算一组）和每张在连拍里的序号分组，前后紧挨着拍的两组连拍也能分开，连拍中间删掉几张也不会拆散；iPhone 连拍按手机写入的连拍编号精确分组；佳能的“高速连拍+”也能认出。索尼和富士的像素偏移多张合成拍摄同样叠成一组
- 水平仪：查看页按 `L`（或点底栏的水平仪按钮）在画面上显示拍摄时相机水平仪记下的角度，中间一条线标出真正的水平线，拉直到位后变绿，旁边写着倾斜和俯仰角度；信息栏里也显示（比如“向右倾斜 1.7° · 仰 0.2°”）。支持尼康 Z 系列、佳能、富士（X-T5 及之后的机型，只记倾斜）、松下和徕卡、奥林巴斯和 OM System、宾得、理光和 iPhone，读数和 ExifTool 一致。开关会记住
- 裁剪时一键按水平仪拉直：裁剪栏里多了“按水平仪”按钮，照片按相机记录的倾斜角转正，竖拍的照片也一样
- 裁剪可以输入任意比例：裁剪栏左边的比例框直接输入宽:高（比如 65:24、1.91:1，也可以只写 1.91），回车生效；输入过的比例会留在裁剪菜单里，下次直接点。旁边的按钮把宽高互换（3:2 变 2:3），裁剪菜单里的“自定义比例…”直接跳到比例框

### 变更

- 默认快捷键按“左手放键盘、右手握鼠标”重新安排，常用操作都在左手附近：`A` / `D` 上一张 / 下一张（方向键照样能用），`W` / `S` 上一组 / 下一组，`F` 选中，`X` 排除，`Q` 对焦点，`V` 原片，`Shift+V` 滤镜对比墙，`⌘A` / `⌘D` 切换滤镜，`B` 过曝 / 欠曝警告，`Alt+A` / `Alt+D` 旋转，`Tab` 信息栏，`` ` `` 键位图（Windows 上 `⌘` 是 `Ctrl`）。完整列表见 README 或键位图。自己改过的快捷键保持不变，只有还是旧默认值的会换成新的

## [0.5.0] - 2026-11-19

### 新增

- 显示富士和松下相机记录的对焦点（查看页按 `F`）。富士读取相机记下的对焦位置：区域对焦按 3×3、5×5、7×7 画出整个区域，单点和广域/追踪在对焦位置画一个固定大小的框，按了 1.25 倍裁切的照片也能对上。松下读取对焦区域的位置，较新的机身（如 S5、G9 II、GH6）还记着区域大小，按实际大小画出来。徕卡由松下代工的机型（D-Lux 7、C-Lux、V-Lux 5、D-LUX (Typ 109) 等）记录的格式相同，也能显示；这些机型的 RAW（`.RWL`）现在也会列出来。手动对焦的照片框画成未合焦的样式，信息栏的对焦模式显示“Manual”
- 旋转照片：在列表或查看页按 `⌘[` / `⌘]`（Windows 上是 `Ctrl+[` / `Ctrl+]`，可在“设置 → 快捷键”里改）向左、向右转 90°，查看页底部的工具栏和多选操作栏里也有旋转按钮。旋转只记在 Sift 里，和标记、裁剪一样跟着文件夹的进度保存，原文件不动；导出时按转好的方向输出。只旋转过的 JPG 导出时只改方向标记，不重新压缩，画质不变；RAW 照原样复制
- 拉直：裁剪时（`R`）裁剪栏里多了“拉直”滑块，可以把歪了的照片转正（±45°），裁剪框会自动缩小，不露出转出来的空角；双击滑块归零。和裁剪一样，确认后导出时生效
- 裁剪框画了一半还没确认就翻到别的照片，再翻回来时它还在（Sift 关掉之前一直保留）
- 导出时可以选尺寸（长边 4096、3000、2560、2048、1600、1080 像素，或原尺寸）和 JPG 质量，也可以去掉拍摄信息（EXIF、XMP、拍摄地点等，色彩配置文件和照片方向保留）。只去掉拍摄信息时 JPG 不重新压缩；缩小尺寸的照片会重新生成 JPG，没选去掉的话相机记录的拍摄信息照样写进去
- 水印：导出时可以在照片上叠一张 PNG 图片（可以带透明），九个位置可选，大小和不透明度可调，面板里直接预览效果。加相框导出时也能加
- 用外部软件编辑：按 `⌘E`（Windows 上是 `Ctrl+E`），或点查看页工具栏、多选操作栏里的按钮，用你选的软件（比如 Photoshop）打开当前或选中的照片。第一次用时会让你选软件，之后可以在“设置 → 外部编辑”里更换；RAW+JPG 默认打开 RAW，也可以改成打开 JPG
- 把照片拖出去（macOS、Windows）：在列表里按住选中的照片拖到别的软件或文件夹里，就是把文件交给它；开始拖的时候按住 Option（Windows 上是 Alt），RAW 和实况照片的视频也一起带上
- 在列表里按空格打开当前照片（方向键停在的那张），列表滚到别处时也一样

### 修正

- 切换全屏、退出全屏或拖动窗口大小后，列表会跳到最上面或别的位置，看起来像缩略图一片空白。现在窗口大小变化时列表停在原来那几张照片上；从查看页返回，或当前照片跳得很远时，列表把当前照片滚到中间
- 说明里一直写着对焦点支持富士，实际上之前并不读取富士的对焦点，现在补上了
- 松下相机用 16:9、3:2、1:1 画幅拍的 RW2，缩略图、预览和全尺寸显示的是整幅 4:3 传感器，而 Mac 上的“原图（无风格）”有的机型（如 GH6）按画幅裁好、有的（如 GH5）也是整幅，两边对不上。现在所有显示和冲洗结果都按拍摄时的画幅裁好，和相机直出的 JPEG 一致，对焦框也落在这张照片上。为此缩略图和冲洗结果的缓存会重新生成一次

## [0.4.4] - 2026-11-19

### 新增

- 删除照片：有用户希望在 Sift 里直接删掉不要的照片。删除的照片放进系统的废纸篓（Windows 上是回收站），删错了可以从那里拿回来。在列表里选中照片后按 `⌘⌫`（Windows 上是 `Delete`，可在“设置 → 快捷键”里改），或点底部操作栏的垃圾桶按钮、“更多”菜单里的“删除选中的照片”；查看页底部的工具栏也有删除按钮，删掉后接着显示下一张。只删一张时直接放进废纸篓，一次删几张会先问一下。RAW+JPG 一对、实况照片的视频、照片的 `.xmp` 评级文件会一起删掉；尼康工坊在 `NKSC_PARAM` 里的文件保留，照片从废纸篓里放回来后在尼康工坊里做的调整还在。文件夹不会被删
- 删除排除的照片：“更多”菜单里的“删除排除的 n 张照片…”一次删掉当前文件夹（或正在看的子文件夹）里所有标了排除的照片，删之前会确认
- 没有废纸篓的地方（比如有的 NAS 共享文件夹，以及手机上）删除是直接删掉、无法恢复的，Sift 会先说明并再确认一次；放进废纸篓失败时也会问是否改成直接删除
- 打开文件夹时读取在尼康工坊（NX Studio）里打的星：照片旁边有尼康工坊的 `NKSC_PARAM` 文件时，列表和查看页显示那里记着的星级（RAW+JPG 一对只在其中一个文件上打过星也算）。文件夹开着时在尼康工坊里改了星，点“刷新”（`⌘R`）就会重新读取
- macOS 的菜单栏跟着 Sift 的界面语言显示中文或英文，之前总是英文；系统自己加进菜单的项目（自动填充、听写、窗口排列等）也按系统语言显示

### 变更

- 打星时兼顾尼康工坊（NX Studio）：有用户反馈在 Sift 里打的星在尼康工坊里看不到。Sift 一直把评级写在照片文件里，但尼康工坊和 Nikon Transfer 会在照片旁的 `NKSC_PARAM` 文件夹里给每张照片另存一份伴随文件（`.nksc`），里面也记着评级。现在照片有这份文件时，Sift 会把评级一并写进去；文件里的其他内容（在尼康工坊里做的调整）一个字节都不动，没有这份文件时也不会新建

## [0.4.3] - 2026-11-18

### 新增

- 查看页里鼠标怎么用可以自己定（“设置 → 鼠标”）：有用户希望右手用滚轮翻页、左手打标记。滚轮可以选“缩放”“切换照片”或“移动画面”：选“切换照片”时滚一格换一张，快速滚动时每一格都算数，按住 Ctrl（Mac 上是 ⌘）滚动仍然是缩放。双击可以选“放大 / 还原”或“返回列表”。不改设置的话和以前一样：滚轮在 Windows 上缩放、在 Mac 上移动画面，双击放大。原来的“滚轮直接缩放”开关并进了这一项，已经改过的设置会保留

### 变更

- 按住“上一张 / 下一张”或用滚轮连续翻页时，每一张都会显示出来再翻下一张，不再出现照片还没加载出来、黑着屏就被跳过去的情况。Sift 会提前取好前后几张（翻的方向上三张）的画面，所以平时翻页照旧是立刻的；只有翻得比照片读出来还快时（比如照片在 NAS 上）才会跟着读取的速度走，这时停在屏幕上的是上一张照片，而不是空白。一张照片超过两秒还读不出来就不再等它。打星或标记后自动跳到下一张不受影响，仍然立刻翻页
- 快速翻页时不再去读一路经过的照片的原尺寸画面、高光/暗部警告和实况照片的视频，这些要在一张照片上停下来片刻（0.15～0.2 秒）才读取。以前按住方向键翻过 24 张会顺带请求 24 张原尺寸图，现在是 2～3 张，照片放在 NAS 这类读取慢的地方时少了很多白费的读取
- 翻到另一张照片时不会再有一瞬间按上一张的形状或放大位置显示（横竖构图交替时看得出来）
- 按标签导出时，没有标签的照片现在默认也导出，放进“未分类”文件夹；不想导出就在面板里点掉“未分类”，面板会写明有几张不会导出
- 菜单、标签菜单、导出和设置面板、对比时的选片面板、手机上的信息面板和提示条改成不透明的底色，不再透出后面的照片；工具栏一类贴在照片上的长条仍然半透明，但更实一些

### 修复

- 用 RAW 连拍做的实况照片，静态照片现在带有拍摄时间、相机、镜头和曝光参数（取自 RAW 文件）。之前这样做出来的照片里只有方向信息，封面是 JPG 或 HEIF 时才有拍摄信息
- 导出面板里“按标签分文件夹”下面的一排标签靠左排列，不再被拉开占满整行
- 选了多张之后在其中一张上单击，紧接着（约 0.3 秒内）勾选别的照片或按方向键，刚做的勾选或移动不会再被收回。之前那一下单击会在片刻之后把选择改成只剩被点的那一张，把中间做的操作盖掉

## [0.4.2] - 2026-11-18

### 新增

- 标签：选片时可以随时新建标签（起个名字，比如一场活动里每个人一个），并立即打在照片上；一张照片可以带多个标签。入口在列表工具栏、多选时底部的操作栏和查看页底部的工具栏，快捷键 `T`；前 9 个标签可以用 `Shift+1`～`Shift+9` 直接打上或去掉（可在“设置 → 快捷键”里改）。列表的格子和查看页的标题旁会显示照片带的标签，信息栏里也有。标签可以改名、换颜色、删除（删除时会从照片上一起去掉）。标签和选中、排除一样随文件夹的选片进度保存，RAW+JPG 一对共用；用过的标签名会记住，在别的文件夹里新建标签时可以直接点选
- 按标签筛选：文件夹里有了标签，工具栏下面多出一排标签，点一个就只看带这个标签的照片，可以同时点几个（带其中任何一个的都显示），每个标签后面是它的照片数
- 按标签导出：导出面板多一项“按标签分文件夹”。打开后每个标签在目标文件夹里各有一个子文件夹，文件按 `{tag}_{seq}` 重命名（比如 `小明_001.JPG`），序号在每个标签里各自从头数；关掉重命名则保留原文件名。带多个标签的照片在每个标签的文件夹里各有一份；套了滤镜或裁剪的照片、加相框的照片只渲染一次，再复制到其余文件夹。没有标签的照片默认不导出，面板会写明有几张，点“未分类”可以把它们导出到同名的文件夹；也可以点掉某个标签不导出它。导出范围仍然是面板顶部选的“已选 / 选中 / 当前显示”
- Windows 上也能用连拍做实况照片：和 macOS 一样，在查看页的连拍条上点“实况照片”，拖两端选帧、点一张当封面，保存为同名的照片和 `.MOV`，照片可以选 JPG 或 HEIF。视频用 Windows 自带的 H.264 编码器编码，不用另装软件（N 版 Windows 没有这个编码器，要先装“媒体功能包”）。选 JPG 时，静态照片就是封面那张 JPG 加上配对标识，画面不重新压缩；选 HEIF 时重新编码成 HEVC，体积大约是 JPG 的一半，4500 万像素的照片要多等几秒。做出来的两个文件要一起带走：在 Mac 上一起拖进“照片”，或在 iPhone 上用 Sift 打开后点“存入相册”，就是一张实况照片；Windows 自己的“照片”不认识实况照片，会显示成一张照片和一段视频。这个功能在 Windows 上由自动测试跑通，做出的文件在 Mac 上核对过能配成实况照片，但还没有在 Windows 实机上从界面操作过，也没有在 iPhone 上导入过 Windows 做出的文件

### 变更

- 手机上多选时，底部的操作栏改成两行：上面一行是已选张数、“全选”和“完成”，下面一行是打星、标记、滤镜、标签等操作。原来一行已经放不下
- “设置 → 关于”里不再写 Sift 起源于哪个项目。出处仍然写在 README、`NOTICE` 和“开源许可与第三方组件”里

## [0.4.1] - 2026-11-17

### 新增

- 子文件夹里的照片（[#6](https://github.com/kinyokun/sift/issues/6)）：打开的文件夹本身没有照片时（比如存储卡的 `DCIM`），自动把里面各级子文件夹的照片一起列出来；“设置 → 包含子文件夹里的照片”或右上角“更多”菜单里打开后，任何文件夹都这样显示。标题旁多一个按钮，可以只看其中一个文件夹；查看页的标题下会写出照片在哪个子文件夹。不同子文件夹里同名的照片各有各的选中、排除、滤镜和裁剪；一起导出到同一个文件夹时，后面的同名文件会加上 `_2`、`_3`，不会互相覆盖。隐藏文件夹和“照片图库”这类软件自己的资料库不会被读进来，最多往下找 8 层
- 文件夹里的照片有增减时自动更新：打开文件夹之后往里拷贝、删除或移走照片，几秒内列表就会跟上（切回 Sift 窗口时立即检查），不用重新打开；已经做的标记、选择和正在看的位置都保留，正在看的那张被删掉时会跳到相邻的一张并提示。正在拷贝的文件会在写完后重新读取缩略图
- 手动刷新：“更多”菜单里的“刷新”，快捷键 `⌘R`（Windows 上是 `Ctrl+R`，可在设置里改）。除了增减，还会重新读取被别的软件改过的照片，并提示新增和移除了几张
- HEIF 照片（`.heic`、`.heif`、`.hif`）：iPhone 等手机拍的 HEIC 和相机机内直出的 HIF，现在和 JPG 一样可以打开、放大到 100%、打星、套滤镜、裁剪、加相框、导出和局域网传输，拍摄参数、连拍分组照常显示，索尼 HIF 还能显示对焦点。照片按文件自己记录的旋转和裁切显示；Display P3 等广色域照片转成 sRGB，HDR（PQ / HLG）照片压到普通屏幕的亮度范围，结果和 macOS“预览”里看到的一致。星级写进文件里已有的 XMP（原地改写，文件大小不变），写不进时写 `.xmp` 旁车文件，照片本身不会重新编码。和同名 RAW 配成一对时显示 HEIF，角标是“RAW+HEIF”。macOS、iPhone 和 iPad 用系统解码；Windows 和 Android 用内置的解码器，这部分还没有在实机上测试过。相机的 HIF 目前只用索尼的样张核对过
- 实况照片可以存成 HEIF：macOS 上用连拍做实况照片时，时间条旁边可以选静态照片存成 JPG 还是 HEIF。选 HEIF 得到同名的 `.HEIC` 和 `.MOV`，和 iPhone 自己拍的实况照片一样，静态照片的体积大约是 JPG 的一半；这个选择会记住。连拍本身是 HEIF 时两种格式都能存

### 变更

- 尼康 NEF：换滤镜更快了，画面不变。同一张照片上换滤镜、换尺寸时，尼康引擎不再每次重新打开和解码文件；不带自定义曲线、各项数值都写明的 Flexible Color 风格直接按参数渲染，不用再为每个滤镜准备一份文件副本（和原来的做法逐像素比对过，只有引擎自身的抖动噪点不同）。滤镜墙上这类滤镜每格从约 1.2 秒降到约 0.5 秒；带自定义曲线的风格仍需副本，单格耗时不变
- 尼康 NEF：内存不少于 12 GB、不少于 8 个逻辑核心的电脑上，滤镜墙同时用两个引擎进程渲染，再快 1.1～1.4 倍（第二个进程用到时才启动，4500 万像素的照片每个进程占 1～1.6 GB 内存）。Z f 的一张照片上 14 个滤镜加原片的滤镜墙，从约 18 秒降到约 8 秒

## [0.4.0] - 2026-11-17

### 新增

- macOS / Windows：应用内更新。启动时自动检查有没有新版本，有的话弹出版本号和更新说明，可以“更新并重启”“以后再说”或“跳过这个版本”；下载时显示进度，可以取消。“设置 → 软件更新”里能看到当前版本、随时手动“检查更新”，也可以关掉启动时的自动检查
- 检查和下载优先走国内能直接访问的 GitHub 加速站，加速站不通或还没同步到新版本时改走 GitHub。更新包带有签名，下载后先校验，对不上就不安装，所以加速站改不了更新内容。更新失败时会说明原因，并给出下载页面的入口
- 只有官方发布的 macOS 和 Windows 安装包带应用内更新；自己从源码构建的版本以及 iOS、Android 版没有，也不显示相关界面
- 0.3.4 及更早的版本没有这个功能，升级到这一版仍需手动下载安装一次，之后的版本就能在应用内更新了

### 修复

- 尼康 NEF：在广色域屏幕上（比如 MacBook 的内建屏），尼康引擎渲染的画面比相机直出的 JPG 淡，“存入滤镜库”存下的机内风格再套回照片上也一样淡：引擎跟着显示器的色彩描述文件输出了 Display P3，Sift 却按 sRGB 显示。现在引擎固定输出 sRGB，和相机直出的 JPG 一致
- macOS / iPhone / iPad：其他品牌的 RAW 在“原片（无滤镜）”上套 `.cube` 等滤镜时颜色偏淡，原因相同：系统解码 RAW 得到的是 Display P3。现在先转成 sRGB
- 尼康引擎在没装过 NX Studio 等尼康软件的电脑上启动失败：它要用的色彩描述文件原先只有尼康自己的安装程序会装。现在这些文件随 Sift 一起分发。macOS 上引擎直接读 App 里的那一份，不往系统里装东西，也不需要密码；已经装了尼康软件的 Mac 照旧用系统里的。Windows 安装程序会把缺少的文件复制到尼康软件共用的文件夹，届时会请求一次管理员权限（Windows 这一步还没有实机测试过）
- 尼康 NEF：尼康引擎渲染的缩小画面（滤镜墙、看图和直方图用的都是它）比相机直出的 JPG 更锐、中间调反差更大，直方图也对不上。原因是引擎缩小图像时隔点取样，没有把相邻像素平均。现在改为先按更大的尺寸渲染，再由 Sift 平均缩小，和机内 JPG 的差别小了很多；代价是每张多花约 0.2～1.5 秒
- 尼康 NEF：用“自动”优化校准（Picture Control）拍的照片，“存入滤镜库”得到的风格再套回去时被当成“标准”渲染。现在按“自动”渲染

## [0.3.4] - 2026-11-16

### 变更

- 连拍做成的实况照片改回保存为同名的 JPG 和 MOV 两个文件：`.pvt` 只有苹果自己的隔空投送认得，经网盘、聊天软件发到手机就成了一个文件夹。同名的一对是 iPhone 导出原片的格式，两个一起拖进“照片”就是一张实况照片；导出文件夹里已有的 `.pvt` 时也拆成这样一对

### 新增

- iPhone / iPad：查看页右上角和多选栏有“存入相册”，带 MOV 的照片作为实况照片存进“照片”
- 局域网传输：实况照片显示为一格并标出 LIVE，点按下载为一个压缩包（JPG + MOV），页面上说明要存成实况照片请用 Sift App；从手机发回电脑也接受 MOV
- iPhone / iPad 导入照片时保留 MOV，实况照片的视频不再被丢掉

### 修复

- 实况照片显示了 LIVE 标记，播放按钮却是灰的：安装版的内容安全策略拦下了读取视频和播放视频这两步

## [0.3.3] - 2026-11-13

### 变更

- 新图标：深色底上一笔写成的 S，收笔处是一颗绿点，代表从一串照片里挑出来的那一张

## [0.3.2] - 2026-11-13

### 变更

- macOS 安装包改用 Apple 的 Developer ID 签名并经过 Apple 公证，首次打开不用再去 “系统设置 → 隐私与安全性” 里点 “仍要打开”
- macOS：连拍做成的实况照片现在保存为一个 `.pvt` 文件（和 iPhone 隔空投送实况照片用的格式相同），不再是分开的 JPG 和 MOV：在访达里显示为一个文件，按空格可以预览，双击或拖进“照片”导入就是一张实况照片
- 文件夹里的 `.pvt` 实况照片显示成一张带 LIVE 标记的照片，可以播放、打星、标记；导出和重命名时仍然导出为一个 `.pvt`

## [0.3.1] - 2026-11-13

### 新增

- 对比可以放 2、3 或 4 张照片（四张是 2 × 2），在底栏选张数，或按 `Shift+C` 切换
- 对比时每一格单独控制：标题栏显示文件名、位置、标记和星级，点它可以从文件夹的全部照片里换一张，旁边的箭头只翻这一格；点哪一格，键盘、打星、标记、滤镜就作用在哪一格，`Tab` 切到下一格
- 对比时连拍胶片条跟着当前这格走，点一帧就放进这格，已在各格里的帧标着格号，方便在一组连拍里任挑几张比
- 同步缩放对所有格生效；退出对比时停在当前这格的照片上
- 在列表里选中 2 到 4 张后，点选择栏的对比按钮或按 `C`，直接对比这几张

### 修复

- 列表里多选后打开查看页，选择栏不再盖在查看页底栏上
- 佳能 HDR PQ 模式拍的 CR3 里的预览是 HEVC 而不是 JPEG，以前列表里没有缩略图、查看页一片空白；现在从 RAW 显影一次再缩放显示，曝光也按画面亮度自动调整，不再偏暗

## [0.3.0] - 2026-11-13

### 新增

- 照片列表和滤镜对比里按住 Ctrl（macOS 上 ⌘ 也行）滚动滚轮，或在触控板上双指捏合，可以放大缩小缩略图，最大到一行两张；滤镜对比的标题栏多了一个大小滑块，大小会记住。在列表里缩放时指针下的那一行留在原处
- 缩放把几个页面连了起来：列表放到一行两张后停一下再继续放大，就打开指针下的那张照片；查看页里照片已经适合屏幕时停一下再继续缩小，就回到列表；滤镜对比放到最大后继续放大，就选中指针下的那个滤镜
- 认得连拍和像素偏移拍摄：同一组的照片在列表里叠成一格并标出张数，点角标可以就地展开或收起（“更多”菜单和设置里可以关掉叠放）。尼康按机身写入的连拍编号精确分组；较早的尼康机身和佳能按驱动模式加拍摄间隔判断，其他品牌只按间隔判断
- 叠起来的一组在列表里打星、选中 / 排除、套滤镜、导出时算整组；进入查看页后每次只动屏幕上这一张
- 查看页下方多了一条组内胶片条，显示这一组每张的选中、排除与星级，点一下就跳过去；`←` / `→` 仍然逐张走，新增 `↑` / `↓` 跳到上一组 / 下一组（可在快捷键里改）
- 像素偏移的一组里如果有 NX Studio 合成好的 `.NEFX`，它排在最前面并标“合成”。合成本身仍要用 NX Studio，尼康的 SDK 不提供合成
- 认得实况照片：文件夹里同名、带相同配对标识的一张照片和一段 `.MOV` 显示成一张，带 LIVE 标记；查看页左上角点“实况”播放。导出、重命名和局域网传输时视频跟着照片走（套了滤镜或裁剪重新生成的 JPG 不带视频）
- macOS：连拍可以做成实况照片。查看页胶片条右侧点“实况照片”，在时间条上拖两端选用哪些帧、点一帧设为封面，可以先循环预览；保存后的 JPG 和 MOV 就放在同一个文件夹里，名字是封面文件名加 `_live`，拖进“照片”就是一张实况照片。视频按连拍的实际速度播放（13 张/秒拍的就是 13 张一秒，最高到 120 张/秒）；同一张照片在文件夹里的重复副本不会当作一帧。视频取内嵌预览、最长边 1920，不套滤镜和裁剪；封面 JPG 里原有的厂商注记会被苹果的配对标识取代。Windows、Android、iOS 上只能看，不能做

## [0.2.0] - 2026-11-12

### 变更

- 官方 macOS / Windows 安装包内置尼康 NEF/NRW Image SDK，NEF 与 NP3 滤镜装好即按机内效果渲染，不用再自己下载安装（使用条款见 `NIKON_SDK_TERMS.md`）
- 设置里去掉了安装 / 移除 SDK 和下载页入口；以前安装到应用数据目录的 SDK 副本会在启动时清掉
- 尼康引擎改由独立的 `sift-nikon` 程序驱动，本仓库不再含任何依据 SDK 头文件写的代码；从源码自行构建的版本不含该引擎

## [0.1.0] - 2026-11-12

第一个版本。

- 网格与全屏选片，RAW+JPEG 配对，按文件名 / 拍摄时间 / 星级 / 大小排序，多选、框选与批量操作
- 选中 / 排除 / 0–5 星，写入文件内 XMP 或 `.xmp` 旁车，RAW 从不改写；进度按文件夹自动保存
- 100% 查看、人眼与动物眼部特写、尼康 / 佳能 / 索尼 / 富士对焦点、左右对比、构图线、裁剪
- 直方图与过曝 / 欠曝警告
- 滤镜：`.cube`、`.3dl`、HaldCLUT、尼康 `.NP3`；滤镜对比墙、批量套用、从照片取出配方
- 可选的尼康 NEF/NRW Image SDK 渲染（macOS、64 位 Windows），设置里可直达尼康下载页
- 导出（复制 / 重命名 / 找回 RAW / 参数相框）、局域网传输、自定义快捷键
- 中文 / 英文界面

[Unreleased]: https://github.com/kinyokun/sift/compare/v0.23.1...HEAD
[0.23.1]: https://github.com/kinyokun/sift/compare/v0.23.0...v0.23.1
[0.23.0]: https://github.com/kinyokun/sift/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/kinyokun/sift/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/kinyokun/sift/compare/v0.21.1...v0.22.0
[0.7.0]: https://github.com/kinyokun/sift/compare/v0.6.8...v0.7.0
[0.6.8]: https://github.com/kinyokun/sift/compare/v0.6.7...v0.6.8
[0.6.7]: https://github.com/kinyokun/sift/compare/v0.6.6...v0.6.7
[0.6.6]: https://github.com/kinyokun/sift/compare/v0.6.5...v0.6.6
[0.6.5]: https://github.com/kinyokun/sift/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/kinyokun/sift/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/kinyokun/sift/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/kinyokun/sift/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/kinyokun/sift/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/kinyokun/sift/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/kinyokun/sift/compare/v0.4.4...v0.5.0
[0.4.4]: https://github.com/kinyokun/sift/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/kinyokun/sift/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/kinyokun/sift/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/kinyokun/sift/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/kinyokun/sift/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/kinyokun/sift/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/kinyokun/sift/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/kinyokun/sift/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/kinyokun/sift/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/kinyokun/sift/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/kinyokun/sift/releases/tag/v0.2.0
