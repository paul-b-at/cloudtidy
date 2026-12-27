import Foundation
import CoreML
import Vision
import ImageIO
import PDFKit
import UniformTypeIdentifiers

/// `ocr --thorough <file>`: the second look at a document the model was unsure about. More pages, a second size, two more languages; slower, so never the default.
let thorough = CommandLine.arguments.dropFirst().first == "--thorough"
/// `ocr --picture <file>`: the first page or the image, drawn anew as a small PNG on stdout, for `cloudtidy open`. The browser never gets the document itself.
let small = CommandLine.arguments.dropFirst().first == "--picture"
let smallSize = 720
/// `ocr --photo <file>`: `yes` when the image, or every page of a PDF, is a photo and not a document, else `no`.
let photo = CommandLine.arguments.dropFirst().first == "--photo"
/// What Vision calls a page with something to read. A hint of it is enough: an ID card shows a person too.
let paper: Set<String> = ["document", "printed_page", "handwriting", "screenshot", "receipt", "newspaper", "magazine", "book", "calendar", "envelope", "checkbook", "passport", "credit_card",
 "ticket", "coupon", "diagram", "chart", "whiteboard", "chalkboard", "flipchart", "sticky_note"]
/// What it also says about drawings, floor plans, certificates and scribbled sheets: no proof of a photo.
let vague: Set<String> = ["art", "illustrations", "painting", "decoration", "frame", "material", "textile"]
/// On the processor: the graphics chip would need to ask the directory of users, which helpers/sandbox.sb does not allow.
func ask(_ request: VNImageBasedRequest, about image: CGImage) throws {
 for device in try request.supportedComputeStageDevices[.main] ?? [] { if case .cpu = device { request.setComputeDevice(device, for: .main) } }
 try VNImageRequestHandler(cgImage: image).perform([request])
}
/// How much of paper and how much of a subject (people, a landscape) Vision sees in the image.
func look(_ image: CGImage) throws -> (hint: Float, subject: Float) {
 let request = VNClassifyImageRequest()
 request.revision = VNClassifyImageRequestRevision2 // another one can have other labels
 try ask(request, about: image)
 var hint: Float = 0, subject: Float = 0
 for seen in request.results ?? [] {
  if paper.contains(seen.identifier) { hint = max(hint, seen.confidence) } else if !vague.contains(seen.identifier) { subject = max(subject, seen.confidence) }
 }
 return (hint, subject)
}
/// Vision has to recognize a subject: an unreadable sheet has no words either, but Vision sees nothing in it. If there is a sheet in the image, what is on it counts, not the people around it.
/// With a slight hint of paper (a note in the photo, the filter of a scanner app, but also an ID card) hardly anything may be readable.
/// Measured in docs/development.md; do not loosen the numbers for one file. `draw` makes the image with that many pixels on its long side.
func isPhoto(_ draw: (Int) -> CGImage?) throws -> Bool {
 guard let image = draw(smallSize) else { throw Step("cgimage") }
 var (hint, subject) = try look(image)
 guard subject >= 0.4, hint < 0.2 else { return false }
 let find = VNDetectDocumentSegmentationRequest()
 try ask(find, about: image)
 if let sheet = find.results?.first, sheet.confidence >= 0.5 {
  let box = sheet.boundingBox, width = CGFloat(image.width), height = CGFloat(image.height)
  guard let cut = image.cropping(to: CGRect(x: box.minX * width, y: (1 - box.maxY) * height, width: box.width * width, height: box.height * height).integral) else { return false }
  let inside = try look(cut)
  (hint, subject) = (max(hint, inside.hint), min(subject, inside.subject))
 }
 guard subject >= 0.4, hint < 0.2 else { return false }
 if hint < 0.1 { return true }
 guard let large = draw(2200) else { throw Step("cgimage") }
 return ink(try recognize(large)) < 40
}
/// Which size Vision reads better differs from page to page, in both directions, so --thorough also reads at twice the size and keeps the longer text.
let scales = thorough ? [1, 2] : [1]
func recognize(_ image: CGImage) throws -> String {
 let request = VNRecognizeTextRequest()
 request.recognitionLevel = .accurate
 request.recognitionLanguages = ["de-DE", "en-US"]
 if thorough { request.recognitionLanguages += ["it-IT", "fr-FR"]; request.automaticallyDetectsLanguage = true }
 try VNImageRequestHandler(cgImage: image).perform([request])
 return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}
