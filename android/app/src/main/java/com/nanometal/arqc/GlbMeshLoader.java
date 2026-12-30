package com.nanometal.arqc;

import java.io.File;
import java.io.FileInputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Hafif ve hizli saf-Java binary .GLB (glTF 2.0) okuyucu.
 * Tekla'dan veya Three.js GLTFExporter'dan cikan 1:1 metre GLB modellerini
 * OpenGL ES icin ucgen + keskin kenar (edge) tamponlarina cikarir.
 */
public final class GlbMeshLoader {

    public static final class MeshData {
        public final float[] positions;   // x,y,z (metre)
        public final float[] normals;     // nx,ny,nz
        public final int[] triIndices;    // GL_TRIANGLES
        public final int[] edgeIndices;   // GL_LINES (keskin CAD kenarlari)
        public final float sizeX;
        public final float sizeY;
        public final float sizeZ;

        public MeshData(float[] positions, float[] normals, int[] triIndices, int[] edgeIndices, float sx, float sy, float sz) {
            this.positions = positions;
            this.normals = normals;
            this.triIndices = triIndices;
            this.edgeIndices = edgeIndices;
            this.sizeX = sx;
            this.sizeY = sy;
            this.sizeZ = sz;
        }
    }

    public static MeshData load(File file) throws Exception {
        byte[] all = new byte[(int) file.length()];
        try (FileInputStream fis = new FileInputStream(file)) {
            int off = 0;
            while (off < all.length) {
                int r = fis.read(all, off, all.length - off);
                if (r < 0) break;
                off += r;
            }
        }

        ByteBuffer bb = ByteBuffer.wrap(all).order(ByteOrder.LITTLE_ENDIAN);
        int magic = bb.getInt();
        if (magic != 0x46546C67) { // 'glTF'
            throw new IllegalArgumentException("Gecersiz GLB dosyasi.");
        }
        bb.getInt(); // version
        bb.getInt(); // total length

        String jsonStr = null;
        byte[] binChunk = null;

        while (bb.remaining() >= 8) {
            int chunkLen = bb.getInt();
            int chunkType = bb.getInt();
            if (chunkLen < 0 || chunkLen > bb.remaining()) break;
            byte[] chunkData = new byte[chunkLen];
            bb.get(chunkData);
            if (chunkType == 0x4E4F534A) { // JSON
                jsonStr = new String(chunkData, StandardCharsets.UTF_8);
            } else if (chunkType == 0x004E4942) { // BIN
                binChunk = chunkData;
            }
        }

        if (jsonStr == null || binChunk == null) {
            throw new IllegalArgumentException("GLB JSON veya BIN bolumu eksik.");
        }

        JSONObject root = new JSONObject(jsonStr);
        JSONArray accessors = root.getJSONArray("accessors");
        JSONArray bufferViews = root.getJSONArray("bufferViews");
        JSONArray meshes = root.getJSONArray("meshes");

        List<Float> posList = new ArrayList<>(4096);
        List<Float> nrmList = new ArrayList<>(4096);
        List<Integer> idxList = new ArrayList<>(4096);

        ByteBuffer binBuf = ByteBuffer.wrap(binChunk).order(ByteOrder.LITTLE_ENDIAN);

        for (int mi = 0; mi < meshes.length(); mi++) {
            JSONArray prims = meshes.getJSONObject(mi).getJSONArray("primitives");
            for (int pi = 0; pi < prims.length(); pi++) {
                JSONObject prim = prims.getJSONObject(pi);
                JSONObject attrs = prim.getJSONObject("attributes");
                if (!attrs.has("POSITION")) continue;

                int posAccIdx = attrs.getInt("POSITION");
                float[] pArr = readFloatAccessor(accessors.getJSONObject(posAccIdx), bufferViews, binBuf, 3);
                int vCount = pArr.length / 3;

                float[] nArr;
                if (attrs.has("NORMAL")) {
                    nArr = readFloatAccessor(accessors.getJSONObject(attrs.getInt("NORMAL")), bufferViews, binBuf, 3);
                } else {
                    nArr = new float[pArr.length];
                    for (int i = 0; i < nArr.length; i += 3) nArr[i + 1] = 1f;
                }

                int baseVertex = posList.size() / 3;
                for (float f : pArr) posList.add(f);
                for (float f : nArr) nrmList.add(f);

                if (prim.has("indices")) {
                    int[] inds = readIndexAccessor(accessors.getJSONObject(prim.getInt("indices")), bufferViews, binBuf);
                    for (int idx : inds) idxList.add(baseVertex + idx);
                } else {
                    for (int i = 0; i < vCount; i++) idxList.add(baseVertex + i);
                }
            }
        }

        float[] positions = new float[posList.size()];
        float[] normals = new float[nrmList.size()];
        float minX = Float.MAX_VALUE, minY = Float.MAX_VALUE, minZ = Float.MAX_VALUE;
        float maxX = -Float.MAX_VALUE, maxY = -Float.MAX_VALUE, maxZ = -Float.MAX_VALUE;

        for (int i = 0; i < positions.length; i += 3) {
            float x = posList.get(i);
            float y = posList.get(i + 1);
            float z = posList.get(i + 2);
            positions[i] = x;
            positions[i + 1] = y;
            positions[i + 2] = z;
            normals[i] = nrmList.get(i);
            normals[i + 1] = nrmList.get(i + 1);
            normals[i + 2] = nrmList.get(i + 2);
            if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
            if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
        }

        // Tabani Y=0 ve X/Z merkeze oturt (1:1 metre korunur)
        if (positions.length >= 3) {
            float cx = (minX + maxX) * 0.5f;
            float cy = minY;
            float cz = (minZ + maxZ) * 0.5f;
            for (int i = 0; i < positions.length; i += 3) {
                positions[i] -= cx;
                positions[i + 1] -= cy;
                positions[i + 2] -= cz;
            }
        }

        int[] triIndices = new int[idxList.size()];
        for (int i = 0; i < triIndices.length; i++) triIndices[i] = idxList.get(i);

        int[] edgeIndices = extractSharpEdges(positions, triIndices);
        return new MeshData(positions, normals, triIndices, edgeIndices, maxX - minX, maxY - minY, maxZ - minZ);
    }

