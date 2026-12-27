// Turns the HTML pages of make.ts into files that look like real ones: a PDF with a text layer, a scan, a phone photo or a screenshot.
// Started by make.ts, which passes the list of jobs as a JSON file. Uses only frameworks of macOS.
import AppKit
import CoreImage.CIFilterBuiltins
import UniformTypeIdentifiers
import WebKit

struct Job: Decodable {
  let kind: String  // pdf | scan | photo | image
  let html: String  // one or more <section class="page">, each `width` x `height` CSS pixels
  let out: String
  let width: Double
  let height: Double
  let pages: Int
  var password: String?
  // scan: degrees of rotation, blur in pixels, 0...1 how much of the ink is left; photo: degrees
  var angle: Double?
  var blur: Double?
  var ink: Double?
  var table: String?  // photo: wood | stone
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

let ci = CIContext(options: [.useSoftwareRenderer: false])
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!

// MARK: HTML -> PDF pages

@MainActor final class Browser: NSObject, WKNavigationDelegate {
  private var loaded: CheckedContinuation<Void, Never>?
  /// One PDF per page, still in CSS pixels.
  func pages(of job: Job) async throws -> [CGPDFPage] {
    let setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    let view = WKWebView(frame: CGRect(x: 0, y: 0, width: job.width, height: job.height * Double(job.pages)), configuration: setup)
    view.navigationDelegate = self
    await withCheckedContinuation { c in
      loaded = c
      view.loadHTMLString(job.html, baseURL: nil)
    }
    var out: [CGPDFPage] = []
    for i in 0..<job.pages {
      let c = WKPDFConfiguration()
      c.rect = CGRect(x: 0, y: job.height * Double(i), width: job.width, height: job.height)
      let data = try await view.pdf(configuration: c)
      guard let doc = CGPDFDocument(CGDataProvider(data: data as CFData)!), let page = doc.page(at: 1) else { fail("no page: \(job.out)") }
      out.append(page)
    }
    return out
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loaded?.resume()
    loaded = nil
  }
}

/// The program that made a PDF is written as `macOS Version ... Quartz PDFContext`. That says which Mac it was, so it is blanked (same length: the offsets in the file stay right).
func withoutProducer(_ data: Data) -> Data {
  var d = data
  if let start = d.range(of: Data("/Producer (".utf8)), let end = d.range(of: Data(")\n".utf8), in: start.upperBound..<d.endIndex) ?? d.range(of: Data(") /".utf8), in: start.upperBound..<d.endIndex) {
    d.replaceSubrange(start.upperBound..<end.lowerBound, with: Data(repeating: 0x20, count: end.lowerBound - start.upperBound))
  }
  return d
}

func writePDF(_ job: Job, draw: [(CGContext, CGRect) -> Void]) throws {
  let data = NSMutableData()
  var box = CGRect(x: 0, y: 0, width: job.width * 0.75, height: job.height * 0.75)  // 96 CSS pixels = 72 points
  var info: [CFString: Any] = [:]
  if let p = job.password { info = [kCGPDFContextUserPassword: p, kCGPDFContextOwnerPassword: p, kCGPDFContextEncryptionKeyLength: 128] }
  guard let ctx = CGContext(consumer: CGDataConsumer(data: data)!, mediaBox: &box, info as CFDictionary) else { fail("no PDF context") }
  for page in draw {
    ctx.beginPDFPage(nil)
    page(ctx, box)
    ctx.endPDFPage()
  }
  ctx.closePDF()
  try withoutProducer(data as Data).write(to: URL(fileURLWithPath: job.out))
}

// MARK: Pictures

func raster(_ page: CGPDFPage, _ job: Job, scale: Double) -> CIImage {
  let w = Int(job.width * scale), h = Int(job.height * scale)
  let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.setFillColor(.white)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.scaleBy(x: scale, y: scale)
  ctx.drawPDFPage(page)
  return CIImage(cgImage: ctx.makeImage()!)
}

/// Grey noise around the middle grey: `size` pixels per grain, `amount` 0...1.
func noise(_ size: CGSize, _ amount: Double, in rect: CGRect, seed: Double = 0) -> CIImage {
  let f = CIFilter.colorMatrix()
  let part = CGRect(x: 0, y: 0, width: rect.width / size.width + 4, height: rect.height / size.height + 4)
  f.inputImage = CIFilter.randomGenerator().outputImage!.transformed(by: CGAffineTransform(translationX: -seed, y: -seed)).settingAlphaOne(in: part)  // its transparency is random too
  f.rVector = CIVector(x: amount, y: 0, z: 0, w: 0)
  f.gVector = CIVector(x: amount, y: 0, z: 0, w: 0)
  f.bVector = CIVector(x: amount, y: 0, z: 0, w: 0)
  f.aVector = CIVector(x: 0, y: 0, z: 0, w: 0)
  let m = 0.5 - amount / 2
  f.biasVector = CIVector(x: m, y: m, z: m, w: 1)
  return f.outputImage!.cropped(to: part).samplingLinear().transformed(by: CGAffineTransform(scaleX: size.width, y: size.height)).cropped(to: rect)
}
extension CIImage {
  func blur(_ r: Double) -> CIImage { r > 0 ? clampedToExtent().applyingGaussianBlur(sigma: r).cropped(to: extent) : self }
  func softLight(_ over: CIImage) -> CIImage { over.applyingFilter("CISoftLightBlendMode", parameters: [kCIInputBackgroundImageKey: self]).cropped(to: extent) }
  func multiply(_ over: CIImage) -> CIImage { over.applyingFilter("CIMultiplyBlendMode", parameters: [kCIInputBackgroundImageKey: self]).cropped(to: extent) }
}
func gradient(_ rect: CGRect, from: CGPoint, _ a: Double, to: CGPoint, _ b: Double) -> CIImage {
  let g = CIFilter.linearGradient()
  g.point0 = CGPoint(x: rect.width * from.x, y: rect.height * from.y)
  g.point1 = CGPoint(x: rect.width * to.x, y: rect.height * to.y)
  g.color0 = CIColor(red: a, green: a, blue: a)
  g.color1 = CIColor(red: b, green: b, blue: b)
  return g.outputImage!.cropped(to: rect)
}

/// A page from a flatbed scanner: slightly turned, grey paper, some dirt, the dark edge of the lid.
func scanned(_ page: CGPDFPage, _ job: Job) -> CGImage {
  let scale = 1.55  // about 150 dpi
  let sheet = raster(page, job, scale: scale), rect = sheet.extent
  let left = job.ink ?? 1
  var i = sheet.applyingFilter("CIPhotoEffectMono")
    .applyingFilter("CIColorMatrix", parameters: [
      "inputRVector": CIVector(x: 0.86 * left, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: 0.86 * left, z: 0, w: 0),
      "inputBVector": CIVector(x: 0, y: 0, z: 0.86 * left, w: 0), "inputBiasVector": CIVector(x: 0.95 - 0.86 * left, y: 0.95 - 0.86 * left, z: 0.945 - 0.86 * left, w: 0),
    ])
  let turn = CGAffineTransform(translationX: rect.midX, y: rect.midY).rotated(by: (job.angle ?? 0) * .pi / 180).translatedBy(x: -rect.midX, y: -rect.midY)
  i = i.transformed(by: turn, highQualityDownsample: true).composited(over: CIImage(color: CIColor(red: 0.80, green: 0.80, blue: 0.79)).cropped(to: rect)).cropped(to: rect)
  i = i.blur(job.blur ?? 0.7)
  i = i.softLight(noise(CGSize(width: 420, height: 300), 0.18, in: rect, seed: 31)).softLight(noise(CGSize(width: 1.4, height: 1.4), 0.16 + 0.5 * (1 - left), in: rect))
  i = i.multiply(gradient(rect, from: CGPoint(x: 0, y: 0.5), 0.72, to: CGPoint(x: 0.035, y: 0.5), 1))
  return ci.createCGImage(i, from: rect)!
}

/// A page lying on a table, taken with a phone from above.
func photographed(_ page: CGPDFPage, _ job: Job) -> CGImage {
  let rect = CGRect(x: 0, y: 0, width: 1890, height: 2520)
  let scale = min(1500 / job.width, 2250 / job.height), w = job.width * scale, h = job.height * scale
  var paper = raster(page, job, scale: scale)
  // folds and waves in the paper
  paper = paper.softLight(noise(CGSize(width: 260, height: 190), 0.42, in: paper.extent, seed: 12).blur(40))
  paper = paper.multiply(gradient(paper.extent, from: CGPoint(x: 0.5, y: 0.497), 0.93, to: CGPoint(x: 0.5, y: 0.52), 1))
  paper = paper.applyingFilter("CIColorMatrix", parameters: ["inputRVector": CIVector(x: 0.93, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: 0.91, z: 0, w: 0), "inputBVector": CIVector(x: 0, y: 0, z: 0.86, w: 0), "inputBiasVector": CIVector(x: 0.03, y: 0.03, z: 0.03, w: 0)])
  // the camera is not quite above it
  let cx = rect.midX, cy = rect.midY, a = (job.angle ?? 0) * .pi / 180
  func corner(_ x: Double, _ y: Double) -> CIVector {
    let near = 1 - 0.045 * y  // smaller towards the top
    let px = x * w / 2 * near, py = y * h / 2 * 0.985
    return CIVector(x: cx + px * cos(a) - py * sin(a), y: cy + px * sin(a) + py * cos(a))
  }
  let view: [String: Any] = ["inputTopLeft": corner(-1, 1), "inputTopRight": corner(1.01, 1), "inputBottomRight": corner(1, -1.005), "inputBottomLeft": corner(-1.005, -1)]
  let laid = paper.applyingFilter("CIPerspectiveTransform", parameters: view)
  let shape = CIImage(color: CIColor(red: 0, green: 0, blue: 0, alpha: 0.62)).cropped(to: paper.extent).applyingFilter("CIPerspectiveTransform", parameters: view)
  let shadow = shape.transformed(by: CGAffineTransform(translationX: 16, y: -20)).applyingGaussianBlur(sigma: 20)

  let stone = job.table == "stone"
  let grain = stone ? noise(CGSize(width: 5, height: 5), 0.5, in: rect).blur(1.5) : noise(CGSize(width: 900, height: 7), 0.75, in: rect, seed: 77).blur(1.2)
  var table = grain.applyingFilter("CIFalseColor", parameters: [
    "inputColor0": stone ? CIColor(red: 0.30, green: 0.31, blue: 0.33) : CIColor(red: 0.27, green: 0.16, blue: 0.09),
    "inputColor1": stone ? CIColor(red: 0.62, green: 0.62, blue: 0.61) : CIColor(red: 0.66, green: 0.46, blue: 0.29),
  ])
  if !stone {
    table = table.softLight(noise(CGSize(width: 1400, height: 60), 0.5, in: rect, seed: 5).blur(8))
    for y in [310.0, 1015, 1725, 2410] {  // gaps between the boards
      table = CIImage(color: CIColor(red: 0.10, green: 0.06, blue: 0.03, alpha: 0.85)).cropped(to: CGRect(x: 0, y: y, width: rect.width, height: 7)).applyingGaussianBlur(sigma: 1.6).composited(over: table).cropped(to: rect)
    }
  }
  var i = laid.composited(over: shadow.composited(over: table)).cropped(to: rect)
  i = i.multiply(gradient(rect, from: CGPoint(x: 0.1, y: 1), 1, to: CGPoint(x: 1, y: 0), 0.70))  // window at the top left
  i = i.blur(0.9).softLight(noise(CGSize(width: 1.6, height: 1.6), 0.10, in: rect, seed: 3))
  return ci.createCGImage(i, from: rect)!
}

/// Without any EXIF data.
func write(_ image: CGImage, to path: String, quality: Double) {
  let url = URL(fileURLWithPath: path), ext = url.pathExtension.lowercased()
  let type: UTType = ext == "heic" ? .heic : ext == "png" ? .png : .jpeg
  guard let d = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil) else { fail("cannot write \(path)") }
  CGImageDestinationAddImage(d, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  guard CGImageDestinationFinalize(d) else { fail("cannot write \(path)") }
}
func jpeg(_ image: CGImage, _ quality: Double) -> CGImage {
  let d = NSMutableData(), dest = CGImageDestinationCreateWithData(d, UTType.jpeg.identifier as CFString, 1, nil)!
  let gray = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  gray.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
  CGImageDestinationAddImage(dest, gray.makeImage()!, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  CGImageDestinationFinalize(dest)
  return CGImage(jpegDataProviderSource: CGDataProvider(data: d)!, decode: nil, shouldInterpolate: true, intent: .defaultIntent)!  // goes into the PDF as it is
}

guard CommandLine.arguments.count == 2, let list = FileManager.default.contents(atPath: CommandLine.arguments[1]) else { fail("usage: render <jobs.json>") }
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
Task { @MainActor in
  do {
    let browser = Browser()
    for job in try JSONDecoder().decode([Job].self, from: list) {
      let pages = try await browser.pages(of: job)
      switch job.kind {
      case "pdf":
        try writePDF(job, draw: pages.map { page in { ctx, _ in ctx.scaleBy(x: 0.75, y: 0.75); ctx.drawPDFPage(page) } })
      case "scan":
        try writePDF(job, draw: pages.map { page in { ctx, box in ctx.draw(jpeg(scanned(page, job), 0.42), in: box) } })
      case "photo":
        write(photographed(pages[0], job), to: job.out, quality: 0.55)
      case "image":
        write(ci.createCGImage(raster(pages[0], job, scale: 2), from: CGRect(x: 0, y: 0, width: job.width * 2, height: job.height * 2))!, to: job.out, quality: 0.8)
      default: fail("unknown kind \(job.kind)")
      }
      print(URL(fileURLWithPath: job.out).lastPathComponent)
    }
    exit(0)
  } catch { fail("\(error)") }
}
app.run()
