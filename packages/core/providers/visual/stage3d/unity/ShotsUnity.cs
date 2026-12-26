// Renders the shots that export_unity.py bakes (packages/core/providers/visual/stage3d/README.md). First made for the mosquito what-if
// (research/2026-10-20-pixe-whatif/mosquito-60s/unity/MosquitoUnity.cs) and the REA shorts; the output size is an argument.
// Rebuilds each shot exported by export_unity.py (scene.json + tex/) in an empty scene and writes one PNG per frame.
// Same geometry, materials, lights, camera and motion as the Blender render; only the renderer differs.
// Runs in -batchmode with Camera.Render, so neither Play mode nor the Recorder package is needed.
// Usage: Unity -batchmode -quit -projectPath <p> -executeMethod ShotsUnity.Run -scenes <dir> -out <dir> -outw 1080 -outh 900 [-only stars,chart] [-stills 0.5] [-alpha 1]
//        -alpha 1 clears to a transparent background and writes RGBA PNGs with straight (not premultiplied) colour.
//        Unity -batchmode -quit -projectPath <p> -executeMethod ShotsUnity.Setup   (linear colour space, once)
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;

public static class ShotsUnity
{
    [Serializable] class Mat { public string name, tex; public float[] color; public float alpha, rough, box, emit; public bool point, emit_tex; }
    [Serializable] class Obj { public string name; public int mat; public float[] v, n, uv, pos, rot, scl; public int[] t; public bool two_sided; }
    [Serializable] class Anim { public int obj; public float[] pos, rot, scl; }
    [Serializable] class Lamp { public string type; public float[] color, pos, fwd; public float energy, radius, angle; }
    [Serializable] class Cam { public float fov, near; public float[] pos, fwd, up; }
    [Serializable]
    class Shot
    {
        public int frames;
        public float[] world;
        public float world_strength;
        public Cam camera;
        public Mat[] materials;
        public Obj[] objects;
        public Anim[] anim;
        public Lamp[] lights;
    }

    static int W = 1080, H = 900;
    static bool Alpha;
    // Blender light units -> Unity built-in: the Standard shader leaves out the 1/pi of a Lambert surface, so a sun of
    // E W/m^2 is intensity E/pi. Point lights are matched at a typical 2.5 m with a 10 m range (Unity's falloff is
    // not inverse-square).
    const float PointRefDistance = 2.5f, PointRange = 10f;

    static string Arg(string name, string fallback = null)
    {
        var args = Environment.GetCommandLineArgs();
        for (var i = 0; i < args.Length - 1; i++)
            if (args[i] == name) return args[i + 1];
        if (fallback != null) return fallback;
        throw new ArgumentException($"missing {name}");
    }

    public static void Setup()
    {
        PlayerSettings.colorSpace = ColorSpace.Linear;
        GraphicsSettings.lightsUseLinearIntensity = true;
        AssetDatabase.SaveAssets();
        Debug.Log($"colour space {PlayerSettings.colorSpace}, linear light intensity {GraphicsSettings.lightsUseLinearIntensity}");
    }

    static Color Lin(float[] c, float k = 1f) => new Color(c[0] * k, c[1] * k, c[2] * k).gamma;
    static Vector3 V3(float[] a, int i = 0) => new Vector3(a[i], a[i + 1], a[i + 2]);
    static Quaternion Q(float[] a, int i = 0) => new Quaternion(a[i], a[i + 1], a[i + 2], a[i + 3]);

    static Material MakeMaterial(Mat m, string texDir, Dictionary<string, Texture2D> cache)
    {
        var mat = new Material(Shader.Find("Standard")) { name = m.name };
        var albedo = m.tex.Length > 0 ? Color.white : Lin(m.color);
        albedo.a = m.alpha;
        mat.color = albedo;
        mat.SetFloat("_Glossiness", 1f - m.rough);
        mat.SetFloat("_Metallic", 0f);
        if (m.tex.Length > 0)
        {
            var key = m.tex + (m.point ? ":p" : ":b");
            if (!cache.TryGetValue(key, out var tex))
            {
                tex = new Texture2D(2, 2, TextureFormat.RGBA32, !m.point, false);
                tex.LoadImage(File.ReadAllBytes(Path.Combine(texDir, m.tex)));
                tex.filterMode = m.point ? FilterMode.Point : FilterMode.Trilinear;
                tex.wrapMode = TextureWrapMode.Repeat;
                tex.anisoLevel = m.point ? 0 : 8;
                cache[key] = tex;
            }
            mat.mainTexture = tex;
        }
        if (m.emit > 0f)
        {
            mat.EnableKeyword("_EMISSION");
            mat.globalIlluminationFlags = MaterialGlobalIlluminationFlags.None;
            if (m.emit_tex)
            {
                mat.SetTexture("_EmissionMap", mat.mainTexture);
                mat.SetColor("_EmissionColor", new Color(m.emit, m.emit, m.emit).gamma);
            }
            else mat.SetColor("_EmissionColor", Lin(m.color, m.emit));
        }
        if (m.alpha < 1f)
        {
            mat.SetFloat("_Mode", 2f);
            mat.SetInt("_SrcBlend", (int)BlendMode.SrcAlpha);
            mat.SetInt("_DstBlend", (int)BlendMode.OneMinusSrcAlpha);
            mat.SetInt("_ZWrite", 0);
            mat.DisableKeyword("_ALPHATEST_ON");
            mat.EnableKeyword("_ALPHABLEND_ON");
            mat.DisableKeyword("_ALPHAPREMULTIPLY_ON");
            mat.renderQueue = 3000;
        }
        return mat;
    }

