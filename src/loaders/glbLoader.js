import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export async function loadGlbModel(arrayBuffer, fileName) {
  const loader = new GLTFLoader();
  const gltf = await new Promise((resolve, reject) => {
    loader.parse(arrayBuffer, '', resolve, reject);
  });

  const group = gltf.scene || new THREE.Group();
  group.name = fileName;
  const partsById = new Map();
  let meshCount = 0;
  let totalTriangles = 0;

  group.traverse((obj) => {
    if (!obj.isMesh) return;
    const partId = `glb-${meshCount}`;
    const partName = obj.name || `Parça ${meshCount + 1}`;
    const index = obj.geometry.getIndex();
    const pos = obj.geometry.getAttribute('position');
    const tris = index ? Math.floor(index.count / 3) : pos ? Math.floor(pos.count / 3) : 0;
    obj.userData = {
      partId,
      partName,
      partType: 'GLB',
      triangleCount: tris,
    };
    partsById.set(partId, [obj]);
    meshCount += 1;
    totalTriangles += tris;
  });

  return {
    group,
    partsById,
    stats: {
      format: 'GLB',
      meshCount,
      triangleCount: totalTriangles,
      defaultUpAxis: 'y',
    },
    dispose: () => {},
  };
}

/**
 * Gerçek 1:1 metre ölçekli test çelik birleşim montajı:
 * - Taban plakası (300 x 300 x 15 mm, 4 adet Ø22 mm ankraj deliği)
 * - IPE 200 dikme (600 mm boy)
 * - 2 adet bayrak/stiffener plakası (120 x 180 x 10 mm)
 */
