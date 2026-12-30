import SwiftUI
import UniformTypeIdentifiers

@main
struct NanoMetalLiDARApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.dark)
        }
    }
}

struct ContentView: View {
    @StateObject private var controller = LiDARARController()
    @State private var showFileImporter = false

    var body: some View {
        ZStack {
            // Gerçek Native Apple ARKit + LiDAR + RealityKit 6DoF Görünümü
            LiDARARViewContainer(controller: controller)
                .ignoresSafeArea()

            // Merkez Lazer Nişangâhı
            Circle()
                .stroke(Color.green, lineWidth: 2)
                .frame(width: 26, height: 26)
                .overlay(
                    Circle()
                        .fill(Color.white)
                        .frame(width: 4, height: 4)
                )
                .allowsHitTesting(false)

            VStack(spacing: 0) {
                // Üst HUD: LiDAR Durumu + Canlı Lazer Mesafesi (mm)
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Nano Metal LiDAR QC")
                                .font(.headline)
                                .foregroundColor(.white)
                            Text(controller.modelName)
                                .font(.caption)
                                .foregroundColor(.green)
                                .lineLimit(1)
                        }
                        Spacer()
                        Button("Dosya Aç") {
                            showFileImporter = true
                        }
                        .font(.caption.bold())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.blue)
                        .foregroundColor(.white)
                        .cornerRadius(8)

                        Button("Sıfırla") {
                            controller.resetPlacement()
                        }
                        .font(.caption.bold())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.red.opacity(0.85))
                        .foregroundColor(.white)
                        .cornerRadius(8)
                    }

                    HStack {
                        Label(
                            controller.lidarSupported ? "LiDAR AKTİF ✓" : "ARKit 6DoF (LiDAR Yok)",
                            systemImage: controller.lidarSupported ? "sensor.tag.radiowaves.forward.fill" : "arkit"
                        )
                        .font(.caption.bold())
                        .foregroundColor(controller.lidarSupported ? .green : .orange)

                        Spacer()

                        Text(controller.centerDistanceText)
                            .font(.system(.subheadline, design: .monospaced).bold())
                            .foregroundColor(.green)
                    }

                    Text(controller.statusText)
                        .font(.caption)
                        .foregroundColor(.white.opacity(0.9))
                }
                .padding(12)
                .background(Color.black.opacity(0.75))
                .cornerRadius(14)
                .padding(.horizontal, 10)
                .padding(.top, 8)

                Spacer()

                // Alt Kontrol Paneli
                VStack(spacing: 8) {
                    // Satır 1: Hedefte Kilitle + Mod + LiDAR Mesh Göster
                    HStack(spacing: 6) {
                        Button(action: { controller.placeAtScreenCenter() }) {
                            Text(controller.twoPointMode && controller.firstPointWorld != nil ? "◎ 2. Noktayı Kilitle" : "◎ Hedefte Kilitle")
                                .font(.caption.bold())
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 10)
                                .background(Color.green)
                                .foregroundColor(.black)
                                .cornerRadius(10)
                        }

                        Button(action: { controller.toggleTwoPointMode() }) {
                            Text(controller.twoPointMode ? "2-Nokta" : "1-Tık")
                                .font(.caption.bold())
                                .padding(.horizontal, 10)
                                .padding(.vertical, 10)
                                .background(Color.blue)
                                .foregroundColor(.white)
                                .cornerRadius(10)
                        }

                        Button(action: { controller.toggleLiDARMesh() }) {
                            Text(controller.showLiDARMesh ? "LiDAR Ağ: AÇIK" : "LiDAR Ağ: KAPALI")
                                .font(.caption.bold())
                                .padding(.horizontal, 10)
                                .padding(.vertical, 10)
                                .background(controller.showLiDARMesh ? Color.teal : Color.gray.opacity(0.6))
                                .foregroundColor(.white)
                                .cornerRadius(10)
                        }
                    }

                    // Satır 2: Şeffaflık + Renk Stili
                    HStack(spacing: 8) {
                        Text("Şeffaflık")
                            .font(.caption2)
                            .foregroundColor(.gray)
                        Slider(value: $controller.opacity, in: 0.1...1.0)
                            .onChange(of: controller.opacity) { _ in
                                controller.applyMaterialStyle()
                            }
                        Button(controller.styleLabel) {
                            controller.cycleStyle()
                        }
                        .font(.caption2.bold())
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        .background(Color.purple.opacity(0.8))
                        .foregroundColor(.white)
                        .cornerRadius(7)
                    }

                    // Satır 3: Milimetrik İnce Ayar (±5mm ve ±2°)
                    HStack(spacing: 4) {
                        nudgeBtn("X−") { controller.nudge(dx: -0.005, dy: 0, dz: 0) }
                        nudgeBtn("X+") { controller.nudge(dx: 0.005, dy: 0, dz: 0) }
                        nudgeBtn("Y−") { controller.nudge(dx: 0, dy: -0.005, dz: 0) }
                        nudgeBtn("Y+") { controller.nudge(dx: 0, dy: 0.005, dz: 0) }
                        nudgeBtn("Z−") { controller.nudge(dx: 0, dy: 0, dz: -0.005) }
                        nudgeBtn("Z+") { controller.nudge(dx: 0, dy: 0, dz: 0.005) }
                        nudgeBtn("⟲") { controller.rotateYaw(deg: -2) }
                        nudgeBtn("⟳") { controller.rotateYaw(deg: 2) }
                    }
                }
                .padding(10)
                .background(Color.black.opacity(0.8))
                .cornerRadius(14)
                .padding(.horizontal, 10)
                .padding(.bottom, 10)
            }
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: [
                UTType(filenameExtension: "usdz") ?? .data,
                UTType(filenameExtension: "obj") ?? .data,
                UTType(filenameExtension: "stl") ?? .data,
                .data
            ],
            allowsMultipleSelection: false
        ) { result in
            if case .success(let urls) = result, let url = urls.first {
                controller.loadExternalModel(url: url)
            }
        }
    }

    private func nudgeBtn(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.caption2.bold())
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background(Color.white.opacity(0.14))
                .foregroundColor(.white)
                .cornerRadius(6)
        }
    }
}