    private static float[] readFloatAccessor(JSONObject acc, JSONArray bufferViews, ByteBuffer bin, int comps) throws Exception {
        int bvIdx = acc.getInt("bufferView");
        int count = acc.getInt("count");
        int accOff = acc.optInt("byteOffset", 0);
        JSONObject bv = bufferViews.getJSONObject(bvIdx);
        int bvOff = bv.optInt("byteOffset", 0);
        int stride = bv.optInt("byteStride", comps * 4);

        float[] out = new float[count * comps];
        for (int i = 0; i < count; i++) {
            int base = bvOff + accOff + i * stride;
            for (int c = 0; c < comps; c++) {
                out[i * comps + c] = bin.getFloat(base + c * 4);
            }
        }
        return out;
    }

    private static int[] readIndexAccessor(JSONObject acc, JSONArray bufferViews, ByteBuffer bin) throws Exception {
        int bvIdx = acc.getInt("bufferView");
        int count = acc.getInt("count");
        int compType = acc.getInt("componentType");
        int accOff = acc.optInt("byteOffset", 0);
        JSONObject bv = bufferViews.getJSONObject(bvIdx);
        int bvOff = bv.optInt("byteOffset", 0);

        int[] out = new int[count];
        int base = bvOff + accOff;
        if (compType == 5125) { // UNSIGNED_INT
            for (int i = 0; i < count; i++) out[i] = bin.getInt(base + i * 4);
        } else if (compType == 5123) { // UNSIGNED_SHORT
            for (int i = 0; i < count; i++) out[i] = bin.getShort(base + i * 2) & 0xFFFF;
        } else { // UNSIGNED_BYTE
            for (int i = 0; i < count; i++) out[i] = bin.get(base + i) & 0xFF;
        }
        return out;
    }

