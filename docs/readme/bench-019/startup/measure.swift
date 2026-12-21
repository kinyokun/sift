import AppKit
import ApplicationServices
import CoreMedia
import Darwin
import Foundation
import ImageIO
import ScreenCaptureKit

// Sift 0.19.0 macOS. Capture exactly one window from a process launched by this program.
// Capture callback holds only 330x215 pixel samples. All comparison and disk I/O occur after capture.
let W = 1320
let H = 860
let w = 330
let h = 215
let tolerance = 4.0
let queue = DispatchQueue(label: "app.sift.firstscreen.capture", qos: .userInitiated)
func now() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
func sleepMS(_ ms: UInt64) async { try? await Task.sleep(nanoseconds: ms * 1_000_000) }
func fail(_ msg: String) -> NSError {
  NSError(domain: "Sift.firstscreen", code: 1, userInfo: [NSLocalizedDescriptionKey: msg])
}
struct Frame {
  let time: Double, receipt: Double, pixels: [UInt32]
  func save(_ dst: URL) throws {
    let data = pixels.withUnsafeBytes { Data($0) }
    let bits =
      CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    guard let provider = CGDataProvider(data: data as CFData),
      let im = CGImage(
        width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: bits),
        provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
      let out = CGImageDestinationCreateWithURL(dst as CFURL, "public.png" as CFString, 1, nil)
    else { throw fail("PNG setup") }
    CGImageDestinationAddImage(out, im, nil)
    guard CGImageDestinationFinalize(out) else { throw fail("PNG output") }
  }
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  var frames = [Frame]()
  var badTiming = false
  let start: Double
  init(_ t: Double) { start = t }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    fputs("capture stopped: \(error)\n", stderr)
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    guard type == .screen, sample.isValid, let buf = sample.imageBuffer,
      let rows = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let raw = rows.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete
    else { return }
    let t = sample.presentationTimeStamp.seconds - start
    let receipt = now() - start
    if !t.isFinite || t < 0 || t > receipt + 0.04 || receipt - t > 1 {
      badTiming = true
      return
    }
    guard CVPixelBufferGetWidth(buf) == w * 2, CVPixelBufferGetHeight(buf) == h * 2,
      CVPixelBufferGetPixelFormatType(buf) == kCVPixelFormatType_32BGRA
    else { return }
    guard CVPixelBufferLockBaseAddress(buf, .readOnly) == kCVReturnSuccess else { return }
    defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
    guard let raw = CVPixelBufferGetBaseAddress(buf) else { return }
    let base = raw.assumingMemoryBound(to: UInt32.self)
    let stride = CVPixelBufferGetBytesPerRow(buf) / 4
    var result = [UInt32](repeating: 0, count: w * h)
    for y in 0..<h {
      let b = (2 * y + 1) * stride
      for x in 0..<w { result[y * w + x] = base[b + x * 2 + 1] }
    }
    frames.append(Frame(time: t * 1000, receipt: receipt * 1000, pixels: result))
  }
}

func dimensions(_ window: SCWindow) -> Bool {
  abs(window.frame.size.width - Double(W)) <= 1 && abs(window.frame.size.height - Double(H)) <= 1
}
func matchWindow(_ p: Process) async throws -> SCWindow {
  let owner = p.processIdentifier
  for _ in 0..<1000 {
    guard p.isRunning else { throw fail("Sift exited before its window was visible") }
    let windows =
      (CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? [])
      .filter {
        guard $0[kCGWindowOwnerPID as String] as? Int32 == owner,
          $0[kCGWindowLayer as String] as? Int == 0,
          let bounds = $0[kCGWindowBounds as String] as? [String: NSNumber]
        else { return false }
        return (bounds["Width"]?.intValue ?? 0) > 600 && (bounds["Height"]?.intValue ?? 0) > 450
      }
    if !windows.isEmpty {
      let shareable = try await SCShareableContent.excludingDesktopWindows(
        true, onScreenWindowsOnly: true)
      let views = shareable.windows.filter {
        $0.owningApplication?.processID == owner
          && $0.owningApplication?.bundleIdentifier == "app.sift.culler"
          && $0.windowLayer == 0 && $0.frame.width > 600 && $0.frame.height > 450
      }
      if let target = views.max(by: {
        $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height
      }) {
        if dimensions(target) { return target }
        let app = AXUIElementCreateApplication(owner)
        var ref: CFTypeRef?
        if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &ref) == .success,
          let first = (ref as? [AXUIElement])?.first
        {
          var size = CGSize(width: W, height: H)
          _ = AXUIElementSetAttributeValue(
            first, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
          await sleepMS(30)
        }
      }
    }
    await sleepMS(15)
  }
  throw fail("did not find the new Sift process’s 1320x860 window")
}

