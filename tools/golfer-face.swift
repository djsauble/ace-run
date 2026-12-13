// golfer-face.swift: turn a photo of a friend into the face files a photo golfer needs.
//
// It runs on this Mac with the system Swift and Apple's Vision framework. Nothing leaves the machine.
//
// USAGE (from the project root; any photo ImageIO reads, HEIC included)
//
//   swift tools/golfer-face.swift --input ~/Pictures/sam.jpg --out-dir public/golfers/sam \
//       --overlay shots/friends-sam-overlay.png --grid shots/friends-sam-grid.png
//
// Then add a GolferDef to FRIENDS in src/data/friends.ts with
//   appearance.face = { url: '/golfers/sam/face.jpg', leftEye, rightEye, mouth, chin }
// copied from public/golfers/sam/face.json. The data tests check the two agree.
//
// WHAT IT WRITES
//
//   <out-dir>/face.jpg      512 x 512. The face, eyes level, centered, with about 35 percent of the
//                           face box as margin on each side so the forehead, cheeks, and chin show.
//                           Small faces are upscaled smoothly. No sharpening, no color changes.
//   <out-dir>/face.json     Landmarks in face.jpg's normalized space (0..1, origin top-left):
//                             leftEye, rightEye   eye centers. leftEye is the eye on the LEFT of the image.
//                             mouth               center of the lips.
//                             chin                bottom of the jaw line.
//                             nose                nose tip.
//                             faceBox             [x, y, w, h] of the face box.
//                             contour             Vision's jaw outline, ear to ear ([] if none). A
//                                                 renderer can mask the photo to it on a turned head.
//                           Also rollDeg, yawDeg, pitchDeg as Vision reported them (null if not),
//                           skin (the mean color of a patch on each cheek, as hex), from (where each
//                           point came from: vision, override, or estimate), and the crop geometry in
//                           source pixels so a point can be mapped back.
//   <out-dir>/portrait.jpg  600 x 800 head-and-shoulders crop for menus, eyes level.
//   --overlay <png>         The face crop at 2x with every landmark drawn as a labeled dot, the face
//                           box, the cheek patches, and Vision's raw contour points. Look at it.
//   --grid <png>            The source around the face, enlarged, with a labeled grid in source
//                           pixels. Read override coordinates off it.
//
// FIXING A BAD POINT
//
// Vision can miss or misplace a point under a hat brim, on a turned head, or on a small face. Read
// the right spot off the --grid image and run again with overrides. All override coordinates are
// pixels in the photo as it displays (EXIF rotation applied), origin top-left.
//
//   --left-eye x,y        center of the eye on the left of the image
//   --right-eye x,y       center of the eye on the right of the image
//   --mouth x,y           center of the lips
//   --chin x,y            bottom of the jaw line (the jaw, not the end of a beard)
//   --nose x,y            nose tip
//   --face-box x,y,w,h    the face from brows to chin. Also tells Vision where to look, which helps
//                         when the face is small or there are several faces.
//
// OTHER FLAGS
//
//   --margin 0.35         margin beyond the face box on each side, as a fraction of the box.
//   --help
//
// The JPEGs carry no camera, date, or GPS metadata. Only the crops are written; the photo is never
// copied or changed.

import CoreGraphics
import CoreImage
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

let USAGE = """
usage: swift tools/golfer-face.swift --input PHOTO --out-dir DIR [--overlay PNG] [--grid PNG]
         [--left-eye x,y] [--right-eye x,y] [--mouth x,y] [--chin x,y] [--nose x,y]
         [--face-box x,y,w,h] [--margin 0.35]
Override coordinates are source pixels (EXIF rotation applied), origin top-left.
See the top of tools/golfer-face.swift for details.
"""

let FACE_SIZE = 512
let PORTRAIT_W = 600
let PORTRAIT_H = 800

// MARK: - Helpers

func warn(_ s: String) { FileHandle.standardError.write(Data("warning: \(s)\n".utf8)) }
func fail(_ s: String) -> Never {
  FileHandle.standardError.write(Data("error: \(s)\n".utf8))
  exit(1)
}

extension CGPoint {
  static func + (a: CGPoint, b: CGPoint) -> CGPoint { CGPoint(x: a.x + b.x, y: a.y + b.y) }
  static func - (a: CGPoint, b: CGPoint) -> CGPoint { CGPoint(x: a.x - b.x, y: a.y - b.y) }
  static func * (a: CGPoint, k: CGFloat) -> CGPoint { CGPoint(x: a.x * k, y: a.y * k) }
  func dot(_ b: CGPoint) -> CGFloat { x * b.x + y * b.y }
  var length: CGFloat { (x * x + y * y).squareRoot() }
}

func centroid(_ pts: [CGPoint]) -> CGPoint {
  pts.reduce(CGPoint.zero, +) * (1 / CGFloat(max(1, pts.count)))
}