    private static int[] extractSharpEdges(float[] pos, int[] tris) {
        int triCount = tris.length / 3;
        if (triCount == 0 || triCount > 60000) {
            // Cok buyuk meshlerde hizli kenar orneklemesi
            int step = Math.max(1, triCount / 8000);
            List<Integer> fast = new ArrayList<>();
            for (int t = 0; t < triCount; t += step) {
                int a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
                fast.add(a); fast.add(b); fast.add(b); fast.add(c); fast.add(c); fast.add(a);
            }
            int[] arr = new int[fast.size()];
            for (int i = 0; i < arr.length; i++) arr[i] = fast.get(i);
            return arr;
        }

        // Konum kaynaklama (weld) ile gercek CAD kenarlarini ayikla (>20 derece dihedral)
        Map<String, Integer> weldMap = new HashMap<>();
        int vCount = pos.length / 3;
        int[] weldId = new int[vCount];
        for (int i = 0; i < vCount; i++) {
            String k = Math.round(pos[i * 3] * 2000f) + "," + Math.round(pos[i * 3 + 1] * 2000f) + "," + Math.round(pos[i * 3 + 2] * 2000f);
            Integer id = weldMap.get(k);
            if (id == null) {
                id = weldMap.size();
                weldMap.put(k, id);
            }
            weldId[i] = id;
        }

        float[] tNx = new float[triCount];
        float[] tNy = new float[triCount];
        float[] tNz = new float[triCount];
        Map<Long, List<int[]>> edgeMap = new HashMap<>();

        for (int t = 0; t < triCount; t++) {
            int i0 = tris[t * 3], i1 = tris[t * 3 + 1], i2 = tris[t * 3 + 2];
            float ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
            float bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
            float cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
            float e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            float e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
            float nx = e1y * e2z - e1z * e2y;
            float ny = e1z * e2x - e1x * e2z;
            float nz = e1x * e2y - e1y * e2x;
            float len = (float) Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (len > 1e-8f) { nx /= len; ny /= len; nz /= len; }
            tNx[t] = nx; tNy[t] = ny; tNz[t] = nz;

            int[][] pairs = new int[][] { { i0, i1 }, { i1, i2 }, { i2, i0 } };
            for (int[] pair : pairs) {
                int wA = weldId[pair[0]], wB = weldId[pair[1]];
                if (wA == wB) continue;
                long key = wA < wB ? (((long) wA << 32) | (wB & 0xFFFFFFFFL)) : (((long) wB << 32) | (wA & 0xFFFFFFFFL));
                List<int[]> list = edgeMap.get(key);
                if (list == null) {
                    list = new ArrayList<>(2);
                    edgeMap.put(key, list);
                }
                list.add(new int[] { t, pair[0], pair[1] });
            }
        }

        List<Integer> edges = new ArrayList<>(edgeMap.size() * 2);
        float cosSharp = (float) Math.cos(Math.toRadians(20.0));
        for (List<int[]> list : edgeMap.values()) {
            boolean sharp = list.size() == 1;
            if (!sharp && list.size() >= 2) {
                int t0 = list.get(0)[0];
                for (int k = 1; k < list.size(); k++) {
                    int tk = list.get(k)[0];
                    float dot = tNx[t0] * tNx[tk] + tNy[t0] * tNy[tk] + tNz[t0] * tNz[tk];
                    if (dot < cosSharp) { sharp = true; break; }
                }
            }
            if (sharp) {
                edges.add(list.get(0)[1]);
                edges.add(list.get(0)[2]);
            }
        }

        int[] out = new int[edges.size()];
        for (int i = 0; i < out.length; i++) out[i] = edges.get(i);
        return out;
    }
}
