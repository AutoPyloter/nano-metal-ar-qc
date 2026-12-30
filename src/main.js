import { ARViewerEngine } from './ar/ARViewerEngine.js';
import { loadCadModel } from './loaders/cadLoader.js';
import { loadIfcModel } from './loaders/ifcLoader.js';
import { loadGlbModel, buildSampleSteelAssembly } from './loaders/glbLoader.js';
import {
  loadTeklaProjectZip,
  buildDemoTeklaProject,
  matchesTeklaQuery,
  formatFileSize,
} from './loaders/projectZipLoader.js';

const $ = (id) => document.getElementById(id);

const els = {
  overlayRoot: $('ar-overlay-root'),
  cameraVideo: $('camera-video'),
  edgeOverlayCanvas: $('edge-overlay-canvas'),
  viewport: $('viewport'),
  fileInput: $('file-input'),
  btnOpenFile: $('btn-open-file'),
  btnProjectList: $('btn-project-list'),
  btnLoadSteel: $('btn-load-steel'),
  btnArucoSvg: $('btn-aruco-svg'),
  btnExitAr: $('btn-exit-ar'),
  projectDrawer: $('project-drawer'),
  projectTitle: $('project-title'),
  projectProgress: $('project-progress'),
  btnExportQcCsv: $('btn-export-qc-csv'),
  btnCloseDrawer: $('btn-close-drawer'),
  cntAll: $('cnt-all'),
  cntAssembly: $('cnt-assembly'),
  cntPart: $('cnt-part'),
  pozSearch: $('poz-search'),
  btnClearSearch: $('btn-clear-search'),
  selGroupBy: $('sel-group-by'),
  selSortBy: $('sel-sort-by'),
  chkAutoAr: $('chk-auto-ar'),
  pozList: $('poz-list'),
  modelBadge: $('model-badge'),
  guideText: $('guide-text'),
  btnXrPlace: $('btn-xr-place'),
  xrPlaceLabel: $('xr-place-label'),
  loadingOverlay: $('loading-overlay'),
  loadingTitle: $('loading-title'),
  loadingDetail: $('loading-detail'),
  controlDock: $('control-dock'),
  btnDockToggle: $('btn-dock-toggle'),
  btnPickRefs: $('btn-pick-refs'),
  btnClearRefs: $('btn-clear-refs'),
  btnStartWebxr: $('btn-start-webxr'),
  webxrSupportHint: $('webxr-support-hint'),
  btnStartIosLidar: $('btn-start-ios-lidar'),
  btnStartCamera: $('btn-start-camera'),
  btnStartAruco: $('btn-start-aruco'),
  cvControls: $('cv-controls'),
  btnCvSnap: $('btn-cv-snap'),
  btnCvVision: $('btn-cv-vision'),
  btnCvTrack: $('btn-cv-track'),
  btnGyro: $('btn-gyro'),
  arucoControls: $('aruco-controls'),
  inputMarkerMm: $('input-marker-mm'),
  btnArucoLock: $('btn-aruco-lock'),
  sliderOpacity: $('slider-opacity'),
  opacityVal: $('opacity-val'),
  nudgeReadout: $('nudge-readout'),
  btnNudgeReset: $('btn-nudge-reset'),
  qcNote: $('qc-note'),
  btnQcOk: $('btn-qc-ok'),
  btnQcNok: $('btn-qc-nok'),
  qcLog: $('qc-log'),
  toastContainer: $('toast-container'),
};

let webxrSupported = false;
const hasNativeARCore = () => Boolean(window.NanoMetalNative && typeof window.NanoMetalNative.hasNativeARCore === 'function' && window.NanoMetalNative.hasNativeARCore());
let lastLoadedGlbBuffer = null;
let lastLoadedModelName = 'Model';
let nudgeStepMm = 1;
const qcHistory = [];
let currentProject = null; // { projectName, zipFileName, items }
let activePozId = null;
let pozCategoryFilter = 'all';
let pozStatusFilter = 'all';
let pozGroupBy = 'prefix';
let pozSortBy = 'name-asc';
const collapsedGroups = new Set();

function showToast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  els.toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function setLoading(active, title = 'Yükleniyor...', detail = '') {
  els.loadingOverlay.classList.toggle('hidden', !active);
  els.loadingTitle.textContent = title;
  els.loadingDetail.textContent = detail;
}