func f4(_ v: CGFloat) -> String { String(format: "%.4f", Double(v)) }
func f1(_ v: CGFloat) -> String { String(format: "%.1f", Double(v)) }
func pt(_ p: CGPoint) -> String { "[\(f4(p.x)), \(f4(p.y))]" }
func px(_ p: CGPoint) -> String { "\(Int(p.x.rounded())),\(Int(p.y.rounded()))" }

func color(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
  CGColor(
    red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
    blue: CGFloat(hex & 255) / 255, alpha: a)
}

let SRGB = CGColorSpace(name: CGColorSpace.sRGB)!

// MARK: - Options

struct Options {
  var input = ""
  var outDir = ""
  var overlay: String?
  var grid: String?
  var margin: CGFloat = 0.35
  var leftEye: CGPoint?
  var rightEye: CGPoint?
  var mouth: CGPoint?
  var chin: CGPoint?
  var nose: CGPoint?
  var faceBox: CGRect?
}

func numbers(_ s: String, _ n: Int, _ flag: String) -> [CGFloat] {
  let parts = s.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
  guard parts.count == n, parts.allSatisfy({ $0 != nil }) else {
    fail("\(flag) wants \(n) comma-separated numbers, got '\(s)'")
  }
  return parts.map { CGFloat($0!) }
}

func parseOptions() -> Options {
  var o = Options()
  var args = Array(CommandLine.arguments.dropFirst())
  func value(_ flag: String) -> String {
    guard !args.isEmpty else { fail("\(flag) needs a value") }
    return args.removeFirst()
  }
  func point(_ flag: String) -> CGPoint {
    let n = numbers(value(flag), 2, flag)
    return CGPoint(x: n[0], y: n[1])
  }
  func path(_ flag: String) -> String { (value(flag) as NSString).expandingTildeInPath }
  while !args.isEmpty {
    let a = args.removeFirst()
    switch a {
    case "--input": o.input = path(a)
    case "--out-dir": o.outDir = path(a)
    case "--overlay": o.overlay = path(a)
    case "--grid": o.grid = path(a)
    case "--margin": o.margin = numbers(value(a), 1, a)[0]
    case "--left-eye": o.leftEye = point(a)
    case "--right-eye": o.rightEye = point(a)
    case "--mouth": o.mouth = point(a)
    case "--chin": o.chin = point(a)
    case "--nose": o.nose = point(a)
    case "--face-box":
      let n = numbers(value(a), 4, a)
      guard n[2] > 0, n[3] > 0 else { fail("--face-box wants a positive width and height") }
      o.faceBox = CGRect(x: n[0], y: n[1], width: n[2], height: n[3])
    case "-h", "--help":
      print(USAGE)
      exit(0)
    default: fail("unknown argument '\(a)'\n\(USAGE)")
    }
  }
  if o.input.isEmpty || o.outDir.isEmpty { fail("--input and --out-dir are required\n\(USAGE)") }
  return o
}

// MARK: - Images

/// The photo as it displays: EXIF orientation applied, color left in the photo's own space.
func loadUpright(_ path: String) -> (image: CGImage, orientation: UInt32) {
  let url = URL(fileURLWithPath: path)
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
    let raw = CGImageSourceCreateImageAtIndex(src, 0, nil)
  else { fail("cannot read \(path)") }
  let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
  let o = (props?[kCGImagePropertyOrientation] as? NSNumber)?.uint32Value ?? 1
  guard o != 1, let orient = CGImagePropertyOrientation(rawValue: o) else { return (raw, 1) }
  let ci = CIImage(cgImage: raw).oriented(orient)
  let ctx = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull()])
  guard
    let up = ctx.createCGImage(
      ci, from: ci.extent, format: .RGBA8, colorSpace: raw.colorSpace ?? SRGB)
  else { fail("cannot apply EXIF orientation \(o)") }
  return (up, o)
}

/// Source pixels to output pixels, both origin top-left: out = s * R(-theta) * (p - c) + outCenter.
/// theta is the eye line's angle in the source, so the output has level eyes.
struct Similarity {
  var c: CGPoint
  var s: CGFloat
  var theta: CGFloat
  var outCenter: CGPoint

  func apply(_ p: CGPoint) -> CGPoint {
    let d = p - c
    let ct = cos(theta), st = sin(theta)
    return CGPoint(
      x: s * (ct * d.x + st * d.y) + outCenter.x, y: s * (-st * d.x + ct * d.y) + outCenter.y)
  }

  func invert(_ q: CGPoint) -> CGPoint {
    let d = (q - outCenter) * (1 / s)
    let ct = cos(theta), st = sin(theta)
    return CGPoint(x: ct * d.x - st * d.y + c.x, y: st * d.x + ct * d.y + c.y)
  }
}

/// Draws the source through T into a new sRGB image. High-quality interpolation, so small faces
/// upscale smoothly and big ones downscale without aliasing. Outside the photo is mid gray.
func render(_ img: CGImage, _ T: Similarity, width: Int, height: Int) -> CGImage {
  guard
    let ctx = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: SRGB,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { fail("cannot make a \(width)x\(height) bitmap") }
  ctx.setFillColor(color(0x808080))
  ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
  ctx.interpolationQuality = .high
  let H = CGFloat(img.height)
  // CG space is y-up. Flipping both sides of the map turns R(-theta) into R(theta).
  ctx.translateBy(x: T.outCenter.x, y: CGFloat(height) - T.outCenter.y)
  ctx.scaleBy(x: T.s, y: T.s)
  ctx.rotate(by: T.theta)
  ctx.translateBy(x: -T.c.x, y: -(H - T.c.y))
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: CGFloat(img.width), height: H))
  return ctx.makeImage()!
}

