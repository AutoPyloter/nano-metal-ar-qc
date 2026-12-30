import * as THREE from 'three';

/**
 * ArUco 6DoF Marker Detector & POSIT Pose Estimator wrapper (js-aruco2)
 * Atölyede mıknatıslı 100x100 mm ArUco etiketi ile otomatik 1:1 model çakıştırma.
 */
export class ArucoTracker {
  constructor(options = {}) {
    this.dictionaryName = options.dictionaryName || 'ARUCO_MIP_36h12';
    this.markerSizeMm = options.markerSizeMm || 100;
    this.targetMarkerId = options.targetMarkerId ?? 0;

    this.detector = null;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    // Yumuşatma (Exponential Moving Average)
    this.smoothedPos = new THREE.Vector3();
    this.smoothedQuat = new THREE.Quaternion();
    this.hasPose = false;
  }

  isReady() {
    return Boolean(window.AR && window.AR.Detector && window.POS && window.POS.Posit);
  }

  ensureDetector() {
    if (!this.detector && this.isReady()) {
      this.detector = new window.AR.Detector({
        dictionaryName: this.dictionaryName,
      });
    }
    return this.detector;
  }

  setMarkerSizeMm(mm) {
    this.markerSizeMm = Math.max(20, Math.min(500, Number(mm) || 100));
  }

  resetSmoothing() {
    this.hasPose = false;
  }

  /**
   * Video karesinden ArUco etiketlerini algılar ve 6DoF kamera-uzayı dönüşümünü döndürür.
   */
  detectFromVideo(videoEl, fovDeg = 60) {
    const detector = this.ensureDetector();
    if (!detector || !videoEl || videoEl.readyState < 2) return null;

    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    // Performans için max 640px genişlikte işle
    const scale = Math.min(1, 640 / Math.max(vw, vh));
    const cw = Math.max(160, Math.round(vw * scale));
    const ch = Math.max(120, Math.round(vh * scale));

    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    this.ctx.drawImage(videoEl, 0, 0, cw, ch);
    const imageData = this.ctx.getImageData(0, 0, cw, ch);
    const markers = detector.detect(imageData);

    if (!markers || markers.length === 0) return null;

    const marker =
      markers.find((m) => m.id === this.targetMarkerId) || markers[0];

    // POSIT için köşeleri merkez-orijinli koordinata çevir
    const corners = marker.corners.map((c) => ({
      x: c.x - cw / 2,
      y: ch / 2 - c.y,
    }));

    const focalLengthPx = (ch / 2) / Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
    const posit = new window.POS.Posit(this.markerSizeMm, focalLengthPx);
    const pose = posit.pose(corners);
    if (!pose || !pose.bestRotation || !pose.bestTranslation) return null;

    const r = pose.bestRotation;
    const t = pose.bestTranslation;

    // mm -> metre ve OpenCV/POSIT -> Three.js kamera uzayı dönüşümü
    const rawPos = new THREE.Vector3(t[0] / 1000, t[1] / 1000, -t[2] / 1000);
    const rotMat = new THREE.Matrix4().set(
      r[0][0], r[0][1], r[0][2], 0,
      r[1][0], r[1][1], r[1][2], 0,
      -r[2][0], -r[2][1], -r[2][2], 0,
      0, 0, 0, 1
    );
    const rawQuat = new THREE.Quaternion().setFromRotationMatrix(rotMat);

    if (!this.hasPose) {
      this.smoothedPos.copy(rawPos);
      this.smoothedQuat.copy(rawQuat);
      this.hasPose = true;
    } else {
      this.smoothedPos.lerp(rawPos, 0.35);
      this.smoothedQuat.slerp(rawQuat, 0.35);
    }

    return {
      id: marker.id,
      position: this.smoothedPos.clone(),
      quaternion: this.smoothedQuat.clone(),
      cornersNorm: marker.corners.map((c) => ({ x: c.x / cw, y: c.y / ch })),
      error: pose.bestError,
    };
  }

  /**
   * Yazdırılabilir 1:1 gerçek boyutlu (mm) ArUco etiketi SVG olarak üretir.
   */
  generatePrintableSvg(id = 0, sizeMm = this.markerSizeMm) {
    if (!window.AR || !window.AR.Dictionary) {
      throw new Error('ArUco sözlüğü henüz yüklenmedi.');
    }
    const dict = new window.AR.Dictionary(this.dictionaryName);
    const innerSvg = dict.generateSVG(id);
    // Dış çerçeve + kesim çizgisi + ölçek bilgisi ekle
    const totalMm = sizeMm + 30;
    const margin = 15;
    // innerSvg içindeki viewBox'ı al
    const contentMatch = innerSvg.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i);
    const vbMatch = innerSvg.match(/viewBox="([^"]+)"/i);
    const innerBody = contentMatch ? contentMatch[1] : innerSvg;
    const vb = vbMatch ? vbMatch[1] : '0 0 8 8';

    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${totalMm}mm" height="${totalMm + 12}mm" viewBox="0 0 ${totalMm} ${totalMm + 12}">
  <rect x="0" y="0" width="${totalMm}" height="${totalMm + 12}" fill="#ffffff"/>
  <rect x="2" y="2" width="${totalMm - 4}" height="${totalMm + 8}" fill="none" stroke="#94a3b8" stroke-dasharray="2 2" stroke-width="0.4"/>
  <svg x="${margin}" y="${margin}" width="${sizeMm}" height="${sizeMm}" viewBox="${vb}">
    ${innerBody}
  </svg>
  <line x1="${margin}" y1="${margin + sizeMm + 4}" x2="${margin + sizeMm}" y2="${margin + sizeMm + 4}" stroke="#0f172a" stroke-width="0.5"/>
  <text x="${totalMm / 2}" y="${margin + sizeMm + 9.5}" text-anchor="middle" font-family="Arial, sans-serif" font-size="4.2" font-weight="bold" fill="#0f172a">
    NANO METAL AR QC — ID #${id} | ${sizeMm} x ${sizeMm} mm (${this.dictionaryName}) — %100 OLCEKTE YAZDIRIN
  </text>
</svg>`;
  }
}
