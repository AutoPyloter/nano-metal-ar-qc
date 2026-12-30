param(
    [string]$ModelAd = "Simgemat25",
    [int]$MaxAssemblies = 10,
    [int]$MaxParts = 10,
    [string]$PdfDir = "$env:USERPROFILE\Desktop\03 - Çizimler ve Listeler\Teslim PDFleri",
    [string]$OutputZip = "$env:USERPROFILE\Desktop\Simgemat25_Atolye_AR_Paketi.zip"
)

$ErrorActionPreference = "Stop"

# 1. Tekla Structures 2022 canli modele baglan
. "$env:USERPROFILE\Desktop\tekla_baglan.ps1" -Ad $ModelAd
if (-not $model.GetConnectionStatus()) {
    throw "Tekla modeline baglanilamadi: $ModelAd"
}

# 2. Tekla Solid -> 1:1 metre GLB (glTF 2.0 binary) hizli donusturucu (inline C#)
$csharp = @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Globalization;
using Tekla.Structures.Geometry3d;
using Tekla.Structures.Solid;
using Tekla.Structures.Model;

public static class TeklaGlbExporter
{
    private static float Cross2D(double ax, double ay, double bx, double by, double cx, double cy)
    {
        return (float)((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
    }

    private static bool PointInTri(double px, double py, double ax, double ay, double bx, double by, double cx, double cy)
    {
        double d1 = Cross2D(px, py, ax, ay, bx, by);
        double d2 = Cross2D(px, py, bx, by, cx, cy);
        double d3 = Cross2D(px, py, cx, cy, ax, ay);
        bool hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
        bool hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
        return !(hasNeg && hasPos);
    }

    private static List<int> Triangulate2D(List<double[]> pts)
    {
        var tris = new List<int>();
        int n = pts.Count;
        if (n < 3) return tris;

        var idx = new List<int>(n);
        for (int i = 0; i < n; i++) idx.Add(i);

        // Signed area -> ensure CCW
        double area = 0;
        for (int i = 0; i < n; i++)
        {
            var a = pts[i];
            var b = pts[(i + 1) % n];
            area += (a[0] * b[1] - b[0] * a[1]);
        }
        if (area < 0) idx.Reverse();

        int guard = 0;
        while (idx.Count > 3 && guard < 2000)
        {
            guard++;
            bool clipped = false;
            int m = idx.Count;
            for (int i = 0; i < m; i++)
            {
                int iPrev = idx[(i - 1 + m) % m];
                int iCurr = idx[i];
                int iNext = idx[(i + 1) % m];
                var a = pts[iPrev];
                var b = pts[iCurr];
                var c = pts[iNext];

                if (Cross2D(a[0], a[1], b[0], b[1], c[0], c[1]) <= 1e-8) continue;

                bool containsAny = false;
                for (int j = 0; j < m; j++)
                {
                    int ij = idx[j];
                    if (ij == iPrev || ij == iCurr || ij == iNext) continue;
                    var p = pts[ij];
                    if (PointInTri(p[0], p[1], a[0], a[1], b[0], b[1], c[0], c[1]))
                    {
                        containsAny = true;
                        break;
                    }
                }
                if (containsAny) continue;

                tris.Add(iPrev);
                tris.Add(iCurr);
                tris.Add(iNext);
                idx.RemoveAt(i);
                clipped = true;
                break;
            }
            if (!clipped) break;
        }

        if (idx.Count >= 3)
        {
            for (int i = 1; i < idx.Count - 1; i++)
            {
                tris.Add(idx[0]);
                tris.Add(idx[i]);
                tris.Add(idx[i + 1]);
            }
        }
        return tris;
    }

    private static void AddPartToBuffers(Part part, List<float> positions, List<float> normals, List<uint> indices, ref double minX, ref double minY, ref double minZ, ref double maxX, ref double maxY, ref double maxZ)
    {
        if (part == null) return;
        Solid solid = null;
        try { solid = part.GetSolid(Solid.SolidCreationTypeEnum.HIGH_ACCURACY); }
        catch { try { solid = part.GetSolid(); } catch { return; } }
        if (solid == null) return;

        FaceEnumerator fe = solid.GetFaceEnumerator();
        while (fe.MoveNext())
        {
            Face face = fe.Current;
            if (face == null) continue;
            Vector nrm = face.Normal;
            if (nrm == null) continue;
            double nLen = Math.Sqrt(nrm.X * nrm.X + nrm.Y * nrm.Y + nrm.Z * nrm.Z);
            if (nLen < 1e-9) continue;
            double nx = nrm.X / nLen, ny = nrm.Y / nLen, nz = nrm.Z / nLen;

            // 2D local basis for ear-clipping
            double ux, uy, uz;
            if (Math.Abs(nz) < 0.9) { ux = -ny; uy = nx; uz = 0; }
            else { ux = 1; uy = 0; uz = 0; }
            double uLen = Math.Sqrt(ux * ux + uy * uy + uz * uz);
            ux /= uLen; uy /= uLen; uz /= uLen;
            double vx = ny * uz - nz * uy;
            double vy = nz * ux - nx * uz;
            double vz = nx * uy - ny * ux;

            LoopEnumerator le = face.GetLoopEnumerator();
            if (!le.MoveNext()) continue; // Outer loop
            Loop outerLoop = le.Current;
            if (outerLoop == null) continue;

            var verts3D = new List<Point>();
            VertexEnumerator ve = outerLoop.GetVertexEnumerator();
            while (ve.MoveNext())
            {
                Point pt = ve.Current;
                if (pt == null) continue;
                if (verts3D.Count > 0)
                {
                    var last = verts3D[verts3D.Count - 1];
                    if (Math.Abs(pt.X - last.X) < 1e-3 && Math.Abs(pt.Y - last.Y) < 1e-3 && Math.Abs(pt.Z - last.Z) < 1e-3)
                        continue;
                }
                verts3D.Add(pt);
            }
            if (verts3D.Count < 3) continue;

            var origin = verts3D[0];
            var pts2D = new List<double[]>(verts3D.Count);
            foreach (var p in verts3D)
            {
                double dx = p.X - origin.X, dy = p.Y - origin.Y, dz = p.Z - origin.Z;
                pts2D.Add(new double[] { dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz });
            }

            var localTris = Triangulate2D(pts2D);
            if (localTris.Count < 3) continue;

            uint baseVertex = (uint)(positions.Count / 3);
            foreach (var p in verts3D)
            {
                // Tekla Z-up (mm) -> glTF Y-up (meter): (x, z, -y) / 1000
                float gx = (float)(p.X * 0.001);
                float gy = (float)(p.Z * 0.001);
                float gz = (float)(-p.Y * 0.001);
                positions.Add(gx);
                positions.Add(gy);
                positions.Add(gz);

                normals.Add((float)nx);
                normals.Add((float)nz);
                normals.Add((float)(-ny));

                if (gx < minX) minX = gx; if (gy < minY) minY = gy; if (gz < minZ) minZ = gz;
                if (gx > maxX) maxX = gx; if (gy > maxY) maxY = gy; if (gz > maxZ) maxZ = gz;
            }

            for (int i = 0; i < localTris.Count; i++)
            {
                indices.Add(baseVertex + (uint)localTris[i]);
            }
        }
    }

    public static int ExportPartsToGlb(List<Part> parts, string outputPath, string meshName)
    {
        var positions = new List<float>(4096);
        var normals = new List<float>(4096);
        var indices = new List<uint>(4096);
        double minX = double.MaxValue, minY = double.MaxValue, minZ = double.MaxValue;
        double maxX = double.MinValue, maxY = double.MinValue, maxZ = double.MinValue;

        foreach (var p in parts)
        {
            AddPartToBuffers(p, positions, normals, indices, ref minX, ref minY, ref minZ, ref maxX, ref maxY, ref maxZ);
        }

        int vCount = positions.Count / 3;
        int iCount = indices.Count;
        if (vCount < 3 || iCount < 3) return 0;

        // Modeli kendi merkezine (X/Z=0, taban Y=0) hizala (1:1 metre korunur)
        float cx = (float)((minX + maxX) * 0.5);
        float cy = (float)minY;
        float cz = (float)((minZ + maxZ) * 0.5);
        float nMinX = float.MaxValue, nMinY = float.MaxValue, nMinZ = float.MaxValue;
        float nMaxX = float.MinValue, nMaxY = float.MinValue, nMaxZ = float.MinValue;

        for (int i = 0; i < positions.Count; i += 3)
        {
            float x = positions[i] - cx;
            float y = positions[i + 1] - cy;
            float z = positions[i + 2] - cz;
            positions[i] = x;
            positions[i + 1] = y;
            positions[i + 2] = z;
            if (x < nMinX) nMinX = x; if (y < nMinY) nMinY = y; if (z < nMinZ) nMinZ = z;
            if (x > nMaxX) nMaxX = x; if (y > nMaxY) nMaxY = y; if (z > nMaxZ) nMaxZ = z;
        }

        int posBytesLen = positions.Count * 4;
        int nrmBytesLen = normals.Count * 4;
        int idxBytesLen = indices.Count * 4;
        int binLen = posBytesLen + nrmBytesLen + idxBytesLen;
        int binPad = (4 - (binLen % 4)) % 4;
        int binTotal = binLen + binPad;

        string safeName = (meshName ?? "SteelPart").Replace("\\", "_").Replace("\"", "'");
        var ci = CultureInfo.InvariantCulture;
        string json = string.Format(ci,
            "{{\"asset\":{{\"version\":\"2.0\",\"generator\":\"NanoMetal-Tekla-AR-Exporter\"}},\"scene\":0,\"scenes\":[{{\"nodes\":[0]}}],\"nodes\":[{{\"mesh\":0,\"name\":\"{0}\"}}],\"materials\":[{{\"name\":\"Steel\",\"pbrMetallicRoughness\":{{\"baseColorFactor\":[0.55,0.65,0.78,1.0],\"metallicFactor\":0.45,\"roughnessFactor\":0.45}},\"doubleSided\":true}}],\"meshes\":[{{\"name\":\"{0}\",\"primitives\":[{{\"attributes\":{{\"POSITION\":0,\"NORMAL\":1}},\"indices\":2,\"material\":0}}]}}],\"buffers\":[{{\"byteLength\":{1}}}],\"bufferViews\":[{{\"buffer\":0,\"byteOffset\":0,\"byteLength\":{2},\"target\":34962}},{{\"buffer\":0,\"byteOffset\":{2},\"byteLength\":{3},\"target\":34962}},{{\"buffer\":0,\"byteOffset\":{4},\"byteLength\":{5},\"target\":34963}}],\"accessors\":[{{\"bufferView\":0,\"componentType\":5126,\"count\":{6},\"type\":\"VEC3\",\"min\":[{7},{8},{9}],\"max\":[{10},{11},{12}]}},{{\"bufferView\":1,\"componentType\":5126,\"count\":{6},\"type\":\"VEC3\"}},{{\"bufferView\":2,\"componentType\":5125,\"count\":{13},\"type\":\"SCALAR\"}}]}}",
            safeName, binTotal, posBytesLen, nrmBytesLen, posBytesLen + nrmBytesLen, idxBytesLen,
            vCount, nMinX, nMinY, nMinZ, nMaxX, nMaxY, nMaxZ, iCount);

        byte[] jsonBytes = Encoding.UTF8.GetBytes(json);
        int jsonPad = (4 - (jsonBytes.Length % 4)) % 4;
        int jsonTotal = jsonBytes.Length + jsonPad;
        int totalLen = 12 + 8 + jsonTotal + 8 + binTotal;

        using (var fs = new FileStream(outputPath, FileMode.Create, FileAccess.Write))
        using (var bw = new BinaryWriter(fs))
        {
            bw.Write((uint)0x46546C67); // 'glTF'
            bw.Write((uint)2);
            bw.Write((uint)totalLen);

            bw.Write((uint)jsonTotal);
            bw.Write((uint)0x4E4F534A); // 'JSON'
            bw.Write(jsonBytes);
            for (int i = 0; i < jsonPad; i++) bw.Write((byte)0x20);

            bw.Write((uint)binTotal);
            bw.Write((uint)0x004E4942); // 'BIN\0'
            for (int i = 0; i < positions.Count; i++) bw.Write(positions[i]);
            for (int i = 0; i < normals.Count; i++) bw.Write(normals[i]);
            for (int i = 0; i < indices.Count; i++) bw.Write(indices[i]);
            for (int i = 0; i < binPad; i++) bw.Write((byte)0x00);
        }

        return iCount / 3;
    }
}
"@

$teklaBin = 'C:\Program Files\Tekla Structures\2022.0\bin'
Add-Type -TypeDefinition $csharp -ReferencedAssemblies @(
    "$teklaBin\Tekla.Structures.dll",
    "$teklaBin\Tekla.Structures.Model.dll",
    "$teklaBin\Tekla.Structures.Datatype.dll"
) -ErrorAction Stop

# 3. Mevcut PDF paftalarini normalize isimle indeksle (BA-KL_1.pdf <-> [BA-KL.1])
function Normalize-Mark([string]$s) {
    if (-not $s) { return "" }
    $clean = $s.Replace("[","").Replace("]","").Trim().ToUpperInvariant()
    return [regex]::Replace($clean, '[^A-Z0-9]+', '_')
}

$pdfIndex = @{}
if (Test-Path $PdfDir) {
    Get-ChildItem -Path $PdfDir -Recurse -File -Filter *.pdf | ForEach-Object {
        $key = Normalize-Mark ([System.IO.Path]::GetFileNameWithoutExtension($_.Name))
        if ($key -and -not $pdfIndex.ContainsKey($key)) {
            $pdfIndex[$key] = $_.FullName
        }
    }
}
Write-Host ("Indekslenen mevcut PDF pafta sayisi: {0}" -f $pdfIndex.Count)

# 4. Cikti gecici klasorleri
$stage = Join-Path $env:TEMP ("tekla_ar_pkg_" + [DateTime]::Now.ToString("yyyyMMdd_HHmmss"))
$asmDir = Join-Path $stage "Asemble"
$partDir = Join-Path $stage "Part"
New-Item -ItemType Directory -Force -Path $asmDir, $partDir | Out-Null

# 5. Imalata verilen (Issued) paftalari tara — PDF eslesenlere oncelik ver!
$ds = $dh.GetDrawings()
$asmWithPdf = New-Object System.Collections.ArrayList
$asmNoPdf   = New-Object System.Collections.ArrayList
$partWithPdf = New-Object System.Collections.ArrayList
$partNoPdf   = New-Object System.Collections.ArrayList

while ($ds.MoveNext()) {
    $d = $ds.Current
    $iss = $false
    try { $iss = [bool]$d.IsIssued } catch {}
    if (-not $iss) { continue }

    $norm = Normalize-Mark $d.Mark
    $hasPdf = $pdfIndex.ContainsKey($norm)

    if ($d -is [Tekla.Structures.Drawing.AssemblyDrawing]) {
        if ($hasPdf) { [void]$asmWithPdf.Add($d) } else { [void]$asmNoPdf.Add($d) }
    } elseif ($d -is [Tekla.Structures.Drawing.SinglePartDrawing]) {
        if ($hasPdf) { [void]$partWithPdf.Add($d) } else { [void]$partNoPdf.Add($d) }
    }
}

$selectedAsms = @($asmWithPdf) + @($asmNoPdf) | Select-Object -First $MaxAssemblies
$selectedParts = @($partWithPdf) + @($partNoPdf) | Select-Object -First $MaxParts

$exportedAsm = 0
$exportedPart = 0
$matchedPdfs = 0

foreach ($d in $selectedAsms) {
    $asm = $model.SelectModelObject($d.AssemblyIdentifier)
    if ($null -eq $asm) { continue }
    $partList = New-Object 'System.Collections.Generic.List[Tekla.Structures.Model.Part]'
    $mp = $asm.GetMainPart()
    if ($mp -is [Tekla.Structures.Model.Part]) { $partList.Add($mp) }
    foreach ($sec in $asm.GetSecondaries()) {
        if ($sec -is [Tekla.Structures.Model.Part]) { $partList.Add($sec) }
    }
    if ($partList.Count -eq 0) { continue }

    $safePoz = Normalize-Mark $d.Mark
    if (-not $safePoz) { $safePoz = "ASM_$($d.AssemblyIdentifier.ID)" }
    $glbPath = Join-Path $asmDir "$safePoz.glb"
    $tris = [TeklaGlbExporter]::ExportPartsToGlb($partList, $glbPath, $safePoz)
    if ($tris -gt 0) {
        $exportedAsm++
        $pdfTag = ""
        if ($pdfIndex.ContainsKey($safePoz)) {
            Copy-Item $pdfIndex[$safePoz] (Join-Path $asmDir "$safePoz.pdf") -Force
            $matchedPdfs++
            $pdfTag = " + PDF"
        }
        Write-Host ("  [Asemble] {0}.glb ({1} ucgen, {2} parca){3}" -f $safePoz, $tris, $partList.Count, $pdfTag)
    }
}

foreach ($d in $selectedParts) {
    $pt = $model.SelectModelObject($d.PartIdentifier)
    if ($null -eq $pt -or -not ($pt -is [Tekla.Structures.Model.Part])) { continue }
    $partList = New-Object 'System.Collections.Generic.List[Tekla.Structures.Model.Part]'
    $partList.Add($pt)

    $safePoz = Normalize-Mark $d.Mark
    if (-not $safePoz) { $safePoz = "PART_$($d.PartIdentifier.ID)" }
    $glbPath = Join-Path $partDir "$safePoz.glb"
    $tris = [TeklaGlbExporter]::ExportPartsToGlb($partList, $glbPath, $safePoz)
    if ($tris -gt 0) {
        $exportedPart++
        $pdfTag = ""
        if ($pdfIndex.ContainsKey($safePoz)) {
            Copy-Item $pdfIndex[$safePoz] (Join-Path $partDir "$safePoz.pdf") -Force
            $matchedPdfs++
            $pdfTag = " + PDF"
        }
        Write-Host ("  [Part]    {0}.glb ({1} ucgen){2}" -f $safePoz, $tris, $pdfTag)
    }
}

# 6. Tekla Atolye ZIP paketini olustur
if (Test-Path $OutputZip) { Remove-Item $OutputZip -Force }
Compress-Archive -Path "$stage\*" -DestinationPath $OutputZip -CompressionLevel Optimal
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue

$zipInfo = Get-Item $OutputZip
Write-Host ""
Write-Host ("HAZIR! {0} ({1:N1} KB)" -f $zipInfo.FullName, ($zipInfo.Length / 1KB))
Write-Host ("Ozet: {0} Asemble + {1} Part 3B GLB | {2} eslesen PDF pafta" -f $exportedAsm, $exportedPart, $matchedPdfs)
