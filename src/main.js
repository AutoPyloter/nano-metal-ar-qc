import { ARViewerEngine } from './ar/ARViewerEngine.js';
import { loadCadModel } from './loaders/cadLoader.js';
import { loadIfcModel } from './loaders/ifcLoader.js';
import { loadGlbModel, buildSampleSteelAssembly } from './loaders/glbLoader.js';
import { loadTeklaProjectZip, buildDemoTeklaProject } from './loaders/projectZipLoader.js';

const $ = (id) => document.getElementById(id);

const els = {
  overlayRoot: $('ar-overlay-root'),
  cameraVideo: $('camera-video'),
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
  btnCloseDrawer: $('btn-close-drawer'),
  pozSearch: $('poz-search'),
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
  btnStartCamera: $('btn-start-camera'),
  btnStartAruco: $('btn-start-aruco'),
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
let nudgeStepMm = 1;
const qcHistory = [];
let currentProject = null; // { projectName, zipFileName, items }
let activePozId = null;
let pozCategoryFilter = 'all';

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
  onStateChange: (state) => updateUI(state),
});

function updateUI(state) {
  const hasModel = state.hasModel;
  els.btnPickRefs.disabled = !hasModel || state.mode !== 'setup';
  els.btnClearRefs.disabled = !hasModel || (state.modelRefCount === 0 && state.worldRefCount === 0);
  els.btnPickRefs.textContent = state.pickingModelRefs
    ? `Seçiliyor... (${state.modelRefCount}/${state.maxRefPoints})`
    : `Nokta Seç (${state.modelRefCount}/${state.maxRefPoints})`;

  els.btnStartWebxr.disabled = !hasModel || !webxrSupported || state.modelRefCount < 2;
  els.btnStartCamera.disabled = !hasModel;
  els.btnStartAruco.disabled = !hasModel;
  els.btnExitAr.classList.toggle('hidden', state.mode === 'setup');
  els.arucoControls.classList.toggle('hidden', !(state.mode === 'camera' && state.arucoEnabled));
  els.btnArucoLock.textContent = state.arucoLocked ? 'Kilidi Aç' : 'Pozu Kilitle';

  els.btnQcOk.disabled = !hasModel;
  els.btnQcNok.disabled = !hasModel;

  const nm = state.nudgeMm;
  els.nudgeReadout.textContent = `${nm.x}, ${nm.y}, ${nm.z} mm | ${nm.rotY}°`;

  // WebXR Nokta İşaretle butonu
  const showXrBtn = state.mode === 'webxr' && !state.isAligned;
  els.btnXrPlace.classList.toggle('hidden', !showXrBtn);
  els.xrPlaceLabel.textContent = `W${state.worldRefCount + 1}/${state.modelRefCount}`;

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
      els.guideText.textContent = 'Canlı Kamera: 1 parmak döndür, 2 parmak ölçekle/kaydır; "2. Tarama" sekmesinden şeffaflık ve ince ayar yapın.';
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
    if (format === 'ifc') {
      modelData = await loadIfcModel(buffer, fileName, {
        onProgress: (m) => setLoading(true, `${fileName} yükleniyor...`, m),
      });
    } else if (format === 'glb') {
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
  const query = (els.pozSearch.value || '').trim().toLowerCase();
  const checkedCount = currentProject.items.filter((i) => i.status !== 'pending').length;
  els.projectProgress.textContent = `${checkedCount} / ${currentProject.items.length} poz kontrol edildi`;

  const filtered = currentProject.items.filter((it) => {
    if (pozCategoryFilter !== 'all' && it.category !== pozCategoryFilter) return false;
    if (!query) return true;
    return `${it.pozName} ${it.folder} ${it.fileName}`.toLowerCase().includes(query);
  });

  if (filtered.length === 0) {
    els.pozList.innerHTML = '<div style="padding:16px;color:var(--muted);text-align:center">Eşleşen poz bulunamadı.</div>';
    return;
  }

  const byFolder = new Map();
  for (const it of filtered) {
    if (!byFolder.has(it.folder)) byFolder.set(it.folder, []);
    byFolder.get(it.folder).push(it);
  }

  els.pozList.innerHTML = '';
  for (const [folder, list] of byFolder.entries()) {
    const hdr = document.createElement('div');
    hdr.className = 'poz-folder-title';
    hdr.textContent = folder;
    els.pozList.appendChild(hdr);

    for (const it of list) {
      const card = document.createElement('div');
      card.className = `poz-card${it.id === activePozId ? ' active' : ''}`;

      const catLabel = it.category === 'assembly' ? 'Asemble' : it.category === 'part' ? 'Part' : 'Model';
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
            <span>.${it.ext.toUpperCase()}</span>
            ${statusHtml}
          </div>
        </div>
        <div class="poz-actions"></div>
      `;

      const actionsEl = card.querySelector('.poz-actions');
      if (it.hasDrawing && it.getDrawingBlob) {
        const drwBtn = document.createElement('button');
        drwBtn.className = 'btn btn-sm btn-secondary';
        drwBtn.textContent = 'Pafta';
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
      arBtn.textContent = 'AR Seç';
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

  // Poz seçilince otomatik AR kamera + ArUco eşleşmeyi başlat
  if (els.chkAutoAr.checked) {
    try {
      engine.aruco.setMarkerSizeMm(Number(els.inputMarkerMm.value) || 100);
      await engine.startCameraAR(true);
      showToast(`${item.pozName} için AR Kamera + Oto Eşleşme başlatıldı.`, 'success');
    } catch {
      showToast('Model 3B olarak açıldı (kamera izni/donanımı yoksa 3B inceleyebilirsiniz).', 'info');
    }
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
document.querySelectorAll('[data-poz-cat]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-poz-cat]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    pozCategoryFilter = btn.getAttribute('data-poz-cat') || 'all';
    renderPozList();
  });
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

els.btnStartCamera.addEventListener('click', async () => {
  try {
    await engine.startCameraAR(false);
    showToast('Canlı Kamera AR açıldı.', 'success');
  } catch (err) {
    showToast(`Kamera açılamadı: ${err instanceof Error ? err.message : err}`, 'error');
  }
});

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

// WebXR desteği kontrolü
engine.isWebXRSupported().then((supported) => {
  webxrSupported = supported;
  els.webxrSupportHint.textContent = supported
    ? 'ARCore Hazır ✓'
    : 'Sadece Android Chrome';
  engine.emitState();
});

// Çevrimdışı PWA Service Worker
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  });
}
