import MetalKit
import SwiftUI

/// 一篇内容用哪幅画面、哪套配色、哪种版式，规则与网页端的 look() 相同：编号相邻的都不一样，同一幅画面隔 14 篇才再出现。
struct ArtLook: Equatable {
    let scene: Int, ink: Int, layout: Int
    init(topic: Int?, id: Int) {
        let n = abs(id), t = topic.map { (1...6).contains($0) ? $0 : 0 } ?? 0
        scene = (n * 5 + 3) % TopicArt.scenes
        ink = t * 3 + (n + n / 3) % 3
        layout = n % 3
    }
    var colors: [Color] { TopicArt.inks[ink].map { v in Color(red: Double(v >> 16) / 255, green: Double(v >> 8 & 255) / 255, blue: Double(v & 255) / 255) } }
}

/// 主题动态画面，与网页端同一套着色器。看不见、切到后台或系统要求减少动态效果时停住。
struct ArtView: View {
    let topic: Int?
    /// 文章或内容的编号，决定画面和配色。
    let id: Int
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var scene
    @State private var visible = true

    var body: some View {
        let look = ArtLook(topic: topic, id: id), c = look.colors
        MetalArt(look: look, seed: abs(id) * 13 % 97, running: !reduced && visible && scene == .active).id(look.scene)
            .background(LinearGradient(colors: [c[2], c[1], c[0]], startPoint: .top, endPoint: .bottom))
            .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
            .accessibilityHidden(true).allowsHitTesting(false)
    }
}

/// 所有画面共用一套设备、队列和着色器；每种画面的管线用到时才生成。
private final class ArtGPU {
    static let shared = ArtGPU()
    let device = MTLCreateSystemDefaultDevice()
    let queue: MTLCommandQueue?
    private var library: Task<MTLLibrary?, Never>?
    private var pipelines: [Int: Task<MTLRenderPipelineState?, Never>] = [:]
    private init() { queue = device?.makeCommandQueue() }

    func ready(_ scene: Int) async -> MTLRenderPipelineState? {
        if library == nil { library = Task { [device] in try? await device?.makeLibrary(source: TopicArt.source, options: nil) } }
        if pipelines[scene] == nil {
            pipelines[scene] = Task { [device, library] in
                guard let device, let library = await library?.value else { return nil }
                let v = MTLFunctionConstantValues()
                var n = Float(scene)
                v.setConstantValue(&n, type: .float, index: 0)
                let d = MTLRenderPipelineDescriptor()
                d.vertexFunction = library.makeFunction(name: "artVertex")
                d.fragmentFunction = try? await library.makeFunction(name: "artFragment", constantValues: v)
                d.colorAttachments[0].pixelFormat = .bgra8Unorm
                return try? await device.makeRenderPipelineState(descriptor: d)
            }
        }
        return await pipelines[scene]?.value
    }
}

private struct MetalArt: UIViewRepresentable {
    let look: ArtLook
    let seed: Int
    let running: Bool
    func makeUIView(context: Context) -> ArtCanvas { ArtCanvas(look.scene) }
    func updateUIView(_ v: ArtCanvas, context: Context) { v.setInk(TopicArt.inks[look.ink]); v.seed = Double(seed); v.running = running }
}

private final class ArtCanvas: MTKView, MTKViewDelegate {
    private struct Frame { var size: SIMD2<Float>; var time: Float; var pad: Float = 0; var a, b, c, d, e: SIMD4<Float> }
    private var ink: [SIMD4<Float>] = Array(repeating: .zero, count: 5)
    var seed = 0.0
    var running = false { didSet { isPaused = !running || pipeline == nil } }
    private var pipeline: MTLRenderPipelineState?

    func setInk(_ c: [Int]) { ink = c.map { [Float($0 >> 16) / 255, Float($0 >> 8 & 255) / 255, Float($0 & 255) / 255, 1] } }

