package com.nanometal.arqc;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;
import android.opengl.Matrix;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.google.ar.core.Anchor;
import com.google.ar.core.ArCoreApk;
import com.google.ar.core.Camera;
import com.google.ar.core.Config;
import com.google.ar.core.DepthPoint;
import com.google.ar.core.Frame;
import com.google.ar.core.HitResult;
import com.google.ar.core.InstantPlacementPoint;
import com.google.ar.core.Plane;
import com.google.ar.core.Point;
import com.google.ar.core.Pose;
import com.google.ar.core.Session;
import com.google.ar.core.Trackable;
import com.google.ar.core.TrackingState;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.IntBuffer;
import java.util.List;
import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * Gercek Native Google ARCore 6DoF SLAM + OpenGL ES 3B Celik Model Cakistirma Ekrani.
 * - 60 FPS Google ARCore Visual-Inertial SLAM (etrafında yuruyerek tarama)
 * - 1-Tikla Yerlestir + 2-Nokta Eksen Hizalama (Anchor kilitli 1:1 metre)
 * - Neon Yesil X-Ray / Magenta / Tel Kafes + Opaklik + Milimetrik Nudge
 */
public class NativeARActivity extends AppCompatActivity implements GLSurfaceView.Renderer {

    public static final String EXTRA_GLB_PATH = "glb_path";
    public static final String EXTRA_POZ_NAME = "poz_name";

    private static final String MODEL_VERT =
        "uniform mat4 u_Mvp;\n" +
        "uniform mat4 u_Model;\n" +
        "attribute vec3 a_Pos;\n" +
        "attribute vec3 a_Normal;\n" +
        "varying float v_Light;\n" +
        "void main() {\n" +
        "  gl_Position = u_Mvp * vec4(a_Pos, 1.0);\n" +
        "  vec3 wn = normalize(mat3(u_Model) * a_Normal);\n" +
        "  v_Light = 0.52 + 0.48 * abs(dot(wn, normalize(vec3(0.4, 0.8, 0.5))));\n" +
        "}\n";

    private static final String MODEL_FRAG =
        "precision mediump float;\n" +
        "uniform vec4 u_Color;\n" +
        "varying float v_Light;\n" +
        "void main() {\n" +
        "  gl_FragColor = vec4(u_Color.rgb * v_Light, u_Color.a);\n" +
        "}\n";

    private static final String FLAT_VERT =
        "uniform mat4 u_Mvp;\n" +
        "attribute vec3 a_Pos;\n" +
        "void main() {\n" +
        "  gl_Position = u_Mvp * vec4(a_Pos, 1.0);\n" +
        "  gl_PointSize = 10.0;\n" +
        "}\n";

    private static final String FLAT_FRAG =
        "precision mediump float;\n" +
        "uniform vec4 u_Color;\n" +
        "void main() {\n" +
        "  gl_FragColor = u_Color;\n" +
        "}\n";

    private GLSurfaceView surfaceView;
    private final ArBackgroundRenderer bgRenderer = new ArBackgroundRenderer();
    private Session arSession;
    private boolean userRequestedInstall = true;
    private volatile boolean viewportChanged = false;
    private int viewportWidth = 1;
    private int viewportHeight = 1;

    // 3B Model GL Buffers
    private GlbMeshLoader.MeshData meshData;
    private String pozName = "Model";
    private FloatBuffer posBuf;
    private FloatBuffer nrmBuf;
    private IntBuffer triIdxBuf;
    private IntBuffer edgeIdxBuf;
    private FloatBuffer reticleBuf;
    private int modelProgram, flatProgram;

    // ARCore Anchor & 2-Nokta Hizalama Durumu
    private volatile Anchor placedAnchor = null;
    private volatile float[] anchorOriginPos = null; // 2-nokta icin 1. nokta
    private volatile float modelYawDeg = 0f;
    private volatile float nudgeX = 0f, nudgeY = 0f, nudgeZ = 0f;
    private volatile float overlayOpacity = 0.45f;
    private volatile int styleMode = 0; // 0: Neon Yesil, 1: Magenta, 2: Sadece Kenar
    private volatile boolean twoPointMode = false;
    private volatile boolean pendingPlaceTap = false;
    private volatile float tapX = -1f, tapY = -1f;
    private volatile float lastHitDistanceMm = -1f;
    private volatile Pose lastReticlePose = null;
    private volatile TrackingState lastTrackingState = TrackingState.PAUSED;