function detectFormat(fileName) {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (ext === 'ifc') return 'ifc';
  if (ext === 'step' || ext === 'stp') return 'step';
  if (ext === 'iges' || ext === 'igs') return 'iges';
  if (ext === 'brep' || ext === 'brp') return 'brep';
  if (ext === 'glb' || ext === 'gltf') return 'glb';
  return null;
}

const engine = new ARViewerEngine(els.viewport, els.cameraVideo, {
  edgeOverlayCanvas: els.edgeOverlayCanvas,
  onStateChange: (state) => updateUI(state),
});

function updateUI(state) {
  const hasModel = state.hasModel;
  els.btnPickRefs.disabled = !hasModel || state.mode !== 'setup';
  els.btnClearRefs.disabled = !hasModel || (state.modelRefCount === 0 && state.worldRefCount === 0);
  els.btnPickRefs.textContent = state.pickingModelRefs
    ? `Seçiliyor... (${state.modelRefCount}/${state.maxRefPoints})`
    : `Nokta Seç (${state.modelRefCount}/${state.maxRefPoints})`;

  els.btnStartWebxr.disabled = !hasModel || (!hasNativeARCore() && !webxrSupported);
  if (els.btnStartIosLidar) els.btnStartIosLidar.disabled = !hasModel;
  els.btnStartCamera.disabled = !hasModel;
  els.btnStartAruco.disabled = !hasModel;
  els.btnExitAr.classList.toggle('hidden', state.mode === 'setup');
  if (els.cvControls) {
    els.cvControls.classList.toggle('hidden', state.mode !== 'camera');
    els.btnCvVision.classList.toggle('active', Boolean(state.showEdgeVision));
    els.btnCvTrack.classList.toggle('active', Boolean(state.continuousEdgeTrack));
    els.btnGyro.classList.toggle('active', Boolean(state.gyroEnabled));
  }
  els.arucoControls.classList.toggle('hidden', !(state.mode === 'camera' && state.arucoEnabled));
  els.btnArucoLock.textContent = state.arucoLocked ? 'Kilidi Aç' : 'Pozu Kilitle';

  els.btnQcOk.disabled = !hasModel;
  els.btnQcNok.disabled = !hasModel;

  const nm = state.nudgeMm;
  els.nudgeReadout.textContent = `${nm.x}, ${nm.y}, ${nm.z} mm | ${nm.rotY}°`;

  // WebXR Nokta İşaretle butonu
  const showXrBtn = state.mode === 'webxr' && !state.isAligned;
  els.btnXrPlace.classList.toggle('hidden', !showXrBtn);
  els.xrPlaceLabel.textContent =
    state.modelRefCount >= 2
      ? `W${state.worldRefCount + 1}/${state.modelRefCount}`
      : '1-Tık Yerleştir';

  // Yönlendirme Bandı Metni
  if (!hasModel) {
    els.guideText.textContent = 'Başlamak için IFC / STEP / GLB açın veya "Örnek Çelik" yükleyin.';
  } else if (state.mode === 'setup') {
    if (state.pickingModelRefs) {
      els.guideText.textContent = `Model üzerinde M${state.modelRefCount + 1} referans noktasına (köşe veya delik merkezi) dokunun.`;
    } else if (state.modelRefCount < state.maxRefPoints) {
      els.guideText.textContent = `ARCore için "Nokta Seç" ile ${state.maxRefPoints} referans noktası seçin veya doğrudan Canlı Kamera / ArUco başlatın.`;
    } else {
      els.guideText.textContent = `✓ ${state.modelRefCount} referans noktası hazır! ARCore (WebXR) veya Canlı Kamera başlatabilirsiniz.`;
    }
  } else if (state.mode === 'webxr') {
    if (!state.isAligned) {
      els.guideText.textContent = `ARCore: Kamerayı çelik parçaya doğrultun, yeşil halkayı W${state.worldRefCount + 1} noktasına getirip "Noktayı İşaretle"ye basın.`;
    } else if (state.alignInfo) {
      const d = state.alignInfo.deltaMm;
      const sign = d >= 0 ? '+' : '';
      els.guideText.textContent = `✓ 1:1 Kilitlendi! Ref Boy: ${state.alignInfo.modelDistMm.toFixed(1)} mm | Ölçülen: ${state.alignInfo.worldDistMm.toFixed(1)} mm (ΔL: ${sign}${d.toFixed(1)} mm)`;
    }
  } else if (state.mode === 'camera') {
    if (state.arucoEnabled) {
      if (state.arucoLocked) {
        els.guideText.textContent = '✓ ArUco Pozu Kilitlendi — Plaka & delikleri kontrol edip "Rapor (QC)" ile fotoğraf alabilirsiniz.';
      } else if (state.arucoStatus.startsWith('tracking-')) {
        els.guideText.textContent = `✓ ArUco Etiket algılandı (${state.arucoStatus.replace('tracking-', '#')})! Sabitlemek için "Pozu Kilitle"ye basın.`;
      } else {
        els.guideText.textContent = 'ArUco Etiket #0 aranıyor... Etiketi çelik köşesine koyup kameraya gösterin.';
      }
    } else {
      const matchStr = state.edgeMatchPct > 0 ? ` | Kenar Eşleşme: %${state.edgeMatchPct}` : '';
      const gyroStr = state.gyroEnabled ? ' | Jiroskop AÇIK' : '';
      els.guideText.textContent = `Canlı Kamera CV: Modeli kabaca çeliğin üstüne getirip "⚡ Kenarlara Oturt (CV)"a basın${matchStr}${gyroStr}`;
    }
  }
}

