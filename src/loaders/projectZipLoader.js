import JSZip from 'jszip';

const MODEL_EXTS = new Set(['ifc', 'step', 'stp', 'iges', 'igs', 'brep', 'glb', 'gltf']);
const DRAWING_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp']);

function getExt(pathStr) {
  const name = pathStr.split('/').pop() || '';
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function getBaseName(pathStr) {
  const name = pathStr.split('/').pop() || '';
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(0, idx) : name;
}

function classifyCategory(fullPath) {
  const lower = fullPath
    .toLowerCase()
    .replaceAll('ç', 'c')
    .replaceAll('ğ', 'g')
    .replaceAll('ı', 'i')
    .replaceAll('ö', 'o')
    .replaceAll('ş', 's')
    .replaceAll('ü', 'u');

  if (
    lower.includes('assem') ||
    lower.includes('asemble') ||
    lower.includes('montaj') ||
    lower.includes('/a_') ||
    lower.includes('/a-')
  ) {
    return 'assembly';
  }
  if (
    lower.includes('part') ||
    lower.includes('parca') ||
    lower.includes('single') ||
    lower.includes('plaka') ||
    lower.includes('plate') ||
    lower.includes('/p_') ||
    lower.includes('/p-')
  ) {
    return 'part';
  }
  return 'other';
}

/**
 * Tekla'dan derlenen .zip proje paketini açar;
 * Asemble / Part klasörlerini, 3B modelleri (.ifc/.step/.iges/.glb) ve
 * eşleşen teknik paftaları (.pdf/.png) otomatik listeler.
 */
export async function loadTeklaProjectZip(arrayBuffer, zipFileName) {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const modelEntries = [];
  const drawingByBase = new Map();

  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    if (relativePath.startsWith('__MACOSX/') || relativePath.includes('/._')) return;

    const ext = getExt(relativePath);
    const base = getBaseName(relativePath).toLowerCase();

    if (MODEL_EXTS.has(ext)) {
      modelEntries.push({ relativePath, entry, ext });
    } else if (DRAWING_EXTS.has(ext)) {
      if (!drawingByBase.has(base)) {
        drawingByBase.set(base, { relativePath, entry, ext });
      }
    }
  });

  if (modelEntries.length === 0) {
    throw new Error('ZIP paketi içinde .ifc, .step, .iges veya .glb 3B model dosyası bulunamadı.');
  }

  modelEntries.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'tr'));

  const items = modelEntries.map((m, idx) => {
    const parts = m.relativePath.split('/');
    const fileName = parts.pop() || m.relativePath;
    const folder = parts.length > 0 ? parts.join(' / ') : 'Ana Klasör';
    const pozName = getBaseName(fileName);
    const category = classifyCategory(m.relativePath);
    const drawing = drawingByBase.get(pozName.toLowerCase()) || null;

    return {
      id: `poz-${idx}`,
      pozName,
      fileName,
      folder,
      fullPath: m.relativePath,
      ext: m.ext,
      category, // 'assembly' | 'part' | 'other'
      status: 'pending', // 'pending' | 'ok' | 'nok'
      note: '',
      hasDrawing: Boolean(drawing),
      drawingName: drawing ? drawing.relativePath.split('/').pop() : null,
      getModelBuffer: async () => m.entry.async('arraybuffer'),
      getDrawingBlob: drawing
        ? async () => {
            const ab = await drawing.entry.async('arraybuffer');
            const mime =
              drawing.ext === 'pdf'
                ? 'application/pdf'
                : drawing.ext === 'png'
                  ? 'image/png'
                  : 'image/jpeg';
            return new Blob([ab], { type: mime });
          }
        : null,
    };
  });

  return {
    projectName: getBaseName(zipFileName),
    zipFileName,
    items,
  };
}

/**
 * Tekla ZIP akışını anında test etmek için örnek Asemble & Part proje listesi.
 */
export function buildDemoTeklaProject() {
  return {
    projectName: 'ORNEK-TEKLA-PROJE',
    zipFileName: 'ORNEK-TEKLA-PROJE.zip',
    items: [
      {
        id: 'demo-a1',
        pozName: 'K1_IPE200_KOLON_MONTAJ',
        fileName: 'K1_IPE200_KOLON_MONTAJ.steel',
        folder: 'Asemble / Kolonlar',
        fullPath: 'Asemble/Kolonlar/K1_IPE200_KOLON_MONTAJ.steel',
        ext: 'steel-sample',
        category: 'assembly',
        status: 'pending',
        note: '',
        hasDrawing: false,
        drawingName: null,
        isDemoSteel: true,
      },
      {
        id: 'demo-a2',
        pozName: 'B1_ORNEK_BINA_ASEMBLE',
        fileName: 'ornek-bina.ifc',
        folder: 'Asemble / Çerçeve',
        fullPath: 'Asemble/Cerceve/ornek-bina.ifc',
        ext: 'ifc',
        category: 'assembly',
        status: 'pending',
        note: '',
        hasDrawing: false,
        drawingName: null,
        sampleUrl: './samples/ornek-bina.ifc',
      },
      {
        id: 'demo-p1',
        pozName: 'PL15_MEKANIK_FLANS',
        fileName: 'ornek-parca.step',
        folder: 'Part / Plakalar',
        fullPath: 'Part/Plakalar/ornek-parca.step',
        ext: 'step',
        category: 'part',
        status: 'pending',
        note: '',
        hasDrawing: false,
        drawingName: null,
        sampleUrl: './samples/ornek-parca.step',
      },
      {
        id: 'demo-p2',
        pozName: 'P104_IGES_BLOK',
        fileName: 'ornek-yuzey.iges',
        folder: 'Part / Özel Parçalar',
        fullPath: 'Part/Ozel/ornek-yuzey.iges',
        ext: 'iges',
        category: 'part',
        status: 'pending',
        note: '',
        hasDrawing: false,
        drawingName: null,
        sampleUrl: './samples/ornek-yuzey.iges',
      },
    ],
  };
}
