import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');

const wasmDir = path.join(root, 'public', 'wasm');
const arucoDir = path.join(root, 'public', 'vendor', 'aruco');
fs.mkdirSync(wasmDir, { recursive: true });
fs.mkdirSync(arucoDir, { recursive: true });

const filesToCopy = [
  ['node_modules/occt-import-js/dist/occt-import-js.js', path.join(wasmDir, 'occt-import-js.js')],
  ['node_modules/occt-import-js/dist/occt-import-js.wasm', path.join(wasmDir, 'occt-import-js.wasm')],
  ['node_modules/web-ifc/web-ifc.wasm', path.join(wasmDir, 'web-ifc.wasm')],
  ['node_modules/js-aruco2/src/cv.js', path.join(arucoDir, 'cv.js')],
  ['node_modules/js-aruco2/src/aruco.js', path.join(arucoDir, 'aruco.js')],
  ['node_modules/js-aruco2/src/svd.js', path.join(arucoDir, 'svd.js')],
  ['node_modules/js-aruco2/src/posit1.js', path.join(arucoDir, 'posit1.js')],
];

for (const [srcRel, dest] of filesToCopy) {
  const src = path.join(root, srcRel);
  if (!fs.existsSync(src)) {
    throw new Error(`Eksik bagimlilik dosyasi: ${src}`);
  }
  fs.copyFileSync(src, dest);
}

console.log('WASM ve ArUco dosyalari public/ klasorune kopyalandi.');