/// True when the output rectangle maps entirely inside the photo.
func inside(_ T: Similarity, width: Int, height: Int, photo: CGSize) -> Bool {
  let corners = [CGPoint(x: 0, y: 0), CGPoint(x: width, y: 0), CGPoint(x: 0, y: height), CGPoint(x: width, y: height)]
  return corners.map(T.invert).allSatisfy {
    $0.x >= 0 && $0.y >= 0 && $0.x <= photo.width && $0.y <= photo.height
  }
}

func writeImage(_ img: CGImage, to path: String, type: UTType, quality: CGFloat = 0.92) {
  let url = URL(fileURLWithPath: path)
  try? FileManager.default.createDirectory(
    at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  guard let dest = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil)
  else { fail("cannot write \(path)") }
  let props: [CFString: Any] =
    type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: quality] : [:]
  CGImageDestinationAddImage(dest, img, props as CFDictionary)
  if !CGImageDestinationFinalize(dest) { fail("cannot write \(path)") }
}

/// RGBA8 sRGB pixels, row 0 at the top.
struct Pixels {
  let w: Int
  let h: Int
  let data: [UInt8]

  init(_ img: CGImage) {
    w = img.width
    h = img.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let (w, h) = (self.w, self.h)
    buf.withUnsafeMutableBytes { ptr in
      let ctx = CGContext(
        data: ptr.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
        space: SRGB, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
      ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    data = buf
  }

  /// Mean color of a square patch, after dropping the darkest and brightest fifth by luminance
  /// (glasses frames, stray hair, specular highlights).
  func patchMean(center: CGPoint, half: CGFloat) -> (r: Double, g: Double, b: Double) {
    var samples: [(l: Double, r: Double, g: Double, b: Double)] = []
    let x0 = max(0, Int(center.x - half)), x1 = min(w - 1, Int(center.x + half))
    let y0 = max(0, Int(center.y - half)), y1 = min(h - 1, Int(center.y + half))
    if x0 <= x1 && y0 <= y1 {
      for y in y0...y1 {
        for x in x0...x1 {
          let i = (y * w + x) * 4
          let r = Double(data[i]), g = Double(data[i + 1]), b = Double(data[i + 2])
          samples.append((0.2126 * r + 0.7152 * g + 0.0722 * b, r, g, b))
        }
      }
    }
    if samples.isEmpty { return (128, 128, 128) }
    samples.sort { $0.l < $1.l }
    let cut = samples.count / 5
    let kept = samples[cut..<(samples.count - cut)]
    let n = Double(kept.count)
    return (
      kept.reduce(0) { $0 + $1.r } / n, kept.reduce(0) { $0 + $1.g } / n,
      kept.reduce(0) { $0 + $1.b } / n
    )
  }
}

func hex(_ c: (r: Double, g: Double, b: Double)) -> String {
  func h(_ v: Double) -> String { String(format: "%02X", Int(max(0, min(255, v.rounded())))) }
  return "#\(h(c.r))\(h(c.g))\(h(c.b))"
}

// MARK: - Vision

struct Face {
  /// Face box in source pixels, origin top-left.
  var box: CGRect
  /// Vision's landmark regions in source pixels, origin top-left.
  var regions: [String: [CGPoint]]
  var roll: Double?
  var yaw: Double?
  var pitch: Double?
  var confidence: Float
}

func iou(_ a: CGRect, _ b: CGRect) -> CGFloat {
  let i = a.intersection(b)
  if i.isNull || i.isEmpty { return 0 }
  let ia = i.width * i.height
  return ia / (a.width * a.height + b.width * b.height - ia)
}

/// Runs Vision on `img` and maps every result back to source pixels with `back`.
func detectFaces(_ img: CGImage, back: (CGPoint) -> CGPoint) -> [Face] {
  let W = CGFloat(img.width), H = CGFloat(img.height)
  let rectReq = VNDetectFaceRectanglesRequest()
  rectReq.revision = VNDetectFaceRectanglesRequestRevision3
  let lmReq = VNDetectFaceLandmarksRequest()
  lmReq.revision = VNDetectFaceLandmarksRequestRevision3
  let handler = VNImageRequestHandler(cgImage: img, orientation: .up, options: [:])
  do { try handler.perform([rectReq, lmReq]) } catch {
    warn("Vision failed: \(error.localizedDescription)")
    return []
  }
  let rects = rectReq.results ?? []
  // Vision's normalized space has its origin at the bottom left.
  func toSource(_ p: CGPoint) -> CGPoint { back(CGPoint(x: p.x, y: H - p.y)) }
  return (lmReq.results ?? []).map { obs in
    let bb = obs.boundingBox
    let a = toSource(CGPoint(x: bb.minX * W, y: bb.maxY * H))
    let b = toSource(CGPoint(x: bb.maxX * W, y: bb.minY * H))
    var regions: [String: [CGPoint]] = [:]
    func add(_ name: String, _ r: VNFaceLandmarkRegion2D?) {
      guard let r, r.pointCount > 0 else { return }
      regions[name] = r.pointsInImage(imageSize: CGSize(width: W, height: H)).map(toSource)
    }
    if let l = obs.landmarks {
      add("leftEye", l.leftEye)
      add("rightEye", l.rightEye)
      add("leftPupil", l.leftPupil)
      add("rightPupil", l.rightPupil)
      add("leftEyebrow", l.leftEyebrow)
      add("rightEyebrow", l.rightEyebrow)
      add("nose", l.nose)
      add("noseCrest", l.noseCrest)
      add("medianLine", l.medianLine)
      add("outerLips", l.outerLips)
      add("innerLips", l.innerLips)
      add("faceContour", l.faceContour)
    }
    let match = rects.max { iou($0.boundingBox, bb) < iou($1.boundingBox, bb) }
    return Face(
      box: CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(b.x - a.x), height: abs(b.y - a.y)),
      regions: regions,
      roll: (obs.roll ?? match?.roll)?.doubleValue,
      yaw: (obs.yaw ?? match?.yaw)?.doubleValue,
      pitch: (obs.pitch ?? match?.pitch)?.doubleValue,
      confidence: obs.confidence)
  }
}

/// Runs Vision on a region of the photo, enlarged or reduced so the face is about 400 px wide.
func detectIn(_ img: CGImage, region: CGRect, faceSide: CGFloat) -> [Face] {
  let photo = CGRect(x: 0, y: 0, width: img.width, height: img.height)
  let r = region.intersection(photo)
  if r.isNull || r.width < 16 || r.height < 16 { return [] }
  let k = max(0.25, min(6, 400 / max(faceSide, 1)))
  let w = Int((r.width * k).rounded()), h = Int((r.height * k).rounded())
  let T = Similarity(
    c: CGPoint(x: r.midX, y: r.midY), s: k, theta: 0,
    outCenter: CGPoint(x: CGFloat(w) / 2, y: CGFloat(h) / 2))
  return detectFaces(render(img, T, width: w, height: h), back: T.invert)
}

// MARK: - Landmarks

enum From: String { case vision, override, estimate }

struct Landmarks {
  var leftEye: CGPoint
  var rightEye: CGPoint
  var mouth: CGPoint
  var chin: CGPoint
  var nose: CGPoint
  var box: CGRect
  var from: [String: From]
}

/// The point of `pts` farthest along `dir`.
func extreme(_ pts: [CGPoint], _ dir: CGPoint) -> CGPoint? {
  pts.max { $0.dot(dir) < $1.dot(dir) }
}

func landmarks(face: Face?, o: Options) -> Landmarks {
  var from: [String: From] = [:]
  var eyesV: (CGPoint, CGPoint)?
  var mouthV: CGPoint?, chinV: CGPoint?, noseV: CGPoint?
  if let f = face, let l = f.regions["leftEye"], let r = f.regions["rightEye"] {
    let e = [centroid(l), centroid(r)].sorted { $0.x < $1.x }
    eyesV = (e[0], e[1])
    let u = e[1] - e[0]
    let down = CGPoint(x: -u.y, y: u.x) * (1 / max(u.length, 1e-6))
    if let lips = f.regions["outerLips"] { mouthV = centroid(lips) }
    if let contour = f.regions["faceContour"] { chinV = extreme(contour, down) }
    // The nose outline rings the tip and nostrils; its center sits on the tip.
    if let n = f.regions["nose"] { noseV = centroid(n) } else if let crest = f.regions["noseCrest"] {
      noseV = extreme(crest, down)
    }
  }

  // The face box, from the override, Vision, or the landmarks we have.
  var box: CGRect
  if let b = o.faceBox {
    box = b
    from["faceBox"] = .override
  } else if let f = face {
    box = f.box
    from["faceBox"] = .vision
  } else if let le = o.leftEye, let re = o.rightEye, let ch = o.chin {
    let mid = (le + re) * 0.5
    let d = (re - le).length
    let side = (ch - mid).length + 0.55 * d
    let c = (mid + ch) * 0.5 - (ch - mid) * (0.55 * d / max((ch - mid).length, 1) / 2)
    box = CGRect(x: c.x - side / 2, y: c.y - side / 2, width: side, height: side)
    from["faceBox"] = .estimate
  } else {
    fail("Vision found no face. Pass --face-box x,y,w,h, or --left-eye, --right-eye, and --chin.")
  }

  // Rough positions inside a brows-to-chin box, for anything still missing.
  func est(_ fx: CGFloat, _ fy: CGFloat) -> CGPoint {
    CGPoint(x: box.minX + fx * box.width, y: box.minY + fy * box.height)
  }
  func pick(_ name: String, _ over: CGPoint?, _ vis: CGPoint?, _ guess: CGPoint) -> CGPoint {
    if let p = over { from[name] = .override; return p }
    if let p = vis { from[name] = .vision; return p }
    from[name] = .estimate
    warn("\(name) estimated from the face box; check it and pass an override")
    return guess
  }
  var leftEye = pick("leftEye", o.leftEye, eyesV?.0, est(0.3, 0.3))
  var rightEye = pick("rightEye", o.rightEye, eyesV?.1, est(0.7, 0.3))
  if leftEye.x > rightEye.x {
    warn("the left eye is right of the right eye; swapping so leftEye is on the image left")
    swap(&leftEye, &rightEye)
    (from["leftEye"], from["rightEye"]) = (from["rightEye"], from["leftEye"])
  }
  let mouth = pick("mouth", o.mouth, mouthV, est(0.5, 0.78))
  let chin = pick("chin", o.chin, chinV, est(0.5, 1.0))
  let nose = pick("nose", o.nose, noseV, est(0.5, 0.6))
  return Landmarks(
    leftEye: leftEye, rightEye: rightEye, mouth: mouth, chin: chin, nose: nose, box: box, from: from)
}

// MARK: - Drawing

/// Text with a dark backing, baseline at `p`. `alignRight` ends the text at p.x instead.
func drawText(_ ctx: CGContext, _ s: String, at p0: CGPoint, size: CGFloat, fill: CGColor, alignRight: Bool = false) {
  let font = CTFontCreateWithName("Helvetica-Bold" as CFString, size, nil)
  let attrs: [NSAttributedString.Key: Any] = [
    NSAttributedString.Key(kCTFontAttributeName as String): font,
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): fill,
  ]
  let line = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attrs))
  var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
  let w = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
  let p = alignRight ? CGPoint(x: p0.x - w, y: p0.y) : p0
  ctx.setFillColor(color(0x000000, 0.65))
  ctx.fill(CGRect(x: p.x - 3, y: p.y - ascent - 2, width: w + 6, height: ascent + descent + 4))
  // The context is flipped to y-down; flip the glyphs back.
  ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
  ctx.textPosition = p
  CTLineDraw(line, ctx)
}