async function loadFromBuffer(buffer, fileName) {
  const format = detectFormat(fileName);
  if (!format) {
    showToast('Desteklenmeyen format! .ifc, .step, .stp, .iges, .igs veya .glb seçin.', 'error');
    return;
  }

  setLoading(true, `${fileName} yükleniyor...`, '3B geometri hazırlanıyor...');
  try {
    let modelData;
    lastLoadedGlbBuffer = null;
    lastLoadedModelName = fileName.replace(/\.[^.]+$/, '');
    if (format === 'ifc') {
      modelData = await loadIfcModel(buffer, fileName, {
        onProgress: (m) => setLoading(true, `${fileName} yükleniyor...`, m),
      });
    } else if (format === 'glb') {
      lastLoadedGlbBuffer = buffer.slice(0);
      modelData = await loadGlbModel(buffer, fileName);
    } else {
      modelData = await loadCadModel(buffer, fileName, format, {
        quality: 'low',
        onProgress: (m) => setLoading(true, `${fileName} yükleniyor...`, m),
      });
    }

    const info = engine.setModel(modelData, 'auto');
    els.modelBadge.textContent = `${fileName} (${(info.size.x * 1000).toFixed(0)}×${(info.size.y * 1000).toFixed(0)}×${(info.size.z * 1000).toFixed(0)} mm)`;
    showToast(`${fileName} yüklendi (${info.meshCount} parça).`, 'success');
  } catch (err) {
    console.error(err);
    showToast(`Model açılamadı: ${err instanceof Error ? err.message : err}`, 'error');
  } finally {
    setLoading(false);
  }
}

// Dosya / Tekla ZIP Seç & Örnek Proje Yükle
els.btnOpenFile.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (file) {
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith('.zip')) {
      setLoading(true, `${file.name} açılıyor...`, 'Asemble ve Part klasörleri taranıyor...');
      try {
        const proj = await loadTeklaProjectZip(buf, file.name);
        openProjectPackage(proj);
        showToast(`${proj.projectName}: ${proj.items.length} poz bulundu.`, 'success');
      } catch (err) {
        showToast(`ZIP açılamadı: ${err instanceof Error ? err.message : err}`, 'error');
      } finally {
        setLoading(false);
      }
    } else {
      await loadFromBuffer(buf, file.name);
    }
  }
  e.target.value = '';
});

function openProjectPackage(project) {
  currentProject = project;
  activePozId = null;
  els.projectTitle.textContent = project.projectName;
  els.btnProjectList.classList.remove('hidden');
  els.projectDrawer.classList.remove('hidden');
  renderPozList();
}

