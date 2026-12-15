# Sift 0.16.0 · RAW 读取实测 / RAW benchmark

2026-12-15，Apple M4、16 GB 内存、macOS 27.2.1。测试使用 [v0.16.0](https://github.com/kinyokun/sift/tree/v0.16.0) 的 `sift-core`、Rust 1.98.0、默认功能和仓库的 release 配置。样张位于本地 APFS 卷，每组先完整预热一次，不清除系统文件缓存。没有使用 Sift 的磁盘缩略图缓存。

| 操作 / Operation | 样张 / Files | 每张次数 / Runs per file | 中位数 / Median | P95 |
| --- | ---: | ---: | ---: | ---: |
| 读取元数据 / Read metadata | 78 | 5 | 0.049 ms | 0.192 ms |
| 取出最大预览 / Get largest preview | 78 | 5 | 0.30 ms | 30.99 ms |
| 生成最长边 512 px 的缩略图 / Make a 512 px thumbnail | 78 | 5 | 13.97 ms | 55.81 ms |

**为什么预览耗时差异这么大？** 71 张可以直接取出内嵌 JPEG，这一组的中位数为 0.274 ms。另有 6 张需要按相机记录的裁切范围重新编码，1 张 CR3 需要解码 HEVC。上表保留了全部 78 张的结果。最大预览的尺寸由相机决定，可能小于原片。计时到核心返回预览数据为止，界面解码、绘制和翻页另计。

**完整显影的开销**。预先从九种 RAW 格式各选一张，同组 9 张取预览的中位数为 0.168 ms，完整显影并编码为 JPEG 的中位数为 489.8 ms（每张测 3 次）。两种输出的尺寸和用途可能不同，不能把这个差距直接换算为翻页提速倍数。

The measurements cover one call at a time on a local APFS volume, with a warm OS file cache and no application rendition cache. The benchmark uses Sift 0.16.0, the locked dependencies, default features and the repository's release profile on an Apple M4 with 16 GB RAM, macOS 27.2.1 and Rust 1.98.0. Timings end when the core returns data, before the UI decodes or displays it. Of 78 RAW files, 71 used the embedded JPEG directly (median 0.274 ms), six needed a crop and re-encode, and one used HEVC. The table includes all three paths. On nine preselected files, one per RAW extension, getting a preview took a median of 0.168 ms. Full development to JPEG took 489.8 ms (three measured passes). The preview may have fewer pixels, so the ratio does not predict viewer speed.

## 复核 / Reproduce

- [逐次记录 / All timings](timings.tsv) · [统计结果 / Summary](summary.json) · [计时代码 / Harness](measure.rs) · [统计脚本 / Reducer](summarize.py)
- 样张来自 [raw.pixls.us](https://raw.pixls.us/) 的公开相机文件，使用项目的[样片脚本](../../../samples/fetch.sh)准备。下载站目录可能更新，请按逐次记录中的文件名核对输入。The sample server can change. Match the file names in the TSV to reproduce the same set.
- `metadata` → `meta::read`，`preview` → `preview::full`，`thumb512` → `preview::scaled(path, 512, 80)`，`develop` → `render::matched(path, 92)`。最后一项采用内置显影，失败时由系统引擎接手。The development path uses the bundled decoder, with system fallback on macOS.
- `us` 为微秒。每次计时后检查输出，记录元数据中是否有对焦信息或输出的 JPEG 尺寸。每个操作的第 0 轮为预热。先取每张照片的中位数，再统计照片间的中位数和最近秩 P95。Timings are in microseconds. Pass 0 warms each operation. JPEG header checks and logging happen outside the measured interval. The median and nearest-rank P95 are computed across per-file medians.

在仓库根目录运行。下方命令将指定版本的代码展开到临时目录，原始照片只读。Run from the repository root with the public sample set in `samples/`. The harness only reads the photos.

```sh
bench="$PWD/docs/readme/bench-016"
photos="$PWD/samples"
work="$(mktemp -d)"
git archive v0.16.0 | tar -x -C "$work"
cp "$bench/measure.rs" "$work/crates/sift-core/examples/measure.rs"
(
  cd "$work" &&
  cargo run --locked --release -p sift-core --example measure -- "$photos" > timings.tsv &&
  python3 "$bench/summarize.py" timings.tsv
)
```
