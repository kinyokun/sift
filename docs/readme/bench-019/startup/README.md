# Sift 0.19.0 · 从启动到首屏 / Launch to first grid

**中位数 2.01 秒。** 2026-12-21，Apple M4（10 核）、16 GB、macOS 27.2.1、USB 外接 SSD（APFS），[Sift 0.19.0 正式版](https://github.com/kinyokun/sift/releases/tag/v0.19.0)。从发起进程启动到首屏 20 格缩略图稳定显示，包含底部部分可见的一行。测的是首屏，不代表全部 1,000 个文件加载完毕。

**Median 2.01 s.** Measured on a 10-core Apple M4 with 16 GB of memory, macOS 27.2.1 and an external USB SSD (APFS). The clock starts immediately before launching the shipping app and stops at the first stable frame of all 20 visible thumbnails, including a partially visible bottom row. Remaining files can still be loading.

| 轮次 / Run | 前帧 / Prior (ms) | 首屏稳定 / Ready (ms) | 两帧间隔 / Gap (ms) | 帧数 / Frames |
| --- | ---: | ---: | ---: | ---: |
| 1 | 1952.427 | 1969.429 | 17.002 | 312 |
| 2 | 2020.425 | 2037.749 | 17.324 | 317 |
| 3 | 1989.125 | 2011.161 | 22.036 | 314 |

[逐帧数据 / Frame log](frames.csv) · [采集脚本 / Recorder](measure.swift) · [统计脚本 / Reducer](summarize.py) · [样片顺序、大小与校验值 / Sample manifest](samples.json)

[同一测试目录的独立窗口截图 / Separate capture of the same folder](library.webp)

## 测量条件 / Method

- 16 张公开 JPEG 按下表顺序循环，使用 APFS `clonefile` 生成 1,000 个独立文件名（共 5,419,440,162 字节，可能共享数据块）。先预热一轮，不计入结果。每次启动使用全新的 Sift 缓存，未清空系统文件缓存。不同照片、机器、网络盘或冷启动条件下的结果可能不同。
- ScreenCaptureKit 仅采集本轮新进程的 1320 × 860 pt 窗口，目标 60 帧/秒。对照每轮末帧，5 列 4 行中每格中央 96 × 68 pt 区域（保留默认提示栏，最下行采样区上移到窗口内）各取 24 × 17 个像素。RGB 通道平均绝对差不超过 4/255 算该格就绪。计时包含缩略图淡入。根据合成帧时间戳，取首次 20 格都就绪且持续到采集结束的帧。上表给出过渡处实际采样间隔，毫秒小数只供核算。
- The 1,000 files repeat 16 public JPEGs in order. APFS clones can share disk blocks. One warm-up was excluded. Every launch used a fresh application cache. The OS file cache was left intact. Results may differ for distinct scenes, network shares, hardware or cold file caches.
- ScreenCaptureKit sampled only the newly launched app’s 1320 × 860 pt window at a requested 60 fps. Each of the 5 × 4 cells contributed a 24 × 17 RGB sample covering 96 × 68 pt. The tips bar was visible. The bottom row was sampled within the window. A cell counted as ready once its mean absolute channel difference from the last frame was at most 4 on a 0–255 scale. We used the presentation timestamp of the first frame where all 20 stayed ready through the end of capture, including fade-in. Actual transition sampling gaps are shown above.

## 复核与复测 / Reproduce

在本目录执行 `python3 summarize.py` 即可从已发布的 943 帧数据复核中位数，无需照片或应用。要重新测量，请在 Apple 芯片 Mac 上准备 Python 3、Xcode 命令行工具和屏幕录制权限，窗口需要调整大小时还需要辅助功能权限。把下列文件放入同一目录，在同一 APFS 卷上指定一个尚不存在的输出目录。不要移动鼠标进入测试窗口。最后检查每轮的 `previous.png`、`ready.png`、`settled.png` 是否确实是无遮挡的 20 格布局。

Run `python3 summarize.py` here to check the median from all 943 recorded frames. For a new run, use Apple silicon, Python 3, Xcode command-line tools, Screen Recording access and, if resizing is necessary, Accessibility access. Put the 16 JPEGs in one directory and use a new output path on the same APFS volume. Keep the pointer outside the window. Inspect all three saved frames per run for layout and obstructions.

```sh
./run.sh /path/to/Sift.app /path/to/jpeg-sources /path/to/new-output
```

## 样片 / Credits

均为 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。动物照片来自 Wikimedia Commons，另四张用 ExifTool 从 [raw.pixls.us](https://raw.pixls.us/) 相机样片提取内嵌 JPEG（DNG 用 `-b -PreviewImage`，NEF 和 ARW 用 `-b -JpgFromRaw`）。测量副本移除了定位和设备序列号等元数据，源文件校验值可能因此不同。

All photographs are CC0. The four camera previews were extracted with ExifTool using the options above. The other images are from Wikimedia Commons. Stripping location and camera identifiers can change file hashes. A dash indicates no photographer was credited in the sample.

| # | 样片名 / Local name | 摄影 / Photographer | 原图或来源目录 / Source |
| --- | --- | --- | --- |
| 1 | `kingfisher-on-a-rock.jpg` | Drsssuresh1961 | [00A17 common kingfisher Adatt Kole](https://commons.wikimedia.org/wiki/File:00A17_common_kingfisher_Adatt_Kole.jpg) |
| 2 | `cat-portrait.jpg` | Marko Milivojevic (Pixnio) | [Domestic shorthair cat portrait in grass](https://commons.wikimedia.org/wiki/File:Domestic_shorthair_cat_portrait_in_grass.jpg) |
| 3 | `cross-fox.jpg` | Yuan Zhuang | [Cross fox in Lewis 2](https://commons.wikimedia.org/wiki/File:Cross_fox_in_Lewis_2.jpg) |
| 4 | `DSC02429.jpg` | — | [DSC02429.ARW](https://raw.pixls.us/data/Sony/ILCE-7CM2/) |
| 5 | `squirrel.jpg` | Tfbybyhf | [Squirrel on a Branch](https://commons.wikimedia.org/wiki/File:Squirrel_on_a_Branch.jpg) |
| 6 | `kingfisher-on-a-branch.jpg` | Frank-2.0 | [Eisvogel kingfisher](https://commons.wikimedia.org/wiki/File:Eisvogel_kingfisher.jpg) |
| 7 | `tabby-on-the-porch.jpg` | W.carter | [Young tabby cat keeping watch](https://commons.wikimedia.org/wiki/File:Young_tabby_cat_keeping_watch.jpg) |
| 8 | `white-throated-kingfisher.jpg` | Drsssuresh1961 | [White-throated kingfisher image 6](https://commons.wikimedia.org/wiki/File:White-throated_kingfisher_image_6.jpg) |
| 9 | `DSC_0040.jpg` | Jonathan Hrovath | [DSC_0040.NEF](https://raw.pixls.us/data/Nikon/Z%20f/) |
| 10 | `DSC0070.jpg` | I.S. | [_DSC0070.nef](https://raw.pixls.us/data/Nikon/Z%20fc/) |
| 11 | `pony.jpg` | Cultureel Gelderland | [A domestic horse in Bemmel, Netherlands](https://commons.wikimedia.org/wiki/File:A_domestic_horse_in_Bemmel,_Netherlands.jpg) |
| 12 | `cat-in-the-sun.jpg` | photos-public-domain.com | [Cat Bathing in Sunbeam](https://commons.wikimedia.org/wiki/File:Cat_Bathing_in_Sunbeam.jpg) |
| 13 | `pied-kingfisher-00P3.jpg` | Drsssuresh1961 | [00P3 Pied kingfisher](https://commons.wikimedia.org/wiki/File:00P3_Pied_kingfisher.jpg) |
| 14 | `boxer.jpg` | Mostafa Meraji | [Boxer dog in iran](https://commons.wikimedia.org/wiki/File:Boxer_dog_in_iran.jpg) |
| 15 | `pied-kingfisher-catch.jpg` | Apj naturography | [Pied kingfisher (Ceryle rudis) with a catch](https://commons.wikimedia.org/wiki/File:Pied_kingfisher_%28Ceryle_rudis%29_with_a_catch.jpg) |
| 16 | `IMG_1361.jpg` | — | [IMG_1361.DNG](https://raw.pixls.us/data/Apple/iPhone%2012%20Pro/) |
