import SwiftUI
import ARKit
import RealityKit
import Combine
import UIKit

final class LiDARARController: NSObject, ObservableObject, ARSessionDelegate {
    @Published var lidarSupported: Bool = false
    @Published var showLiDARMesh: Bool = true
    @Published var twoPointMode: Bool = false
    @Published var opacity: Float = 0.50
    @Published var styleIndex: Int = 0 // 0: Neon Yeşil, 1: Magenta, 2: Siyan
    @Published var modelName: String = "Örnek IPE200 + PL15 (1:1)"
    @Published var statusText: String = "LiDAR taraması aktif — Çelik yüzeye nişan alıp 'Hedefte Kilitle'ye basın."
    @Published var centerDistanceText: String = "Lazer: — mm"
    @Published var firstPointWorld: SIMD3<Float>? = nil

    weak var arView: ARView?
    private var rootAnchor: AnchorEntity?
    private var modelEntity: Entity?
    private var customModelURL: URL?

    private var nudgeOffset = SIMD3<Float>(0, 0, 0)
    private var yawRadians: Float = 0
    private var lastDepthUpdate: TimeInterval = 0

    var styleLabel: String {
        switch styleIndex {
        case 0: return "Neon Yeşil"
        case 1: return "Magenta"
        default: return "Siyan"
        }
    }

    func attach(arView: ARView) {
        self.arView = arView
        arView.session.delegate = self

        let config = ARWorldTrackingConfiguration()
        config.planeDetection = [.horizontal, .vertical]
        config.environmentTexturing = .automatic

        let hasMesh = ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
        let hasDepth = ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
        self.lidarSupported = hasMesh || hasDepth

        if hasMesh {
            config.sceneReconstruction = .meshWithClassification
        }
        if hasDepth {
            config.frameSemantics.insert(.sceneDepth)
            if ARWorldTrackingConfiguration.supportsFrameSemantics(.smoothedSceneDepth) {
                config.frameSemantics.insert(.smoothedSceneDepth)
            }
        }

        arView.session.run(config, options: [.resetTracking, .removeExistingAnchors])
        updateDebugOptions()
    }

    func updateDebugOptions() {
        guard let arView = arView else { return }
        if showLiDARMesh && lidarSupported {
            arView.debugOptions = [.showSceneUnderstanding]
        } else {
            arView.debugOptions = []
        }
    }

    func toggleLiDARMesh() {
        showLiDARMesh.toggle()
        updateDebugOptions()
    }

    func toggleTwoPointMode() {
        twoPointMode.toggle()
        firstPointWorld = nil
        statusText = twoPointMode
            ? "2-Nokta Modu: Çelikte 1. köşeye nişan alıp 'Hedefte Kilitle'ye basın."
            : "1-Tık Modu: Çelik yüzeye nişan alıp 'Hedefte Kilitle'ye basın."
    }

    func cycleStyle() {
        styleIndex = (styleIndex + 1) % 3
        applyMaterialStyle()
    }

    func resetPlacement() {
        if let anchor = rootAnchor {
            arView?.scene.removeAnchor(anchor)
            rootAnchor = nil
        }
        firstPointWorld = nil
        nudgeOffset = SIMD3<Float>(0, 0, 0)
        yawRadians = 0
        statusText = "Sıfırlandı — Yeniden kilitlemek için yüzeye nişan alın."
    }

    func nudge(dx: Float, dy: Float, dz: Float) {
        nudgeOffset += SIMD3<Float>(dx, dy, dz)
        updateModelTransform()
    }

    func rotateYaw(deg: Float) {
        yawRadians += deg * .pi / 180.0
        updateModelTransform()
    }

    private func updateModelTransform() {
        guard let entity = modelEntity else { return }
        entity.position = nudgeOffset
        entity.orientation = simd_quatf(angle: yawRadians, axis: SIMD3<Float>(0, 1, 0))
    }

    func loadExternalModel(url: URL) {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }

        do {
            let dst = FileManager.default.temporaryDirectory.appendingPathComponent(url.lastPathComponent)
            if FileManager.default.fileExists(atPath: dst.path) {
                try FileManager.default.removeItem(at: dst)
            }
            try FileManager.default.copyItem(at: url, to: dst)
            self.customModelURL = dst
            self.modelName = url.lastPathComponent
            self.statusText = "Yüklendi: \(url.lastPathComponent) — 'Hedefte Kilitle' ile yerleştirin."
            if rootAnchor != nil {
                rebuildModelOnExistingAnchor()
            }
        } catch {
            self.statusText = "Dosya yükleme hatası: \(error.localizedDescription)"
        }
    }

    func placeAtScreenCenter() {
        guard let arView = arView else { return }
        let center = CGPoint(x: arView.bounds.midX, y: arView.bounds.midY)

        // Önce gerçek LiDAR/düzlem geometrisine ışın at, yoksa tahmini düzleme at
        let results = arView.raycast(from: center, allowing: .existingPlaneGeometry, alignment: .any)
        let fallback = results.isEmpty ? arView.raycast(from: center, allowing: .estimatedPlane, alignment: .any) : results

        guard let hit = fallback.first else {
            statusText = "Yüzey bulunamadı — Telefonu çeliğe biraz yaklaştırıp tekrar basın."
            return
        }

        let pos = SIMD3<Float>(hit.worldTransform.columns.3.x, hit.worldTransform.columns.3.y, hit.worldTransform.columns.3.z)

        if !twoPointMode {
            placeAnchor(at: hit.worldTransform, yaw: 0)
            statusText = "✓ LiDAR 6DoF Kilitlendi — Etrafında yürüyerek plaka & delikleri kontrol edin."
            return
        }

        if let p1 = firstPointWorld {
            let dx = pos.x - p1.x
            let dy = pos.y - p1.y
            let dz = pos.z - p1.z
            let distMm = sqrt(dx * dx + dy * dy + dz * dz) * 1000.0
            let yaw = atan2(dx, dz)
            yawRadians = yaw
            updateModelTransform()
            firstPointWorld = nil
            statusText = String(format: "✓ 2-Nokta Hizalandı! Ölçülen Boy: %.0f mm", distMm)
        } else {
            firstPointWorld = pos
            placeAnchor(at: hit.worldTransform, yaw: 0)
            statusText = "1. Nokta Kilitlendi ✓ — Şimdi yön için 2. köşeye nişan alıp tekrar basın."
        }
    }

    private func placeAnchor(at worldTransform: simd_float4x4, yaw: Float) {
        guard let arView = arView else { return }
        if let old = rootAnchor {
            arView.scene.removeAnchor(old)
        }
        let anchor = AnchorEntity(world: worldTransform)
        rootAnchor = anchor
        nudgeOffset = SIMD3<Float>(0, 0, 0)
        yawRadians = yaw
        arView.scene.addAnchor(anchor)
        rebuildModelOnExistingAnchor()
    }

    private func rebuildModelOnExistingAnchor() {
        guard let anchor = rootAnchor else { return }
        anchor.children.removeAll()

        if let url = customModelURL, let loaded = try? Entity.load(contentsOf: url) {
            modelEntity = loaded
        } else {
            modelEntity = buildSampleSteelEntity()
        }

        if let entity = modelEntity {
            anchor.addChild(entity)
            applyMaterialStyle()
            updateModelTransform()
        }
    }

    /// 1:1 gerçek metre ölçekli örnek çelik kolon + taban plakası + stiffener
    private func buildSampleSteelEntity() -> Entity {
        let root = Entity()
        // Taban plakası: 300 x 15 x 300 mm
        let bp = ModelEntity(mesh: .generateBox(size: [0.30, 0.015, 0.30]))
        bp.position = [0, 0.0075, 0]
        root.addChild(bp)

        // IPE200 gövde + başlıklar (600 mm boy)
        let web = ModelEntity(mesh: .generateBox(size: [0.006, 0.60, 0.184]))
        web.position = [0, 0.315, 0]
        root.addChild(web)

        let fl1 = ModelEntity(mesh: .generateBox(size: [0.10, 0.60, 0.009]))
        fl1.position = [0, 0.315, 0.0955]
        root.addChild(fl1)

        let fl2 = ModelEntity(mesh: .generateBox(size: [0.10, 0.60, 0.009]))
        fl2.position = [0, 0.315, -0.0955]
        root.addChild(fl2)

        // 2 adet Stiffener plakası
        let st1 = ModelEntity(mesh: .generateBox(size: [0.085, 0.15, 0.010]))
        st1.position = [0.092, 0.09, 0]
        root.addChild(st1)

        let st2 = ModelEntity(mesh: .generateBox(size: [0.085, 0.15, 0.010]))
        st2.position = [-0.092, 0.09, 0]
        root.addChild(st2)

        return root
    }

    func applyMaterialStyle() {
        guard let entity = modelEntity else { return }
        let baseColor: UIColor
        switch styleIndex {
        case 0: baseColor = UIColor(red: 0.0, green: 0.95, blue: 0.50, alpha: CGFloat(opacity))
        case 1: baseColor = UIColor(red: 1.0, green: 0.18, blue: 0.58, alpha: CGFloat(opacity))
        default: baseColor = UIColor(red: 0.22, green: 0.85, blue: 1.0, alpha: CGFloat(opacity))
        }
        var mat = SimpleMaterial(color: baseColor, isMetallic: false)
        mat.roughness = 0.4
        applyMaterialRecursive(entity: entity, material: mat)
    }

    private func applyMaterialRecursive(entity: Entity, material: RealityKit.Material) {
        if let model = entity as? ModelEntity, var comp = model.model {
            comp.materials = Array(repeating: material, count: max(1, comp.materials.count))
            model.model = comp
        }
        for child in entity.children {
            applyMaterialRecursive(entity: child, material: material)
        }
    }

    // ===== ARSessionDelegate: Canlı LiDAR Lazer Mesafe Okuyucu (mm) =====
    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        let now = frame.timestamp
        if now - lastDepthUpdate < 0.08 { return }
        lastDepthUpdate = now

        guard let depthData = frame.smoothedSceneDepth ?? frame.sceneDepth else { return }
        let depthMap = depthData.depthMap
        CVPixelBufferLockBaseAddress(depthMap, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depthMap, .readOnly) }

        let width = CVPixelBufferGetWidth(depthMap)
        let height = CVPixelBufferGetHeight(depthMap)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(depthMap)
        guard let baseAddr = CVPixelBufferGetBaseAddress(depthMap) else { return }

        let midY = height / 2
        let midX = width / 2
        let rowPtr = baseAddr.advanced(by: midY * bytesPerRow).assumingMemoryBound(to: Float32.self)
        let distMeters = rowPtr[midX]

        if distMeters.isFinite && distMeters > 0.05 && distMeters < 15.0 {
            let mm = distMeters * 1000.0
            DispatchQueue.main.async {
                self.centerDistanceText = String(format: "LiDAR: %.0f mm (%.2f m)", mm, distMeters)
            }
        }
    }
}

struct LiDARARViewContainer: UIViewRepresentable {
    let controller: LiDARARController

    func makeUIView(context: Context) -> ARView {
        let arView = ARView(frame: .zero)
        controller.attach(arView: arView)
        return arView
    }

    func updateUIView(_ uiView: ARView, context: Context) {}
}