// Library.tsx: 8+232pt sidebar, 14pt grid padding, 6pt gap, 184pt target, top bar 8+48pt and 36pt tips.
// Samples cover the central 96x68 pt of each visible image (including the clipped fourth row).
func patches() -> [[Int]] {
  let pitch = Double(W - 240 - 28 + 6) / 5
  var result = [[Int]]()
  for row in 0..<4 {
    for col in 0..<5 {
      let cx = Int((240 + 14 + Double(col) * pitch + (pitch - 6) * 0.5) / 4)
      let cy = min(h - 9, Int((8 + 48 + 36 + 14 + Double(row) * pitch + (pitch - 6) * 0.5) / 4))
      var offsets = [Int]()
      for y in (cy - 8)...(cy + 8) { for x in (cx - 12)..<(cx + 12) { offsets.append(y * w + x) } }
      result.append(offsets)
    }
  }
  return result
}
func mae(_ a: Frame, _ b: Frame, _ patch: [Int]) -> Double {
  var sum = 0
  for i in patch {
    let x = Int(a.pixels[i])
    let y = Int(b.pixels[i])
    sum += abs((x & 255) - (y & 255))
    sum += abs(((x >> 8) & 255) - ((y >> 8) & 255))
    sum += abs(((x >> 16) & 255) - ((y >> 16) & 255))
  }
  return Double(sum) / Double(3 * patch.count)
}
func contrast(_ frame: Frame, _ patch: [Int]) -> Double {
  var a = 0.0
  var b = 0.0
  for i in patch {
    let rgb = Int(frame.pixels[i])
    let colour = Double((rgb & 255) + ((rgb >> 8) & 255) + ((rgb >> 16) & 255)) / 3
    a += colour
    b += colour * colour
  }
  let n = Double(patch.count)
  return sqrt(max(0, b / n - (a / n) * (a / n)))
}
func audit(_ frames: [Frame], _ dir: URL, _ stoppedMS: Double, _ timingBad: Bool) throws {
  guard let ref = frames.last else { throw fail("no complete captured frame") }
  try ref.save(dir.appendingPathComponent("settled.png"))
  let cells = patches()
  let contrasts = cells.map { contrast(ref, $0) }
  let diff = frames.map { fr in cells.map { mae(fr, ref, $0) } }
  let numbers = diff.map { d in d.filter { $0 <= tolerance }.count }
  var text =
    "pts_ms,callback_ms,n_ready,max_mae," + (1...20).map { "tile_\($0)_mae" }.joined(separator: ",")
    + "\n"
  for i in frames.indices {
    let fr = frames[i]
    text += String(format: "%.3f,%.3f,%d,%.3f,", fr.time, fr.receipt, numbers[i], diff[i].max()!)
    text += diff[i].map { String(format: "%.3f", $0) }.joined(separator: ",") + "\n"
  }
  try text.write(to: dir.appendingPathComponent("frames.csv"), atomically: true, encoding: .utf8)
  let idx = (numbers.lastIndex(where: { $0 < 20 }) ?? -1) + 1
  let found = frames[idx]
  let prior = idx > 0 ? frames[idx - 1].time : 0
  try found.save(dir.appendingPathComponent("ready.png"))
  if idx > 0 { try frames[idx - 1].save(dir.appendingPathComponent("previous.png")) }
  var issues = [String]()
  if timingBad || zip(frames, frames.dropFirst()).contains(where: { $0.time > $1.time }) {
    issues.append("bad timestamp")
  }
  if idx == 0 || !numbers.contains(where: { $0 < 10 }) { issues.append("first transition missed") }
  if contrasts.min()! < 3.0 { issues.append("flat final image patch; inspect layout") }
  if stoppedMS - found.time < 650 { issues.append("less than 650ms to settle") }
  let metadata: [String: Any] = [
    "captureEndMs": stoppedMS, "frames": frames.count, "visibleCells": 20,
    "firstFrameMs": frames[0].time, "previousMs": prior, "readyMs": found.time,
    "frameGapMs": found.time - prior, "deliveryLagMs": found.receipt - found.time,
    "settledContrast": contrasts, "threshold": tolerance, "issues": issues,
  ]
  try JSONSerialization.data(withJSONObject: metadata, options: [.prettyPrinted, .sortedKeys])
    .write(to: dir.appendingPathComponent("result.json"))
  print(
    String(
      format: "%@ | %.1f < ready ≤ %.1f ms · Δ %.1f ms · min SD %.1f · %d frames · %@",
      dir.lastPathComponent, prior, found.time, found.time - prior, contrasts.min()!, frames.count,
      issues.isEmpty ? "OK" : issues.joined(separator: ", ")))
  if !issues.isEmpty { throw fail(issues.joined(separator: ", ")) }
}
@main struct Main {
  static func main() async {
    do {
      guard CommandLine.arguments.count == 4 else {
        throw fail("usage: ./firstscreen /path/to/Sift.app /path/to/JPEG-1000 /path/to/new-run")
      }
      let app = URL(fileURLWithPath: CommandLine.arguments[1])
      let album = URL(fileURLWithPath: CommandLine.arguments[2])
      let dir = URL(fileURLWithPath: CommandLine.arguments[3])
      guard Bundle(url: app)?.bundleIdentifier == "app.sift.culler",
        Bundle(url: app)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
          == "0.19.0"
      else { throw fail("expected Sift 0.19.0") }
      let fm = FileManager.default
      guard !fm.fileExists(atPath: dir.path) else {
        throw fail("output already exists; require a fresh HOME")
      }
      guard album.lastPathComponent == "JPEG-1000",
        try fm.contentsOfDirectory(atPath: album.path).filter({ $0.hasSuffix(".jpg") }).count
          == 1000
      else { throw fail("not the prepared 1,000-JPEG album") }
      guard CGPreflightScreenCaptureAccess() else {
        throw fail("Screen Recording access unavailable")
      }
      for subdir in [
        "Library/Preferences", "Library/Caches",
        "Library/Application Support/app.sift.culler/looks", "tmp",
      ] {
        try fm.createDirectory(
          at: dir.appendingPathComponent("home/" + subdir), withIntermediateDirectories: true)
      }
      let home = dir.appendingPathComponent("home")
      let logfile = dir.appendingPathComponent("sift.log")
      _ = fm.createFile(atPath: logfile.path, contents: nil)
      let log = try FileHandle(forWritingTo: logfile)
      let p = Process()
      p.executableURL = app.appendingPathComponent("Contents/MacOS/sift")
      p.arguments = [
        "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN", "-AppleInterfaceStyle", "Dark",
        album.path,
      ]
      var env = ProcessInfo.processInfo.environment
      env["HOME"] = home.path
      env["CFFIXED_USER_HOME"] = home.path
      env["TMPDIR"] = home.appendingPathComponent("tmp").path + "/"
      p.currentDirectoryURL = home
      p.environment = env
      p.standardInput = FileHandle.nullDevice
      p.standardOutput = log
      p.standardError = log
      // Initialize the ScreenCaptureKit service without opening any screen stream.
      _ = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
      let start = now()
      try p.run()
      defer { if p.isRunning { p.terminate() } }
      let target = try await matchWindow(p)
      let filter = SCContentFilter(desktopIndependentWindow: target)
      let cfg = SCStreamConfiguration()
      cfg.width = w * 2
      cfg.height = h * 2
      cfg.pixelFormat = kCVPixelFormatType_32BGRA
      cfg.ignoreShadowsSingleWindow = true
      cfg.showsCursor = false
      cfg.capturesAudio = false
      cfg.minimumFrameInterval = CMTime(value: 1, timescale: 60)
      cfg.queueDepth = 4
      let r = Recorder(start)
      let stream = SCStream(filter: filter, configuration: cfg, delegate: r)
      try stream.addStreamOutput(r, type: .screen, sampleHandlerQueue: queue)
      try await stream.startCapture()
      await sleepMS(5200)
      let stoppedMS = (now() - start) * 1000
      try await stream.stopCapture()
      let (frames, bad) = queue.sync { (r.frames, r.badTiming) }
      guard p.isRunning else { throw fail("Sift exited during capture") }
      if let running = NSRunningApplication(processIdentifier: p.processIdentifier) {
        _ = running.terminate()
      }
      try audit(frames, dir, stoppedMS, bad)
      for _ in 0..<30 where p.isRunning { await sleepMS(50) }
    } catch {
      fputs("firstscreen: \(error.localizedDescription)\n", stderr)
      exit(2)
    }
  }
}