function renderPozList() {
  if (!currentProject) return;
  const query = (els.pozSearch.value || '').trim();
  els.btnClearSearch.classList.toggle('hidden', query.length === 0);

  const allItems = currentProject.items;
  const checkedCount = allItems.filter((i) => i.status !== 'pending').length;
  const okCount = allItems.filter((i) => i.status === 'ok').length;
  const nokCount = allItems.filter((i) => i.status === 'nok').length;
  els.projectProgress.textContent = `${checkedCount}/${allItems.length} kontrol (✓${okCount} · ✕${nokCount})`;

  els.cntAll.textContent = String(allItems.length);
  els.cntAssembly.textContent = String(allItems.filter((i) => i.category === 'assembly').length);
  els.cntPart.textContent = String(allItems.filter((i) => i.category === 'part').length);

  const filtered = allItems.filter((it) => {
    if (pozCategoryFilter !== 'all' && it.category !== pozCategoryFilter) return false;
    if (pozStatusFilter !== 'all' && it.status !== pozStatusFilter) return false;
    return matchesTeklaQuery(it, query);
  });

  // Natural Tekla sıralaması (K2 < K10)
  const statusRank = { nok: 0, pending: 1, ok: 2 };
  filtered.sort((a, b) => {
    if (pozSortBy === 'name-desc') {
      return b.pozName.localeCompare(a.pozName, 'tr', { numeric: true });
    }
    if (pozSortBy === 'status') {
      const d = (statusRank[a.status] ?? 1) - (statusRank[b.status] ?? 1);
      return d !== 0 ? d : a.pozName.localeCompare(b.pozName, 'tr', { numeric: true });
    }
    if (pozSortBy === 'rev') {
      return b.revision.localeCompare(a.revision, 'tr', { numeric: true });
    }
    if (pozSortBy === 'size') {
      return (b.sizeBytes || 0) - (a.sizeBytes || 0);
    }
    return a.pozName.localeCompare(b.pozName, 'tr', { numeric: true });
  });

  if (filtered.length === 0) {
    els.pozList.innerHTML =
      '<div style="padding:18px;color:var(--muted);text-align:center">Aramayla eşleşen poz bulunamadı.<br/><small>İpucu: K*, PL15*, Rev1 gibi arayabilirsiniz.</small></div>';
    return;
  }

  const getGroupKey = (it) => {
    if (pozGroupBy === 'none') return null;
    if (pozGroupBy === 'prefix') return `${it.prefix} Grubu`;
    if (pozGroupBy === 'folder') return it.folder;
    if (pozGroupBy === 'category') {
      return it.category === 'assembly' ? 'Asemble (Assembly)' : it.category === 'part' ? 'Parça (Part)' : 'Diğer Modeller';
    }
    if (pozGroupBy === 'status') {
      return it.status === 'nok' ? '✕ Hatalı Pozlar' : it.status === 'ok' ? '✓ Uygun Pozlar' : '○ Bekleyen Pozlar';
    }
    return it.folder;
  };

  const groups = new Map();
  for (const it of filtered) {
    const gKey = getGroupKey(it) || '__flat__';
    if (!groups.has(gKey)) groups.set(gKey, []);
    groups.get(gKey).push(it);
  }

  els.pozList.innerHTML = '';
  for (const [gKey, list] of groups.entries()) {
    const isCollapsed = gKey !== '__flat__' && !query && collapsedGroups.has(gKey);

    if (gKey !== '__flat__') {
      const doneInGroup = list.filter((x) => x.status !== 'pending').length;
      const hdr = document.createElement('div');
      hdr.className = 'poz-group-hdr';
      hdr.innerHTML = `
        <span>${isCollapsed ? '▸' : '▾'} ${gKey}</span>
        <span class="poz-group-stats">${doneInGroup}/${list.length}</span>
      `;
      hdr.addEventListener('click', () => {
        if (collapsedGroups.has(gKey)) collapsedGroups.delete(gKey);
        else collapsedGroups.add(gKey);
        renderPozList();
      });
      els.pozList.appendChild(hdr);
    }

    if (isCollapsed) continue;

    for (const it of list) {
      const card = document.createElement('div');
      card.className = `poz-card${it.id === activePozId ? ' active' : ''}`;

      const catLabel = it.category === 'assembly' ? 'Asemble' : it.category === 'part' ? 'Part' : 'Model';
      const revHtml = it.revision && it.revision !== '—' ? `<span class="poz-rev">${it.revision}</span>` : '';
      const statusHtml =
        it.status === 'ok'
          ? '<span class="poz-pill ok">✓ Uygun</span>'
          : it.status === 'nok'
            ? '<span class="poz-pill nok">✕ Hatalı</span>'
            : '';

      card.innerHTML = `
        <div class="poz-card-main">
          <div class="poz-name">${it.pozName}</div>
          <div class="poz-meta">
            <span class="poz-pill ${it.category}">${catLabel}</span>
            ${revHtml}
            <span>.${it.ext.toUpperCase()}</span>
            <span>${formatFileSize(it.sizeBytes)}</span>
            ${statusHtml}
          </div>
        </div>
        <div class="poz-actions"></div>
      `;

      const actionsEl = card.querySelector('.poz-actions');
      if (it.hasDrawing && it.getDrawingBlob) {
        const drwBtn = document.createElement('button');
        drwBtn.className = 'btn btn-sm btn-secondary';
        drwBtn.textContent = 'PDF';
        drwBtn.title = `Paftayı aç: ${it.drawingName}`;
        drwBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          const blob = await it.getDrawingBlob();
          const url = URL.createObjectURL(blob);
          window.open(url, '_blank');
        });
        actionsEl.appendChild(drwBtn);
      }

      const arBtn = document.createElement('button');
      arBtn.className = 'btn btn-sm btn-accent';
      arBtn.textContent = 'AR';
      arBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectProjectPoz(it);
      });
      actionsEl.appendChild(arBtn);

      card.addEventListener('click', () => selectProjectPoz(it));
      els.pozList.appendChild(card);
    }
  }
}

