# Nano Metal AR QC — Çelik İmalat AR Kalite Kontrol

Çelik konstrüksiyon atölyelerinde imalat sonrası hızlı plaka, guşe ve cıvata deliği kontrolü için **WebXR (ARCore)**, **ArUco Otomatik 6DoF Snap** ve **2/3-Nokta 1:1 Rijit Hizalama** destekli açık kaynak AR kalite kontrol uygulaması.

**Canlı Uygulama (HTTPS — WebXR & Mobil Kamera):** https://autopyloter.github.io/nano-metal-ar-qc/  
**Android APK (Doğrudan İndir — Ayrı Uygulama):** [NanoMetalARQC.apk](https://github.com/AutoPyloter/nano-metal-ar-qc/releases/latest/download/NanoMetalARQC.apk)

## Atölye İş Akışı (Tekla `.ZIP` Paketi)
1. Tekla'dan çıkan **Asemble** ve **Part** klasörlerindeki `.ifc` / `.glb` / `.step` modelleri ve eşleşen `.pdf` teknik paftaları tek bir **`.zip`** dosyası olarak paketlenir.
2. Uygulamada **Proje / ZIP Aç** ile paket seçilir → klasör ve poz listesi (**Tümü / Asemble / Parça**) açılır.
3. Kontrol edilecek poz seçildiğinde 3B model otomatik yüklenir ve **AR Kamera + Otomatik Eşleşme** başlatılır.
4. Yarı saydam **Neon Yeşil / Magenta / Tel Kafes** görünümle plaka ve delik konumları taranır, gerekirse milimetrik ince ayar (`±1 mm / ±5 mm / ±0.5°`) yapılır.
5. **✓ UYGUN** veya **✕ HATALI** ile AR kanıt fotoğrafı çekilip doğrudan WhatsApp/Paylaş üzerinden gönderilir; poz durumu proje listesine işlenir.

## Desteklenen Formatlar & Hizalama Modları
- **Formatlar:** `.zip` (Tekla Asemble/Part paketi + PDF pafta), `.ifc`, `.glb`/`.gltf`, `.step`/`.stp`, `.iges`/`.igs`
- **ARCore (WebXR):** 2-Nokta (yerçekimi hizalı) ve 3-Nokta (tam 6DoF) 1:1 gerçek ölçekli snap + `ΔL (mm)` boy sapma ölçümü
- **ArUco Otomatik Snap (`js-aruco2`):** Uygulama içinden yazdırılabilir 1:1 ölçekli `100×100 mm` ArUco etiketi (`SVG`) üretir; kamera etiketi gördüğü anda modeli otomatik oturtur
- **Canlı Kamera Evrensel AR:** Android ve iOS cihazlarda kamera arkası şeffaf 3B bindirme

## Geliştirici
- GitHub: [AutoPyloter](https://github.com/AutoPyloter)
