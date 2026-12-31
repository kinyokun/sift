<div align="center">

<img src="design/icon.png" width="88" alt="Sift">

# Sift

**快速翻看 RAW 和 JPEG，按键打星、逐轮对比，选好就能调色出图。**

[![最新版](https://img.shields.io/github/v/release/kinyokun/sift?label=Sift&color=248044)](https://github.com/kinyokun/sift/releases/latest)
[![构建与测试](https://github.com/kinyokun/sift/actions/workflows/ci.yml/badge.svg)](https://github.com/kinyokun/sift/actions/workflows/ci.yml)
[![许可证](https://img.shields.io/github/license/kinyokun/sift?label=License)](LICENSE)
[![在爱发电支持开发](https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-%E6%94%AF%E6%8C%81%E5%BC%80%E5%8F%91-946ce6?logo=afdian&logoColor=white)](https://afdian.com/a/kinyo)

[**下载 macOS / Windows 版**](https://github.com/kinyokun/sift/releases/latest)　·　[性能实测](#性能)　·　[全部功能](#全部功能)　·　[隐私声明](PRIVACY.md)　·　[English](README.en.md)

<img src="docs/readme/v019/grid-zh.webp" alt="Sift 0.19.0 图库，含两轮选片、同步状态、拍摄参数和自定义标签" width="100%">

**Sift 0.22.1** · 修复同名 RAW 与 JPEG 分开打星时的评级覆盖问题，改进旁车写回和失败重试。

</div>

## 下载

| 平台 | [v0.22.1 正式版](https://github.com/kinyokun/sift/releases/tag/v0.22.1) |
| --- | --- |
| macOS · Apple 芯片和 Intel 通用 | [下载 DMG](https://github.com/kinyokun/sift/releases/download/v0.22.1/Sift_0.22.1_universal.dmg) |
| Windows 10 / 11 · x64 | [下载安装程序](https://github.com/kinyokun/sift/releases/download/v0.22.1/Sift_0.22.1_x64-setup.exe) |

macOS 安装包已签名并通过 Apple 公证。Windows 安装程序没有代码签名。可对照 [SHA256SUMS.txt](https://github.com/kinyokun/sift/releases/download/v0.22.1/SHA256SUMS.txt) 校验下载的文件。iOS 和 Android 目前需要[从源码构建](AGENTS.md)。

<details>
<summary>Homebrew 安装、文件校验与自动更新</summary>

```bash
# macOS，优先使用 GitHub 直链
brew install --cask kinyokun/tap/sift
# 或使用第三方镜像。连接失败时请改用上面的直链
brew install --cask kinyokun/tap/sift-cn
```

校验安装包时，在 macOS 上运行 `shasum -a 256 文件名`，在 Windows 上运行 `certutil -hashfile 文件名 SHA256`。如果结果与对应版本的校验和不符，请重新下载。

官方桌面版默认在启动后和每隔 6 小时检查更新，优先使用可用的增量补丁，也可在「设置 → 关于」关闭自动更新。[查看更新记录](CHANGELOG.md)

</details>

## 两轮选片，中途可以停

打开文件夹，点侧栏「未浏览」旁的播放按钮开始初选。按 `F` 入选、`X` 排除、`1`–`5` 打星，标记后自动看下一张。拿不准就按 `H`。看过但未打星、未标记的照片也会进入「待定」。第二轮只需复核这些照片。不用两轮选片时，可在「设置 → 图库」关闭，侧栏入口和 `H` 键会一起隐藏。

关掉软件再回来，Sift 会恢复本机进度、筛选和勾选范围。换一台电脑打开同一个共享文件夹，看过和待定的照片也会接上。最近打开的文件夹会显示封面与浏览进度。侧栏显示文件夹记录的同步状态，星级和 XMP 单独保存。

### 从一组照片里挑出一张

- 打开一组连拍，点底部的「最清晰」，Sift 会跳到合焦最好的一张，并标出其他张的接近程度。有眼睛时比较眼睛，否则比较对焦点或整张照片。它不判断闭眼和表情，也不会替你打星。
- 勾选 2–4 张按 `C` 并排看。双图对比可以固定一张参考图，另一边连续换图。
- 勾选至少 5 张按 `C`，用 `←` 或 `→` 选出本轮保留的照片。按 `⌘Z` 撤回上一轮，`Esc` 暂停，`Enter` 最终确认。随后可只导出这一张、继续编辑或复核原组。
- 按 `E` 看合照中的眼睛，`[`、`]` 切换人脸，也可以打开人脸一览直接点选。跨图联动按画面位置近似匹配，构图变化大时请手动选择。

<p align="center"><img src="docs/readme/v019/resume-zh.webp" alt="八张逐轮对比已完成四轮，点击继续对比" width="88%"></p>

### 一次调好，多张应用

调好一张参考图后按 `⌘Shift+C`，在图库勾选目标，按 `⌘Shift+V` 选择要同步的参数。默认只传滤镜、曝光和曲线，保留各张的构图。可另选裁剪、拉直和旋转。隐藏的照片不参与，整批能用 `⌘Z` 撤销。Windows 用 `Ctrl` 代替 `⌘`。

<table><tr>
<td width="50%"><img src="docs/readme/v019/edits-zh.webp" alt="检查参考照片和四张目标照片，选择要同步的参数"></td>
<td width="50%"><img src="docs/readme/v019/export-zh.webp" alt="同时导出客户交付、社交分享和参数边框"></td>
</tr></table>

### 一次导出多套规格

内置客户交付、社交分享、原片备份、参数边框和小红书 3:4，也可以另存自定义预设。勾选「同时导出其他规格」，每套会写入独立文件夹。选好目录后可预览文件数和同名冲突。水印不可用时会提示，继续导出将跳过该水印。

| 需要的文件 | 操作 |
| --- | --- |
| 原片和旁车 | 「复制原片」保留原始文件，不应用裁剪和调色。可选仅复制 RAW 或非 RAW。 |
| 带拍摄参数的 JPG | 「生成 JPG」每张输出一份成片，包括只有 RAW 的照片。 |
| 发给朋友 | 「分享 JPG」去除拍摄元数据，不附带 RAW、旁车或视频。文件名和画面上的文字仍然可见。 |
| 展示作品 | 「加参数边框」可选样式、参数和署名。 |

同名文件自动跳过。导出后可以打开目录、复制本次新生成的文件，或继续导出其他规格。

[更新记录](CHANGELOG.md) · [截图与样片来源](docs/readme/v019/README.md)

## 选片时，切换筛选也能保留选择

打开文件夹，用方向键翻页，按 `F` 入选、`X` 排除、`1` 到 `5` 打星。拍完一场活动，可以先点 `0★` 找出没打星的照片，稍后再一起看四星和五星。

筛选时保留勾选，导出所选只处理可见照片。常用组合可保存复用。用 `⌘K` 按配对照片任一文件名搜索，打开其他子目录里的照片后，返回可恢复原筛选和滚动位置。

在「更多 → 图库显示」自定义工具栏、文件名和缩略图拍摄参数。「设置 → 快捷键」提供 Sift、Lightroom 风格及 Photo Mechanic 风格三套方案。每个操作可设主键和备用键，支持单键、修饰键组合和鼠标侧键（M4 / M5）。键位冲突时可以交换或取消。自定义方案可命名、切换、导入和导出为 JSON，恢复默认会保留已有方案。

在「设置 → 编辑软件」选择默认程序。要单独指定某类文件的编辑器，在软件名下输入 `.NEF, NRW` 等后缀并按回车。混选后按 `⌘E`（Windows 用 `Ctrl+E`），Sift 会按软件分批打开，未匹配的文件交给默认程序。配对照片先按「有 RAW 时打开 RAW」选取文件，再匹配后缀。右键手动指定软件只对本次生效。

<p align="center"><img src="docs/readme/v016/selection-zh.webp" alt="清除五星筛选后，图库仍选中了翠鸟、狐狸和松鼠三张照片" width="88%"></p>

## 看清焦点

<table>
<tr><td width="50%"><img src="docs/readme/v016/eyes-zh.webp" alt="放大狐狸的双眼，查看实际清晰度"></td><td width="50%"><img src="docs/readme/v016/focus-zh.webp" alt="尼康 Z fc 的 NEF，绿色对焦框落在花蕊上"></td></tr>
<tr><td><kbd>E</kbd> 放大识别到的眼睛，检查人像或动物照片的细节。</td><td><kbd>Q</kbd> 显示相机记录的对焦区域。可用信息取决于机型和文件。</td></tr>
</table>

## 滤镜与裁剪

<table>
<tr><td width="50%"><img src="docs/readme/v016/looks-zh.webp" alt="同一张翠鸟照片的机内原图及八个演示 LUT 的效果"></td><td width="50%"><img src="docs/readme/v016/straighten-zh.webp" alt="用构图线和角度滑杆调整裁剪范围"></td></tr>
<tr><td><kbd>Shift</kbd> + <kbd>V</kbd> 打开滤镜墙，在同一张照片上选色调。</td><td><kbd>R</kbd> 裁剪和拉直。偏心裁剪后拖动角度，裁剪框会沿边缘平滑调整。</td></tr>
</table>

0.16.0 改进了 `.cube`、`.3dl`、松下 `.vlt` 和 HaldCLUT 的还原。官方 macOS 和 Windows 版本优先用尼康 NEF/NRW Image SDK 显影并应用支持的 NP3 配方。机型不支持时会尝试标准或中性底图，再近似还原配方。[尼康引擎条款](NIKON_SDK_TERMS.md)

本节、选片筛选和焦点示例来自 **Sift 0.16.0 macOS 正式版**。[样片与截图来源](docs/readme/v016/README.md)

## 性能

<img src="docs/readme/bench-019/startup/library.webp" width="100%" alt="Sift 0.19.0 正式版在 macOS 上打开含 1,000 个 JPEG 文件的实测目录">

**用 Sift 0.19.0 打开含 1,000 张 JPEG 的目录，从启动到首屏 20 格缩略图稳定显示，中位耗时为 2.01 秒。** 这是首屏时间，其他照片仍可在后台加载。

测试使用 Apple M4、16 GB 内存、macOS 27.2.1 和 USB 外接 SSD（APFS）。16 张公开样片循环复制为 1,000 个文件，保留默认连拍分组。预热后用全新应用缓存测三轮，未清空系统文件缓存。三轮分别为 1.969、2.038 和 2.011 秒。[逐帧记录与复测方法](docs/readme/bench-019/startup/README.md)

Sift 浏览 RAW 时优先使用相机写入的预览。下面是 0.19.0 核心在同一台电脑上处理 **78 份 RAW、9 种文件格式** 的单张耗时。每张测 5 次，先取每张的中位数，再统计整组。系统文件缓存已预热。

| 核心操作 | 中位数 | P95 |
| --- | ---: | ---: |
| 读取拍摄信息 | 0.042 ms | 0.180 ms |
| 取出最大预览 | 0.27 ms | 30.89 ms |
| 生成长边 512 像素的缩略图 | 13.72 ms | 55.60 ms |

71 张可以直接读取内嵌 JPEG，6 张需要按记录的裁切范围重新编码，1 张需要解码 HEVC。上表计时到核心返回数据为止，不含界面绘制。网络盘、不同相机及冷缓存下的速度会有差异。[脚本与原始数据](docs/readme/bench-019/README.md)

## 照片与隐私

浏览和显影在本机完成，不需要注册。**打星可能写入照片的评分字段，包括部分 RAW。** 选片记录也可能保存在照片旁的 `.sift.json` 或 `.xmp` 文件中。共享文件夹的其他使用者可能看得到这些记录。

[隐私声明](PRIVACY.md)说明了照片与缓存写在哪里，以及自动更新、地图和局域网传输会使用哪些数据。从 0.16.1 起，你也可以在欢迎页和「设置 → 关于」离线阅读。

## 全部功能

> 从 0.19.0 升级后，可在「设置 → 存储与同步」找到仅在本机选片、星级写回和缓存管理。自定义工具栏移到了「更多 → 图库显示」。

**整理图库**

- 桌面版默认按文件夹树浏览。要一起看存储卡里各级目录的照片，在「排序与分组」中取消勾选「按文件夹树浏览」。用 `‹` 和 `›` 在浏览过的文件夹间后退和前进，并回到离开时的位置。点击文件夹名称可查看完整路径或关闭文件夹。每个标签页单独记录浏览历史，关闭后清空。鼠标侧键可前进后退，已绑定的快捷键优先。可按文件名、拍摄时间、星级或文件大小排序，也可拖动照片自定义顺序。
- 桌面版可以同时开着几个文件夹，点图库上方的标签或按 `Ctrl+Tab` 切换。下次启动时标签还在。
- 两台相机的时钟没对准时，把两边的照片放进同一个文件夹（或同一个上级文件夹）并按拍摄时间排序，各选一张同一时刻拍的照片，再点「排序与分组 → 对齐两台相机的时间」。只影响本机的排序，不修改照片。
- 点缩略图右下角的张数，展开这一组，逐张查看星级。「排序与分组」中可以分别开关「折叠连拍照片」和「折叠延时摄影」。包围曝光和像素偏移序列另有开关。
- 延时摄影用时钟标记。例如同一相机每隔 30 秒或 5 分钟拍一张，在同一文件夹中，Sift 会按原始拍摄时间和连续的文件编号识别序列。文件名前后缀要一致，间隔至少 1 秒且节奏稳定。通常需要至少 3 张，若时间只精确到秒且平均间隔短于 5 秒，则至少需要 5 张。
- 同名 RAW 和 JPEG 可配成一张。文件夹里新增或移除照片时，列表会自动刷新。
- 输入文件名搜索，或组合旗标、星级、标签、HDR、文件类型、相机、镜头和焦段筛选。点「未打星」继续挑剩下的照片，同时选 4★ 和 5★ 就只看这两档。
- 点缩略图左上角的圆圈、拖框、按住 `Shift` 选一段，或按住 `⌘` / `Ctrl` 增减单张。手机上长按进入多选。切换筛选时默认保留选择，隐藏项不会参与对当前选择的批量操作。
- 桌面版在「更多 → 打开与导入」使用局域网传输，在「更多 → 文件操作」找回 RAW、重命名或撤销重命名。按 `⌘K` / `Ctrl+K` 搜索「缓存」「滚轮」等关键词，可直接打开对应设置。

**查看与对比**

- 桌面版可从系统的「打开方式」进入，也可把照片或文件夹拖进窗口。在 macOS 上，还可以直接拖到程序坞的 Sift 图标，不必先打开软件。用胶片条翻看同一文件夹，按 `Esc` 回到网格。可自定义滚轮和双击行为，复制图片，在访达或资源管理器中定位文件，或全屏放映幻灯片。
- 在窗口中看大图时，按空格隐藏界面，拖动适屏照片或黑边即可移动窗口。放大后，拖动照片可查看不同位置，拖动窗口顶部仍可移动窗口。
- `Ctrl+C`（macOS 为 `⌘C`）默认复制光标所在的图片，应用已确认的裁剪和调色。即使多选也不会自动附带原片。`Ctrl+Shift+C`（macOS 为 `⌘⇧C`）只复制编辑参数。
- 要粘贴到文件夹，在「设置 → 快捷键」选择只复制处理后的 JPEG 文件，或开启「复制处理后的图片时附带原片」。两种模式都只处理选中的可见照片，折叠组只取封面。一次最多 100 张，生成的 JPEG 合计不超过 1 GiB。配对文件、实况视频和已有的 XMP 可分别勾选，单独复制原文件时同样生效。原片可能包含位置和裁剪外的画面。
- `Ctrl+Alt+C`（macOS 为 `⌘⌥C`）单独复制原文件，或右键选择「文件操作 → 复制原文件」。大图的「更多」菜单里也有此选项。此操作会复制折叠组内的全部照片，每张都包含主文件和已勾选的附带文件。检查时发现文件缺失或发生变化，会中止整批复制，保留剪贴板原有内容。
- 打开信息栏查看拍摄参数、直方图、过曝和欠曝警告。可放大到 100% 检查眼睛，或查看相机记录的对焦区域。对比 2–4 张时，每一格都能独立换图，也能联动缩放和平移。
- macOS 可通过系统授权从「照片」打开相簿，选片时使用本机工作副本。Apple Live Photo 可以播放，macOS 和 Windows 还可以把一组连拍做成实况照片。

**保存进度与星级**

- Sift 在本机按文件夹保存进度。桌面版还默认把旗标、标签、滤镜、裁剪、旋转、曝光、曲线、自定义顺序，以及看过和待定的照片写入照片旁的 `.sift.json`。在另一台电脑上打开同一份共享文件夹，就能接着选。
- 默认情况下，Sift 可直接更新照片里的星级，包括部分未锁定的 RAW。要保留 RAW 原图，在「设置 → 存储与同步」开启「将 RAW 星级写入同名 .xmp 文件」。已有的尼康、Capture One 或 DxO 旁车仍可能同步星级。
- 「设置 → 存储与同步」可分别关闭文件夹结果保存和 XMP 标记与标签同步。两者都不控制星级写入。开启「仅在本机选片」后，打星不会写入照片或旁车。恢复同步后，已有本机星级仍需单独确认写回。详见[隐私声明](PRIVACY.md)。

**调整与交付**

- 在滤镜墙上对比效果，批量套用滤镜，或从支持的尼康照片中提取优化校准配方，保存为 NP3。还可调整曝光和曲线、旋转、输入裁剪比例，或依据相机记录的水平仪读数拉直。
- 导出时可复制原片、生成调整后的 JPEG、加参数相框或文字和图片水印。按标签分文件夹时，有多个标签的照片会分别进入对应目录。还可以按选中的 JPEG 文件名找回 RAW。
- 桌面版支持按网格顺序批量改名，配对文件、关联的 XMP 和实况视频一起改，可撤销。局域网传输支持扫码下载原片或发回文件，建议在可信网络使用。

<details>
<summary><b>常用快捷键</b></summary>

以下是桌面版的默认键位。Windows 上用 `Ctrl` 代替 `⌘`，Mac 上的 `Alt` 对应 `Option`。可在「设置 → 快捷键」查看和调整。

| 操作 | 按键 |
| --- | --- |
| 上一张、下一张 | `A` / `D` 或 `←` / `→` |
| 上一组、下一组 | `W` / `S` 或 `↑` / `↓` |
| 第一张、最后一张 | `Home` / `End` |
| 选中、排除、取消标记 | `F` / `X` / `Shift+F` |
| 留到第二轮复核 | `H` |
| 上一张脸、下一张脸 | `[`、`]` |
| 复制编辑、粘贴编辑 | `⌘Shift+C`、`⌘Shift+V` |
| 打星、清除星级 | `1`–`5`、`0` |
| 打开标签、切换前 9 个标签 | `T`、`Shift+1`–`Shift+9` |
| 100% 与适合窗口切换、眼部特写、对焦点 | `Z`、`E`、`Q` |
| 放大、缩小、适合窗口 | `=` / `-`、`⌘0` |
| 无滤镜原片、滤镜墙 | `V`、`Shift+V` |
| 查看页上一个、下一个滤镜 | `⌘A` / `⌘D` |
| 过曝和欠曝警告、水平仪 | `B`、`L` |
| 下一种、上一种构图线、旋转构图线 | `G` / `Shift+G`、`Alt+G` |
| 裁剪与拉直、向左或向右旋转 90° | `R`、`Alt+A` / `Alt+D` |
| 对比、切换张数、切换到下一格、联动缩放 | `C`、`Shift+C`、`Shift+Tab`、`Alt+C` |
| 信息栏或图库检查器、查看页隐藏界面 | `Tab`、`空格` |
| 打开照片、拷贝图片、用外部软件编辑 | `⌘O`、`⌘C`、`⌘E` |
| 刷新文件夹、搜索文件名、切换边栏 | `⌘R`、`⌘F`、`⌘\` |
| 下一个、上一个、关闭文件夹标签页 | `Ctrl+Tab`、`Ctrl+Shift+Tab`、`⌘W` |
| 命令面板、设置、键位图 | `⌘K`、`⌘,`、<kbd>&#96;</kbd> |
| 幻灯片、Windows 全屏 | `P`、`F11` |

</details>

## 支持的格式

| 类型 | 格式与机型 |
| --- | --- |
| 图片 | JPEG、HEIF（HEIC、HIF）、AVIF、JPEG XL、PNG、WebP、BMP、GIF、TIFF |
| RAW | CR3（含 HDR PQ 的 HEVC 预览）、CR2、CRM、NEF、NEFX、NRW、ARW、ARQ、SR2、SRF、DNG、RAF、ORF、RW2、RWL、PEF、3FR、FFF、IIQ、ERF、SRW、X3F、GPR |
| 对焦区域 | 尼康、佳能、索尼、富士、奥林巴斯 / OM System、松下、部分徕卡机型、宾得、理光 GR |
| 滤镜 | `.cube`、`.3dl`、HaldCLUT `.png`、松下 `.vlt`、尼康 `.NP3` |
| 旁车 | XMP `.xmp`、尼康 `.nksc`、Capture One `.cos`、DxO `.dop` |
| 动态照片 | Apple Live Photo、Android / Samsung Motion Photo |

**预览与显影。** 能读取内嵌预览的 RAW，通常可以直接选片。预览分辨率、完整显影和对焦区域显示取决于机型、压缩方式、拍摄设置及平台。相机没记录对焦区域时，Sift 不会凭空画一个框。

**尼康。** 官方 macOS 和 Windows x64 安装包内置尼康 NEF/NRW Image SDK。仅从本仓库构建的版本不含该引擎，NP3 按参数近似还原。尼康高效率 NEF（HE / HE\*）在没有尼康引擎时能否完整显影取决于系统解码支持，可用的内嵌预览仍可用于选片。

**色彩与 HDR。** HEIF 在 Apple 平台优先使用系统解码，失败时可回退到内置解码器。Windows 和 Android 使用内置解码器。AVIF 大图由系统 WebView 显示，部分平台可能无法生成缩略图。普通预览和滤镜以 sRGB 处理，Sift 会读取可用的色彩配置和 EXIF 色彩空间。

Sift 可识别带增益图的 JPEG 和 HEIC、PQ 或 HLG 编码的 HEIF、佳能 CR3 HDR PQ 和 HDR JPEG XL。实际 HDR 显示取决于系统、显示器和 WebView。部分编辑操作可导出带增益图的 JPEG，缩略图、直方图和滤镜按普通动态范围处理。

## 构建

需要 Rust stable、Node.js 22、pnpm 11 和 Tauri 2 的平台依赖。安装依赖后启动开发窗口。

```bash
pnpm install --frozen-lockfile
pnpm tauri dev
```

运行 `pnpm tauri build` 生成桌面安装包。macOS 输出到 `target/release/bundle/dmg/`，Windows 输出到 `target/release/bundle/nsis/`。iOS 和 Android 的构建命令见 [AGENTS.md](AGENTS.md)。

推送到 `main` 或提交 PR 会触发 [CI](.github/workflows/ci.yml)。通过后可在该次运行的 Artifacts 中下载 Windows 测试安装包。推送 `v*` 标签会触发正式构建，详见[发版流程](CONTRIBUTING.md#发版)。

## 开发

```bash
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked
pnpm typecheck
```

[真实相机文件测试](crates/sift-core/tests/samples.rs)需要先运行 `bash samples/fetch.sh` 下载公开样张。没有样张时，这些测试不会检查实际照片。安装 ExifTool 后还可核对相机记录的字段。

- [sift-core](crates/sift-core) 负责文件解析、元数据、对焦点、识别模型、显影、滤镜和导出。[sift-delta](crates/sift-delta) 负责增量更新。
- [src-tauri](src-tauri) 提供桌面和移动端命令、`sift://` 图片协议与局域网传输。
- [src](src) 是 React 和 TypeScript 界面。[store.ts](src/lib/store.ts) 管理状态，[i18n.ts](src/lib/i18n.ts) 从[语言包](src/lib/locales)读取界面文案。

[开发说明](AGENTS.md) · [截图和样片来源](docs/readme/README.md) · [路线图](docs/roadmap.md) · [参与贡献](CONTRIBUTING.md) · [安全报告](SECURITY.md)

## 致谢

Sift 起源于 [Anicrop Studio](https://github.com/R4ksh4/AnicropStudio)，这是 R4ksh4 和贡献者以 Apache-2.0 发布的 Windows 漫展选片工具。Sift 用 Rust 与 TypeScript 重写，沿用了眼部特写、原厂对焦点、文件内打星、按选片找回 RAW、并排对比、构图线和参数相框等设计。

- [rawler / dnglab](https://github.com/dnglab/dnglab) 用于 RAW 显影（LGPL-2.1）。
- [heifer](https://github.com/HarpeLm/Heifer) 用于 HEIF 解码（MIT / Apache-2.0）。
- [still265](https://github.com/LegeApp/bpg-rs) 在 Windows 上编码实况照片的 HEIF 静态图（GPL-2.0-or-later，含译自 x265 的代码）。
- [tract](https://github.com/sonos/tract) 在本机运行识别模型。应用界面使用 [Tauri](https://tauri.app)、[React](https://react.dev) 和 [zustand](https://github.com/pmndrs/zustand)。
- 测试用 RAW 样张来自 [raw.pixls.us](https://raw.pixls.us)。截图中的 CC0 动物照片来自 Wikimedia Commons，作者见[照片来源](docs/readme/README.md#照片来源)。

## 许可

Sift 的开源代码采用 [GPL-3.0-or-later](LICENSE)。版权、项目来源与附加许可见 [NOTICE](NOTICE)，第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。正式版附件 `THIRD-PARTY-LICENSES.html` 收录 Rust 依赖的许可全文。

尼康 SDK 归尼康所有。官方安装包依照[尼康 SDK 使用条款](NIKON_SDK_TERMS.md)包含该 SDK 和独立的 `sift-nikon` 助手。两者不在本仓库内，也不适用 Sift 的 GPL 许可。助手通过本机套接字与 Sift 通信。[NOTICE](NOTICE) 按 GPL 第 7 条授予组合分发的附加许可。Nikon、Canon、Sony、Fujifilm 等商标归各自所有者所有，Sift 与这些公司没有关联。

随应用分发的[模型与字体](crates/sift-core/assets)包括 YuNet 人脸检测模型（OpenCV Zoo，MIT）、YOLOX-Tiny 物体检测模型（Megvii，Apache-2.0）、RTMPose-m AP-10K 动物关键点模型（OpenMMLab MMPose，Apache-2.0，AP-10K 数据集为 CC BY 4.0）和用于参数相框与文字水印的 Inter 字体（SIL OFL 1.1）。

[在爱发电支持 Sift 的开发](https://afdian.com/a/kinyo) · [反馈问题](https://github.com/kinyokun/sift/issues)