    static Mesh MakeMesh(Obj o)
    {
        var count = o.v.Length / 3;
        var verts = new List<Vector3>();
        var normals = new List<Vector3>();
        var uvs = new List<Vector2>();
        for (var i = 0; i < count; i++)
        {
            verts.Add(V3(o.v, i * 3));
            normals.Add(V3(o.n, i * 3));
            uvs.Add(new Vector2(o.uv[i * 2], o.uv[i * 2 + 1]));
        }
        var tris = o.t.ToList();
        if (o.two_sided)
        {
            for (var i = 0; i < count; i++)
            {
                verts.Add(verts[i]);
                normals.Add(-normals[i]);
                uvs.Add(uvs[i]);
            }
            for (var i = 0; i < o.t.Length; i += 3)
                tris.AddRange(new[] { o.t[i] + count, o.t[i + 2] + count, o.t[i + 1] + count });
        }
        var mesh = new Mesh { name = o.name, indexFormat = verts.Count > 65000 ? IndexFormat.UInt32 : IndexFormat.UInt16 };
        mesh.SetVertices(verts);
        mesh.SetNormals(normals);
        mesh.SetUVs(0, uvs);
        mesh.SetTriangles(tris, 0);
        mesh.RecalculateBounds();
        return mesh;
    }

    static void RenderShot(string dir, string outDir, float[] stills)
    {
        var shot = JsonUtility.FromJson<Shot>(File.ReadAllText(Path.Combine(dir, "scene.json")));
        EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);

        RenderSettings.skybox = null;
        RenderSettings.fog = false;
        RenderSettings.ambientMode = AmbientMode.Flat;
        RenderSettings.ambientLight = Lin(shot.world, shot.world_strength);
        RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom;
        QualitySettings.shadows = ShadowQuality.All;
        QualitySettings.shadowResolution = ShadowResolution.VeryHigh;
        QualitySettings.shadowCascades = 4;
        QualitySettings.shadowDistance = 40f;
        QualitySettings.shadowProjection = ShadowProjection.StableFit;
        QualitySettings.pixelLightCount = 8;

        var texDir = Path.Combine(dir, "tex");
        var cache = new Dictionary<string, Texture2D>();
        var mats = shot.materials.Select(m => MakeMaterial(m, texDir, cache)).ToArray();
        var objs = new Transform[shot.objects.Length];
        for (var i = 0; i < shot.objects.Length; i++)
        {
            var o = shot.objects[i];
            var go = new GameObject(o.name);
            go.AddComponent<MeshFilter>().sharedMesh = MakeMesh(o);
            var mr = go.AddComponent<MeshRenderer>();
            mr.sharedMaterial = mats[o.mat];
            mr.shadowCastingMode = shot.materials[o.mat].alpha < 1f ? ShadowCastingMode.Off : ShadowCastingMode.On;
            go.transform.SetPositionAndRotation(V3(o.pos), Q(o.rot));
            go.transform.localScale = V3(o.scl);
            objs[i] = go.transform;
        }
        foreach (var l in shot.lights)
        {
            var light = new GameObject(l.type).AddComponent<Light>();
            light.color = Lin(l.color);
            light.shadows = LightShadows.Soft;
            light.shadowBias = 0.02f;
            light.shadowNormalBias = 0.2f;
            if (l.type == "sun")
            {
                light.type = LightType.Directional;
                light.intensity = l.energy / Mathf.PI;
                light.transform.rotation = Quaternion.LookRotation(V3(l.fwd));
            }
            else
            {
                light.type = LightType.Point;
                light.range = PointRange;
                var atten = 1f / (1f + 25f * Mathf.Pow(PointRefDistance / PointRange, 2f));
                light.intensity = l.energy / (4f * Mathf.PI * Mathf.PI * PointRefDistance * PointRefDistance) / atten;
                light.transform.position = V3(l.pos);
            }
        }

