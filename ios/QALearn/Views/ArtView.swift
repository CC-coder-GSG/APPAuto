import MetalKit
import SwiftUI

/// 主题动态画面，与网页端同一套着色器。看不见、切到后台或系统要求减少动态效果时停住。
struct ArtView: View {
    let topic: Int
    var seed = 0
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var scene
    @State private var visible = true

    /// 1–6 是学习主题，其余（课程、资料）用默认画面。
    static func scene(_ topic: Int?) -> Int { topic.map { (1...6).contains($0) ? $0 : 0 } ?? 0 }

    var body: some View {
        MetalArt(scene: Self.scene(topic), seed: seed, running: !reduced && visible && scene == .active)
            .background(LinearGradient(colors: Self.base[Self.scene(topic)], startPoint: .top, endPoint: .bottom))
            .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
            .accessibilityHidden(true).allowsHitTesting(false)
    }

    /// 画面准备好之前的底色。
    private static let base: [[Color]] = [(0x9FC9C4, 0x0C3A4A), (0xF0964A, 0x43140F), (0x0B3440, 0x04141F), (0x142A5C, 0x060B22), (0xF2B489, 0xB23E44), (0x3F7F66, 0xD9B07A), (0xE8896A, 0x1B1C3A)]
        .map { [rgb($0.0), rgb($0.1)] }
    private static func rgb(_ v: Int) -> Color { Color(red: Double(v >> 16) / 255, green: Double(v >> 8 & 255) / 255, blue: Double(v & 255) / 255) }
}

/// 所有画面共用一套设备、队列和着色器。
private final class ArtGPU {
    static let shared = ArtGPU()
    let device = MTLCreateSystemDefaultDevice()
    let queue: MTLCommandQueue?
    private var pipeline: MTLRenderPipelineState?
    private var loading: Task<MTLRenderPipelineState?, Never>?
    private init() { queue = device?.makeCommandQueue() }

    func ready() async -> MTLRenderPipelineState? {
        if let pipeline { return pipeline }
        if loading == nil {
            loading = Task { [device] in
                guard let device, let library = try? await device.makeLibrary(source: TopicArt.source, options: nil) else { return nil }
                let d = MTLRenderPipelineDescriptor()
                d.vertexFunction = library.makeFunction(name: "artVertex")
                d.fragmentFunction = library.makeFunction(name: "artFragment")
                d.colorAttachments[0].pixelFormat = .bgra8Unorm
                return try? await device.makeRenderPipelineState(descriptor: d)
            }
        }
        pipeline = await loading?.value
        return pipeline
    }
}

private struct MetalArt: UIViewRepresentable {
    let scene: Int
    let seed: Int
    let running: Bool
    func makeUIView(context: Context) -> ArtCanvas { ArtCanvas() }
    func updateUIView(_ v: ArtCanvas, context: Context) { v.scene = Float(scene); v.seed = Double(seed % 97); v.running = running }
}

private final class ArtCanvas: MTKView, MTKViewDelegate {
    private struct Frame { var size: SIMD2<Float>; var time: Float; var scene: Float }
    var scene: Float = 0
    var seed = 0.0
    var running = false { didSet { isPaused = !running || pipeline == nil } }
    private var pipeline: MTLRenderPipelineState?

    init() {
        super.init(frame: .zero, device: ArtGPU.shared.device)
        delegate = self
        colorPixelFormat = .bgra8Unorm
        preferredFramesPerSecond = 30
        autoResizeDrawable = false
        isPaused = true
        backgroundColor = .clear; isOpaque = false; alpha = 0 // 第一帧画好前露出底色
        Task { [weak self] in
            let p = await ArtGPU.shared.ready()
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
        var f = Frame(size: [Float(drawableSize.width), Float(drawableSize.height)], time: Float(time), scene: scene)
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
    let seed: Int
    let tag: String
    let kind: String
    let title: String
    let intro: String?
    let meta: String
    var read = false
    var id: Route { route }

    init(_ x: DailyCard, tag: String) {
        route = .daily(x.id); topic = ArtView.scene(x.topicId); seed = x.id * 13; self.tag = tag
        kind = x.topic; title = x.title; intro = x.reason; meta = x.meta; read = x.read
    }
    init(_ c: LearnContent, tag: String) {
        route = .content(c.id); topic = 0; seed = c.id * 13; self.tag = tag
        kind = c.isCourse ? "课程" : "资料"; title = c.title; intro = c.description
        meta = [c.creatorName, c.files.isEmpty ? "" : "\(c.files.count) 个附件"].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 今天的文章优先（没读的在前）；没有时推荐往期没读过的，再没有就推荐最新的课程或资料。
    static func pick(_ daily: DailyList, _ contents: [LearnContent]) -> [Feature] {
        let today = daily.configured ? daily.todayItems : []
        if !today.isEmpty { return (today.filter { !$0.read } + today.filter(\.read)).map { Feature($0, tag: "今日文章") } }
        if daily.configured, let x = daily.items.first(where: { !$0.read }) { return [Feature(x, tag: "往期推荐")] }
        return contents.first.map { [Feature($0, tag: "最新内容")] } ?? []
    }
}

struct FeatureCard: View {
    let item: Feature
    var small = false
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                pill(item.tag)
                Spacer()
                if item.read { pill("已读") }
            }
            Spacer(minLength: small ? 44 : 150)
            Text(item.kind).font(.subheadline.weight(.semibold)).opacity(0.9)
            Text(item.title).font(small ? .title3.bold() : .title.bold()).lineSpacing(2).lineLimit(small ? 2 : 4).padding(.top, 4)
            if !small, let intro = item.intro?.nilIfBlank { Text(intro).font(.subheadline).lineSpacing(3).lineLimit(3).opacity(0.88).padding(.top, 8) }
            HStack(alignment: .center, spacing: 12) {
                Text(item.meta).font(.footnote).opacity(0.85).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                Text(item.read ? "再读" : "阅读").font(.subheadline.bold()).foregroundStyle(.black).padding(.horizontal, 20).frame(minHeight: 36).background(.white, in: .capsule)
            }
            .padding(.top, 14)
        }
        .multilineTextAlignment(.leading).foregroundStyle(.white).padding(18)
        .frame(maxWidth: .infinity, minHeight: small ? 210 : 440, alignment: .leading)
        .background { ArtView(topic: item.topic, seed: item.seed).artShade() }
        .clipShape(.rect(cornerRadius: 30, style: .continuous)).contentShape(.rect(cornerRadius: 30))
        .accessibilityElement(children: .combine)
    }
    private func pill(_ text: String) -> some View {
        Text(text).font(.footnote.weight(.semibold)).padding(.horizontal, 13).padding(.vertical, 7).background(.black.opacity(0.34), in: .capsule)
    }
}

/// 文章页顶部：画面一直铺到状态栏下面，下拉时跟着放大；正文是压在上面的圆角纸张。
struct ArtPage<Content: View>: View {
    let topic: Int
    let seed: Int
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
                    ArtView(topic: topic, seed: seed).artShade()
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