async function selectProjectPoz(item) {
  activePozId = item.id;
  els.projectDrawer.classList.add('hidden');
  renderPozList();

  if (item.isDemoSteel) {
    lastLoadedGlbBuffer = null;
    lastLoadedModelName = item.pozName;
    const sample = buildSampleSteelAssembly();
    const info = engine.setModel(sample, 'y');
    els.modelBadge.textContent = `${item.pozName} (300×615×300 mm)`;
    showToast(`${item.pozName} yüklendi (${info.meshCount} parça).`, 'success');
  } else if (item.sampleUrl) {
    setLoading(true, `${item.pozName} yükleniyor...`, 'Örnek model alınıyor...');
    try {
      const res = await fetch(item.sampleUrl);
      const buf = await res.arrayBuffer();
      await loadFromBuffer(buf, item.fileName);
    } finally {
      setLoading(false);
    }
  } else if (item.getModelBuffer) {
    const buf = await item.getModelBuffer();
    await loadFromBuffer(buf, item.fileName);
  }

  // Poz seçilince otomatik AR başlat (Android APK'da GERÇEK Native Google ARCore 6DoF!)
  if (els.chkAutoAr.checked) {
    if (hasNativeARCore()) {
      await launchNativeARCoreWithCurrentModel(item.pozName);
    } else {
      try {
        engine.aruco.setMarkerSizeMm(Number(els.inputMarkerMm.value) || 100);
        await engine.startCameraAR(true);
        showToast(`${item.pozName} için AR Kamera başlatıldı.`, 'success');
      } catch {
        showToast('Model 3B olarak açıldı.', 'info');
      }
    }
  }
}

