import * as THREE from 'three';

/**
 * 2-Nokta Yerçekimi Hizalı (Gravity-Aligned) 1:1 Rijit Dönüşüm:
 * M1 -> W1 eşlenir, Y (düşey) ekseni korunarak (M2-M1) yatay vektörü (W2-W1)'e döndürülür.
 * İmalat kontrolünde ölçek ASLA bozulmaz (1:1 gerçek metre).
 */
export function computeTwoPointAlignment(m1, m2, w1, w2) {
  const vm = new THREE.Vector3().subVectors(m2, m1);
  const vw = new THREE.Vector3().subVectors(w2, w1);

  const modelDistMm = vm.length() * 1000;
  const worldDistMm = vw.length() * 1000;
  const deltaMm = worldDistMm - modelDistMm;

  // Yatay (XZ) düzlemde yön açısı (Yaw)
  const angleM = Math.atan2(vm.x, vm.z);
  const angleW = Math.atan2(vw.x, vw.z);
  const yaw = angleW - angleM;

  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const rotatedM1 = m1.clone().applyQuaternion(quat);
  const pos = new THREE.Vector3().subVectors(w1, rotatedM1);

  const matrix = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1));

  return {
    matrix,
    position: pos,
    quaternion: quat,
    modelDistMm,
    worldDistMm,
    deltaMm,
  };
}

function buildOrthonormalBasis(p1, p2, p3) {
  const x = new THREE.Vector3().subVectors(p2, p1);
  if (x.lengthSq() < 1e-10) return null;
  x.normalize();

  const v13 = new THREE.Vector3().subVectors(p3, p1);
  const z = new THREE.Vector3().crossVectors(x, v13);
  if (z.lengthSq() < 1e-10) return null;
  z.normalize();

  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  return new THREE.Matrix4().makeBasis(x, y, z);
}

/**
 * 3-Nokta Tam 6DoF Rijit Dönüşüm (Eğik / Sehpa Üstündeki Çelik Montajlar İçin):
 * 3 doğrusal olmayan noktadan ortonormal eksen takımı kurup tam 3B rotasyon + öteleme hesaplar.
 * Ölçek 1:1 sabit kalır.
 */
export function computeThreePointAlignment(m1, m2, m3, w1, w2, w3) {
  const basisM = buildOrthonormalBasis(m1, m2, m3);
  const basisW = buildOrthonormalBasis(w1, w2, w3);
  if (!basisM || !basisW) {
    return computeTwoPointAlignment(m1, m2, w1, w2);
  }

  const rotMat = new THREE.Matrix4().multiplyMatrices(basisW, basisM.clone().transpose());
  const quat = new THREE.Quaternion().setFromRotationMatrix(rotMat);
  const rotatedM1 = m1.clone().applyQuaternion(quat);
  const pos = new THREE.Vector3().subVectors(w1, rotatedM1);
  const matrix = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1));

  const d12M = m1.distanceTo(m2) * 1000;
  const d12W = w1.distanceTo(w2) * 1000;
  const d13M = m1.distanceTo(m3) * 1000;
  const d13W = w1.distanceTo(w3) * 1000;

  return {
    matrix,
    position: pos,
    quaternion: quat,
    modelDistMm: d12M,
    worldDistMm: d12W,
    deltaMm: d12W - d12M,
    delta13Mm: d13W - d13M,
  };
}