    // HUD
    private TextView txtStatus;
    private TextView txtInfo;
    private Button btnModeToggle;
    private Button btnStyle;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String glbPath = getIntent().getStringExtra(EXTRA_GLB_PATH);
        String name = getIntent().getStringExtra(EXTRA_POZ_NAME);
        if (name != null && !name.trim().isEmpty()) pozName = name.trim();

        if (glbPath != null) {
            try {
                meshData = GlbMeshLoader.load(new File(glbPath));
            } catch (Exception e) {
                Toast.makeText(this, "GLB okunamadi: " + e.getMessage(), Toast.LENGTH_LONG).show();
                finish();
                return;
            }
        } else {
            Toast.makeText(this, "Model dosyasi bulunamadi.", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }

        buildLayout();
    }

    private void buildLayout() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        surfaceView = new GLSurfaceView(this);
        surfaceView.setPreserveEGLContextOnPause(true);
        surfaceView.setEGLContextClientVersion(2);
        surfaceView.setEGLConfigChooser(8, 8, 8, 8, 16, 0);
        surfaceView.setRenderer(this);
        surfaceView.setRenderMode(GLSurfaceView.RENDERMODE_CONTINUOUSLY);
        surfaceView.setOnTouchListener((v, ev) -> {
            if (ev.getAction() == MotionEvent.ACTION_UP) {
                tapX = ev.getX();
                tapY = ev.getY();
                pendingPlaceTap = true;
            }
            return true;
        });
        root.addView(surfaceView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        // Ust HUD
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.VERTICAL);
        topBar.setPadding(dp(12), dp(36), dp(12), dp(10));
        topBar.setBackgroundColor(0xB80F141D);

