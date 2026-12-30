import * as THREE from 'three';
import { USDZExporter } from 'three/examples/jsm/exporters/USDZExporter.js';

const diagEl = document.getElementById('diag');
const distEl = document.getElementById('dist-readout');
const btnXr = document.getElementById('btn-xr-depth');
const btnIos = document.getElementById('btn-ios-lidar');
const btnStop = document.getElementById('btn-stop');
const depthCanvas = document.getElementById('depth-canvas');
const depthCtx = depthCanvas.getContext('2d');
const glCanvas = document.getElementById('gl-canvas');
const crosshair = document.getElementById('crosshair');
const overlayRoot = document.getElementById('xr-overlay');

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const supportsQuickLook = (() => {
  const a = document.createElement('a');
  return Boolean(a.relList && a.relList.supports && a.relList.supports('ar'));
})();

let xrSession = null;

async function runDiagnostics() {
  let hasWebXR = false;
  if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
    try {
      hasWebXR = await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      hasWebXR = false;
    }
  }

  btnXr.disabled = !hasWebXR;

  diagEl.innerHTML = [
    `• Cihaz: <strong>${isIOS ? 'iPhone / iPad (iOS)' : 'Android / Masaüstü'}</strong>`,
    `• WebXR AR (Depth/LiDAR): ${hasWebXR ? '<span class="ok">DESTEKLENİYOR ✓</span>' : '<span class="no">YOK ✕</span>'}`,
    `• Apple ARKit LiDAR (Quick Look): ${supportsQuickLook ? '<span class="ok">HAZIR ✓</span>' : '<span class="warn">Sadece iPhone/iPad Safari</span>'}`,
  ].join('<br/>');
}

// 1) Android Chrome: Canli WebXR Depth Heatmap + Merkez Lazer Mesafesi (mm)
btnXr.addEventListener('click', async () => {
  try {
    const gl = glCanvas.getContext('webgl2', { xrCompatible: true }) ||
      glCanvas.getContext('webgl', { xrCompatible: true });
    await gl.makeXRCompatible?.();

    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['depth-sensing'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: overlayRoot },
      depthSensing: {
        usagePreference: ['cpu-optimized'],
        dataFormatPreference: ['luminance-alpha', 'float32'],
      },
    });

    xrSession = session;
    btnStop.style.display = 'block';
    crosshair.style.display = 'block';
    distEl.textContent = 'Derinlik sensörü aktif...';

    const layer = new XRWebGLLayer(session, gl);
    session.updateRenderState({ baseLayer: layer });
    const refSpace = await session.requestReferenceSpace('local');

    session.addEventListener('end', () => {
      xrSession = null;
      btnStop.style.display = 'none';
      crosshair.style.display = 'none';
      depthCtx.clearRect(0, 0, depthCanvas.width, depthCanvas.height);
      distEl.textContent = 'Mesafe: — mm';
    });

    const onFrame = (t, frame) => {
      if (!xrSession) return;
      session.requestAnimationFrame(onFrame);

      const pose = frame.getViewerPose(refSpace);
      if (!pose || !pose.views.length) return;
      const view = pose.views[0];
      const depthInfo = frame.getDepthInformation ? frame.getDepthInformation(view) : null;

      if (!depthInfo) {
        distEl.textContent = 'Derinlik verisi bekleniyor...';
        return;
      }

      const w = depthInfo.width;
      const h = depthInfo.height;
      if (depthCanvas.width !== w || depthCanvas.height !== h) {
        depthCanvas.width = w;
        depthCanvas.height = h;
      }

      const img = depthCtx.createImageData(w, h);
      const data = img.data;
      const rawToMeters = depthInfo.rawValueToMeters || 0.001;
      const u16 = new Uint16Array(depthInfo.data);

      // Merkez nokta mesafesi (mm)
      const centerM = depthInfo.getDepthInMeters
        ? depthInfo.getDepthInMeters(0.5, 0.5)
        : u16[Math.floor(h / 2) * w + Math.floor(w / 2)] * rawToMeters;

      if (centerM > 0 && centerM < 20) {
        distEl.textContent = `CANLI DERİNLİK: ${(centerM * 1000).toFixed(0)} mm (${centerM.toFixed(2)} m)`;
      } else {
        distEl.textContent = 'Mesafe: Aralık dışı';
      }

      // Isı haritası: Yakın (0.3m) = Kırmızı/Sarı, Orta (1.5m) = Yeşil, Uzak (4m+) = Mavi
      for (let i = 0; i < w * h; i++) {
        const m = u16[i] * rawToMeters;
        const p = i * 4;
        if (m <= 0.02 || m > 6.0) {
          data[p] = 10; data[p + 1] = 15; data[p + 2] = 25; data[p + 3] = 255;
          continue;
        }
        const norm = Math.min(1, Math.max(0, (m - 0.25) / 3.5));
        const r = Math.round(255 * Math.max(0, 1 - norm * 2));
        const g = Math.round(255 * (1 - Math.abs(norm - 0.5) * 2));
        const b = Math.round(255 * Math.max(0, norm * 2 - 1));
        data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 235;
      }
      depthCtx.putImageData(img, 0, 0);
    };

    session.requestAnimationFrame(onFrame);
  } catch (err) {
    distEl.textContent = `Hata: ${err instanceof Error ? err.message : err}`;
  }
});

btnStop.addEventListener('click', () => {
  if (xrSession) xrSession.end();
});

// 2) iPhone / iPad Safari: 500 x 500 x 500 mm 1:1 Kalibrasyon Kutusu ile Apple LiDAR AR Quick Look
btnIos.addEventListener('click', async () => {
  distEl.textContent = '1:1 LiDAR test kutusu (.USDZ) hazırlanıyor...';
  try {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x00ff88,
      roughness: 0.35,
      metalness: 0.15,
      transparent: true,
      opacity: 0.55,
    });
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), mat);
    box.position.y = 0.25;
    group.add(box);

    const exporter = new USDZExporter();
    const buf = await exporter.parseAsync(group);
    const blob = new Blob([buf], { type: 'model/vnd.usdz+zip' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.setAttribute('rel', 'ar');
    a.setAttribute('href', url);
    a.setAttribute('download', 'LiDAR-500mm-Test.usdz');
    const img = document.createElement('img');
    img.width = 1; img.height = 1;
    a.appendChild(img);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    distEl.textContent = 'Apple ARKit (LiDAR) açıldı — 50×50 cm kutuyu zemine yerleştirin!';
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    distEl.textContent = `USDZ Hatası: ${err instanceof Error ? err.message : err}`;
  }
});

runDiagnostics();