    init(_ scene: Int) {
        super.init(frame: .zero, device: ArtGPU.shared.device)
        delegate = self
        colorPixelFormat = .bgra8Unorm
        preferredFramesPerSecond = 30
        autoResizeDrawable = false
        isPaused = true
        backgroundColor = .clear; isOpaque = false; alpha = 0 // 第一帧画好前露出底色
        Task { [weak self] in
            let p = await ArtGPU.shared.ready(scene)
            guard let self, let p else { return }
            pipeline = p; isPaused = !running; draw()
        }
    }
    required init(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        // 画面柔和，不需要按屏幕像素画满
        let k = min(traitCollection.displayScale, 1.6) * min(1, 460 / max(1, bounds.width))
        let size = CGSize(width: max(1, (bounds.width * k).rounded()), height: max(1, (bounds.height * k).rounded()))
        if size != drawableSize { drawableSize = size; if isPaused { draw() } }
    }
    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        guard let pipeline, bounds.width > 1, let pass = currentRenderPassDescriptor, let drawable = currentDrawable,
              let buffer = ArtGPU.shared.queue?.makeCommandBuffer(), let e = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
        let time = 20 + CACurrentMediaTime().truncatingRemainder(dividingBy: 3600) + seed
        var f = Frame(size: [Float(drawableSize.width), Float(drawableSize.height)], time: Float(time), a: ink[0], b: ink[1], c: ink[2], d: ink[3], e: ink[4])
        e.setRenderPipelineState(pipeline)
        e.setFragmentBytes(&f, length: MemoryLayout<Frame>.stride, index: 0)
        e.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        e.endEncoding()
        buffer.present(drawable)
        buffer.commit()
        if alpha == 0 { UIView.animate(withDuration: 0.25) { self.alpha = 1 } }
    }
}

extension View {
    /// 画面上放文字时，从下往上压暗，保证可读。
    func artShade() -> some View {
        overlay { LinearGradient(stops: [.init(color: .black.opacity(0), location: 0.25), .init(color: .black.opacity(0.72), location: 1)], startPoint: .top, endPoint: .bottom).allowsHitTesting(false) }
    }
}

/// 首页推荐卡片的内容，来自文章或课程。
struct Feature: Identifiable, Equatable {
    let route: Route
    let topic: Int
    let artID: Int
    let tag: String
    let kind: String
    let title: String
    let intro: String?
    let meta: String
    var read = false
    var id: Route { route }

    init(_ x: DailyCard, tag: String) {
        route = .daily(x.id); topic = x.topicId ?? 0; artID = x.id; self.tag = tag
        kind = x.topic; title = x.title; intro = x.reason; meta = x.meta; read = x.read
    }
    init(_ c: LearnContent, tag: String) {
        route = .content(c.id); topic = 0; artID = c.id; self.tag = tag
        kind = c.isCourse ? "课程" : "资料"; title = c.title; intro = c.description
        meta = [c.creatorName, c.files.isEmpty ? "" : "\(c.files.count) 个附件"].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 今天的文章优先（没读的在前）；没有时推荐往期没读过的，再没有就推荐课程或资料，每天换一篇。
    static func pick(_ daily: DailyList, _ contents: [LearnContent], now: Date = .now) -> [Feature] {
        let day = Int((now.timeIntervalSince1970 + 8 * 3600) / 86400), old = daily.configured ? daily.items.filter { !$0.read } : [], contents = contents.filter(\.published)
        let today = daily.configured ? daily.todayItems : []
        if !today.isEmpty { return (today.filter { !$0.read } + today.filter(\.read)).map { Feature($0, tag: "今日文章") } }
        if !old.isEmpty { return [Feature(old[day % old.count], tag: "往期推荐")] }
        return contents.isEmpty ? [] : [Feature(contents[day % contents.count], tag: "最新内容")]
    }
}

/// 三种版式按编号轮换：文字压在画面下部、画面在上文字在同色面板里、大标题在上画面在下。
struct FeatureCard: View {
    let item: Feature
    var small = false