/// A context in y-down coordinates with `base` drawn to fill it.
func annotatable(_ base: CGImage, width: Int, height: Int) -> CGContext {
  let ctx = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: SRGB,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.interpolationQuality = .high
  ctx.draw(base, in: CGRect(x: 0, y: 0, width: width, height: height))
  ctx.translateBy(x: 0, y: CGFloat(height))
  ctx.scaleBy(x: 1, y: -1)
  return ctx
}

func dot(_ ctx: CGContext, _ p: CGPoint, r: CGFloat, fill: CGColor) {
  ctx.setFillColor(fill)
  ctx.setStrokeColor(color(0x000000))
  ctx.setLineWidth(2)
  ctx.addEllipse(in: CGRect(x: p.x - r, y: p.y - r, width: 2 * r, height: 2 * r))
  ctx.drawPath(using: .fillStroke)
}

func colorFor(_ f: From?) -> CGColor {
  switch f {
  case .override: return color(0xFF9F1C)
  case .estimate: return color(0xFF3CAC)
  default: return color(0x32CD32)
  }
}

// MARK: - Main

func main() {
  let o = parseOptions()
  let (img, orientation) = loadUpright(o.input)
  let photo = CGSize(width: img.width, height: img.height)
  print("photo: \(img.width) x \(img.height), EXIF orientation \(orientation)")

  // Find the face. With a box hint, look only there; otherwise take the largest face.
  var face: Face?
  if let hint = o.faceBox {
    let side = max(hint.width, hint.height)
    let region = hint.insetBy(dx: -side * 0.75, dy: -side * 0.75)
    face = detectIn(img, region: region, faceSide: side).max { iou($0.box, hint) < iou($1.box, hint) }
    if let f = face, iou(f.box, hint) < 0.2 {
      warn("Vision's face does not match --face-box (IoU \(f1(iou(f.box, hint)))); ignoring it")
      face = nil
    }
  } else {
    let all = detectFaces(img, back: { $0 })
    if all.count > 1 { print("Vision found \(all.count) faces; using the largest. Pass --face-box to choose.") }
    face = all.max { $0.box.width * $0.box.height < $1.box.width * $1.box.height }
    // Second pass on an enlarged crop around the face: steadier landmarks on small faces.
    if let f = face {
      let side = max(f.box.width, f.box.height)
      let refined = detectIn(img, region: f.box.insetBy(dx: -side, dy: -side), faceSide: side)
        .max { iou($0.box, f.box) < iou($1.box, f.box) }
      if let r = refined, iou(r.box, f.box) > 0.3 { face = r }
    }
  }
  if let f = face {
    print(
      "Vision face: box \(px(f.box.origin)) \(Int(f.box.width))x\(Int(f.box.height)), confidence \(String(format: "%.2f", f.confidence))"
    )
  } else {
    warn("Vision found no face; using overrides and estimates")
  }

  let lm = landmarks(face: face, o: o)

  // Face crop: eyes level, face box centered, margin on each side.
  let eyeVec = lm.rightEye - lm.leftEye
  let theta = atan2(eyeVec.y, eyeVec.x)
  let side = max(lm.box.width, lm.box.height)
  let cropSide = side * (1 + 2 * o.margin)
  let half = CGFloat(FACE_SIZE) / 2
  let T = Similarity(
    c: CGPoint(x: lm.box.midX, y: lm.box.midY), s: CGFloat(FACE_SIZE) / cropSide, theta: theta,
    outCenter: CGPoint(x: half, y: half))
  let faceImg = render(img, T, width: FACE_SIZE, height: FACE_SIZE)
  if !inside(T, width: FACE_SIZE, height: FACE_SIZE, photo: photo) {
    warn("the face crop runs past the edge of the photo; that part is gray")
  }

  // Normalized landmarks in the crop.
  func norm(_ p: CGPoint) -> CGPoint { T.apply(p) * (1 / CGFloat(FACE_SIZE)) }
  let nL = norm(lm.leftEye), nR = norm(lm.rightEye), nM = norm(lm.mouth)
  let nC = norm(lm.chin), nN = norm(lm.nose)
  let boxC = norm(CGPoint(x: lm.box.midX, y: lm.box.midY))
  let boxW = lm.box.width * T.s / CGFloat(FACE_SIZE), boxH = lm.box.height * T.s / CGFloat(FACE_SIZE)
  let nBox = CGRect(x: boxC.x - boxW / 2, y: boxC.y - boxH / 2, width: boxW, height: boxH)

  // Skin: a patch on each cheek, straight below the eye and halfway to the mouth. That clears
  // glasses rims and most beards, and stays on the face when the head is turned.
  let pix = Pixels(faceImg)
  let eyeD = (T.apply(lm.rightEye) - T.apply(lm.leftEye)).length
  let eyeY = (T.apply(lm.leftEye).y + T.apply(lm.rightEye).y) / 2
  let cheekY = eyeY + 0.5 * (T.apply(lm.mouth).y - eyeY)
  let patchHalf = max(3, 0.1 * eyeD)
  let cheekL = CGPoint(x: T.apply(lm.leftEye).x, y: cheekY)
  let cheekR = CGPoint(x: T.apply(lm.rightEye).x, y: cheekY)
  let cL = pix.patchMean(center: cheekL, half: patchHalf)
  let cR = pix.patchMean(center: cheekR, half: patchHalf)
  let cAvg = ((cL.r + cR.r) / 2, (cL.g + cR.g) / 2, (cL.b + cR.b) / 2)

  // Portrait: head and shoulders, 3:4, eyes level and about 40 percent down.
  let u = CGPoint(x: cos(theta), y: sin(theta))
  let down = CGPoint(x: -sin(theta), y: cos(theta))
  let eyeMid = (lm.leftEye + lm.rightEye) * 0.5
  let eyeToChin = max((lm.chin - eyeMid).dot(down), 1)
  let pHeight = 5.6 * eyeToChin
  let pCenter = eyeMid + u * ((lm.chin - eyeMid).dot(u) / 2) + down * (0.1 * pHeight)
  let P = Similarity(
    c: pCenter, s: CGFloat(PORTRAIT_H) / pHeight, theta: theta,
    outCenter: CGPoint(x: CGFloat(PORTRAIT_W) / 2, y: CGFloat(PORTRAIT_H) / 2))
  let portraitImg = render(img, P, width: PORTRAIT_W, height: PORTRAIT_H)
  if !inside(P, width: PORTRAIT_W, height: PORTRAIT_H, photo: photo) {
    warn("the portrait runs past the edge of the photo; that part is gray")
  }

  // Sanity checks.
  for (name, p) in [("leftEye", nL), ("rightEye", nR), ("mouth", nM), ("chin", nC), ("nose", nN)] {
    if p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1 { warn("\(name) lies outside the face crop") }
  }
  if !(max(nL.y, nR.y) < nN.y && nN.y < nM.y && nM.y < nC.y) {
    warn("expected eyes above nose above mouth above chin; check the overlay")
  }

  // Write the outputs.
  try? FileManager.default.createDirectory(atPath: o.outDir, withIntermediateDirectories: true)
  let dir = URL(fileURLWithPath: o.outDir)
  writeImage(faceImg, to: dir.appendingPathComponent("face.jpg").path, type: .jpeg)
  writeImage(portraitImg, to: dir.appendingPathComponent("portrait.jpg").path, type: .jpeg)

  func num(_ v: Double?) -> String { v.map { String(format: "%.2f", $0 * 180 / .pi) } ?? "null" }
  let contourJSON = (face?.regions["faceContour"] ?? []).map { pt(norm($0)) }.joined(separator: ", ")
  let fromJSON = ["leftEye", "rightEye", "mouth", "chin", "nose", "faceBox"]
    .map { "\"\($0)\": \"\(lm.from[$0]?.rawValue ?? "vision")\"" }.joined(separator: ", ")
  let json = """
    {
      "size": \(FACE_SIZE),
      "leftEye": \(pt(nL)),
      "rightEye": \(pt(nR)),
      "mouth": \(pt(nM)),
      "chin": \(pt(nC)),
      "nose": \(pt(nN)),
      "faceBox": [\(f4(nBox.minX)), \(f4(nBox.minY)), \(f4(nBox.width)), \(f4(nBox.height))],
      "contour": [\(contourJSON)],
      "rollDeg": \(num(face?.roll)),
      "yawDeg": \(num(face?.yaw)),
      "pitchDeg": \(num(face?.pitch)),
      "skin": { "leftCheek": "\(hex(cL))", "rightCheek": "\(hex(cR))", "mean": "\(hex(cAvg))" },
      "from": { \(fromJSON) },
      "source": { "width": \(img.width), "height": \(img.height), "faceBoxSidePx": \(Int(side.rounded())), "eyeDistancePx": \(f1((lm.rightEye - lm.leftEye).length)) },
      "crop": { "centerPx": \(pt(T.c)), "sidePx": \(f1(cropSide)), "rotationDeg": \(String(format: "%.2f", theta * 180 / .pi)), "scale": \(f4(T.s)) },
      "portrait": { "centerPx": \(pt(P.c)), "heightPx": \(f1(pHeight)), "rotationDeg": \(String(format: "%.2f", theta * 180 / .pi)), "scale": \(f4(P.s)) }
    }

    """
  do {
    try json.write(to: dir.appendingPathComponent("face.json"), atomically: true, encoding: .utf8)
  } catch { fail("cannot write face.json: \(error.localizedDescription)") }

  // Overlay: the face crop at 2x with every point labeled.
  if let path = o.overlay {
    let k: CGFloat = 2
    let size = FACE_SIZE * 2
    let ctx = annotatable(faceImg, width: size, height: size)
    func at(_ p: CGPoint) -> CGPoint { T.apply(p) * k }
    // Vision's raw points, small and cyan.
    if let f = face {
      for (name, pts) in f.regions where !name.hasSuffix("Pupil") {
        for p in pts { dot(ctx, at(p), r: 2.5, fill: color(0x29D3E6)) }
      }
      for name in ["leftPupil", "rightPupil"] {
        for p in f.regions[name] ?? [] {
          ctx.setStrokeColor(color(0x29D3E6))
          ctx.setLineWidth(2)
          let q = at(p)
          ctx.strokeEllipse(in: CGRect(x: q.x - 7, y: q.y - 7, width: 14, height: 14))
        }
      }
    }
    // Face box.
    let corners = [
      CGPoint(x: lm.box.minX, y: lm.box.minY), CGPoint(x: lm.box.maxX, y: lm.box.minY),
      CGPoint(x: lm.box.maxX, y: lm.box.maxY), CGPoint(x: lm.box.minX, y: lm.box.maxY),
    ].map(at)
    ctx.setStrokeColor(color(0xFFD23F))
    ctx.setLineWidth(2)
    ctx.addLines(between: corners + [corners[0]])
    ctx.strokePath()
    // Eye line and face axis.
    ctx.setStrokeColor(color(0xFFFFFF, 0.7))
    ctx.setLineWidth(1.5)
    let eL = at(lm.leftEye), eR = at(lm.rightEye)
    ctx.addLines(between: [CGPoint(x: 0, y: eL.y), CGPoint(x: CGFloat(size), y: eR.y)])
    ctx.strokePath()
    // Cheek patches, filled with the sampled color.
    for (c, col) in [(cheekL, cL), (cheekR, cR)] {
      let r = CGRect(
        x: (c.x - patchHalf) * k, y: (c.y - patchHalf) * k, width: 2 * patchHalf * k,
        height: 2 * patchHalf * k)
      ctx.setStrokeColor(color(0xFFFFFF))
      ctx.setLineWidth(2)
      ctx.stroke(r)
      let sw = CGRect(x: r.maxX + 4, y: r.minY, width: 22, height: 22)
      ctx.setFillColor(CGColor(red: col.r / 255, green: col.g / 255, blue: col.b / 255, alpha: 1))
      ctx.fill(sw)
      ctx.stroke(sw)
    }
    // Main landmarks.
    let main: [(String, String, CGPoint)] = [
      ("leftEye", "L eye", lm.leftEye), ("rightEye", "R eye", lm.rightEye),
      ("nose", "nose", lm.nose), ("mouth", "mouth", lm.mouth), ("chin", "chin", lm.chin),
    ]
    for (key, label, p) in main {
      let q = at(p)
      dot(ctx, q, r: 7, fill: colorFor(lm.from[key]))
      let tag = lm.from[key] == .override ? " (set)" : lm.from[key] == .estimate ? " (guess)" : ""
      let isEye = key == "leftEye" || key == "rightEye"
      drawText(
        ctx, label + tag,
        at: CGPoint(x: q.x + (key == "leftEye" ? -12 : 12), y: q.y + (isEye ? -12 : 6)), size: 20,
        fill: colorFor(lm.from[key]), alignRight: key == "leftEye")
    }
    let header =
      "roll \(num(face?.roll))  yaw \(num(face?.yaw))  pitch \(num(face?.pitch))  box \(Int(side)) px  eyes \(Int((lm.rightEye - lm.leftEye).length)) px  scale \(String(format: "%.2f", T.s))x"
    drawText(ctx, header, at: CGPoint(x: 10, y: 28), size: 18, fill: color(0xFAF9F6))
    drawText(
      ctx, "green vision  orange set  pink guess  cyan raw  yellow box", at: CGPoint(x: 10, y: CGFloat(size) - 12),
      size: 18, fill: color(0xFAF9F6))
    writeImage(ctx.makeImage()!, to: path, type: .png)
  }

  // Grid: the source around the face with a pixel grid, for reading overrides.
  if let path = o.grid {
    let gSide = side * 2.4
    let out = 1200
    let G = Similarity(
      c: CGPoint(x: lm.box.midX, y: lm.box.midY), s: CGFloat(out) / gSide, theta: 0,
      outCenter: CGPoint(x: CGFloat(out) / 2, y: CGFloat(out) / 2))
    let base = render(img, G, width: out, height: out)
    let ctx = annotatable(base, width: out, height: out)
    let steps: [CGFloat] = [2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]
    let step = steps.first { gSide / $0 <= 14 } ?? 1000
    let x0 = G.invert(.zero).x, y0 = G.invert(.zero).y
    let x1 = x0 + gSide, y1 = y0 + gSide
    var gx = (x0 / step).rounded(.up) * step
    while gx <= x1 {
      let q = G.apply(CGPoint(x: gx, y: y0))
      ctx.setStrokeColor(color(0xFFFFFF, 0.45))
      ctx.setLineWidth(1)
      ctx.addLines(between: [CGPoint(x: q.x, y: 0), CGPoint(x: q.x, y: CGFloat(out))])
      ctx.strokePath()
      drawText(ctx, "\(Int(gx))", at: CGPoint(x: q.x + 3, y: 20), size: 15, fill: color(0xFAF9F6))
      gx += step
    }
    var gy = (y0 / step).rounded(.up) * step
    while gy <= y1 {
      let q = G.apply(CGPoint(x: x0, y: gy))
      ctx.setStrokeColor(color(0xFFFFFF, 0.45))
      ctx.setLineWidth(1)
      ctx.addLines(between: [CGPoint(x: 0, y: q.y), CGPoint(x: CGFloat(out), y: q.y)])
      ctx.strokePath()
      drawText(ctx, "\(Int(gy))", at: CGPoint(x: 4, y: q.y - 4), size: 15, fill: color(0xFAF9F6))
      gy += step
    }
    for (key, label, p) in [
      ("leftEye", "L", lm.leftEye), ("rightEye", "R", lm.rightEye), ("nose", "N", lm.nose),
      ("mouth", "M", lm.mouth), ("chin", "C", lm.chin),
    ] {
      let q = G.apply(p)
      dot(ctx, q, r: 4, fill: colorFor(lm.from[key]))
      drawText(ctx, label, at: CGPoint(x: q.x + 7, y: q.y - 6), size: 14, fill: colorFor(lm.from[key]))
    }
    drawText(
      ctx, "source pixels, grid every \(Int(step)) px", at: CGPoint(x: 10, y: CGFloat(out) - 12), size: 16,
      fill: color(0xFAF9F6))
    writeImage(ctx.makeImage()!, to: path, type: .png)
  }

  // Report.
  print("face box (source px): \(px(lm.box.origin)) \(Int(lm.box.width))x\(Int(lm.box.height))  eye distance \(f1((lm.rightEye - lm.leftEye).length)) px")
  print("crop: side \(f1(cropSide)) px -> \(FACE_SIZE) px (scale \(String(format: "%.2f", T.s))x), roll correction \(String(format: "%.2f", theta * 180 / .pi)) deg")
  if T.s > 1.05 { print("note: the face is upscaled \(String(format: "%.2f", T.s))x; it will look as soft as the source") }
  for (key, p) in [("leftEye", lm.leftEye), ("rightEye", lm.rightEye), ("nose", lm.nose), ("mouth", lm.mouth), ("chin", lm.chin)] {
    print("  \(key.padding(toLength: 9, withPad: " ", startingAt: 0)) source \(px(p).padding(toLength: 11, withPad: " ", startingAt: 0)) crop \(pt(norm(p)))  \(lm.from[key]?.rawValue ?? "")")
  }
  print("skin: left cheek \(hex(cL)), right cheek \(hex(cR)), mean \(hex(cAvg))")
  print("roll \(num(face?.roll)) deg, yaw \(num(face?.yaw)) deg, pitch \(num(face?.pitch)) deg")
  print("wrote \(o.outDir)/face.jpg, face.json, portrait.jpg" + (o.overlay.map { ", \($0)" } ?? "") + (o.grid.map { ", \($0)" } ?? ""))
}

main()