function uint8ToBase64(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

async function launchNativeARCoreWithCurrentModel(label = lastLoadedModelName) {
  const bridge = window.NanoMetalNative;
  if (!bridge || !hasNativeARCore()) return false;

  setLoading(true, 'Native ARCore 6DoF hazırlanıyor...', '3B model GPU için aktarılıyor...');
  try {
    let glbBuf = lastLoadedGlbBuffer;
    if (!glbBuf) {
      glbBuf = await engine.exportActiveGlbBuffer();
    }
    if (!glbBuf || glbBuf.byteLength === 0) {
      throw new Error('3B model aktarılamadı.');
    }

    bridge.beginGlbTransfer();
    const u8 = new Uint8Array(glbBuf);
    const CHUNK = 512 * 1024;
    for (let off = 0; off < u8.length; off += CHUNK) {
      const slice = u8.subarray(off, Math.min(off + CHUNK, u8.length));
      bridge.appendGlbChunk(uint8ToBase64(slice));
    }
    setLoading(false);
    bridge.launchNativeAR(label || 'Model');
    return true;
  } catch (err) {
    setLoading(false);
    showToast(`Native ARCore başlatılamadı: ${err instanceof Error ? err.message : err}`, 'error');
    return false;
  }
}

els.btnLoadSteel.addEventListener('click', () => {
  const demo = buildDemoTeklaProject();
  openProjectPackage(demo);
  showToast('Örnek Tekla proje paketi açıldı. Bir Asemble veya Part pozu seçin.', 'info');
});

els.btnProjectList.addEventListener('click', () => {
  els.projectDrawer.classList.toggle('hidden');
});
els.btnCloseDrawer.addEventListener('click', () => {
  els.projectDrawer.classList.add('hidden');
});
els.pozSearch.addEventListener('input', () => renderPozList());
els.btnClearSearch.addEventListener('click', () => {
  els.pozSearch.value = '';
  renderPozList();
});
document.querySelectorAll('[data-poz-cat]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-poz-cat]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    pozCategoryFilter = btn.getAttribute('data-poz-cat') || 'all';
    renderPozList();
  });
});
document.querySelectorAll('[data-poz-status]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-poz-status]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    pozStatusFilter = btn.getAttribute('data-poz-status') || 'all';
    renderPozList();
  });
});
els.selGroupBy.addEventListener('change', (e) => {
  pozGroupBy = e.target.value;
  collapsedGroups.clear();
  renderPozList();
});
els.selSortBy.addEventListener('change', (e) => {
  pozSortBy = e.target.value;
  renderPozList();
});
els.btnExportQcCsv.addEventListener('click', () => {
  if (!currentProject) return;
  const header = ['Poz No', 'Onek', 'Tip', 'Revizyon', 'Klasor', 'Format', 'Durum', 'Not'];
  const rows = currentProject.items.map((it) => [
    it.pozName,
    it.prefix,
    it.category === 'assembly' ? 'Asemble' : it.category === 'part' ? 'Part' : 'Model',
    it.revision,
    it.folder,
    it.ext.toUpperCase(),
    it.status === 'ok' ? 'UYGUN' : it.status === 'nok' ? 'HATALI' : 'BEKLIYOR',
    (it.note || '').replaceAll('"', '""'),
  ]);
  const csv = '\uFEFF' + [header, ...rows].map((r) => r.map((v) => `"${v}"`).join(';')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${currentProject.projectName}-QC-Rapor.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast('QC kontrol raporu CSV olarak indirildi.', 'success');
});

// Yazdırılabilir ArUco SVG Etiketi İndir
els.btnArucoSvg.addEventListener('click', () => {
  try {
    const mm = Number(els.inputMarkerMm.value) || 100;
    const svg = engine.aruco.generatePrintableSvg(0, mm);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `NanoMetal-ArUco-ID0-${mm}mm.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`1:1 ölçekli ${mm}×${mm} mm ArUco etiketi indirildi.`, 'success');
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error');
  }
});

// Sekmeler & Dock Küçültme
document.querySelectorAll('.dock-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.getAttribute('data-tab');
    document.querySelectorAll('.dock-tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.querySelector(`[data-pane="${target}"]`)?.classList.add('active');
    els.controlDock.classList.remove('collapsed');
    els.btnDockToggle.textContent = '▾';
  });
});

els.btnDockToggle.addEventListener('click', () => {
  const collapsed = els.controlDock.classList.toggle('collapsed');
  els.btnDockToggle.textContent = collapsed ? '▴' : '▾';
});

// Referans Noktası Kontrolleri
document.querySelectorAll('[data-ref-count]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-ref-count]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    engine.setMaxRefPoints(Number(btn.getAttribute('data-ref-count')));
  });
});

els.btnPickRefs.addEventListener('click', () => {
  engine.setPickingModelRefs(!engine.pickingModelRefs);
});
els.btnClearRefs.addEventListener('click', () => {
  engine.clearRefPoints();
});

// AR Başlatma Butonları
els.btnStartWebxr.addEventListener('click', async () => {
  if (hasNativeARCore()) {
    await launchNativeARCoreWithCurrentModel(lastLoadedModelName);
    return;
  }
  try {
    await engine.startWebXR(els.overlayRoot);
    showToast('ARCore WebXR başlatıldı. Referans noktalarını işaretleyin.', 'success');
  } catch (err) {
    showToast(`WebXR başlatılamadı: ${err instanceof Error ? err.message : err}`, 'error');
  }
});

els.btnXrPlace.addEventListener('click', () => {
  const ok = engine.placeWebXRWorldPoint();
  if (!ok) {
    showToast('Önce kamerayı yüzeye doğrultup yeşil halkanın görünmesini bekleyin.', 'info');
  }
});

// iPhone / iPad Safari: Native Apple ARKit + LiDAR (AR Quick Look .USDZ)
if (els.btnStartIosLidar) {
  els.btnStartIosLidar.addEventListener('click', async () => {
    setLoading(true, 'Apple ARKit (LiDAR) hazırlanıyor...', '1:1 ölçekli USDZ üretiliyor...');
    try {
      const usdzBlob = await engine.exportActiveUsdzBlob();
      if (!usdzBlob) throw new Error('USDZ oluşturulamadı.');
      const url = URL.createObjectURL(usdzBlob);
      const a = document.createElement('a');
      a.setAttribute('rel', 'ar');
      a.setAttribute('href', url);
      a.setAttribute('download', `${lastLoadedModelName || 'NanoMetal'}.usdz`);
      const img = document.createElement('img');
      img.width = 1;
      img.height = 1;
      a.appendChild(img);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      showToast('Apple ARKit (LiDAR) başlatıldı — gerçek 1:1 ölçekte yerleştirebilirsiniz.', 'success');
    } catch (err) {
      showToast(`ARKit USDZ hatası: ${err instanceof Error ? err.message : err}`, 'error');
    } finally {
      setLoading(false);
    }
  });
}

els.btnStartCamera.addEventListener('click', async () => {
  try {
    await engine.startCameraAR(false);
    engine.setShowEdgeVision(true);
    showToast('Canlı Kamera + Sobel Kenar Tespiti açıldı. Modeli yaklaştırıp "⚡ Kenarlara Oturt"a basın.', 'success');
  } catch (err) {
    showToast(`Kamera açılamadı: ${err instanceof Error ? err.message : err}`, 'error');
  }
});

if (els.btnCvSnap) {
  els.btnCvSnap.addEventListener('click', () => {
    const res = engine.snapModelToCameraEdges();
    if (res.ok) {
      showToast(`Kenar eşleştirme tamamlandı — Uyum: %${res.matchPct}`, res.matchPct >= 45 ? 'success' : 'info');
    }
  });
}

if (els.btnCvVision) {
  els.btnCvVision.addEventListener('click', () => {
    engine.setShowEdgeVision(!engine.showEdgeVision);
  });
}

if (els.btnCvTrack) {
  els.btnCvTrack.addEventListener('click', () => {
    engine.setContinuousEdgeTrack(!engine.continuousEdgeTrack);
    showToast(
      engine.continuousEdgeTrack ? 'Sürekli Kenar Takibi (CV) AÇILDI.' : 'Sürekli Kenar Takibi kapatıldı.',
      'info'
    );
  });
}

if (els.btnGyro) {
  els.btnGyro.addEventListener('click', async () => {
    try {
      await engine.setGyroTracking(!engine.gyroEnabled);
      showToast(engine.gyroEnabled ? 'Jiroskop hareket takibi AÇILDI ✓' : 'Jiroskop kapatıldı.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  });
}

els.btnStartAruco.addEventListener('click', async () => {
  try {
    engine.aruco.setMarkerSizeMm(Number(els.inputMarkerMm.value) || 100);
    await engine.startCameraAR(true);
    showToast('ArUco Otomatik Snap aktif. Etiket #0 kameraya gösterin.', 'success');
  } catch (err) {
    showToast(`ArUco başlatılamadı: ${err instanceof Error ? err.message : err}`, 'error');
  }
});

els.inputMarkerMm.addEventListener('change', () => {
  engine.aruco.setMarkerSizeMm(Number(els.inputMarkerMm.value) || 100);
});

els.btnArucoLock.addEventListener('click', () => engine.toggleArucoLock());

els.btnExitAr.addEventListener('click', async () => {
  await engine.stopWebXR();
  await engine.stopCameraAR();
});

// Tarama / X-Ray Kontrolleri
els.sliderOpacity.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  els.opacityVal.textContent = `${val}%`;
  engine.setOpacity(val / 100);
});

document.querySelectorAll('[data-style]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-style]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    engine.setOverlayStyle(btn.getAttribute('data-style'));
  });
});

// Milimetrik İnce Ayar
document.querySelectorAll('[data-nudge-step]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-nudge-step]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    nudgeStepMm = Number(btn.getAttribute('data-nudge-step')) || 1;
  });
});

document.querySelectorAll('[data-nudge]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const [axis, dirStr] = btn.getAttribute('data-nudge').split(',');
    const dir = Number(dirStr);
    if (axis === 'x') engine.nudgePosition(dir * nudgeStepMm, 0, 0);
    else if (axis === 'y') engine.nudgePosition(0, dir * nudgeStepMm, 0);
    else if (axis === 'z') engine.nudgePosition(0, 0, dir * nudgeStepMm);
    else if (axis === 'r') engine.nudgeRotationY(dir);
  });
});

els.btnNudgeReset.addEventListener('click', () => {
  engine.resetNudge();
  engine.emitState();
});

// QC Kanıt Fotoğrafı & WhatsApp / Paylaşım
async function handleQcCapture(verdict) {
  const note = (els.qcNote.value || '').trim();
  const blob = await engine.captureSnapshot(verdict, note);
  if (!blob) return;

  const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
  const fileName = `NanoMetal-AR-${verdict}-${stamp}.png`;

  qcHistory.unshift(`${new Date().toLocaleTimeString('tr-TR')} — ${verdict}${note ? `: ${note}` : ''}`);
  els.qcLog.innerHTML = qcHistory.slice(0, 5).map((l) => `<div>${l}</div>`).join('');

  // Aktif Tekla pozunun durumunu proje listesine işle
  if (currentProject && activePozId) {
    const poz = currentProject.items.find((i) => i.id === activePozId);
    if (poz) {
      poz.status = verdict === 'UYGUN' ? 'ok' : 'nok';
      poz.note = note;
      renderPozList();
    }
  }

  // Mobil tarayıcıda doğrudan WhatsApp / Paylaş menüsü
  const file = new File([blob], fileName, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        title: `Nano Metal AR QC — ${verdict}`,
        text: note || `AR İmalat Kontrolü: ${verdict}`,
        files: [file],
      });
      return;
    } catch {
      // Kullanıcı iptal ettiyse indir
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`${fileName} kaydedildi.`, 'success');
}

els.btnQcOk.addEventListener('click', () => handleQcCapture('UYGUN'));
els.btnQcNok.addEventListener('click', () => handleQcCapture('HATALI'));

// WebXR / Native ARCore desteği kontrolü
if (hasNativeARCore()) {
  els.webxrSupportHint.textContent = 'Native ARCore 6DoF ✓';
  engine.emitState();
} else {
  engine.isWebXRSupported().then((supported) => {
    webxrSupported = supported;
    els.webxrSupportHint.textContent = supported
      ? 'ARCore Hazır ✓'
      : 'Sadece Android Chrome / APK';
    engine.emitState();
  });
}

// Çevrimdışı PWA Service Worker
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  });
}

// Android APK: WhatsApp / Dosyalar'dan gelen Tekla .ZIP veya .IFC/.GLB/.STEP dosyasını doğrudan aç
let nativeFileLoading = false;
async function checkNativeIncomingFile() {
  const nativeBridge = window.NanoMetalNative;
  if (!nativeBridge || nativeFileLoading) return;
  if (!nativeBridge.hasPendingFile()) return;

  nativeFileLoading = true;
  try {
    const fileName = nativeBridge.getPendingFileName() || 'proje.zip';
    const totalSize = Number(nativeBridge.getPendingFileSize()) || 0;
    if (totalSize <= 0) {
      nativeBridge.clearPendingFile();
      return;
    }

    setLoading(true, `${fileName} açılıyor...`, 'Dosya uygulamaya aktarılıyor...');
    const bytes = new Uint8Array(totalSize);
    const CHUNK_SIZE = 2 * 1024 * 1024;
    let offset = 0;

    while (offset < totalSize) {
      const len = Math.min(CHUNK_SIZE, totalSize - offset);
      const b64 = nativeBridge.readPendingFileChunk(offset, len);
      if (!b64) break;
      const bin = atob(b64);
      for (let i = 0; i < bin.length; i++) {
        bytes[offset + i] = bin.charCodeAt(i);
      }
      offset += bin.length;
    }

    nativeBridge.clearPendingFile();

    if (fileName.toLowerCase().endsWith('.zip')) {
      const proj = await loadTeklaProjectZip(bytes.buffer, fileName);
      openProjectPackage(proj);
      showToast(`${proj.projectName}: ${proj.items.length} poz yüklendi.`, 'success');
    } else {
      await loadFromBuffer(bytes.buffer, fileName);
    }
  } catch (err) {
    showToast(`Gelen dosya açılamadı: ${err instanceof Error ? err.message : err}`, 'error');
  } finally {
    setLoading(false);
    nativeFileLoading = false;
  }
}

window.addEventListener('nanometal-native-file', () => {
  checkNativeIncomingFile();
});
checkNativeIncomingFile();