export function buildSampleSteelAssembly() {
  const group = new THREE.Group();
  group.name = 'Ornek-Celik-Kolon-Taban.steel';

  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.45,
    metalness: 0.55,
    side: THREE.DoubleSide,
  });
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.42,
    metalness: 0.45,
    side: THREE.DoubleSide,
  });
  const stiffMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    roughness: 0.42,
    metalness: 0.45,
    side: THREE.DoubleSide,
  });

  // 1) Taban Plakası (300x300x15 mm) + 4 adet Ø22 mm delik
  const bpW = 0.30;
  const bpD = 0.30;
  const bpT = 0.015;
  const plateShape = new THREE.Shape();
  plateShape.moveTo(-bpW / 2, -bpD / 2);
  plateShape.lineTo(bpW / 2, -bpD / 2);
  plateShape.lineTo(bpW / 2, bpD / 2);
  plateShape.lineTo(-bpW / 2, bpD / 2);
  plateShape.closePath();

  const holeOff = 0.11;
  const holeR = 0.011;
  for (const [hx, hy] of [
    [-holeOff, -holeOff],
    [holeOff, -holeOff],
    [holeOff, holeOff],
    [-holeOff, holeOff],
  ]) {
    const hole = new THREE.Path();
    hole.absarc(hx, hy, holeR, 0, Math.PI * 2, true);
    plateShape.holes.push(hole);
  }

  const bpGeom = new THREE.ExtrudeGeometry(plateShape, {
    depth: bpT,
    bevelEnabled: false,
    curveSegments: 24,
  });
  bpGeom.rotateX(-Math.PI / 2);
  const basePlate = new THREE.Mesh(bpGeom, plateMat);
  basePlate.name = 'PL15x300x300 Taban Plakasi (4xØ22)';
  basePlate.userData = { partId: 'steel-bp', partName: basePlate.name, partType: 'PL15' };
  group.add(basePlate);

  // 2) IPE 200 Profil (600 mm boy)
  const colH = 0.60;
  const h = 0.20;
  const b = 0.10;
  const tf = 0.0085;
  const tw = 0.0056;

  const ipeShape = new THREE.Shape();
  ipeShape.moveTo(-b / 2, -h / 2);
  ipeShape.lineTo(b / 2, -h / 2);
  ipeShape.lineTo(b / 2, -h / 2 + tf);
  ipeShape.lineTo(tw / 2, -h / 2 + tf);
  ipeShape.lineTo(tw / 2, h / 2 - tf);
  ipeShape.lineTo(b / 2, h / 2 - tf);
  ipeShape.lineTo(b / 2, h / 2);
  ipeShape.lineTo(-b / 2, h / 2);
  ipeShape.lineTo(-b / 2, h / 2 - tf);
  ipeShape.lineTo(-tw / 2, h / 2 - tf);
  ipeShape.lineTo(-tw / 2, -h / 2 + tf);
  ipeShape.lineTo(-b / 2, -h / 2 + tf);
  ipeShape.closePath();

  const colGeom = new THREE.ExtrudeGeometry(ipeShape, {
    depth: colH,
    bevelEnabled: false,
  });
  colGeom.rotateX(-Math.PI / 2);
  colGeom.translate(0, bpT, 0);
  const column = new THREE.Mesh(colGeom, steelMat);
  column.name = 'IPE200 Kolon (L=600mm)';
  column.userData = { partId: 'steel-col', partName: column.name, partType: 'IPE200' };
  group.add(column);

  // 3) 2 adet Stiffener / Bayrak Plakası (10 mm)
  const stShape = new THREE.Shape();
  stShape.moveTo(0, 0);
  stShape.lineTo(0.085, 0);
  stShape.lineTo(0.085, 0.035);
  stShape.lineTo(0, 0.16);
  stShape.closePath();

  const stGeom1 = new THREE.ExtrudeGeometry(stShape, { depth: 0.01, bevelEnabled: false });
  stGeom1.translate(b / 2 - 0.002, bpT, -0.005);
  const stiff1 = new THREE.Mesh(stGeom1, stiffMat);
  stiff1.name = 'PL10 Stiffener Sag';
  stiff1.userData = { partId: 'steel-st1', partName: stiff1.name, partType: 'PL10' };
  group.add(stiff1);

  const stGeom2 = new THREE.ExtrudeGeometry(stShape, { depth: 0.01, bevelEnabled: false });
  stGeom2.scale(-1, 1, 1);
  stGeom2.translate(-(b / 2 - 0.002), bpT, -0.005);
  const stiff2 = new THREE.Mesh(stGeom2, stiffMat);
  stiff2.name = 'PL10 Stiffener Sol';
  stiff2.userData = { partId: 'steel-st2', partName: stiff2.name, partType: 'PL10' };
  group.add(stiff2);

  // 4) Gövde üstü 2 cıvata delikli bağlantı kulak plakası (PL12)
  const gussetShape = new THREE.Shape();
  gussetShape.moveTo(0, 0);
  gussetShape.lineTo(0.11, 0);
  gussetShape.lineTo(0.11, 0.14);
  gussetShape.lineTo(0, 0.14);
  gussetShape.closePath();
  for (const hy of [0.04, 0.10]) {
    const gh = new THREE.Path();
    gh.absarc(0.065, hy, 0.009, 0, Math.PI * 2, true);
    gussetShape.holes.push(gh);
  }
  const gussetGeom = new THREE.ExtrudeGeometry(gussetShape, {
    depth: 0.012,
    bevelEnabled: false,
    curveSegments: 20,
  });
  gussetGeom.translate(b / 2, bpT + 0.36, -0.006);
  const gusset = new THREE.Mesh(gussetGeom, plateMat);
  gusset.name = 'PL12 Baglanti Kulagi (2xØ18)';
  gusset.userData = { partId: 'steel-gus', partName: gusset.name, partType: 'PL12' };
  group.add(gusset);

  const partsById = new Map([
    ['steel-bp', [basePlate]],
    ['steel-col', [column]],
    ['steel-st1', [stiff1]],
    ['steel-st2', [stiff2]],
    ['steel-gus', [gusset]],
  ]);

  let totalTriangles = 0;
  group.traverse((o) => {
    if (o.isMesh) {
      o.geometry.computeBoundingBox();
      o.geometry.computeBoundingSphere();
      const idx = o.geometry.getIndex();
      const pos = o.geometry.getAttribute('position');
      totalTriangles += idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    }
  });

  return {
    group,
    partsById,
    stats: {
      format: 'STEEL-SAMPLE',
      meshCount: partsById.size,
      triangleCount: totalTriangles,
      defaultUpAxis: 'y',
    },
    dispose: () => {},
  };
}