/// A failed step: printed to stderr as `ocr_failed:<step>[:<code>]` — a fixed vocabulary plus numeric codes, never document content or paths.
struct Step: Error {
 let name: String; let code: String?
 init(_ name: String, _ error: Error? = nil) {
  self.name = name
  if let error = error { let e = error as NSError; code = "\(String(e.domain.filter { $0.isLetter || $0 == "." }.suffix(24))).\(e.code)" } else { code = nil }
 }
}
/// Below this many characters a PDF page has no usable text layer (scan, image-only export, a scanner app's watermark) and is OCR'd instead.
let minTextLayer = 30
/// The page as a picture that fits into `limit`, upright, on white. Not `page.thumbnail()`: that one asks the screen, which helpers/sandbox.sb
/// does not allow, and its result depends on the display.
func picture(_ page: PDFPage, limit: CGSize) -> CGImage? {
 let box = page.bounds(for: .mediaBox), sideways = page.rotation % 180 != 0
 let width = sideways ? box.height : box.width, height = sideways ? box.width : box.height
 guard width > 0, height > 0, width.isFinite, height.isFinite else { return nil }
 let zoom = min(limit.width / width, limit.height / height)
 guard let space = CGColorSpace(name: CGColorSpace.sRGB),
  let context = CGContext(data: nil, width: max(1, Int(width * zoom)), height: max(1, Int(height * zoom)), bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
 else { return nil }
 context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
 context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
 context.interpolationQuality = .high
 context.scaleBy(x: zoom, y: zoom)
 page.draw(with: .mediaBox, to: context)
 return context.makeImage()
}
func writePNG(_ image: CGImage?) throws {
 let data = NSMutableData()
 guard let image, let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { throw Step("cgimage") }
 CGImageDestinationAddImage(destination, image, nil)
 guard CGImageDestinationFinalize(destination) else { throw Step("cgimage") }
 FileHandle.standardOutput.write(data as Data)
}
/// Characters that are not white space.
func ink(_ text: String) -> Int { text.reduce(0) { $0 + ($1.isWhitespace ? 0 : 1) } }
do {
 guard CommandLine.arguments.count == (thorough || small || photo ? 3 : 2) else { throw Step("usage") }
 let url = URL(fileURLWithPath: CommandLine.arguments[thorough || small || photo ? 2 : 1])
 let size: Int
 do { size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max } catch { throw Step("stat", error) }
 guard size <= 25 * 1024 * 1024 else { throw Step("too_large") }
 var parts: [String] = []
 if url.pathExtension.lowercased() == "pdf" {
  guard let document = PDFDocument(url: url) else { throw Step("pdf_open") }
  guard !document.isLocked else { throw Step("locked") }
  if photo {
   var yes = (1...20).contains(document.pageCount) // nobody scans more photos into one file
   for i in 0..<document.pageCount where yes {
    try autoreleasepool {
     guard let page = document.page(at: i), (page.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "").count < minTextLayer else { yes = false; return }
     do { yes = try isPhoto { picture(page, limit: CGSize(width: $0, height: $0)) } } catch { throw error as? Step ?? Step("vision", error) }
    }
   }
   print(yes ? "yes" : "no"); exit(0)
  }
  let pages = (0..<(thorough ? min(document.pageCount, 5) : min(document.pageCount, 2))).compactMap { document.page(at: $0) }
  if pages.isEmpty { throw Step("no_pages") }
  if small { try writePNG(picture(pages[0], limit: CGSize(width: smallSize, height: smallSize))); exit(0) }
  // Per page: 1. The PDFKit text layer (exact, instant, no model). 2. Only when it is (nearly) empty, or with --thorough: Vision OCR of the page as a picture.
  var failure: Step? = nil
  for page in pages {
   if thorough, parts.joined(separator: "\n").count >= 6000 { break } // later pages would be cut off anyway
   autoreleasepool { // one page image at a time in memory
    let layer = page.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if layer.count >= minTextLayer, !thorough { parts.append(layer); return }
    var text = ""
    for scale in scales {
     if let image = picture(page, limit: CGSize(width: 1600 * scale, height: 2200 * scale)) {
      do { let read = try recognize(image); if scale == 1 || ink(read) > ink(text) { text = read } } catch { failure = failure ?? Step("vision", error) }
     } else { failure = failure ?? Step("cgimage") }
    }
    // OCR found nothing (or failed): the short layer is still better than nothing. With --thorough the longer of the two counts (a scanned page can carry a one-line stamp as its layer).
    if text.isEmpty || (thorough && ink(layer) >= ink(text)) { text = layer }
    if !text.isEmpty { parts.append(text) }
   }
  }
  // A page that failed is only an error when nothing at all could be read.
  if parts.isEmpty, let failure = failure { throw failure }
 } else {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { throw Step("image_open") }
  // A small file can still decode to gigabytes (PNG/TIFF); refuse absurd pixel counts before creating the thumbnail.
  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any]
  let width = properties?[kCGImagePropertyPixelWidth as String] as? Int ?? 0
  let height = properties?[kCGImagePropertyPixelHeight as String] as? Int ?? 0
  guard width > 0, height > 0, width <= 30_000, height <= 30_000, width * height <= 120_000_000 else { throw Step("image_size") }
  // WithTransform applies EXIF orientation; without it rotated phone photos are OCR'd sideways.
  func upright(_ side: Int) -> CGImage? {
   CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways:true, kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:side] as CFDictionary)
  }
  if small { try writePNG(upright(smallSize)); exit(0) }
  if photo {
   do { print(try isPhoto(upright) ? "yes" : "no"); exit(0) } catch { throw error as? Step ?? Step("vision", error) }
  }
  var text = ""
  for scale in scales where scale == 1 || max(width, height) > 2200 { // a thumbnail is never larger than the image: no second reading of the same pixels
   guard let image = upright(2200 * scale) else { throw Step("thumbnail") }
   do { let read = try recognize(image); if scale == 1 || ink(read) > ink(text) { text = read } } catch { throw Step("vision", error) }
  }
  parts.append(text)
 }
 print(String(parts.joined(separator: "\n").prefix(6000)))
} catch {
 let step = error as? Step ?? Step("other", error)
 FileHandle.standardError.write(Data("ocr_failed:\(step.name)\(step.code.map { ":\($0)" } ?? "")\n".utf8)); exit(1)
}
