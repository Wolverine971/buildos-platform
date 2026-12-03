// Writes one PNG mask per foreground instance using Apple Vision (on-device).
// usage: swift cutout.swift <image> <outprefix>
import Foundation
import Vision
import CoreImage
import AppKit

let args = CommandLine.arguments
let url = URL(fileURLWithPath: args[1])
let prefix = args[2]
let handler = VNImageRequestHandler(url: url, options: [:])
let req = VNGenerateForegroundInstanceMaskRequest()
try handler.perform([req])
guard let obs = req.results?.first else { print("no subjects"); exit(1) }
let ctx = CIContext()
print("instances:", obs.allInstances.count)
for inst in obs.allInstances {
    let buf = try obs.generateScaledMaskForImage(forInstances: IndexSet(integer: inst), from: handler)
    let ci = CIImage(cvPixelBuffer: buf)
    let out = URL(fileURLWithPath: "\(prefix)\(inst).png")
    try ctx.writePNGRepresentation(of: ci, to: out, format: .L8, colorSpace: CGColorSpaceCreateDeviceGray())
}
