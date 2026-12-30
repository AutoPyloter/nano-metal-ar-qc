import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { USDZExporter } from 'three/examples/jsm/exporters/USDZExporter.js';
import { SnapEngine } from './SnapEngine.js';
import {
  computeTwoPointAlignment,
  computeThreePointAlignment,
} from './AlignmentMath.js';
import { ArucoTracker } from './ArucoTracker.js';
import { EdgeAlignTracker } from './EdgeAlignTracker.js';

const REF_COLORS = [0x22c55e, 0xf59e0b, 0x38bdf8];

export class ARViewerEngine {
  constructor(container, videoEl, callbacks = {}) {
    this.container = container;
    this.videoEl = videoEl;
    this.callbacks = callbacks;

    this.mode = 'setup'; // 'setup' | 'webxr' | 'camera'
    this.pickingModelRefs = false;
    this.maxRefPoints = 2; // 2 veya 3 nokta hizalama
    this.modelRefPoints = []; // THREE.Vector3[] (modelPivot lokal uzayı)
    this.worldRefPoints = []; // THREE.Vector3[] (AR dünya uzayı)
    this.isAligned = false;
    this.lastAlignInfo = null;

    // Görünüm & Muayene stili
    this.overlayStyle = 'neon-green'; // 'neon-green' | 'magenta' | 'wireframe' | 'original'
    this.opacity = 0.55;
    this.showEdges = true;

    // ArUco
    this.aruco = new ArucoTracker({ markerSizeMm: 100 });
    this.arucoEnabled = false;
    this.arucoLocked = false;
    this.lastArucoDetectTime = 0;
    this.arucoStatus = 'idle';

    // Görüntü İşleme (Sobel + Chamfer 3B->2B Kenar Oturtucu) & Jiroskop Takibi
    this.edgeTracker = new EdgeAlignTracker();
    this.edgeOverlayCanvas = callbacks.edgeOverlayCanvas || null;
    this.showEdgeVision = false;
    this.continuousEdgeTrack = false;
    this.lastEdgeProcessTime = 0;
    this.lastEdgeMatchPct = 0;

    this.gyroEnabled = false;
    this.gyroBaseQuat = null;
    this.gyroLatestQuat = new THREE.Quaternion();
    this.hasGyroSample = false;
    this.camBaseQuat = new THREE.Quaternion();
    this.onDeviceOrientation = this.onDeviceOrientation.bind(this);

    // Three.js Scene
    this.scene = new THREE.Scene();
    this.setupBgColor = new THREE.Color(0x0f141d);
    this.scene.background = this.setupBgColor;

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.01, 200);
    this.camera.position.set(0.9, 0.7, 0.9);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    const isTouch = window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isTouch ? 1.5 : 2));
    this.renderer.xr.enabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };

    this.setupLights();

    // Izgara (sadece kurulum modunda görünür)
    this.helpersGroup = new THREE.Group();
    this.gridHelper = new THREE.GridHelper(2, 20, 0x334155, 0x1e293b);
    this.axesHelper = new THREE.AxesHelper(0.35);
    this.helpersGroup.add(this.gridHelper, this.axesHelper);
    this.scene.add(this.helpersGroup);

    // AR Dünya Kökü -> İnce Ayar (Nudge) -> Model Pivot
    this.arRoot = new THREE.Group();
    this.arRoot.name = '__arRoot';
    this.scene.add(this.arRoot);

    this.nudgeGroup = new THREE.Group();
    this.nudgeGroup.name = '__nudgeGroup';
    this.arRoot.add(this.nudgeGroup);

    this.modelPivot = new THREE.Group();
    this.modelPivot.name = '__modelPivot';
    this.nudgeGroup.add(this.modelPivot);

    // Referans noktası işaretçileri
    this.modelMarkersGroup = new THREE.Group();
    this.modelPivot.add(this.modelMarkersGroup);

    this.worldMarkersGroup = new THREE.Group();
    this.scene.add(this.worldMarkersGroup);

    // WebXR Hit-Test Reticle
    this.reticle = this.createReticle();
    this.reticle.visible = false;
    this.scene.add(this.reticle);

    // WebXR Durumu
    this.xrSession = null;
    this.xrHitTestSource = null;
    this.xrHitTestRequested = false;

    // Canlı Kamera Akışı
    this.cameraStream = null;

    // CAD Modeli & Snap
    this.currentModel = null;
    this.modelRadius = 0.5;
    this.snapEngine = new SnapEngine();
    this.snapEngine.radiusPx = isTouch ? 28 : 20;
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = new THREE.Vector2();

    this.bindEvents();
    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);

    this.renderer.setAnimationLoop((time, frame) => this.renderLoop(time, frame));
  }

  setupLights() {
    this.scene.add(new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.0));
    const key = new THREE.DirectionalLight(0xffffff, 1.25);
    key.position.set(5, 10, 7);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x93c5fd, 0.55);
    fill.position.set(-6, 4, -5);
    this.scene.add(fill);
  }

  createReticle() {
    const group = new THREE.Group();
    const ringGeom = new THREE.RingGeometry(0.018, 0.026, 32).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      side: THREE.DoubleSide,
    });
    const dotGeom = new THREE.CircleGeometry(0.005, 16).rotateX(-Math.PI / 2);
    const dotMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    group.add(new THREE.Mesh(ringGeom, ringMat));
    group.add(new THREE.Mesh(dotGeom, dotMat));
    group.matrixAutoUpdate = false;
    return group;
  }

  bindEvents() {
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', (e) => {
      this.pointerDownPos.set(e.clientX, e.clientY);
    });
    dom.addEventListener('pointerup', (e) => {
      if (this.mode !== 'setup' || !this.pickingModelRefs || !this.currentModel) return;
      const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (moved > 10) return;
      this.pickModelRefAt(e.clientX, e.clientY);
    });
  }

  getPickableMeshes() {
    if (!this.currentModel) return [];
    const meshes = [];
    this.currentModel.group.traverse((obj) => {
      if (obj.isMesh && obj.visible && !obj.userData.isEdgeOverlay) {
        meshes.push(obj);
      }
    });
    return meshes;
  }

  setModel(modelData, upAxis = 'auto') {
    this.clearModel();
    this.currentModel = modelData;

    const group = modelData.group;
    const effectiveUp = upAxis === 'auto' ? (modelData.stats.defaultUpAxis || 'y') : upAxis;
    group.rotation.x = effectiveUp === 'z' ? -Math.PI / 2 : 0;

    // Orijinal materyalleri sakla + yüksek kontrastlı kenar çizgileri oluştur
    this.prepareModelMaterialsAndEdges(group);

    this.arRoot.position.set(0, 0, 0);
    this.arRoot.quaternion.identity();
    this.resetNudge();
    this.modelPivot.position.set(0, 0, 0);
    this.modelPivot.quaternion.identity();
    this.modelPivot.add(group);
    this.modelPivot.updateMatrixWorld(true);

    // Tabanı Y=0 ve X/Z merkezine al (1:1 gerçek metre ölçeği korunur!)
    const rawBox = new THREE.Box3().setFromObject(group);
    if (!rawBox.isEmpty()) {
      const center = rawBox.getCenter(new THREE.Vector3());
      group.position.set(-center.x, -rawBox.min.y, -center.z);
    }

    this.modelPivot.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(this.modelPivot);
    const sphere = new THREE.Sphere();
    bounds.getBoundingSphere(sphere);
    this.modelRadius = Math.max(sphere.radius, 0.05);

    this.rebuildHelpers(this.modelRadius);
    this.applyOverlayAppearance();
    this.edgeTracker.extractModelSamplePoints(this.modelPivot);
    this.fitCamera();
    this.clearRefPoints();

    return {
      size: bounds.getSize(new THREE.Vector3()),
      meshCount: modelData.stats.meshCount,
      triangleCount: modelData.stats.triangleCount,
      format: modelData.stats.format,
    };
  }

  prepareModelMaterialsAndEdges(root) {
    const meshes = [];
    root.traverse((obj) => {
      if (obj.isMesh && !obj.userData.isEdgeOverlay) {
        meshes.push(obj);
      }
    });

    for (const mesh of meshes) {
      mesh.userData._origMat = mesh.material;
      const edgesGeom = new THREE.EdgesGeometry(mesh.geometry, 24);
      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x00ff88,
        transparent: true,
        opacity: 0.92,
      });
      const lines = new THREE.LineSegments(edgesGeom, edgeMat);
      lines.userData.isEdgeOverlay = true;
      mesh.add(lines);
    }
  }

  applyOverlayAppearance() {
    if (!this.currentModel) return;
    const style = this.overlayStyle;
    const op = this.opacity;

    const styleColors = {
      'neon-green': { fill: 0x00e676, edge: 0x00ff88 },
      magenta: { fill: 0xff2e93, edge: 0xff77ba },
      wireframe: { fill: 0x38bdf8, edge: 0x38bdf8 },
    };

    this.currentModel.group.traverse((obj) => {
      if (obj.userData.isEdgeOverlay && obj.material) {
        obj.visible = this.showEdges || style === 'wireframe';
        if (style === 'original') {
          obj.material.color.setHex(0xe2e8f0);
          obj.material.opacity = 0.55;
        } else {
          obj.material.color.setHex(styleColors[style].edge);
          obj.material.opacity = 0.95;
        }
        return;
      }
      if (!obj.isMesh) return;

      // Önceki geçici AR materyalini temizle
      if (obj.userData._arMat) {
        obj.userData._arMat.dispose();
        obj.userData._arMat = null;
      }

      if (style === 'original') {
        const orig = obj.userData._origMat;
        const cloneMat = (m) => {
          const c = m.clone();
          c.transparent = op < 0.99;
          c.opacity = op;
          c.depthWrite = op >= 0.95;
          return c;
        };
        const mat = Array.isArray(orig) ? orig.map(cloneMat) : cloneMat(orig);
        obj.material = mat;
        if (!Array.isArray(mat)) obj.userData._arMat = mat;
      } else if (style === 'wireframe') {
        const mat = new THREE.MeshBasicMaterial({
          color: styleColors.wireframe.fill,
          wireframe: true,
          transparent: true,
          opacity: Math.max(0.18, op * 0.7),
          depthWrite: false,
        });
        obj.material = mat;
        obj.userData._arMat = mat;
      } else {
        const mat = new THREE.MeshStandardMaterial({
          color: styleColors[style].fill,
          emissive: styleColors[style].fill,
          emissiveIntensity: 0.35,
          roughness: 0.4,
          metalness: 0.1,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        obj.material = mat;
        obj.userData._arMat = mat;
      }
    });
  }

  setOverlayStyle(style) {
    this.overlayStyle = style;
    this.applyOverlayAppearance();
  }

  setOpacity(val) {
    this.opacity = THREE.MathUtils.clamp(Number(val), 0.05, 1);
    this.applyOverlayAppearance();
  }

  setShowEdges(show) {
    this.showEdges = Boolean(show);
    this.applyOverlayAppearance();
  }

  rebuildHelpers(radius) {
    this.helpersGroup.remove(this.gridHelper, this.axesHelper);
    this.gridHelper.geometry.dispose();
    this.axesHelper.geometry.dispose();
    const size = Math.max(Math.ceil(radius * 4 * 10) / 10, 0.5);
    this.gridHelper = new THREE.GridHelper(size, 20, 0x3b4a62, 0x1e293b);
    this.axesHelper = new THREE.AxesHelper(radius * 0.75);
    this.helpersGroup.add(this.gridHelper, this.axesHelper);
  }

  fitCamera() {
    if (!this.currentModel) return;
    const box = new THREE.Box3().setFromObject(this.modelPivot);
    if (box.isEmpty()) return;
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    const r = Math.max(sphere.radius, 0.05);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = (r / Math.sin(fov / 2)) * 1.35;
    this.camera.position.copy(sphere.center).add(new THREE.Vector3(1, 0.75, 1).normalize().multiplyScalar(dist));
    this.controls.target.copy(sphere.center);
    this.camera.near = Math.max(r / 1000, 0.002);
    this.camera.far = Math.max(r * 120, 100);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  clearModel() {
    if (!this.currentModel) return;
    const { group, dispose } = this.currentModel;
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.userData?._arMat) o.userData._arMat.dispose();
    });
    this.modelPivot.remove(group);
    if (typeof dispose === 'function') dispose();
    this.currentModel = null;
    this.clearRefPoints();
  }

  // Referans Noktası Seçimi (Model M1, M2, M3)
  setMaxRefPoints(n) {
    this.maxRefPoints = n === 3 ? 3 : 2;
    if (this.modelRefPoints.length > this.maxRefPoints) {
      this.modelRefPoints = this.modelRefPoints.slice(0, this.maxRefPoints);
      this.rebuildModelMarkers();
    }
    this.emitState();
  }

  setPickingModelRefs(active) {
    this.pickingModelRefs = Boolean(active);
    this.renderer.domElement.style.cursor = active ? 'crosshair' : 'default';
    this.emitState();
  }

  clearRefPoints() {
    this.modelRefPoints = [];
    this.worldRefPoints = [];
    this.isAligned = false;
    this.lastAlignInfo = null;
    this.rebuildModelMarkers();
    this.rebuildWorldMarkers();
    this.emitState();
  }

  pickModelRefAt(clientX, clientY) {
    if (this.modelRefPoints.length >= this.maxRefPoints) {
      this.modelRefPoints = [];
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const ndc = new THREE.Vector2((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.getPickableMeshes(), false);
    if (!hits.length) return;

    const snapped = this.snapEngine.resolve(hits[0], mx, my, this.camera, rect.width, rect.height, null);
    const worldPt = snapped ? snapped.point : hits[0].point;

    // modelPivot lokal koordinatına çevir
    this.modelPivot.updateMatrixWorld(true);
    const localPt = this.modelPivot.worldToLocal(worldPt.clone());
    this.modelRefPoints.push(localPt);
    this.rebuildModelMarkers();

    if (this.modelRefPoints.length >= this.maxRefPoints) {
      this.pickingModelRefs = false;
      this.renderer.domElement.style.cursor = 'default';
    }
    this.emitState(snapped?.detailLabel || 'Yüzey');
  }

  makeMarkerSphere(pos, colorHex, radius) {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 16, 16),
      new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false })
    );
    m.position.copy(pos);
    m.renderOrder = 999;
    return m;
  }

  rebuildModelMarkers() {
    while (this.modelMarkersGroup.children.length) {
      const c = this.modelMarkersGroup.children[0];
      this.modelMarkersGroup.remove(c);
      c.geometry.dispose();
      c.material.dispose();
    }
    const r = Math.max(this.modelRadius * 0.025, 0.008);
    this.modelRefPoints.forEach((pt, idx) => {
      this.modelMarkersGroup.add(this.makeMarkerSphere(pt, REF_COLORS[idx % 3], r));
    });
  }

  rebuildWorldMarkers() {
    while (this.worldMarkersGroup.children.length) {
      const c = this.worldMarkersGroup.children[0];
      this.worldMarkersGroup.remove(c);
      c.geometry.dispose();
      c.material.dispose();
    }
    this.worldRefPoints.forEach((pt, idx) => {
      this.worldMarkersGroup.add(this.makeMarkerSphere(pt, REF_COLORS[idx % 3], 0.012));
    });
  }

  // ===== WEBXR (ARCore) MODU =====
  async isWebXRSupported() {
    if (!navigator.xr || typeof navigator.xr.isSessionSupported !== 'function') {
      return false;
    }
    try {
      return await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      return false;
    }
  }

  async startWebXR(domOverlayRoot) {
    if (!this.currentModel) throw new Error('Önce bir 3B model yükleyin.');

    await this.stopCameraAR();
    const sessionInit = {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay', 'anchors', 'depth-sensing'],
      depthSensing: {
        usagePreference: ['cpu-optimized', 'gpu-optimized'],
        dataFormatPreference: ['luminance-alpha', 'float32'],
      },
    };
    if (domOverlayRoot) {
      sessionInit.domOverlay = { root: domOverlayRoot };
    }

    const session = await navigator.xr.requestSession('immersive-ar', sessionInit);
    this.xrSession = session;
    this.xrHitTestSource = null;
    this.xrHitTestRequested = false;

    this.mode = 'webxr';
    this.scene.background = null;
    this.helpersGroup.visible = false;
    this.controls.enabled = false;
    this.worldRefPoints = [];
    this.isAligned = false;
    this.lastAlignInfo = null;
    this.arRoot.visible = false; // Nokta(lar) işaretlenince görünür olacak
    this.rebuildWorldMarkers();

    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);

    session.addEventListener('end', () => {
      this.xrSession = null;
      this.xrHitTestSource = null;
      this.xrHitTestRequested = false;
      this.reticle.visible = false;
      this.returnToSetupMode();
    });

    this.emitState();
  }

  placeWebXRWorldPoint() {
    if (this.mode !== 'webxr' || !this.reticle.visible) return false;
    const pt = new THREE.Vector3().setFromMatrixPosition(this.reticle.matrix);

    // Modelde referans noktasi secilmediyse: 1-Tikla Aninda Yerlestir (ARCore 6DoF)
    if (this.modelRefPoints.length < 2) {
      const quat = new THREE.Quaternion().setFromRotationMatrix(this.reticle.matrix);
      this.arRoot.position.copy(pt);
      this.arRoot.quaternion.copy(quat);
      this.resetNudge();
      this.arRoot.visible = true;
      this.isAligned = true;
      this.lastAlignInfo = null;
      this.worldRefPoints = [pt];
      this.rebuildWorldMarkers();
      this.emitState();
      return true;
    }

    if (this.worldRefPoints.length >= this.modelRefPoints.length) {
      this.worldRefPoints = [];
      this.isAligned = false;
      this.arRoot.visible = false;
    }

    this.worldRefPoints.push(pt);
    this.rebuildWorldMarkers();

    if (this.worldRefPoints.length >= this.modelRefPoints.length) {
      let align;
      if (this.modelRefPoints.length >= 3 && this.worldRefPoints.length >= 3) {
        align = computeThreePointAlignment(
          this.modelRefPoints[0],
          this.modelRefPoints[1],
          this.modelRefPoints[2],
          this.worldRefPoints[0],
          this.worldRefPoints[1],
          this.worldRefPoints[2]
        );
      } else {
        align = computeTwoPointAlignment(
          this.modelRefPoints[0],
          this.modelRefPoints[1],
          this.worldRefPoints[0],
          this.worldRefPoints[1]
        );
      }

      this.arRoot.position.copy(align.position);
      this.arRoot.quaternion.copy(align.quaternion);
      this.resetNudge();
      this.arRoot.visible = true;
      this.isAligned = true;
      this.lastAlignInfo = align;
    }

    this.emitState();
    return true;
  }

  async stopWebXR() {
    if (this.xrSession) {
      await this.xrSession.end();
    }
  }

  // ===== CANLI KAMERA + ARUCO / MANUEL OVERLAY MODU =====
  async startCameraAR(enableAruco = false) {
    if (!this.currentModel) throw new Error('Önce bir 3B model yükleyin.');
    await this.stopWebXR();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Bu tarayıcı kamera erişimini desteklemiyor (HTTPS bağlantısı gerekir).');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });

    this.cameraStream = stream;
    this.videoEl.srcObject = stream;
    this.videoEl.classList.remove('hidden');
    await this.videoEl.play();

    this.mode = 'camera';
    this.scene.background = null;
    this.helpersGroup.visible = false;
    this.arRoot.visible = true;
    this.arRoot.position.set(0, 0, 0);
    this.arRoot.quaternion.identity();
    this.resetNudge();

    this.arucoEnabled = Boolean(enableAruco);
    this.arucoLocked = false;
    this.aruco.resetSmoothing();
    this.controls.enabled = !this.arucoEnabled;

    if (!this.arucoEnabled) {
      this.fitCamera();
    } else {
      // ArUco kamera uzayında çalışır: kamera orijinde (-Z'ye bakar)
      this.camera.position.set(0, 0, 0);
      this.camera.quaternion.identity();
      this.camera.updateMatrixWorld(true);
    }

    this.emitState();
  }

  setArucoEnabled(enabled) {
    this.arucoEnabled = Boolean(enabled);
    this.arucoLocked = false;
    this.aruco.resetSmoothing();
    if (this.mode === 'camera') {
      this.controls.enabled = !this.arucoEnabled;
      if (this.arucoEnabled) {
        this.camera.position.set(0, 0, 0);
        this.camera.quaternion.identity();
      } else {
        this.arRoot.position.set(0, 0, 0);
        this.arRoot.quaternion.identity();
        this.fitCamera();
      }
    }
    this.emitState();
  }

  toggleArucoLock() {
    this.arucoLocked = !this.arucoLocked;
    this.emitState();
  }

  async stopCameraAR() {
    this.setGyroTracking(false);
    this.setShowEdgeVision(false);
    this.continuousEdgeTrack = false;
    if (this.cameraStream) {
      this.cameraStream.getTracks().forEach((t) => t.stop());
      this.cameraStream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl.classList.add('hidden');
    }
    this.arucoEnabled = false;
    this.arucoLocked = false;
    if (this.mode === 'camera') {
      this.returnToSetupMode();
    }
  }

  // ===== GÖRÜNTÜ İŞLEME KENAR OTURTMA & JİROSKOP TAKİBİ =====
  setShowEdgeVision(show) {
    this.showEdgeVision = Boolean(show);
    if (this.edgeOverlayCanvas) {
      this.edgeOverlayCanvas.classList.toggle('hidden', !this.showEdgeVision);
      if (!this.showEdgeVision) {
        const ctx = this.edgeOverlayCanvas.getContext('2d');
        ctx?.clearRect(0, 0, this.edgeOverlayCanvas.width, this.edgeOverlayCanvas.height);
      }
    }
    this.emitState();
  }

  setContinuousEdgeTrack(enabled) {
    this.continuousEdgeTrack = Boolean(enabled);
    if (this.continuousEdgeTrack && !this.showEdgeVision) {
      this.setShowEdgeVision(true);
    }
    this.emitState();
  }

  snapModelToCameraEdges() {
    if (this.mode !== 'camera' || !this.currentModel) {
      return { ok: false, matchPct: 0 };
    }
    this.edgeTracker.processVideoFrame(this.videoEl, this.edgeOverlayCanvas, this.showEdgeVision);
    const res = this.edgeTracker.optimizeAlignment(this.nudgeGroup, this.modelPivot, this.camera, true);
    this.lastEdgeMatchPct = res.matchPct;
    this.emitState();
    return { ok: true, ...res };
  }

  async setGyroTracking(enabled) {
    if (!enabled) {
      this.gyroEnabled = false;
      this.gyroBaseQuat = null;
      window.removeEventListener('deviceorientation', this.onDeviceOrientation);
      if (this.mode === 'camera' && !this.arucoEnabled) {
        this.controls.enabled = true;
      }
      this.emitState();
      return true;
    }

    // iOS 13+ Safari için açık kullanıcı izni gerekir
    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function'
    ) {
      const perm = await DeviceOrientationEvent.requestPermission();
      if (perm !== 'granted') {
        throw new Error('Jiroskop sensörü izni verilmedi.');
      }
    }

    this.gyroEnabled = true;
    this.gyroBaseQuat = null;
    this.hasGyroSample = false;
    this.camBaseQuat.copy(this.camera.quaternion);
    this.controls.enabled = false;
    window.addEventListener('deviceorientation', this.onDeviceOrientation, true);
    this.emitState();
    return true;
  }

  onDeviceOrientation(ev) {
    if (!this.gyroEnabled || ev.alpha === null || ev.beta === null || ev.gamma === null) return;
    const alpha = THREE.MathUtils.degToRad(ev.alpha);
    const beta = THREE.MathUtils.degToRad(ev.beta);
    const gamma = THREE.MathUtils.degToRad(ev.gamma);
    const euler = new THREE.Euler(beta, alpha, -gamma, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(euler);
    const screenAdj = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
    q.multiply(screenAdj);

    if (!this.gyroBaseQuat) {
      this.gyroBaseQuat = q.clone().invert();
      this.camBaseQuat.copy(this.camera.quaternion);
    }
    this.gyroLatestQuat.copy(this.camBaseQuat).multiply(this.gyroBaseQuat.clone().multiply(q));
    this.hasGyroSample = true;
  }

  returnToSetupMode() {
    this.mode = 'setup';
    this.scene.background = this.setupBgColor;
    this.helpersGroup.visible = true;
    this.arRoot.visible = true;
    this.arRoot.position.set(0, 0, 0);
    this.arRoot.quaternion.identity();
    this.resetNudge();
    this.controls.enabled = true;
    this.fitCamera();
    this.emitState();
  }

  // ===== MİLİMETRİK İNCE AYAR (NUDGE) =====
  nudgePosition(dxMm, dyMm, dzMm) {
    this.nudgeGroup.position.x += dxMm / 1000;
    this.nudgeGroup.position.y += dyMm / 1000;
    this.nudgeGroup.position.z += dzMm / 1000;
    this.emitState();
  }

  nudgeRotationY(deg) {
    this.nudgeGroup.rotation.y += THREE.MathUtils.degToRad(deg);
    this.emitState();
  }

  resetNudge() {
    this.nudgeGroup.position.set(0, 0, 0);
    this.nudgeGroup.rotation.set(0, 0, 0);
  }

  /**
   * Yüklü modeli Native Android ARCore aktivitesine aktarmak için 1:1 metre .GLB ArrayBuffer üretir.
   */
  async exportActiveGlbBuffer() {
    if (!this.currentModel) return null;
    const exportRoot = new THREE.Group();
    exportRoot.name = this.currentModel.group.name || 'Model';
    this.modelPivot.updateMatrixWorld(true);
    this.currentModel.group.traverse((obj) => {
      if (!obj.isMesh || obj.userData.isEdgeOverlay || !obj.visible) return;
      const mat = new THREE.MeshStandardMaterial({ color: 0x64748b });
      const cloned = new THREE.Mesh(obj.geometry, mat);
      obj.updateMatrixWorld(true);
      cloned.applyMatrix4(obj.matrixWorld);
      exportRoot.add(cloned);
    });
    const exporter = new GLTFExporter();
    return exporter.parseAsync(exportRoot, { binary: true });
  }

  /**
   * iPhone / iPad Safari (Apple ARKit + LiDAR) AR Quick Look için 1:1 metre .USDZ üretir.
   * Seçili Neon Yeşil / Magenta / Orijinal rengi ve şeffaflığı korur.
   */
  async exportActiveUsdzBlob() {
    if (!this.currentModel) return null;
    const exportRoot = new THREE.Group();
    exportRoot.name = this.currentModel.group.name || 'SteelModel';
    this.modelPivot.updateMatrixWorld(true);

    const colorHex =
      this.overlayStyle === 'magenta'
        ? 0xff2e93
        : this.overlayStyle === 'wireframe'
          ? 0x38bdf8
          : this.overlayStyle === 'original'
            ? 0x64748b
            : 0x00e676;

    const arMat = new THREE.MeshStandardMaterial({
      color: colorHex,
      roughness: 0.45,
      metalness: 0.2,
      transparent: this.opacity < 0.98,
      opacity: this.opacity,
    });

    this.currentModel.group.traverse((obj) => {
      if (!obj.isMesh || obj.userData.isEdgeOverlay || !obj.visible) return;
      const cloned = new THREE.Mesh(obj.geometry, arMat);
      obj.updateMatrixWorld(true);
      cloned.applyMatrix4(obj.matrixWorld);
      exportRoot.add(cloned);
    });

    const exporter = new USDZExporter();
    const arraybuffer = await exporter.parseAsync(exportRoot);
    arMat.dispose();
    return new Blob([arraybuffer], { type: 'model/vnd.usdz+zip' });
  }

  // ===== KANIT FOTOĞRAFI (KAMERA + 3B AR + DAMGA) =====
  async captureSnapshot(verdict = 'KONTROL', note = '') {
    const glCanvas = this.renderer.domElement;
    const w = glCanvas.width || 1280;
    const h = glCanvas.height || 720;

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');

    // Arka plan: canlı kamera varsa çiz
    if (this.mode === 'camera' && this.videoEl && this.videoEl.readyState >= 2) {
      const vw = this.videoEl.videoWidth || w;
      const vh = this.videoEl.videoHeight || h;
      const scale = Math.max(w / vw, h / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(this.videoEl, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = '#0f141d';
      ctx.fillRect(0, 0, w, h);
    }

    // 3B WebGL katmanı
    this.renderer.render(this.scene, this.camera);
    ctx.drawImage(glCanvas, 0, 0, w, h);

    // Alt mühendislik QC damgası
    const barH = Math.max(76, Math.round(h * 0.1));
    ctx.fillStyle = 'rgba(15, 20, 29, 0.86)';
    ctx.fillRect(0, h - barH, w, barH);

    const badgeColor =
      verdict === 'UYGUN' ? '#22c55e' : verdict === 'HATALI' ? '#ef4444' : '#38bdf8';
    ctx.fillStyle = badgeColor;
    ctx.fillRect(0, h - barH, 10, barH);

    const pad = Math.round(barH * 0.24);
    ctx.fillStyle = '#f8fafc';
    ctx.font = `bold ${Math.round(barH * 0.28)}px Segoe UI, sans-serif`;
    const modelName = this.currentModel?.group?.name || 'Model';
    ctx.fillText(`NANO METAL AR QC  |  ${verdict}  |  ${modelName}`, pad + 12, h - barH + Math.round(barH * 0.42));

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `${Math.round(barH * 0.22)}px Segoe UI, sans-serif`;
    const deltaStr = this.lastAlignInfo
      ? `Ref ΔL: ${this.lastAlignInfo.deltaMm >= 0 ? '+' : ''}${this.lastAlignInfo.deltaMm.toFixed(1)} mm`
      : `Mod: ${this.mode.toUpperCase()}`;
    const stamp = `${new Date().toLocaleString('tr-TR')}  •  ${deltaStr}${note ? `  •  Not: ${note}` : ''}`;
    ctx.fillText(stamp, pad + 12, h - barH + Math.round(barH * 0.78));

    return new Promise((resolve) => out.toBlob((blob) => resolve(blob), 'image/png'));
  }

  emitState(snapLabel = null) {
    if (!this.callbacks.onStateChange) return;
    this.callbacks.onStateChange({
      mode: this.mode,
      hasModel: Boolean(this.currentModel),
      pickingModelRefs: this.pickingModelRefs,
      maxRefPoints: this.maxRefPoints,
      modelRefCount: this.modelRefPoints.length,
      worldRefCount: this.worldRefPoints.length,
      isAligned: this.isAligned,
      alignInfo: this.lastAlignInfo,
      arucoEnabled: this.arucoEnabled,
      arucoLocked: this.arucoLocked,
      arucoStatus: this.arucoStatus,
      showEdgeVision: this.showEdgeVision,
      continuousEdgeTrack: this.continuousEdgeTrack,
      edgeMatchPct: this.lastEdgeMatchPct,
      gyroEnabled: this.gyroEnabled,
      reticleVisible: this.reticle.visible,
      nudgeMm: {
        x: Math.round(this.nudgeGroup.position.x * 1000),
        y: Math.round(this.nudgeGroup.position.y * 1000),
        z: Math.round(this.nudgeGroup.position.z * 1000),
        rotY: Number(THREE.MathUtils.radToDeg(this.nudgeGroup.rotation.y).toFixed(1)),
      },
      snapLabel,
    });
  }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  renderLoop(time, frame) {
    if (this.mode === 'webxr' && frame) {
      const refSpace = this.renderer.xr.getReferenceSpace();
      const session = this.renderer.xr.getSession();

      if (!this.xrHitTestRequested && session) {
        this.xrHitTestRequested = true;
        session.requestReferenceSpace('viewer').then((viewerSpace) => {
          session.requestHitTestSource({ space: viewerSpace }).then((source) => {
            this.xrHitTestSource = source;
          });
        });
      }

      if (this.xrHitTestSource && refSpace) {
        const hits = frame.getHitTestResults(this.xrHitTestSource);
        if (hits.length > 0) {
          const pose = hits[0].getPose(refSpace);
          if (pose) {
            this.reticle.visible = true;
            this.reticle.matrix.fromArray(pose.transform.matrix);
          }
        } else {
          this.reticle.visible = false;
        }
      }
    } else if (this.mode === 'camera') {
      if (this.gyroEnabled && this.hasGyroSample) {
        this.camera.quaternion.slerp(this.gyroLatestQuat, 0.35);
      }

      if ((this.showEdgeVision || this.continuousEdgeTrack) && time - this.lastEdgeProcessTime > 90) {
        this.lastEdgeProcessTime = time;
        this.edgeTracker.processVideoFrame(this.videoEl, this.edgeOverlayCanvas, this.showEdgeVision);
        if (this.continuousEdgeTrack && this.currentModel) {
          const r = this.edgeTracker.optimizeAlignment(this.nudgeGroup, this.modelPivot, this.camera, false);
          this.lastEdgeMatchPct = r.matchPct;
          this.emitState();
        }
      }

      if (this.arucoEnabled && !this.arucoLocked && time - this.lastArucoDetectTime > 65) {
        this.lastArucoDetectTime = time;
        const det = this.aruco.detectFromVideo(this.videoEl, this.camera.fov);
        if (det) {
          this.arRoot.position.copy(det.position);
          this.arRoot.quaternion.copy(det.quaternion);
          this.arRoot.visible = true;
          this.isAligned = true;
          if (this.arucoStatus !== `tracking-${det.id}`) {
            this.arucoStatus = `tracking-${det.id}`;
            this.emitState();
          }
        } else if (this.arucoStatus !== 'searching') {
          this.arucoStatus = 'searching';
          this.emitState();
        }
      } else if (!this.arucoEnabled && !this.gyroEnabled) {
        this.controls.update();
      }
    } else {
      this.controls.update();
    }

    this.renderer.render(this.scene, this.camera);
  }
}
