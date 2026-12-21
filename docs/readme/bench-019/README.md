# Sift 0.19.0 · RAW 读取实测 / RAW benchmark

[逐次计时 / Timings](timings.tsv) · [统计结果 / Summary](summary.json) · [计时程序 / Harness](../bench-016/measure.rs) · [统计脚本 / Reducer](../bench-016/summarize.py)

在 9 种 RAW 格式的 78 份样片上，Sift 核心取出最大预览的中位耗时为 **0.27 ms**，P95 为 **30.89 ms**。计时到核心返回数据为止，界面解码、绘制和翻页另计。

Across 78 RAW files in nine formats, Sift retrieved the largest preview in **0.27 ms** at the median and **30.89 ms** at P95. Timing ends when the core returns the data, before the viewer decodes and displays it.

| 操作 / Operation | 样片 / Files | 每张次数 / Runs per file | 中位数 / Median | P95 |
| --- | ---: | ---: | ---: | ---: |
| 读取元数据 / Read metadata | 78 | 5 | 0.042 ms | 0.180 ms |
| 取出最大预览 / Retrieve largest preview | 78 | 5 | 0.27 ms | 30.89 ms |
| 生成最长边 512 px 的缩略图 / Make a 512 px thumbnail | 78 | 5 | 13.72 ms | 55.60 ms |

71 张可直接读取内嵌 JPEG，中位耗时 0.254 ms。6 张需要按相机记录裁切并重新编码，中位耗时 30.63 ms。另 1 张 CR3 需要解码 HEVC，耗时 111.83 ms。上表包含这三种情况。

For 71 files, the core read the embedded JPEG directly (median 0.254 ms). Six required cropping and re-encoding (median 30.63 ms). One CR3 required HEVC decoding (111.83 ms). All three paths contribute to the table.

从每种格式各预选 1 张，在同一组 9 张上，取预览的中位耗时为 0.163 ms，完整显影并编码为 JPEG 为 490.3 ms（每张测 3 次）。预览的像素数取决于相机，两项耗时之比不能代表翻页提速倍数。

On nine preselected files, one per format, median preview retrieval took 0.163 ms. Full RAW development to JPEG took 490.3 ms (three runs per file). Camera previews can be smaller than the developed image, so the ratio does not predict viewer speed.

## 测试条件 / Conditions

2026-12-21 · [v0.19.0](https://github.com/kinyokun/sift/tree/v0.19.0) · Apple M4 · 16 GB · macOS 27.2.1 · USB 外接 SSD / external SSD (APFS) · Rust 1.98 · `sift-core` release · 默认功能 / default features

每项操作逐张执行，第 0 轮预热，不清空系统文件缓存，不使用应用的缩略图缓存。记录中 `us` 为微秒。剔除 243 条预热记录后，1,197 次正式计时均成功。先取每张照片的中位数，再计算照片间的中位数和最近秩 P95。输出检查和日志记录均在计时结束后进行。

The harness processes one file at a time. Pass 0 warms each operation. The OS file cache stays intact and the application thumbnail cache is unused. The `us` column records microseconds. Excluding 243 warm-ups leaves 1,197 successful trials. The reducer computes the median and nearest-rank P95 across per-file medians. Output checks and logging run outside the timed interval.

## 复核 / Reproduce

在仓库根目录运行以下命令即可复算统计结果，无需下载样片。Run from the repository root to verify the summary without downloading photos.

```sh
python3 docs/readme/bench-016/summarize.py docs/readme/bench-019/timings.tsv | diff -u docs/readme/bench-019/summary.json -
```

如需重新计时，请先用 [样片脚本](../../../samples/fetch.sh) 在 `samples/` 准备 [raw.pixls.us](https://raw.pixls.us/) 的公开样片。下载站的文件可能变化，请核对 TSV 中的 78 个文件名。以下离线构建需要本机已缓存锁定的 Rust 依赖。

To rerun the measurements, use the [sample script](../../../samples/fetch.sh) to populate `samples/` with public RAW files. Match the 78 file names in the TSV because the sample server can change. The offline build requires the locked Rust dependencies in the local Cargo cache.

```sh
(
  set -eu
  photos="$PWD/samples"
  work="$(mktemp -d)"
  git archive v0.19.0 | tar -x -C "$work"
  cd "$work"
  cp docs/readme/bench-016/measure.rs crates/sift-core/examples/measure.rs
  export CARGO_TARGET_DIR="$work/target"
  cargo build --release --locked --offline --example measure -p sift-core
  "$CARGO_TARGET_DIR/release/examples/measure" "$photos" > timings.tsv
  python3 docs/readme/bench-016/summarize.py timings.tsv > summary.json
  printf '%s\n' "$work"
)
```
