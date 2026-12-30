import * as THREE from 'three';

/**
 * Gerçek Zamanlı Görüntü İşleme (Computer Vision) Kenar Tespiti + Chamfer 3B->2B Model Oturtucu:
 * 1. Canlı kamera karesinden Sobel kenar gradyanı çıkarır (çelik profil/plaka/delik kenarları).
 * 2. 2-geçişli doğrusal zamanlı Chamfer Mesafe Haritası (Distance Transform) hesaplar.
 * 3. Yüklü 3B CAD modelinin keskin kenar noktalarını kameraya iz düşürüp
 *    Chamfer mesafesini minimize ederek modeli gerçek çelik kenarlarına otomatik oturtur!
 */
export class EdgeAlignTracker {
  constructor() {
    this.procW = 240;
    this.procH = 180;
    this.workCanvas = document.createElement('canvas');
    this.workCanvas.width = this.procW;
    this.workCanvas.height = this.procH;
    this.workCtx = this.workCanvas.getContext('2d', { willReadFrequently: true });

    this.edgeThreshold = 58;
    this.edgeMask = new Uint8Array(this.procW * this.procH);
    this.distMap = new Float32Array(this.procW * this.procH);
    this.hasEdgeMap = false;

    // 3B modelden örneklenen keskin kenar noktaları (modelPivot lokal uzayı)
    this.sampleEdgePoints = [];
  }

  /**
   * Yüklü 3B modeldeki tüm keskin kenar overlay'lerinden en fazla ~260 temsilci nokta örnekler.
   */
  extractModelSamplePoints(modelPivot) {
    this.sampleEdgePoints = [];
    if (!modelPivot) return;
    modelPivot.updateMatrixWorld(true);
    const invPivot = modelPivot.matrixWorld.clone().invert();
    const rawPts = [];

    modelPivot.traverse((obj) => {
      if (!obj.userData?.isEdgeOverlay || !obj.geometry) return;
      const pos = obj.geometry.getAttribute('position');
      if (!pos) return;
      const m = new THREE.Matrix4().multiplyMatrices(invPivot, obj.matrixWorld);
      // Her kenar segmentinin orta ve uç noktalarını topla
      for (let i = 0; i < pos.count; i += 2) {
        const a = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m);
        const b = new THREE.Vector3().fromBufferAttribute(pos, i + 1).applyMatrix4(m);
        rawPts.push(a);
        rawPts.push(a.clone().add(b).multiplyScalar(0.5));
      }
    });