        var cam = new GameObject("Camera").AddComponent<Camera>();
        cam.fieldOfView = shot.camera.fov;
        cam.nearClipPlane = Mathf.Max(shot.camera.near, 0.01f);
        cam.farClipPlane = 500f;
        cam.clearFlags = CameraClearFlags.SolidColor;
        var bg = Lin(shot.world, shot.world_strength);
        if (Alpha) bg.a = 0f;
        cam.backgroundColor = bg;
        cam.allowMSAA = true;
        cam.allowHDR = true;
        var rt = new RenderTexture(W, H, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB) { antiAliasing = 8 };
        cam.targetTexture = rt;
        var grab = new Texture2D(W, H, Alpha ? TextureFormat.RGBA32 : TextureFormat.RGB24, false);

        var n = shot.frames;
        var frames = stills.Length > 0 ? stills.Select(s => 1 + Mathf.RoundToInt(s * (n - 1))).ToArray() : Enumerable.Range(1, n).ToArray();
        Directory.CreateDirectory(outDir);
        foreach (var f in frames)
        {
            var k = f - 1;
            foreach (var a in shot.anim)
            {
                objs[a.obj].SetPositionAndRotation(V3(a.pos, k * 3), Q(a.rot, k * 4));
                objs[a.obj].localScale = V3(a.scl, k * 3);
            }
            cam.transform.SetPositionAndRotation(V3(shot.camera.pos, k * 3),
                Quaternion.LookRotation(V3(shot.camera.fwd, k * 3), V3(shot.camera.up, k * 3)));
            cam.Render();
            RenderTexture.active = rt;
            grab.ReadPixels(new Rect(0, 0, W, H), 0, 0);
            if (Alpha) Unpremultiply(grab);
            grab.Apply();
            RenderTexture.active = null;
            var name = stills.Length > 0 ? $"still-{f:0000}.png" : $"{f:0000}.png";
            File.WriteAllBytes(Path.Combine(outDir, name), grab.EncodeToPNG());
        }
        cam.targetTexture = null;
        UnityEngine.Object.DestroyImmediate(rt);
        UnityEngine.Object.DestroyImmediate(grab);
        foreach (var t in cache.Values) UnityEngine.Object.DestroyImmediate(t);
    }

    // A clear colour of alpha 0 leaves the edge pixels that MSAA resolves premultiplied (colour times coverage, in
    // linear light because the target is sRGB). PNG and VP9 alpha are straight, so divide in linear light and encode
    // again. Opaque and empty pixels are untouched. A fading (alpha < 1) surface over empty background keeps the
    // Standard shader's blend, so its alpha is alpha squared there.
    static void Unpremultiply(Texture2D t)
    {
        var px = t.GetPixels32();
        for (var i = 0; i < px.Length; i++)
        {
            var p = px[i];
            if (p.a == 0) { px[i] = new Color32(0, 0, 0, 0); continue; }
            if (p.a == 255) continue;
            var a = p.a / 255f;
            byte Div(byte c) => (byte)Mathf.Clamp(Mathf.RoundToInt(255f * Mathf.LinearToGammaSpace(Mathf.Min(1f, Mathf.GammaToLinearSpace(c / 255f) / a))), 0, 255);
            px[i] = new Color32(Div(p.r), Div(p.g), Div(p.b), p.a);
        }
        t.SetPixels32(px);
    }

    public static void Run()
    {
        var scenes = Arg("-scenes");
        var outRoot = Arg("-out");
        var only = Arg("-only", "").Split(',', StringSplitOptions.RemoveEmptyEntries);
        W = int.Parse(Arg("-outw", "1080"));
        H = int.Parse(Arg("-outh", "900"));
        Alpha = Arg("-alpha", "0") == "1";
        var stills = Arg("-stills", "").Split(',', StringSplitOptions.RemoveEmptyEntries).Select(float.Parse).ToArray();
        Debug.Log($"colour space {PlayerSettings.colorSpace}, pipeline {(GraphicsSettings.currentRenderPipeline ? GraphicsSettings.currentRenderPipeline.name : "built-in")}");
        foreach (var dir in Directory.GetDirectories(scenes).OrderBy(d => d))
        {
            var shot = Path.GetFileName(dir);
            if (only.Length > 0 && !only.Contains(shot)) continue;
            var watch = System.Diagnostics.Stopwatch.StartNew();
            RenderShot(dir, Path.Combine(outRoot, shot), stills);
            Debug.Log($"[shots] {shot} ok {watch.Elapsed.TotalSeconds:F1}s");
        }
    }
}
