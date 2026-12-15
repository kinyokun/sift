<div align="center">

<img src="design/icon.png" width="112" alt="Sift 图标">

# Sift

**快速选片，翻页不等解码。**

打开一个文件夹，翻看、标记、打星、套滤镜、导出。JPEG、HEIF 和各家 RAW 都行，<br>
RAW 直接用相机写在文件里的预览图，所以按一下就是下一张。

[![最新版本](https://img.shields.io/github/v/release/kinyokun/sift?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&color=30d158)](https://github.com/kinyokun/sift/releases/latest)
[![平台](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-macOS%20%C2%B7%20Windows%20%C2%B7%20iOS%20%C2%B7%20Android-3a3d4a)](#下载)
[![CI](https://github.com/kinyokun/sift/actions/workflows/ci.yml/badge.svg)](https://github.com/kinyokun/sift/actions/workflows/ci.yml)
[![许可](https://img.shields.io/github/license/kinyokun/sift?label=%E8%AE%B8%E5%8F%AF&color=3a3d4a)](LICENSE)
[![在爱发电支持开发](https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-%E6%94%AF%E6%8C%81%E5%BC%80%E5%8F%91-946ce6?logo=afdian&logoColor=white)](https://afdian.com/a/kinyo)

[**下载 macOS / Windows 版**](https://github.com/kinyokun/sift/releases/latest) · [工作台](#专业工作台命令面板与快速检查器) · [苹果照片](#原生接入苹果照片macos) · [功能](#翻页不等解码) · [性能](#性能) · [English](README.en.md)

<img src="docs/readme/hero-zh.webp" alt="Sift 的照片列表（桌面）和查看页（手机）" width="100%">

</div>

<table>
<tr>
<td width="25%" valign="top"><b>快</b><br>翻到下一张约 10 ms。不解码 RAW，直接用相机写好的预览图，近千张的文件夹 0.6 秒出第一屏。</td>
<td width="25%" valign="top"><b>看得清焦点</b><br>一键放大到眼睛（人、猫、狗、鸟、马……），原厂对焦点直接画在照片上。</td>
<td width="25%" valign="top"><b>不动原片</b><br>星级写进文件里的 XMP，写不进就写 <code>.xmp</code> 旁车文件；RAW 一个字节都不改。</td>
<td width="25%" valign="top"><b>到处能用</b><br>macOS、Windows、iOS、Android 同一套界面，中文 / 英文，键盘、触控板、触屏都顺手。</td>
</tr>
</table>

## 专业工作台、命令面板与快速检查器

全新 Apple 原生 Liquid Glass 界面，支持**自动 / 浅色 / 深色**主题实时切换。桌面版左侧边栏可折叠、可调宽（180–360 px，双击边界还原，`⌘\` / `Ctrl+\` 开关），集中呈现选片进度百分比、标记计数、**精确多选星级筛选**（如同时勾选 `4★` 与 `5★`）、HDR、标签以及按文件类型 / 焦段 / 机身 / 镜头的 EXIF 快捷筛选；顶栏内置即时文件名搜索（`⌘F` / `Ctrl+F`）、**原比例 / 方格铺满**网格一键切换、可逐项关闭的活跃筛选标签条与悬停快捷选片浮层。

切换筛选条件或搜索时，Sift 默认保留选择。暂时隐藏的照片重新显示后会恢复选中，批量操作只处理当前结果里的选中照片。按 `Esc` 可取消全部选择，包括隐藏项。在「设置 → 通用 → 照片」中关闭「切换筛选时保留选择」，可恢复每次筛选时清空选择的行为。

任意页面按 `⌘K` / `Ctrl+K` 呼出 Spotlight 风格全局命令面板，模糊搜索即可直达全部操作、筛选条件、滤镜与文件名跳转。在图库按 `Tab` 可展开右侧快速检查器（多选时自动切换为扇形叠卡批处理面板）；看图模式下底部提供虚拟化胶片条，右侧共享统一专业检查器（带 25%/50%/75% 参考线且可点击开关画面警告的直方图、2×2 曝光参数格、自动像素数 MP 与迷你水平仪，全部字段单击复制），键盘打星、标记与工具切换时屏幕底部提供瞬态操作 HUD。按 `` ` `` 打开深空黑妙控键位图，悬停键帽实时显示全部组合键详情并直达“设置 → 快捷键”（`⌘,` / `Ctrl+,`）。

<table>
<tr>
<td width="50%"><img src="docs/readme/inspector-zh.webp" alt="图库工作台：方格铺满模式、精确多选星级筛选与右侧快速检查器"></td>
<td width="50%"><img src="docs/readme/palette-zh.webp" alt="Spotlight 风格全局命令面板（⌘K）"></td>
</tr>
<tr>
<td width="50%"><img src="docs/readme/viewer-zh.webp" alt="大图查看页：底部胶片条与右侧专业 EXIF 信息面板"></td>
<td width="50%"><img src="docs/readme/keys-zh.webp" alt="快捷键总览：可视化键盘图与悬停详情条"></td>
</tr>
</table>

## 原生接入苹果照片（macOS）

macOS 版原生集成 PhotoKit，无需手动导出或触碰受系统保护的 `.photoslibrary` 文件包。点击欢迎页的 **“从苹果照片打开”**（或图库右上角 `…` 菜单），在系统原生授权后即可搜索并浏览“所有照片”、智能相簿（个人收藏、最近添加、RAW 等）以及自建相簿，支持按“最近 50 / 200 / 500 张 / 全部”分批拉取，同时保留原图、配对 RAW 与 Live Photo 视频，只读进入缓存工作目录，绝不修改系统照片图库。

<p align="center"><img src="docs/readme/apple-photos-zh.webp" alt="macOS 苹果照片相簿浏览器" width="88%"></p>

## 翻页不等解码

大多数看图软件打开 RAW 时要先解码整张传感器数据，一张 0.5 到 2 秒。Sift 读的是相机自己写在 RAW 里的全尺寸 JPEG 预览，在文件里找到它不到 1 毫秒，所以按住 `→` 就能一路翻下去；停下 140 ms 后才换上全尺寸原图，放大到 100% 也是清楚的。

<p align="center"><img src="docs/readme/flip-zh.webp" alt="在查看页里连续翻页，NEF、ARW、CR3 混在一起" width="88%"></p>

<p align="center"><img src="docs/readme/performance-zh.webp" alt="性能对比：取内嵌预览 0.2 ms，生成缩略图 5 ms，翻页约 10 ms，完整解码 RAW 0.5–2 s" width="88%"></p>

## 看清焦点

按 `E` 放大到眼睛。先找人脸；没有人，或者对焦点不在任何一张脸上，就去找动物：猫、狗、鸟、马、羊、牛、熊等十类，再用姿态模型定位它们的眼睛。识别模型都在本机运行，照片不会离开你的电脑。

<table>
<tr>
<td width="50%"><img src="docs/readme/eye-bird-zh.webp" alt="眼部特写：翠鸟"></td>
<td width="50%"><img src="docs/readme/eye-fox-zh.webp" alt="眼部特写：狐狸"></td>
</tr>
</table>

按 `Q` 显示对焦点：尼康、佳能、索尼、富士、松下、宾得、理光的原厂对焦点记录，按照片方向和裁切画在画面上。旁边的信息栏列出相机、镜头、曝光、对焦模式、色彩风格和直方图。

<p align="center"><img src="docs/readme/focus-zh.webp" alt="尼康 Z fc 的 NEF，对焦框画在花蕊上，右侧是信息栏和直方图" width="88%"></p>

按 `L` 显示拍摄时相机水平仪的读数：画面中间一条线标出真正的水平线，拉直到位后变绿，旁边写着倾斜和俯仰的角度，信息栏里也有。尼康 Z 系列、佳能、富士（X-T5 及之后的机型，只记倾斜）、松下和徕卡、奥林巴斯 / OM System、宾得、理光和 iPhone 会把它记在文件里。裁剪时点裁剪栏的“按水平仪”一键拉直；裁剪比例除了预设，也可以直接输入（比如 65:24 或 1.91:1），输入过的会留在裁剪菜单里，旁边的按钮把宽高互换。

## 连拍、像素偏移与实况照片

连拍和像素偏移的一组在列表里叠成一格，标出张数；打星、标记、导出时算整组。查看页下方的胶片条显示组内每一张，`↑` / `↓` 跳到上一组 / 下一组。尼康机身和 iPhone 按写进文件的连拍编号精确分组；佳能、索尼、富士、松下、徕卡、奥林巴斯 / OM System、宾得、理光按相机记录的驱动模式、连拍序号和拍摄间隔判断，其他品牌按拍摄间隔判断。

在 macOS 和 Windows 上，一组连拍可以直接做成实况照片：在时间条上拖两端选帧、点一帧当封面，按连拍的实际速度播放（最高 120 张/秒）。保存下来是同名的照片和 MOV 两个文件（照片可以选 JPG 或 HEIF），和 iPhone 导出未修改原片时一样：两个一起拖进 Mac 的“照片”就是一张实况照片，用网盘、聊天软件或局域网传输发到手机也不会拆散。Windows 上视频用系统自带的编码器编码（N 版 Windows 要先装“媒体功能包”）；Windows 的“照片”不认识实况照片，会把它显示成一张照片和一段视频。在 iPhone 上用 Sift 打开，点“存入相册”，就作为实况照片存进“照片”。文件夹里的实况照片（同名 JPG/HEIC + MOV，或隔空投送留下的 `.pvt`）都能直接打开挑选和播放。

<table>
<tr>
<td width="50%"><img src="docs/readme/burst-zh.webp" alt="连拍的一组，下方是组内胶片条"></td>
<td width="50%"><img src="docs/readme/live-zh.webp" alt="把连拍做成实况照片"></td>
</tr>
</table>

## 滤镜

导入 `.cube`、`.3dl`、HaldCLUT `.png`、松下 `.vlt` 和尼康 `.NP3`，按 `Shift+V` 在一张照片上同时看全部滤镜，点一下即套用；在列表里选中多张可以一次套好。有 RAW 的照片从 RAW 渲染，不会叠在机内色彩风格上；用云创 / 自定义配方拍的照片，可以把配方取出来存成 NP3，套到别的照片上。

<p align="center"><img src="docs/readme/look-wall-zh.webp" alt="滤镜对比墙：同一张 CR3 的十种效果" width="88%"></p>

官方的 macOS 和 64 位 Windows 安装包内置了**尼康 NEF/NRW Image SDK**。Sift 优先使用尼康引擎显影 NEF 并应用 NP3 配方。机型不支持配方时，Sift 会先尝试以标准或中性模式显影，再按参数近似还原效果。这部分经尼康授权随 Sift 分发，不是开源软件，条款见 [NIKON_SDK_TERMS.md](NIKON_SDK_TERMS.md)；自己从源码构建的版本不含它，NP3 按参数近似还原，其余功能不受影响。

## 对比与曝光

按 `C` 并排对比，一次可以放 2、3 或 4 张（`Shift+C` 切换张数，四张是 2 × 2）。每一格单独控制：点它的标题栏换成文件夹里任意一张，用它自己的箭头前后翻，在连拍胶片条里点一帧就放进当前这格；缩放和平移可以全部同步。在列表里选中 2 到 4 张再按 `C`，直接对比这几张。按 `B` 在画面上标出过曝（红）和欠曝（蓝），阈值和直方图一致。

<table>
<tr>
<td width="50%"><img src="docs/readme/compare-zh.webp" alt="四张并排对比，每一格有自己的标题栏和翻页按钮"></td>
<td width="50%"><img src="docs/readme/clipping-zh.webp" alt="过曝 / 欠曝警告"></td>
</tr>
</table>

## 从列表捏合进照片

`Ctrl` + 滚轮或者双指捏合缩放缩略图，放到一行两张后继续放大就打开指针下的那张，在查看页里继续缩小又回到列表。

<p align="center"><img src="docs/readme/zoom-zh.webp" alt="从列表捏合放大进照片，再缩小回列表" width="88%"></p>

## 标签

选片时随时新建标签并打在照片上：按 `T` 起个名字，之后用 `Shift+1`～`Shift+9` 直接打上或去掉前 9 个标签。一张照片可以带多个标签，比如一场活动里每个人一个，或者按用途分成“交付客户”“发朋友圈”“打印”。在左侧边栏（收起侧边栏时显示在工具栏下方）点任意标签即可筛选，支持多选叠加；在网格里右键照片也能直接勾选标签和打星。

导出时打开“按标签分文件夹”，每个标签在目标文件夹里得到一个子文件夹，文件按标签名重命名（`交付客户_001.JPG`），带多个标签的照片在每个文件夹里各有一份；没有标签的照片放进“未分类”文件夹，不想要可以点掉。标签随文件夹的选片进度保存（也在照片旁边的 `.sift.json` 里），不写进照片文件。

<table>
<tr>
<td width="50%"><img src="docs/readme/tags-zh.webp" alt="列表里的照片带着标签，工具栏下面是用来筛选的一排标签"></td>
<td width="50%"><img src="docs/readme/tag-export-zh.webp" alt="导出面板：按标签分文件夹，文件按标签名重命名"></td>
</tr>
</table>

## 导出与传到手机

选好的照片可以复制、按规则重命名、按选片结果找回对应的 RAW，或者加一条带拍摄参数的相框导出；套了滤镜或裁剪的导出为渲染好的 JPEG，其余原样复制。局域网传输让手机扫码下载原片，也能把手机上的照片发回电脑。

<p align="center"><img src="docs/readme/frame-zh.webp" alt="导出时加参数相框" width="88%"></p>

## Windows、浅色模式和手机

<table>
<tr>
<td width="62%"><img src="docs/readme/windows-zh.webp" alt="Windows 上的浅色界面"></td>
<td width="38%"><img src="docs/readme/phone-zh.webp" alt="iPhone 上的列表和查看页"></td>
</tr>
</table>

## 性能

在 Apple M4（16 GB）上用 release 构建测得，照片放在 USB 外接 SSD 上。

| 操作 | 耗时 | 怎么测的 |
| --- | --- | --- |
| 从 RAW 里取出内嵌的全尺寸预览 | 中位 0.2 ms，最慢 0.9 ms | 32 个尼康 / 佳能 / 索尼样张，文件已在系统缓存中 |
| 生成一张缩略图（长边 480 px） | 中位 5 ms，最慢 37 ms | 同上 |
| 打开 990 张照片的文件夹，到第一屏缩略图全部显示 | 0.64 s | 缩略图缓存清空后，界面里实测 |
| 在查看页按 `→` 换到下一张 | 中位 8 ms，最慢 15 ms | 33 张 RAW 和 JPEG 混合，界面里实测 |
| 停下后换上全尺寸原图 | 约 150–170 ms，个别 RAW 0.3–0.7 s | 含有意等待的 140 ms |
| 对照：完整解码一张 RAW 并编码成 JPEG | 0.5–2.0 s，中位 0.8 s | 8 款机身，rawler 和 ImageIO 都测了 |

界面里的数字来自 [`scripts/readme-shots.mjs`](scripts/readme-shots.mjs) 的 `perf`，核心的数字来自 `cargo run --release -p sift-core --example probe -- --preview <目录> <文件…>`。

## 下载

在 [Releases](https://github.com/kinyokun/sift/releases/latest) 直接下载安装包：

- macOS（Apple 芯片和 Intel 通用）：`Sift_<版本>_universal.dmg`
- Windows 10 / 11（64 位）：`Sift_<版本>_x64-setup.exe`

也可以通过包管理器一键安装（均带 SHA256 校验，装好后由应用内签名增量更新自动升级）：

```bash
# macOS (Homebrew，直连 GitHub)
brew install --cask kinyokun/tap/sift

# macOS (Homebrew，国内加速镜像)
brew install --cask kinyokun/tap/sift-cn

# Windows (Winget)
winget install kinyokun.Sift
```

> **国内下载提示**：若浏览器访问 GitHub Releases 较慢，macOS 推荐直接使用上方的 `brew install --cask kinyokun/tap/sift-cn`（若 `brew tap` 本身连不上 GitHub，可先执行 `brew tap kinyokun/tap https://ghfast.top/https://github.com/kinyokun/homebrew-tap.git`）；手动下载可将安装包直链前加上 `https://ghfast.top/` 并对照 `SHA256SUMS.txt` 校验（应用内自动更新已默认优先走国内加速线路并做签名校验）。

macOS 安装包经过 Apple 签名和公证，双击即可打开。Windows 安装包目前没有微软签名，若出现 SmartScreen 提示，点 “更多信息 → 仍要运行”。

装好以后不用再来这里下载：官方安装包启动时和之后每 6 小时检查一次新版本，在后台下载好后提示重启，不重启的话退出时自动装好（可以在“设置 → 关于”里关掉自动更新，改为手动检查）。从 0.6.3 起只下载两个版本之间变了的部分，通常只有几 MB。检查和下载优先走国内能直接访问的 GitHub 加速站，更新包和补丁都经过签名校验。0.3.4 及更早的版本没有这个功能，需要手动装一次新版。Release 里的 `.app.tar.gz`、`.delta`、`latest.json` 和 `updates.json` 是应用内更新用的，不用手动下载。

每个 Release 附有 `SHA256SUMS.txt` 可校验文件。安装包打不开（macOS 提示“输入/输出错误”或磁盘映像已损坏）多半是下载不完整：用 `shasum -a 256 <文件>`（Windows 上是 `certutil -hashfile <文件> SHA256`）算出的值和 `SHA256SUMS.txt` 里的对不上，就重新下载一次。

iOS 和 Android 版目前需要自己构建，见 [AGENTS.md](AGENTS.md)。

## 全部功能

**选片**

- 可折叠、可调宽的左侧边栏（选片进度百分比、筛选计数、精确多选星级 / HDR / EXIF 参数快捷筛选、子文件夹与标签）、即时文件名搜索（`⌘F` / `Ctrl+F`）、Spotlight 全局命令面板（`⌘K` / `Ctrl+K`）、原比例 / 方格铺满切换、悬停快捷选片、右键 5 星打星与标签开关
- 图库右侧快速检查器（`Tab`）：单选实时查看预览、直方图与完整 EXIF，多选自动切换为扇形叠卡批处理面板；按键打星 / 标记 / 切换工具时底部展示瞬态操作 HUD
- macOS 原生接入苹果照片（PhotoKit）：按智能相簿与自建相簿浏览、搜索并只读拉取原图、配对 RAW 与 Live Photo 视频进 Sift 选片
- 网格浏览与全屏查看（底部可开关虚拟化胶片条、右侧专业 EXIF 信息面板每项可单击复制），RAW+JPEG 自动配对成一张；可按文件名、拍摄时间、星级、文件大小排序，也可以拖动照片排成自己的顺序（桌面版）；照片下面可以显示文件名
- 子文件夹：打开的文件夹本身没有照片时（比如存储卡的 `DCIM`），自动列出各级子文件夹里的照片；也可以在工具栏的排序菜单里让任何文件夹都这样显示，并只看其中一个子文件夹
- 打开文件夹之后往里拷贝或删除照片，列表几秒内自动跟上，标记、选择和正在看的位置都保留；`⌘R` / `Ctrl+R` 手动刷新
- 连拍和像素偏移拍摄的照片自动叠成一组，查看页里可在组内逐张挑；实况照片显示成一张并可播放，macOS 和 Windows 上可以用连拍做实况照片
- 多选：点照片左上角的圆圈逐张勾选，按住鼠标拖动框选，Shift 选一段，⌘/Ctrl 点选；选中多张后底部出现操作栏，可一次打星、标记、套滤镜、打标签。手机上长按照片进入多选
- 选中 / 排除 / 0–5 星；星级与可选的标记/标签双向同步至标准 XMP（RAW 仅写 `.xmp` 伴随文件，原片从不改写）；星级筛选支持精确多选（含未打星），如同时勾选 4★ 与 5★
- 标签：选片时随时新建标签并打在照片上（比如一场活动里每个人一个标签），一张照片可以带多个；可以只看带某几个标签的照片；导出时每个标签一个文件夹，文件按标签名重命名，带多个标签的照片每个文件夹里各有一份
- 100% 查看、眼部特写（人眼，以及猫、狗、鸟、马、羊、牛等动物的眼睛）、对焦点显示（尼康、佳能、索尼、富士、松下、宾得、理光）
- 2 / 3 / 4 张并排对比，每一格可单独换照片、单独翻页，也能在连拍里任选几帧；缩放和平移可同步；列表里选中几张可直接对比
- 构图线、水平仪（相机记录的倾斜和俯仰）、裁剪预览（可输入任意比例，可按水平仪一键拉直；确认后导出时生效）
- 直方图，以及画面上的过曝 / 欠曝警告
- 进度按文件夹自动保存，下次打开接着选；选中、排除、标签、滤镜、裁剪、旋转和自定义顺序还会另存一份到照片旁边的 `.sift.json`，在另一台电脑上打开同一个文件夹（NAS、同步盘、移动硬盘）也能接着选，两台电脑同时开着也会互相跟上（可在“设置 → 通用”里关掉）

**滤镜**

- 导入 `.cube`、`.3dl`、HaldCLUT `.png`、松下 `.vlt` 和尼康 `.NP3`
- 有 RAW 的照片从 RAW 渲染，不会叠在机内风格上
- 滤镜对比墙、批量套用、把照片里的云创 / 自定义配方存成 NP3
- 套了滤镜或裁剪的照片导出为渲染后的 JPEG，其余原样复制

**其他**

- 导出：复制 / 重命名、按标签分文件夹、按文件名找回 RAW、带参数的相框；选中几张后可以只导出选中的
- 在原文件夹里按网格顺序批量重命名照片（桌面版）：RAW+JPG、XMP 等附属文件和实况照片的视频一起改名，标记、标签、滤镜跟着照片走，可以撤销
- 水印：文字（自动填入年份、作者、版权、相机参数等）或图片 Logo（PNG、JPG、SVG 等，可去掉纯色背景）；九宫格位置或在预览上拖到任意处，平铺、倾斜、自动黑白、阴影；可存多个水印随时切换
- 局域网传输：手机扫码下载原片或把照片发回电脑
- 快捷键按左手放键盘、右手握鼠标来排，全部可改（设置 → 快捷键）；按 `` ` `` 看键位图
- 看图时滚轮可以设成缩放、切换照片或移动画面，双击照片可以设成放大或返回列表（设置 → 通用）
- 应用内更新：官方 macOS / Windows 安装包在后台检查并下载新版本，只下载变了的部分，重启或退出时装好

**看图**

- 可以当作系统的看图软件：安装后 Sift 出现在照片的“打开方式”里（JPG、PNG、WebP、GIF、BMP、TIFF、HEIF 和各家 RAW），也可以设成默认程序；双击一张照片直接在大图里打开它，左右翻看同一文件夹里的其他照片，按 Esc 回到这个文件夹的网格。Sift 已经开着时，新打开的照片在原窗口里显示
- “打开照片…”（`⌘O` / `Ctrl+O`）和把一张照片拖进窗口，效果一样
- 比窗口小的图片按原始尺寸显示，不再放大糊掉（设置里可以改回放大铺满）；PNG、WebP、GIF、BMP 直接显示原文件，透明部分显示为棋盘格，GIF 会动；放大到 200% 以上时像素清清楚楚
- `=` / `-` 逐级放大、缩小（25%、50%、75%、100%……），`⌘0` / `Ctrl+0` 适合窗口，`Home` / `End` 跳到第一张 / 最后一张；放大后翻页保持同样的比例和位置，回到适合窗口才恢复
- 幻灯片放映（`P`）：全屏、隐藏界面，每张停留 2–10 秒，放完从头再来；按 Esc 停止
- `⌘C` / `Ctrl+C` 把图片拷贝到剪贴板，可以直接粘贴进聊天软件或文档；信息栏显示照片所在的位置，点一下在访达或资源管理器里显示
- 窗口标题显示正在看的文件名；Windows 上 `F11` 全屏

<details>
<summary><b>常用快捷键</b></summary>

- `A` / `D` 或 `←` / `→`：上一张 / 下一张
- `W` / `S` 或 `↑` / `↓`：上一组 / 下一组（连拍、像素偏移）
- `F` / `X`：选中 / 排除（再按一次取消）；`Shift+F`：取消标记
- `0`–`5`：星级
- `T`：标签；`Shift+1`–`Shift+9`：打上 / 去掉第 1–9 个标签
- `Z`：100% / 适合窗口
- `E`：眼部特写
- `Q`：对焦点（关掉后一直关着，再按一次才显示）
- `V`：原片（无滤镜）；`Shift+V`：滤镜对比墙
- `⌘A` / `⌘D`：上一个 / 下一个滤镜（Windows 为 Ctrl）
- `B`：过曝 / 欠曝警告
- `L`：水平仪
- `G` / `Shift+G`：下一种 / 上一种构图线；`Alt+G`：旋转构图线
- `R`：裁剪预览；`Alt+A` / `Alt+D`：向左 / 向右旋转 90°
- `C`：对比（列表里选中 2–4 张时直接对比它们）；`Shift+C`：对比张数；`Shift+Tab`：切换到下一格；`Alt+C`：同步缩放
- `Tab`：信息栏 / 图库快速检查器
- `⌘E`：用外部软件编辑；`⌘R`：刷新文件夹（Windows 为 Ctrl）
- `空格`：隐藏界面
- `=` / `-`：放大 / 缩小；`⌘0`：适合窗口；`Home` / `End`：第一张 / 最后一张
- `P`：幻灯片放映
- `⌘C`：拷贝图片；`⌘O`：打开照片（Windows 为 Ctrl）
- `⌘K`：全局命令面板；`⌘F`：搜索文件名；`⌘\`：折叠 / 展开侧边栏；`⌘,`：打开 / 关闭设置（Windows 为 Ctrl）
- `` ` ``：键位图

</details>

## 支持的格式

| 类型 | 格式 |
| --- | --- |
| 图片 | JPEG、HEIF（`.heic`、`.heif`、`.hif`）、AVIF（`.avif`）、JPEG XL（`.jxl`）、PNG、WebP、BMP、GIF、TIFF |
| RAW | CR3（含 HDR PQ HEVC）、CR2、NEF、NRW、ARW、ARQ、SR2、SRF、DNG、RAF、ORF、RW2、RWL、PEF、3FR、FFF、IIQ、ERF、SRW、X3F、GPR、CRM |
| 对焦点 | 尼康（Z 无反与单反相位对焦）、佳能、索尼、富士、奥林巴斯 / OM System、松下（含徕卡 D-Lux、C-Lux、V-Lux 等松下代工机型）、宾得、理光 GR |
| 滤镜 | `.cube`、`.3dl`、HaldCLUT `.png`、松下 `.vlt`、尼康 `.NP3` |
| 旁车与动态 | `.xmp`、尼康 `.nksc`、Capture One `.cos`、DxO `.dop`；Apple Live Photo 与 Android / Samsung Motion Photos |

尼康 High Efficiency（HE / HE\*）NEF 的“无滤镜原片”在 Apple 平台用系统解码器；Windows 和 Android 自带的解码器读不了这种文件，仍可用内嵌预览选片。

HEIF（手机的 HEIC、相机的 HIF）与 AVIF 在 Apple 平台用系统解码，Windows 和 Android 用内置的解码器。广色域照片转成 sRGB 显示。

HDR：带增益图的 JPG、HEIC（iPhone、安卓手机，跨平台支持 ISO 21496-1 与 Apple 增益图）、相机的 HDR HEIF / Canon CR3 HDR PQ 与 HDR JPEG XL 在列表里有“HDR”角标，可以只看 HDR 照片；在支持 HDR 的屏幕上按 HDR 亮度显示（macOS 26 起；Windows 需要 WebView2 116 或更新），设置里可以关掉。导出时保留 HDR：复制、去掉拍摄信息和旋转不重新压缩，裁剪、缩小、加水印后导出带增益图的 JPG。缩略图、直方图和滤镜按普通照片处理。

色彩：照片按自己带的色彩配置文件读取，没有配置文件的按相机记下的色彩空间读取（相机设成 Adobe RGB 时会写进 EXIF 或厂商信息），再统一转成 sRGB，所以缩略图、滤镜、直方图和导出的照片颜色一致。

## 构建

Sift 由 Rust 核心、Tauri 2 外壳和 React/TypeScript 界面组成。需要 Rust（stable）、Node 22、pnpm。

```bash
pnpm install
```

```bash
pnpm tauri dev
```

```bash
pnpm tauri build
```

- macOS 安装包在 `target/release/bundle/dmg/`，Windows 在 `target/release/bundle/nsis/`
- 每次推送和 pull request，GitHub Actions 都会构建一个 Windows 测试安装包，在该次运行的 Artifacts 里下载
- 正式版本由推送 `v*` 标签触发构建，流程见 [CONTRIBUTING.md](CONTRIBUTING.md#发版)
- iOS / Android 的命令见 [AGENTS.md](AGENTS.md)

## 开发

```bash
cargo test -p sift-core
```

```bash
cargo clippy --workspace
```

```bash
pnpm typecheck
```

目录：

- `crates/sift-core`：不依赖界面的核心。容器解析、内嵌预览、EXIF、对焦点、星级、人脸与动物检测、RAW 显影、滤镜、尼康引擎、直方图、导出
- `src-tauri`：命令、`sift://` 图片协议、局域网传输
- `src`：界面。状态在 `lib/store.ts`，文案在 `lib/i18n.ts`（中 / 英）

检查单个文件、无窗口截图检查界面的方法，以及容易踩的坑，都写在 [AGENTS.md](AGENTS.md)。这页的截图和动图怎么生成见 [docs/readme](docs/readme/README.md)，接下来打算做的功能记在 [docs/roadmap.md](docs/roadmap.md)。参与贡献请看 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 致谢

Sift 起源于 [Anicrop Studio](https://github.com/R4ksh4/AnicropStudio)（R4ksh4，Apache-2.0）——一个为漫展返图打造的 Windows 选片工作台。Sift 用 Rust 和 TypeScript 重写了它，带到 macOS、Windows、iOS 和 Android 上；眼部特写、原厂对焦点、文件内打星、按选片找回 RAW、对比、构图线、参数相框这些功能和思路都来自 Anicrop Studio。

- [Anicrop Studio](https://github.com/R4ksh4/AnicropStudio)：Sift 的起点，作者 R4ksh4 及其贡献者（Apache-2.0）
- [rawler / dnglab](https://github.com/dnglab/dnglab)：RAW 显影（LGPL-2.1）
- [heifer](https://github.com/HarpeLm/Heifer)：在 Windows 和 Android 上解码 HEIF（MIT / Apache-2.0）
- [still265](https://github.com/LegeApp/bpg-rs)：在 Windows 上把实况照片的静态照片编码成 HEIF（GPL-2.0-or-later，含译自 x265 的代码）
- [tract](https://github.com/sonos/tract)：在本机运行识别模型
- [Tauri](https://tauri.app)、[React](https://react.dev)、[zustand](https://github.com/pmndrs/zustand)
- [raw.pixls.us](https://raw.pixls.us)：测试用样张
- 本页截图里的动物照片来自 Wikimedia Commons，均为 CC0，作者见 [docs/readme](docs/readme/README.md#照片来源)
- 识别模型与字体见下方

## 许可

Sift 以 [GPL-3.0-or-later](LICENSE) 许可开源：可以自由使用、修改和再分发，但分发修改版或基于 Sift 的作品时，必须同样以 GPL-3.0 开源并提供完整源码。版权、来源声明和附加许可见 [NOTICE](NOTICE)，第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；每个 Release 附带全部 Rust 依赖的许可全文 `THIRD-PARTY-LICENSES.html`。

Anicrop Studio 采用 Apache-2.0，Apache-2.0 允许其衍生作品以 GPL-3.0 分发；所用依赖（含 LGPL-2.1 的 rawler、MPL-2.0 的若干 crate）都与 GPL-3.0 兼容。

尼康 SDK 归尼康所有，经尼康授权内置在官方安装包里，不适用 GPL，使用条款见 [NIKON_SDK_TERMS.md](NIKON_SDK_TERMS.md)；驱动它的 `sift-nikon` 程序因尼康许可的保密条款无法公开源码，是一个独立的可执行文件，Sift 通过本机套接字和它通信。NOTICE 里按 GPL-3.0 第 7 条附加了一条许可，允许这样组合分发。Nikon、Canon、Sony、Fujifilm 等是各自所有者的商标，Sift 与这些公司没有关联。

随应用分发的识别模型与字体（在 `crates/sift-core/assets`）：

- YuNet 人脸检测（OpenCV Zoo，MIT）
- YOLOX-Tiny 物体检测（Megvii，Apache-2.0），用来找动物
- RTMPose-m AP-10K 动物关键点（OpenMMLab MMPose，Apache-2.0；AP-10K 数据集为 CC BY 4.0），用来找动物的眼睛
- Inter 字体（SIL OFL 1.1），用于参数相框