    if (rawPts.length === 0) return;
    const maxSamples = 260;
    const step = Math.max(1, Math.floor(rawPts.length / maxSamples));
    for (let i = 0; i < rawPts.length && this.sampleEdgePoints.length < maxSamples; i += step) {
      this.sampleEdgePoints.push(rawPts[i]);
    }
  }

  /**
   * Canlı videodan Sobel kenarlarını çıkarır, Chamfer mesafe haritasını üretir
   * ve istenirse overlayCanvas üzerine neon siyan kenar görüntüsünü çizer.
   */
  processVideoFrame(videoEl, overlayCanvas = null, showEdgeOverlay = false) {
    if (!videoEl || videoEl.readyState < 2) return false;
    const w = this.procW;
    const h = this.procH;

    this.workCtx.drawImage(videoEl, 0, 0, w, h);
    const rgba = this.workCtx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);

    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    }

    // Sobel kenar tespiti + mesafe haritası başlatma
    const INF = 1e4;
    const edgeMask = this.edgeMask;
    const dist = this.distMap;
    const thr = this.edgeThreshold;
    edgeMask.fill(0);
    dist.fill(INF);

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        const tl = gray[idx - w - 1];
        const tc = gray[idx - w];
        const tr = gray[idx - w + 1];
        const ml = gray[idx - 1];
        const mr = gray[idx + 1];
        const bl = gray[idx + w - 1];
        const bc = gray[idx + w];
        const br = gray[idx + w + 1];

        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const mag = Math.abs(gx) + Math.abs(gy);

        if (mag > thr * 2) {
          edgeMask[idx] = 1;
          dist[idx] = 0;
        }
      }
    }

    // 2-geçişli Chamfer Distance Transform (ileri + geri geçiş, O(W*H))
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        let d = dist[idx];
        const d1 = dist[idx - 1] + 1;
        const d2 = dist[idx - w] + 1;
        const d3 = dist[idx - w - 1] + 1.414;
        const d4 = dist[idx - w + 1] + 1.414;
        if (d1 < d) d = d1;
        if (d2 < d) d = d2;
        if (d3 < d) d = d3;
        if (d4 < d) d = d4;
        dist[idx] = d;
      }
    }
    for (let y = h - 2; y >= 1; y--) {
      const row = y * w;
      for (let x = w - 2; x >= 1; x--) {
        const idx = row + x;
        let d = dist[idx];
        const d1 = dist[idx + 1] + 1;
        const d2 = dist[idx + w] + 1;
        const d3 = dist[idx + w + 1] + 1.414;
        const d4 = dist[idx + w - 1] + 1.414;
        if (d1 < d) d = d1;
        if (d2 < d) d = d2;
        if (d3 < d) d = d3;
        if (d4 < d) d = d4;
        dist[idx] = d;
      }
    }

    this.hasEdgeMap = true;

    // İstenirse kamera kenarlarını neon siyan olarak çiz
    if (overlayCanvas) {
      const octx = overlayCanvas.getContext('2d');
      if (showEdgeOverlay) {
        if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
          overlayCanvas.width = w;
          overlayCanvas.height = h;
        }
        const outImg = octx.createImageData(w, h);
        const od = outImg.data;
        for (let i = 0, p = 0; i < w * h; i++, p += 4) {
          if (edgeMask[i]) {
            od[p] = 56;
            od[p + 1] = 225;
            od[p + 2] = 255;
            od[p + 3] = 175;
          }
        }
        octx.putImageData(outImg, 0, 0);
      } else {
        octx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }
    }

    return true;
  }

  /**
   * Verilen aday dönüşüm matrisi için Chamfer kenar uyum maliyetini hesaplar (düşük = daha iyi).
   */
  evaluateTransform(candidateMatrix, camera) {
    if (!this.hasEdgeMap || this.sampleEdgePoints.length === 0) {
      return { cost: 999, matchPct: 0 };
    }
    const w = this.procW;
    const h = this.procH;
    const dist = this.distMap;
    const mvp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    mvp.multiply(candidateMatrix);

    const v = new THREE.Vector3();
    let totalCost = 0;
    let inBounds = 0;
    let tightMatches = 0;

    for (let i = 0; i < this.sampleEdgePoints.length; i++) {
      v.copy(this.sampleEdgePoints[i]).applyMatrix4(mvp);
      if (v.z < -1 || v.z > 1) {
        totalCost += 35;
        continue;
      }
      const sx = Math.round((v.x * 0.5 + 0.5) * (w - 1));
      const sy = Math.round((-v.y * 0.5 + 0.5) * (h - 1));
      if (sx < 1 || sx >= w - 1 || sy < 1 || sy >= h - 1) {
        totalCost += 30;
        continue;
      }
      inBounds++;
      const d = Math.min(dist[sy * w + sx], 25);
      totalCost += d;
      if (d <= 2.6) tightMatches++;
    }

    if (inBounds < this.sampleEdgePoints.length * 0.25) {
      return { cost: 999, matchPct: 0 };
    }

    const avgCost = totalCost / this.sampleEdgePoints.length;
    const matchPct = Math.round((tightMatches / Math.max(1, inBounds)) * 100);
    return { cost: avgCost, matchPct };
  }

  /**
   * Koordinat inişi (multi-scale coordinate search) ile 3B modeli
   * kameradaki gerçek çelik kenarlarına otomatik oturtur!
   */
  optimizeAlignment(nudgeGroup, modelPivot, camera, coarse = true) {
    if (!this.hasEdgeMap || this.sampleEdgePoints.length === 0) {
      return { improved: false, matchPct: 0 };
    }

    camera.updateMatrixWorld(true);
    nudgeGroup.parent?.updateMatrixWorld(true);
    const parentMat = nudgeGroup.parent ? nudgeGroup.parent.matrixWorld.clone() : new THREE.Matrix4();
    const pivotLocal = modelPivot.matrix.clone();

    const best = {
      px: nudgeGroup.position.x,
      py: nudgeGroup.position.y,
      pz: nudgeGroup.position.z,
      rx: nudgeGroup.rotation.x,
      ry: nudgeGroup.rotation.y,
      rz: nudgeGroup.rotation.z,
    };

    const evalState = (s) => {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(s.rx, s.ry, s.rz, 'XYZ'));
      m.compose(new THREE.Vector3(s.px, s.py, s.pz), q, new THREE.Vector3(1, 1, 1));
      const worldMat = parentMat.clone().multiply(m).multiply(pivotLocal);
      return this.evaluateTransform(worldMat, camera);
    };

    let bestEval = evalState(best);
    const initialCost = bestEval.cost;

    const scales = coarse
      ? [
          { t: 0.06, r: 0.14 },
          { t: 0.025, r: 0.06 },
          { t: 0.009, r: 0.025 },
        ]
      : [{ t: 0.015, r: 0.035 }, { t: 0.005, r: 0.015 }];

    const axes = [
      ['px', 't'],
      ['py', 't'],
      ['pz', 't'],
      ['ry', 'r'],
      ['rx', 'r'],
      ['rz', 'r'],
    ];

    for (const sc of scales) {
      for (let pass = 0; pass < 2; pass++) {
        let changed = false;
        for (const [key, kind] of axes) {
          const step = sc[kind];
          for (const dir of [-1, 1]) {
            const trial = { ...best };
            trial[key] += dir * step;
            const res = evalState(trial);
            if (res.cost < bestEval.cost - 0.02) {
              best[key] = trial[key];
              bestEval = res;
              changed = true;
            }
          }
        }
        if (!changed) break;
      }
    }

    nudgeGroup.position.set(best.px, best.py, best.pz);
    nudgeGroup.rotation.set(best.rx, best.ry, best.rz);
    nudgeGroup.updateMatrixWorld(true);

    return {
      improved: bestEval.cost < initialCost - 0.02,
      matchPct: bestEval.matchPct,
      cost: bestEval.cost,
    };
  }
}