        LinearLayout headerRow = new LinearLayout(this);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);

        Button btnBack = makeChip("← Pozlar", 0xFF334155);
        btnBack.setOnClickListener(v -> finish());
        headerRow.addView(btnBack);

        txtInfo = new TextView(this);
        txtInfo.setTextColor(Color.WHITE);
        txtInfo.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        txtInfo.setPadding(dp(10), 0, dp(6), 0);
        txtInfo.setText(String.format("%s  (%.0f×%.0f×%.0f mm)",
            pozName, meshData.sizeX * 1000f, meshData.sizeY * 1000f, meshData.sizeZ * 1000f));
        LinearLayout.LayoutParams infoLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        headerRow.addView(txtInfo, infoLp);

        Button btnClear = makeChip("Sıfırla", 0xFF991B1B);
        btnClear.setOnClickListener(v -> {
            if (placedAnchor != null) { placedAnchor.detach(); placedAnchor = null; }
            anchorOriginPos = null;
            nudgeX = nudgeY = nudgeZ = 0f;
            modelYawDeg = 0f;
            lastHitDistanceMm = -1f;
        });
        headerRow.addView(btnClear);
        topBar.addView(headerRow);

        txtStatus = new TextView(this);
        txtStatus.setTextColor(0xFF00FF88);
        txtStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        txtStatus.setPadding(0, dp(6), 0, 0);
        txtStatus.setText("ARCore 6DoF başlatılıyor... Kamerayı çelik parçaya yavaşça gezdirin.");
        topBar.addView(txtStatus);

        root.addView(topBar, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        // Alt Kontrol Paneli
        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setPadding(dp(10), dp(10), dp(10), dp(18));
        bottom.setBackgroundColor(0xCC0F141D);

        // Satir 1: Yerlestir + Mod + Stil
        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.setGravity(Gravity.CENTER_VERTICAL);

        Button btnCenterPlace = makeChip("◎ Hedefte Kilitle", 0xFF16A34A);
        btnCenterPlace.setOnClickListener(v -> {
            tapX = viewportWidth * 0.5f;
            tapY = viewportHeight * 0.5f;
            pendingPlaceTap = true;
        });
        row1.addView(btnCenterPlace, weightLp(1.2f));

        btnModeToggle = makeChip("Mod: 1-Tık", 0xFF2563EB);
        btnModeToggle.setOnClickListener(v -> {
            twoPointMode = !twoPointMode;
            anchorOriginPos = null;
            btnModeToggle.setText(twoPointMode ? "Mod: 2-Nokta" : "Mod: 1-Tık");
        });
        row1.addView(btnModeToggle, weightLp(1f));

        btnStyle = makeChip("Neon Yeşil", 0xFF0F766E);
        btnStyle.setOnClickListener(v -> {
            styleMode = (styleMode + 1) % 3;
            btnStyle.setText(styleMode == 0 ? "Neon Yeşil" : styleMode == 1 ? "Magenta" : "Tel Kafes");
        });
        row1.addView(btnStyle, weightLp(1f));
        bottom.addView(row1);

        // Satir 2: Opaklik kaydiricisi
        LinearLayout rowOp = new LinearLayout(this);
        rowOp.setOrientation(LinearLayout.HORIZONTAL);
        rowOp.setGravity(Gravity.CENTER_VERTICAL);
        rowOp.setPadding(0, dp(6), 0, dp(4));
        TextView lblOp = new TextView(this);
        lblOp.setText("Şeffaflık");
        lblOp.setTextColor(0xFFCBD5E1);
        lblOp.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        rowOp.addView(lblOp);

        SeekBar sb = new SeekBar(this);
        sb.setMax(95);
        sb.setProgress(45);
        sb.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean u) { overlayOpacity = Math.max(0.05f, p / 100f); }
            @Override public void onStartTrackingTouch(SeekBar s) {}
            @Override public void onStopTrackingTouch(SeekBar s) {}
        });
        rowOp.addView(sb, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        bottom.addView(rowOp);

        // Satir 3: Milimetrik Ince Ayar (5mm & 2 derece)
        LinearLayout rowNudge = new LinearLayout(this);
        rowNudge.setOrientation(LinearLayout.HORIZONTAL);
        addNudgeBtn(rowNudge, "X−", () -> nudgeX -= 0.005f);
        addNudgeBtn(rowNudge, "X+", () -> nudgeX += 0.005f);
        addNudgeBtn(rowNudge, "Y−", () -> nudgeY -= 0.005f);
        addNudgeBtn(rowNudge, "Y+", () -> nudgeY += 0.005f);
        addNudgeBtn(rowNudge, "Z−", () -> nudgeZ -= 0.005f);
        addNudgeBtn(rowNudge, "Z+", () -> nudgeZ += 0.005f);
        addNudgeBtn(rowNudge, "⟲", () -> modelYawDeg -= 2f);
        addNudgeBtn(rowNudge, "⟳", () -> modelYawDeg += 2f);
        bottom.addView(rowNudge);

        root.addView(bottom, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));

        setContentView(root);
    }

    private void addNudgeBtn(LinearLayout parent, String label, Runnable action) {
        Button b = makeChip(label, 0xFF1E293B);
        b.setPadding(dp(2), dp(6), dp(2), dp(6));
        b.setOnClickListener(v -> action.run());
        parent.addView(b, weightLp(1f));
    }

    private Button makeChip(String text, int bgColor) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        b.setMinHeight(0);
        b.setMinimumHeight(dp(34));
        b.setPadding(dp(8), dp(4), dp(8), dp(4));
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(bgColor);
        gd.setCornerRadius(dp(8));
        b.setBackground(gd);
        return b;
    }

    private LinearLayout.LayoutParams weightLp(float w) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, w);
        lp.setMargins(dp(3), 0, dp(3), 0);
        return lp;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.CAMERA }, 1002);
            return;
        }
        try {
            if (arSession == null) {
                ArCoreApk.InstallStatus status = ArCoreApk.getInstance().requestInstall(this, userRequestedInstall);
                if (status == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                    userRequestedInstall = false;
                    return;
                }
                arSession = new Session(this);
                Config cfg = new Config(arSession);
                cfg.setUpdateMode(Config.UpdateMode.LATEST_CAMERA_IMAGE);
                cfg.setFocusMode(Config.FocusMode.AUTO);
                cfg.setPlaneFindingMode(Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL);
                cfg.setInstantPlacementMode(Config.InstantPlacementMode.LOCAL_Y_UP);
                if (arSession.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) {
                    cfg.setDepthMode(Config.DepthMode.AUTOMATIC);
                }
                arSession.configure(cfg);
            }
            arSession.resume();
            surfaceView.onResume();
        } catch (Exception e) {
            Toast.makeText(this, "ARCore baslatilamadi: " + e.getMessage(), Toast.LENGTH_LONG).show();
            finish();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (arSession != null) {
            surfaceView.onPause();
            arSession.pause();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (placedAnchor != null) {
            try { placedAnchor.detach(); } catch (Exception ignored) {}
            placedAnchor = null;
        }
        if (arSession != null) {
            arSession.close();
            arSession = null;
        }
    }

    // ===== OpenGL ES Renderer =====
    @Override
    public void onSurfaceCreated(GL10 gl, EGLConfig config) {
        GLES20.glClearColor(0.06f, 0.08f, 0.11f, 1.0f);
        bgRenderer.createOnGlThread();

        modelProgram = createProgram(MODEL_VERT, MODEL_FRAG);
        flatProgram = createProgram(FLAT_VERT, FLAT_FRAG);

        posBuf = toFloatBuffer(meshData.positions);
        nrmBuf = toFloatBuffer(meshData.normals);
        triIdxBuf = toIntBuffer(meshData.triIndices);
        edgeIdxBuf = toIntBuffer(meshData.edgeIndices);

        // Reticle halkasi (32 segment, 2.5 cm yaricap)
        int segs = 32;
        float[] ring = new float[segs * 3];
        for (int i = 0; i < segs; i++) {
            double a = (i / (double) segs) * Math.PI * 2.0;
            ring[i * 3] = (float) Math.cos(a) * 0.025f;
            ring[i * 3 + 1] = 0.002f;
            ring[i * 3 + 2] = (float) Math.sin(a) * 0.025f;
        }
        reticleBuf = toFloatBuffer(ring);
    }

    @Override
    public void onSurfaceChanged(GL10 gl, int width, int height) {
        viewportWidth = Math.max(1, width);
        viewportHeight = Math.max(1, height);
        viewportChanged = true;
        GLES20.glViewport(0, 0, viewportWidth, viewportHeight);
    }

    @Override
    public void onDrawFrame(GL10 gl) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT | GLES20.GL_DEPTH_BUFFER_BIT);
        if (arSession == null) return;

        if (viewportChanged) {
            int rotation = getWindowManager().getDefaultDisplay().getRotation();
            arSession.setDisplayGeometry(rotation, viewportWidth, viewportHeight);
            viewportChanged = false;
        }

        try {
            arSession.setCameraTextureName(bgRenderer.getTextureId());
            Frame frame = arSession.update();
            Camera camera = frame.getCamera();
            bgRenderer.draw(frame);

            TrackingState ts = camera.getTrackingState();
            if (ts != lastTrackingState) {
                lastTrackingState = ts;
                updateStatusHud();
            }
            if (ts != TrackingState.TRACKING) return;

            float[] projMat = new float[16];
            float[] viewMat = new float[16];
            camera.getProjectionMatrix(projMat, 0, 0.02f, 60f);
            camera.getViewMatrix(viewMat, 0);

            // Merkez reticle icin surekli Hit-Test (Plane / Depth / Feature / Instant)
            HitResult centerHit = findBestHit(frame, viewportWidth * 0.5f, viewportHeight * 0.5f);
            lastReticlePose = centerHit != null ? centerHit.getHitPose() : null;

            // Kullanici dokunduysa veya "Hedefte Kilitle"ye bastiysa Anchor koy
            if (pendingPlaceTap) {
                pendingPlaceTap = false;
                HitResult hit = findBestHit(frame, tapX, tapY);
                if (hit != null) {
                    handleHitPlacement(hit);
                }
            }

            float[] vpMat = new float[16];
            Matrix.multiplyMM(vpMat, 0, projMat, 0, viewMat, 0);

            // Reticle ciz (henuz yerlesmediyse veya 2. nokta bekleniyorsa)
            if (lastReticlePose != null && (placedAnchor == null || (twoPointMode && anchorOriginPos != null))) {
                drawReticle(vpMat, lastReticlePose);
            }

            // Yerlestirilmis 1:1 3B Celik Modelini ciz (ARCore 6DoF Anchor kilitli!)
            if (placedAnchor != null && placedAnchor.getTrackingState() == TrackingState.TRACKING) {
                float[] anchorMat = new float[16];
                placedAnchor.getPose().toMatrix(anchorMat, 0);

                float[] localMat = new float[16];
                Matrix.setIdentityM(localMat, 0);
                Matrix.translateM(localMat, 0, nudgeX, nudgeY, nudgeZ);
                Matrix.rotateM(localMat, 0, modelYawDeg, 0f, 1f, 0f);

                float[] modelMat = new float[16];
                Matrix.multiplyMM(modelMat, 0, anchorMat, 0, localMat, 0);

                float[] mvpMat = new float[16];
                Matrix.multiplyMM(mvpMat, 0, vpMat, 0, modelMat, 0);

                drawSteelModel(mvpMat, modelMat);
            }
        } catch (Exception ignored) {
        }
    }

    private HitResult findBestHit(Frame frame, float x, float y) {
        List<HitResult> hits = frame.hitTest(x, y);
        for (HitResult h : hits) {
            Trackable t = h.getTrackable();
            if (t instanceof Plane && ((Plane) t).isPoseInPolygon(h.getHitPose())) return h;
            if (t instanceof DepthPoint) return h;
            if (t instanceof Point && ((Point) t).getOrientationMode() == Point.OrientationMode.ESTIMATED_SURFACE_NORMAL) return h;
        }
        // Yuzey/derinlik yoksa ARCore Instant Placement (1.2 m tahmini mesafe)
        List<HitResult> instant = frame.hitTestInstantPlacement(x, y, 1.2f);
        if (!instant.isEmpty()) return instant.get(0);
        return hits.isEmpty() ? null : hits.get(0);
    }

    private void handleHitPlacement(HitResult hit) {
        Pose pose = hit.getHitPose();
        if (!twoPointMode) {
            if (placedAnchor != null) placedAnchor.detach();
            placedAnchor = hit.createAnchor();
            anchorOriginPos = null;
            nudgeX = nudgeY = nudgeZ = 0f;
            updateStatusHud();
            return;
        }

        // 2-Nokta modu: 1. nokta = Anchor orijini, 2. nokta = Yatay Yon (Yaw) + Olculen Boy
        if (anchorOriginPos == null) {
            if (placedAnchor != null) placedAnchor.detach();
            placedAnchor = hit.createAnchor();
            anchorOriginPos = new float[] { pose.tx(), pose.ty(), pose.tz() };
            nudgeX = nudgeY = nudgeZ = 0f;
            lastHitDistanceMm = -1f;
        } else {
            float dx = pose.tx() - anchorOriginPos[0];
            float dy = pose.ty() - anchorOriginPos[1];
            float dz = pose.tz() - anchorOriginPos[2];
            lastHitDistanceMm = (float) Math.sqrt(dx * dx + dy * dy + dz * dz) * 1000f;
            modelYawDeg = (float) Math.toDegrees(Math.atan2(dx, dz));
            anchorOriginPos = null;
        }
        updateStatusHud();
    }

    private void updateStatusHud() {
        runOnUiThread(() -> {
            if (lastTrackingState != TrackingState.TRACKING) {
                txtStatus.setTextColor(0xFFF59E0B);
                txtStatus.setText("ARCore kalibre oluyor... Telefonu çelik etrafında yavaşça gezdirin.");
            } else if (placedAnchor == null) {
                txtStatus.setTextColor(0xFF00FF88);
                txtStatus.setText(twoPointMode
                    ? "ARCore 6DoF AKTİF ✓ — Çelikte 1. referans noktasına dokunun."
                    : "ARCore 6DoF AKTİF ✓ — Modeli yerleştirmek için yüzeye dokunun veya 'Hedefte Kilitle'ye basın.");
            } else if (twoPointMode && anchorOriginPos != null) {
                txtStatus.setTextColor(0xFF38BDF8);
                txtStatus.setText("1. nokta kilitlendi ✓ — Şimdi yön için 2. noktaya dokunun.");
            } else {
                txtStatus.setTextColor(0xFF00FF88);
                String extra = lastHitDistanceMm > 0 ? String.format(" | Ölçülen: %.0f mm", lastHitDistanceMm) : "";
                txtStatus.setText("✓ 6DoF KİLİTLİ — Etrafında yürüyerek plaka & delikleri tarayın" + extra);
            }
        });
    }

    private void drawReticle(float[] vpMat, Pose pose) {
        float[] m = new float[16];
        pose.toMatrix(m, 0);
        float[] mvp = new float[16];
        Matrix.multiplyMM(mvp, 0, vpMat, 0, m, 0);

        GLES20.glUseProgram(flatProgram);
        GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(flatProgram, "u_Mvp"), 1, false, mvp, 0);
        GLES20.glUniform4f(GLES20.glGetUniformLocation(flatProgram, "u_Color"), 0f, 1f, 0.53f, 0.95f);
        int posLoc = GLES20.glGetAttribLocation(flatProgram, "a_Pos");
        GLES20.glEnableVertexAttribArray(posLoc);
        GLES20.glVertexAttribPointer(posLoc, 3, GLES20.GL_FLOAT, false, 0, reticleBuf);
        GLES20.glLineWidth(5f);
        GLES20.glDrawArrays(GLES20.GL_LINE_LOOP, 0, 32);
        GLES20.glDisableVertexAttribArray(posLoc);
    }

    private void drawSteelModel(float[] mvpMat, float[] modelMat) {
        GLES20.glEnable(GLES20.GL_BLEND);
        GLES20.glBlendFunc(GLES20.GL_SRC_ALPHA, GLES20.GL_ONE_MINUS_SRC_ALPHA);
        GLES20.glEnable(GLES20.GL_DEPTH_TEST);

        float r = styleMode == 1 ? 1.0f : 0.0f;
        float g = styleMode == 1 ? 0.18f : 0.95f;
        float b = styleMode == 1 ? 0.58f : 0.50f;

        // 1) Yari saydam yuzeyler (Tel Kafes modunda cizilmez -> gercek celik tam gorunur)
        if (styleMode != 2 && triIdxBuf.capacity() > 0) {
            GLES20.glDepthMask(false);
            GLES20.glUseProgram(modelProgram);
            GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(modelProgram, "u_Mvp"), 1, false, mvpMat, 0);
            GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(modelProgram, "u_Model"), 1, false, modelMat, 0);
            GLES20.glUniform4f(GLES20.glGetUniformLocation(modelProgram, "u_Color"), r, g, b, overlayOpacity);

            int pLoc = GLES20.glGetAttribLocation(modelProgram, "a_Pos");
            int nLoc = GLES20.glGetAttribLocation(modelProgram, "a_Normal");
            GLES20.glEnableVertexAttribArray(pLoc);
            GLES20.glEnableVertexAttribArray(nLoc);
            GLES20.glVertexAttribPointer(pLoc, 3, GLES20.GL_FLOAT, false, 0, posBuf);
            GLES20.glVertexAttribPointer(nLoc, 3, GLES20.GL_FLOAT, false, 0, nrmBuf);

            GLES20.glDrawElements(GLES20.GL_TRIANGLES, triIdxBuf.capacity(), GLES20.GL_UNSIGNED_INT, triIdxBuf);

            GLES20.glDisableVertexAttribArray(pLoc);
            GLES20.glDisableVertexAttribArray(nLoc);
            GLES20.glDepthMask(true);
        }

        // 2) Keskin Neon CAD Kenar Cizgileri (delik & plaka hizasini milimetrik gosterir)
        if (edgeIdxBuf.capacity() > 0) {
            GLES20.glUseProgram(flatProgram);
            GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(flatProgram, "u_Mvp"), 1, false, mvpMat, 0);
            float er = styleMode == 1 ? 1.0f : (styleMode == 2 ? 0.22f : 0.0f);
            float eg = styleMode == 1 ? 0.45f : (styleMode == 2 ? 0.85f : 1.0f);
            float eb = styleMode == 1 ? 0.78f : (styleMode == 2 ? 1.0f : 0.55f);
            GLES20.glUniform4f(GLES20.glGetUniformLocation(flatProgram, "u_Color"), er, eg, eb, 0.96f);

            int pLoc = GLES20.glGetAttribLocation(flatProgram, "a_Pos");
            GLES20.glEnableVertexAttribArray(pLoc);
            GLES20.glVertexAttribPointer(pLoc, 3, GLES20.GL_FLOAT, false, 0, posBuf);
            GLES20.glLineWidth(3.2f);
            GLES20.glDrawElements(GLES20.GL_LINES, edgeIdxBuf.capacity(), GLES20.GL_UNSIGNED_INT, edgeIdxBuf);
            GLES20.glDisableVertexAttribArray(pLoc);
        }

        GLES20.glDisable(GLES20.GL_BLEND);
    }

    private static int createProgram(String vs, String fs) {
        int v = GLES20.glCreateShader(GLES20.GL_VERTEX_SHADER);
        GLES20.glShaderSource(v, vs);
        GLES20.glCompileShader(v);
        int f = GLES20.glCreateShader(GLES20.GL_FRAGMENT_SHADER);
        GLES20.glShaderSource(f, fs);
        GLES20.glCompileShader(f);
        int p = GLES20.glCreateProgram();
        GLES20.glAttachShader(p, v);
        GLES20.glAttachShader(p, f);
        GLES20.glLinkProgram(p);
        return p;
    }

    private static FloatBuffer toFloatBuffer(float[] arr) {
        FloatBuffer fb = ByteBuffer.allocateDirect(arr.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        fb.put(arr).position(0);
        return fb;
    }

    private static IntBuffer toIntBuffer(int[] arr) {
        IntBuffer ib = ByteBuffer.allocateDirect(arr.length * 4).order(ByteOrder.nativeOrder()).asIntBuffer();
        ib.put(arr).position(0);
        return ib;
    }
}
