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
 * Tekla poz adından önek (Prefix) ve revizyon (Rev) bilgisini otomatik çıkarır.
 * Örnekler:
 * - "K10_Rev2" -> prefix: "K", rev: "Rev2"
 * - "PL15_104-R1" -> prefix: "PL15", rev: "R1"
 * - "IPE200_B12" -> prefix: "IPE200", rev: "—"
 */
export function parseTeklaPozMeta(pozName) {
  const clean = (pozName || '').trim();
  const revMatch = clean.match(/(?:^|[_\-\s])(rev[\.\-_]?\w+|r\d+)$/i);
  const revision = revMatch ? revMatch[1].toUpperCase() : '—';
  const withoutRev = revMatch ? clean.slice(0, revMatch.index).trim() : clean;

  // PL15, IPE200, HEA300, UPN120 gibi profil/plaka öneki veya K, B, P, C, M gibi harf öneki
  const plateOrProfileMatch = withoutRev.match(/^(PL\d+|IPE\d+|HEA\d+|HEB\d+|UPN\d+|RHS\d+|SHS\d+|L\d+)/i);
  if (plateOrProfileMatch) {
    return { prefix: plateOrProfileMatch[1].toUpperCase(), revision };
  }
  const letterPrefixMatch = withoutRev.match(/^([A-ZÇĞİÖŞÜ]{1,4})/i);
  return {
    prefix: letterPrefixMatch ? letterPrefixMatch[1].toUpperCase() : 'DİĞER',
    revision,
  };
}

/**
 * Tekla Document Manager tarzı joker karakter (*, ?) ve çoklu kelime (AND) arama eşleştiricisi.
 * Örnek: "K* rev2", "PL15*", "kolon uy"
 */
export function matchesTeklaQuery(item, rawQuery) {
  const q = (rawQuery || '').trim().toLowerCase();
  if (!q) return true;

  const statusText =
    item.status === 'ok' ? 'uygun ok tamam' : item.status === 'nok' ? 'hatali hatalı nok sorun' : 'bekleyen bekliyor pending';
  const catText = item.category === 'assembly' ? 'asemble assembly montaj a' : item.category === 'part' ? 'part parca parça p w' : 'model';
  const haystack = `${item.pozName} ${item.prefix} ${item.revision} ${item.folder} ${item.fileName} ${item.ext} ${catText} ${statusText} ${item.note || ''}`
    .toLowerCase();

  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => {
    if (tok.includes('*') || tok.includes('?')) {
      const escaped = tok.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
      const re = new RegExp(`(^|[\\s/_\\-])${escaped}`, 'i');
      return re.test(item.pozName) || re.test(haystack);
    }
    return haystack.includes(tok);
  });
}

export function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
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

  modelEntries.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'tr', { numeric: true }));

  const items = modelEntries.map((m, idx) => {
    const parts = m.relativePath.split('/');
    const fileName = parts.pop() || m.relativePath;
    const folder = parts.length > 0 ? parts.join(' / ') : 'Ana Klasör';
    const pozName = getBaseName(fileName);
    const { prefix, revision } = parseTeklaPozMeta(pozName);
    const category = classifyCategory(m.relativePath);
    const drawing = drawingByBase.get(pozName.toLowerCase()) || null;
    const sizeBytes = m.entry._data?.uncompressedSize || 0;

    return {
      id: `poz-${idx}`,
      pozName,
      prefix,
      revision,
      fileName,
      folder,
      fullPath: m.relativePath,
      ext: m.ext,
      sizeBytes,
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
 * Tekla Document Manager akışını anında test etmek için örnek Asemble & Part proje paketi.
 */
export function buildDemoTeklaProject() {
  const raw = [
    { id: 'demo-k1', pozName: 'K1_Rev1', fileName: 'K1_Rev1.steel', folder: 'Asemble / Kolonlar', ext: 'steel', category: 'assembly', sizeBytes: 42000, isDemoSteel: true },
    { id: 'demo-k2', pozName: 'K2_Rev1', fileName: 'K2_Rev1.steel', folder: 'Asemble / Kolonlar', ext: 'steel', category: 'assembly', sizeBytes: 42000, isDemoSteel: true },
    { id: 'demo-k10', pozName: 'K10_Rev2', fileName: 'K10_Rev2.ifc', folder: 'Asemble / Kolonlar', ext: 'ifc', category: 'assembly', sizeBytes: 6484, sampleUrl: './samples/ornek-bina.ifc' },
    { id: 'demo-b1', pozName: 'B1_Rev0', fileName: 'B1_Rev0.ifc', folder: 'Asemble / Kirişler', ext: 'ifc', category: 'assembly', sizeBytes: 6484, sampleUrl: './samples/ornek-bina.ifc' },
    { id: 'demo-b2', pozName: 'B2_Rev1', fileName: 'B2_Rev1.steel', folder: 'Asemble / Kirişler', ext: 'steel', category: 'assembly', sizeBytes: 42000, isDemoSteel: true },
    { id: 'demo-pl15-1', pozName: 'PL15_101_Rev0', fileName: 'PL15_101_Rev0.step', folder: 'Part / Taban Plakaları', ext: 'step', category: 'part', sizeBytes: 5992, sampleUrl: './samples/ornek-parca.step' },
    { id: 'demo-pl15-2', pozName: 'PL15_102_Rev1', fileName: 'PL15_102_Rev1.step', folder: 'Part / Taban Plakaları', ext: 'step', category: 'part', sizeBytes: 5992, sampleUrl: './samples/ornek-parca.step' },
    { id: 'demo-pl10-1', pozName: 'PL10_201_Rev0', fileName: 'PL10_201_Rev0.iges', folder: 'Part / Stiffener', ext: 'iges', category: 'part', sizeBytes: 3116, sampleUrl: './samples/ornek-yuzey.iges' },
  ];

  return {
    projectName: 'ORNEK-TEKLA-PROJE',
    zipFileName: 'ORNEK-TEKLA-PROJE.zip',
    items: raw.map((r) => {
      const { prefix, revision } = parseTeklaPozMeta(r.pozName);
      return {
        ...r,
        prefix,
        revision,
        fullPath: `${r.folder}/${r.fileName}`,
        status: 'pending',
        note: '',
        hasDrawing: false,
        drawingName: null,
      };
    }),
  };
}