    var body: some View {
        let look = ArtLook(topic: item.topic, id: item.artID)
        Group {
            switch small ? 0 : look.layout {
            case 1:
                VStack(spacing: 0) {
                    pills.padding(18).frame(maxWidth: .infinity, minHeight: 270, alignment: .top).background { ArtView(topic: item.topic, id: item.artID) }.clipped()
                    VStack(alignment: .leading, spacing: 0) { words; foot }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
                        .background { look.colors[0].overlay(.black.opacity(0.12)) }
                }
            case 2:
                VStack(alignment: .leading, spacing: 0) { pills.padding(.bottom, 20); words; Spacer(minLength: 130); foot }.padding(18)
                    .frame(maxWidth: .infinity, minHeight: 440, alignment: .leading)
                    .background {
                        ArtView(topic: item.topic, id: item.artID).overlay {
                            LinearGradient(stops: [.init(color: .black.opacity(0.76), location: 0), .init(color: .black.opacity(0.58), location: 0.4), .init(color: .clear, location: 0.7), .init(color: .black.opacity(0.6), location: 1)], startPoint: .top, endPoint: .bottom)
                        }
                    }
            default:
                VStack(alignment: .leading, spacing: 0) { pills; Spacer(minLength: small ? 44 : 150); words; foot }.padding(18)
                    .frame(maxWidth: .infinity, minHeight: small ? 210 : 440, alignment: .leading)
                    .background { ArtView(topic: item.topic, id: item.artID).artShade() }
            }
        }
        .multilineTextAlignment(.leading).foregroundStyle(.white)
        .clipShape(.rect(cornerRadius: 30, style: .continuous)).contentShape(.rect(cornerRadius: 30))
        .accessibilityElement(children: .combine)
    }

    private var pills: some View {
        HStack { pill(item.tag); Spacer(); if item.read { pill("已读") } }
    }
    @ViewBuilder private var words: some View {
        Text(item.kind).font(.subheadline.weight(.semibold)).opacity(0.9)
        Text(item.title).font(small ? .title3.bold() : .title.bold()).lineSpacing(2).lineLimit(small ? 2 : 4).padding(.top, 4)
        if !small, let intro = item.intro?.nilIfBlank { Text(intro).font(.subheadline).lineSpacing(3).lineLimit(3).opacity(0.88).padding(.top, 8) }
    }
    private var foot: some View {
        HStack(alignment: .center, spacing: 12) {
            Text(item.meta).font(.footnote).opacity(0.85).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
            Text(item.read ? "再读" : "阅读").font(.subheadline.bold()).foregroundStyle(.black).padding(.horizontal, 20).frame(minHeight: 36).background(.white, in: .capsule)
        }
        .padding(.top, 14)
    }
    private func pill(_ text: String) -> some View {
        Text(text).font(.footnote.weight(.semibold)).padding(.horizontal, 13).padding(.vertical, 7).background(.black.opacity(0.34), in: .capsule)
    }
}

/// 文章页顶部：画面一直铺到状态栏下面，下拉时跟着放大；正文是压在上面的圆角纸张。
struct ArtPage<Content: View>: View {
    let topic: Int?
    let id: Int
    let kind: String
    let title: String
    let meta: String
    @ViewBuilder var content: Content
    @State private var titleGone = false

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(kind).font(.subheadline.weight(.semibold)).opacity(0.9)
                    Text(title).font(.title.bold()).lineSpacing(3).textSelection(.enabled).accessibilityAddTraits(.isHeader)
                        .onScrollVisibilityChange(threshold: 0.1) { titleGone = !$0 }
                    Text(meta).font(.subheadline).opacity(0.88)
                }
                .foregroundStyle(.white).shadow(color: .black.opacity(0.35), radius: 8)
                .padding(.horizontal, 20).padding(.top, 150).padding(.bottom, 54)
                .frame(maxWidth: 720, minHeight: 380, alignment: .bottomLeading).frame(maxWidth: .infinity)
                .background {
                    ArtView(topic: topic, id: id).artShade()
                        .visualEffect { c, p in
                            let pull = max(0, p.frame(in: .scrollView).minY)
                            return c.scaleEffect(1 + pull / max(1, p.size.height), anchor: .bottom)
                        }
                }
                content.padding(.top, 24).page()
                    .background(Color.canvas, in: UnevenRoundedRectangle(topLeadingRadius: 30, topTrailingRadius: 30, style: .continuous))
                    .padding(.top, -30)
            }
        }
        .ignoresSafeArea(edges: .top).background(Color.canvas)
        .navigationTitle(titleGone ? title : "").navigationBarTitleDisplayMode(.inline)
    }
}

extension EnvironmentValues {
    /// 首页卡片展开成文章页的过渡动画用。
    @Entry var zoomSpace: Namespace.ID?
}
