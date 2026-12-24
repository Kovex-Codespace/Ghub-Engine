// 3D表示・再生の橋渡し。描画エンジンは PlayCanvas Engine v2.25.0 (MIT) を使う。
// エンジン本体は index.html に埋め込み済み（単体ファイルで確実に使える）。
// 埋め込みが無いときだけ、手元の vendor、次に配布元（jsDelivr）から読む。
// 2Dは今まで通り軽い自前のまま。3Dに入ったときだけエンジンを読み込む。
(function (global) {
  "use strict";

  var ENGINE_VERSION = "2.25.0";
  var ENGINE_LOCAL = "vendor/playcanvas.min.js";
  var ENGINE_CDN =
    "https://cdn.jsdelivr.net/npm/playcanvas@" + ENGINE_VERSION + "/build/playcanvas.min.js";
  // 上の配布ファイルの照合値（中身が変わっていたら読み込まない）
  var ENGINE_SRI = "sha384-JejQkNk+l5EUxH+OWcM/ue6Kbtvq5OB4GVtfQokcaQh4Hf9qo3coGeM99MOpyfdn";

  var enginePromise = null;
  var engineSource = null;

  function loadScript(src, sri) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.async = true;
      if (sri) {
        s.integrity = sri;
        s.crossOrigin = "anonymous";
      }
      s.onload = function () {
        if (global.pc && global.pc.Application) resolve();
        else reject(new Error("エンジンを読み込めませんでした"));
      };
      s.onerror = function () { reject(new Error("読み込み失敗: " + src)); };
      document.head.appendChild(s);
    });
  }

  // エンジンを読み込む。まず手元の vendor、だめなら配布元。
  function ensureEngine() {
    if (global.pc && global.pc.Application) { engineSource = engineSource || "埋め込み"; return Promise.resolve(engineSource); }
    if (enginePromise) return enginePromise;
    enginePromise = loadScript(ENGINE_LOCAL, null)
      .then(function () { engineSource = "手元の vendor"; return engineSource; })
      .catch(function () {
        return loadScript(ENGINE_CDN, ENGINE_SRI).then(function () {
          engineSource = "配布元（jsDelivr）";
          return engineSource;
        });
      })
      .catch(function (e) {
        enginePromise = null;
        throw e;
      });
    return enginePromise;
  }

  function dataUrlToBlobUrl(dataUrl) {
    var comma = dataUrl.indexOf(",");
    var meta = dataUrl.slice(0, comma);
    var mime = /data:([^;]+)/.exec(meta);
    var bin = atob(dataUrl.slice(comma + 1));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime ? mime[1] : "application/octet-stream" }));
  }

  function simpleHash(text) {
    var h = 0;
    for (var i = 0; i < text.length; i += 97) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
    return text.length + ":" + h;
  }

  // 描画バッファの大きさの決め方（テストできるように分けてある）。
  // cssW/cssH は画面上の大きさ。バッファは最大で1.5倍まで（弱いPCで
  // 大きくしすぎるとGPUが止まって真っ黒になるため）。
  // 大きさが取れないときと、前回と同じときは null（何もしない）。
  // canvas の大きさを変えると中身が消えるので、無駄な変更はしない。
  function resizePlan(cssW, cssH, dpr, lastW, lastH) {
    if (!(cssW > 0) || !(cssH > 0)) return null;
    var scale = Math.min(dpr || 1, 1.5);
    var w = Math.max(2, Math.round(cssW * scale));
    var h = Math.max(2, Math.round(cssH * scale));
    if (w === lastW && h === lastH) return null;
    return { w: w, h: h };
  }

  // 見回し（周回）カメラの中心。再生中（FPS以外）はプレイヤーを中心にする。
  // 中心が原点に固定だと、ドラッグで見回したときに構造物が原点の周りを
  // 公転して動いて見える（実機報告）。編集時は今まで通り指定の中心。
  // プレイヤーは role が "player"、無ければ名前が "player" のもの。
  function orbitTarget(objects, playing, fallback) {
    if (playing && objects) {
      var p = null;
      for (var i = 0; i < objects.length; i++) {
        if (objects[i].role === "player") { p = objects[i]; break; }
        if (!p && objects[i].name === "player") p = objects[i];
      }
      if (p) return [p.x || 0, (p.y || 0) + 0.6, p.z || 0];
    }
    return fallback;
  }
  // 中心 target の周りを yaw/pitch/dist で回るカメラの目の位置
  function orbitEye(cam, target) {
    var cp = Math.cos(cam.pitch);
    return [
      target[0] + cam.dist * Math.sin(cam.yaw) * cp,
      target[1] + cam.dist * Math.sin(cam.pitch),
      target[2] + cam.dist * Math.cos(cam.yaw) * cp,
    ];
  }

  // canvas に PlayCanvas の画面を作る。
  // hooks: { objects(), assets(), selectedId(), playing(), camera, bounds(assetName),
  //          onError(msg, fatal), onRecovered() }
  // 描画が止まる／真っ黒になる経路では、無言で黒くせず onError(msg, true) で
  // 必ず理由を知らせる（例外・WebGLコンテキスト喪失・描画が始まらない・
  // 描画結果が真っ黒のまま、の4経路）。
  function createView(canvas, hooks) {
    var pc = global.pc;
    var app = new pc.Application(canvas, {
      graphicsDeviceOptions: { antialias: true, alpha: false },
    });
    app.setCanvasFillMode(pc.FILLMODE_NONE);
    app.setCanvasResolution(pc.RESOLUTION_AUTO);

    app.scene.gammaCorrection = pc.GAMMA_SRGB;
    app.scene.toneMapping = pc.TONEMAP_ACES;
    app.scene.exposure = 1.15;
    app.scene.ambientLight = new pc.Color(0.38, 0.42, 0.5);
    app.scene.fogType = pc.FOG_LINEAR;
    app.scene.fogColor = new pc.Color(0.45, 0.58, 0.72);
    app.scene.fogStart = 14;
    app.scene.fogEnd = 34;

    // カメラ
    var cameraEnt = new pc.Entity("camera");
    cameraEnt.addComponent("camera", {
      clearColor: new pc.Color(0.45, 0.58, 0.72),
      fov: 52,
      nearClip: 0.05,
      farClip: 200,
    });
    app.root.addChild(cameraEnt);

    // 光（影つきの主光＋影なしの補助光）
    var sun = new pc.Entity("sun");
    sun.addComponent("light", {
      type: "directional",
      color: new pc.Color(1, 0.97, 0.9),
      intensity: 2.6,
      castShadows: true,
      shadowDistance: 32,
      shadowResolution: 1024,
      shadowIntensity: 0.85,
      normalOffsetBias: 0.03,
    });
    sun.setEulerAngles(52, -32, 0);
    app.root.addChild(sun);
    var fill = new pc.Entity("fill");
    fill.addComponent("light", {
      type: "directional",
      color: new pc.Color(0.65, 0.75, 0.9),
      intensity: 0.55,
      castShadows: false,
    });
    fill.setEulerAngles(28, 140, 0);
    app.root.addChild(fill);

    // 空（グラデーションの大きな球）・遠くの山・雲。見本が映える初期値。
    (function () {
      var c = document.createElement("canvas");
      c.width = 4; c.height = 256;
      var g = c.getContext("2d");
      var grad = g.createLinearGradient(0, 0, 0, 256);
      grad.addColorStop(0, "#2e6db4");
      grad.addColorStop(0.45, "#7db3dd");
      grad.addColorStop(0.72, "#cfe5f2");
      grad.addColorStop(1, "#e8eef0");
      g.fillStyle = grad;
      g.fillRect(0, 0, 4, 256);
      var tex = new pc.Texture(app.graphicsDevice, { width: 4, height: 256 });
      tex.setSource(c);
      var skyMat = new pc.StandardMaterial();
      skyMat.diffuseMap = tex;
      skyMat.useLighting = false;
      skyMat.cull = pc.CULLFACE_FRONT;
      skyMat.depthWrite = false;
      skyMat.update();
      var sky = new pc.Entity("sky");
      sky.addComponent("render", { type: "sphere", material: skyMat });
      sky.setLocalScale(360, 360, 360);
      sky.render.castShadows = false;
      sky.render.receiveShadows = false;
      app.root.addChild(sky);
    })();

    function makeMaterial(color, opts) {
      opts = opts || {};
      var m = new pc.StandardMaterial();
      m.diffuse = new pc.Color(color[0], color[1], color[2]);
      if (opts.emissive) m.emissive = new pc.Color(opts.emissive[0], opts.emissive[1], opts.emissive[2]);
      if (opts.useLighting === false) m.useLighting = false;
      if (opts.cull !== undefined) m.cull = opts.cull;
      m.update();
      return m;
    }

    // 地面（格子模様つき、影を受ける）
    function gridTexture() {
      var c = document.createElement("canvas");
      c.width = c.height = 128;
      var g = c.getContext("2d");
      g.fillStyle = "#596058";
      g.fillRect(0, 0, 128, 128);
      for (var n = 0; n < 260; n++) {
        g.fillStyle = "rgba(" + (40 + Math.random() * 60) + "," + (48 + Math.random() * 55) + "," + (42 + Math.random() * 45) + ",0.35)";
        g.fillRect(Math.random() * 128, Math.random() * 128, 3, 3);
      }
      g.fillStyle = "rgba(255,255,255,0.05)";
      g.fillRect(0, 0, 64, 64); g.fillRect(64, 64, 64, 64);
      g.strokeStyle = "rgba(230,235,225,0.4)";
      g.lineWidth = 2;
      g.strokeRect(0, 0, 128, 128);
      var tex = new pc.Texture(app.graphicsDevice, { width: 128, height: 128 });
      tex.setSource(c);
      tex.addressU = pc.ADDRESS_REPEAT;
      tex.addressV = pc.ADDRESS_REPEAT;
      tex.anisotropy = 4;
      return tex;
    }
    var groundMat = makeMaterial([1, 1, 1]);
    groundMat.diffuseMap = gridTexture();
    groundMat.diffuseMapTiling = new pc.Vec2(12, 12);
    groundMat.update();
    var ground = new pc.Entity("ground");
    ground.addComponent("render", { type: "plane", material: groundMat });
    ground.setLocalScale(12, 1, 12);
    ground.render.castShadows = false;
    ground.render.receiveShadows = true;
    app.root.addChild(ground);

    // 遠景（山の輪と雲）。当たり判定は無い飾り。
    var scenery = new pc.Entity("scenery");
    app.root.addChild(scenery);
    (function () {
      var mtnMat = makeMaterial([0.32, 0.42, 0.52]);
      var snowMat = makeMaterial([0.92, 0.95, 0.98]);
      for (var i = 0; i < 14; i++) {
        var ang = i / 14 * Math.PI * 2 + (i % 3) * 0.11;
        var dist = 95 + (i % 4) * 16;
        var hgt = 16 + (i % 5) * 5;
        var m = new pc.Entity("mountain");
        m.addComponent("render", { type: "cone", material: mtnMat });
        m.setLocalScale(34 + (i % 3) * 10, hgt, 30);
        m.setPosition(Math.cos(ang) * dist, hgt / 2 - 1.5, Math.sin(ang) * dist);
        m.render.castShadows = false; m.render.receiveShadows = false;
        scenery.addChild(m);
        var cap = new pc.Entity("snow");
        cap.addComponent("render", { type: "cone", material: snowMat });
        cap.setLocalScale(11, hgt * 0.34, 10);
        cap.setPosition(Math.cos(ang) * dist, hgt - hgt * 0.17 - 1.5, Math.sin(ang) * dist);
        cap.render.castShadows = false; cap.render.receiveShadows = false;
        scenery.addChild(cap);
      }
      var cloudMat = makeMaterial([1, 1, 1], { useLighting: false });
      cloudMat.opacity = 0.82;
      cloudMat.blendType = pc.BLEND_NORMAL;
      cloudMat.update();
      for (var j = 0; j < 10; j++) {
        var cloud = new pc.Entity("cloud");
        cloud.addComponent("render", { type: "sphere", material: cloudMat });
        cloud.setLocalScale(16 + (j % 3) * 7, 2.4, 7 + (j % 4) * 2);
        cloud.setPosition(-80 + j * 18, 34 + (j % 3) * 5, -70 + (j % 5) * 26);
        cloud.render.castShadows = false; cloud.render.receiveShadows = false;
        scenery.addChild(cloud);
      }
    })();

    // 軸の線（X: 赤寄り / Z: 青寄り）
    function lineEntity(points, color) {
      var mesh = new pc.Mesh(app.graphicsDevice);
      mesh.setPositions(points);
      mesh.update(pc.PRIMITIVE_LINES);
      var mat = makeMaterial([0, 0, 0], { emissive: color, useLighting: false });
      var mi = new pc.MeshInstance(mesh, mat);
      mi.castShadow = false;
      mi.receiveShadow = false;
      var e = new pc.Entity("lines");
      e.addComponent("render", { meshInstances: [mi] });
      app.root.addChild(e);
      return e;
    }
    lineEntity([-6, 0.01, 0, 6, 0.01, 0], [0.62, 0.34, 0.3]);
    lineEntity([0, 0.01, -6, 0, 0.01, 6], [0.34, 0.46, 0.68]);

    // 選択の箱（単位の箱を、選んだものに合わせて伸ばす）
    var boxPts = [];
    (function () {
      var c = [];
      [0, 1].forEach(function (xi) { [0, 1].forEach(function (yi) { [0, 1].forEach(function (zi) {
        c.push([xi - 0.5, yi, zi - 0.5]);
      }); }); });
      var edges = [[0,1],[0,2],[0,4],[1,3],[1,5],[2,3],[2,6],[3,7],[4,5],[4,6],[5,7],[6,7]];
      edges.forEach(function (e) {
        boxPts.push(c[e[0]][0], c[e[0]][1], c[e[0]][2], c[e[1]][0], c[e[1]][1], c[e[1]][2]);
      });
    })();
    var selectionBox = lineEntity(boxPts, [1, 0.42, 0.05]);
    selectionBox.enabled = false;

    // 一人称の武器モデル（エンジン標準装備。ライフル／スナイパーの2種。
    // ADSで中央へ寄り、反動・歩行の揺れ・リロードと切替の沈み込みが付く）
    function buildGun(kind) {
      var gun = new pc.Entity("gun-" + kind);
      var dark = makeMaterial([0.12, 0.14, 0.17]);
      var metal = makeMaterial([0.32, 0.36, 0.42]);
      var accent = makeMaterial(kind === "sniper" ? [0.2, 0.45, 0.85] : [0.95, 0.4, 0.05]);
      var grip = makeMaterial([0.2, 0.16, 0.12]);
      function part(sx, sy, sz, x, y, z, mat, rx) {
        var e = new pc.Entity("gun-part");
        e.addComponent("render", { type: "box", material: mat });
        e.setLocalScale(sx, sy, sz);
        e.setLocalPosition(x, y, z);
        if (rx) e.setLocalEulerAngles(rx, 0, 0);
        e.render.castShadows = false;
        e.render.receiveShadows = false;
        gun.addChild(e);
        return e;
      }
      if (kind === "sniper") {
        part(0.065, 0.1, 0.78, 0, 0, -0.22, dark);          // 本体（長い）
        part(0.035, 0.035, 0.55, 0, 0.03, -0.85, metal);    // 銃身
        part(0.05, 0.05, 0.1, 0, 0.03, -1.12, dark);        // 銃口
        part(0.055, 0.055, 0.24, 0, 0.105, -0.3, dark);     // スコープ
        part(0.045, 0.045, 0.02, 0, 0.105, -0.43, accent);  // レンズ
        part(0.05, 0.15, 0.07, 0, -0.11, 0.05, grip, 18);   // 握り
        part(0.05, 0.16, 0.08, 0, -0.12, -0.28, dark, -8);  // 弾倉
        part(0.06, 0.12, 0.3, 0, -0.02, 0.28, grip);        // ストック
        part(0.07, 0.025, 0.3, 0, 0.06, -0.45, accent);
      } else {
        part(0.07, 0.11, 0.52, 0, 0, -0.1, dark);           // 本体
        part(0.045, 0.045, 0.34, 0, 0.035, -0.5, metal);    // 銃身
        part(0.05, 0.16, 0.07, 0, -0.12, 0.02, grip, 18);   // 握り
        part(0.055, 0.2, 0.09, 0, -0.14, -0.18, dark, -12); // 弾倉
        part(0.02, 0.05, 0.02, 0, 0.085, -0.62, accent);    // 照星
        part(0.075, 0.03, 0.2, 0, 0.065, -0.22, accent);    // 上の帯
        part(0.06, 0.1, 0.22, 0, -0.01, 0.24, grip);        // ストック
        part(0.05, 0.04, 0.06, 0, 0.08, -0.18, dark);       // 照準
      }
      gun.enabled = false;
      cameraEnt.addChild(gun);
      return gun;
    }
    var guns = { rifle: buildGun("rifle"), sniper: buildGun("sniper") };
    var muzzle = new pc.Entity("muzzle");
    muzzle.addComponent("light", {
      type: "point", color: new pc.Color(1, 0.72, 0.3), intensity: 0, range: 8,
    });
    muzzle.setLocalPosition(0.24, -0.16, -1.1);
    cameraEnt.addChild(muzzle);
    // マズルフラッシュ（光る板。撃った瞬間だけ出す）
    var flashMat = makeMaterial([1, 0.75, 0.25], { emissive: [1, 0.62, 0.12], useLighting: false });
    var flash = new pc.Entity("flash");
    flash.addComponent("render", { type: "plane", material: flashMat });
    flash.setLocalScale(0.34, 0.34, 1);
    flash.setLocalEulerAngles(90, 0, 0);
    flash.render.castShadows = false;
    flash.render.receiveShadows = false;
    flash.enabled = false;
    cameraEnt.addChild(flash);
    var bobT = 0, lastYaw = 0, sway = 0;

    // 弾道の線（少しの間だけ見せる）
    var tracers = [];
    function addTracer(from, to, color) {
      var e = lineEntity([from[0], from[1], from[2], to[0], to[1], to[2]], color || [1, 0.8, 0.35]);
      tracers.push({ ent: e, until: performance.now() + 90 });
      if (tracers.length > 24) {
        var old = tracers.shift();
        old.ent.destroy();
      }
    }

    // パーティクル（着弾の火花・土煙）。小さな箱の使い回しで軽く。
    var particles = [];
    var particleMats = {};
    function particleMat(color) {
      var key = color.join(",");
      if (!particleMats[key]) {
        particleMats[key] = makeMaterial(color, { emissive: color, useLighting: false });
      }
      return particleMats[key];
    }
    function addImpact(point, color, count, speed) {
      count = count || 10;
      for (var i = 0; i < count; i++) {
        if (particles.length > 220) {
          var oldP = particles.shift();
          oldP.ent.destroy();
        }
        var e = new pc.Entity("particle");
        e.addComponent("render", { type: "box", material: particleMat(color || [1, 0.8, 0.4]) });
        var size = 0.025 + Math.random() * 0.045;
        e.setLocalScale(size, size, size);
        e.setPosition(point[0], point[1], point[2]);
        e.render.castShadows = false;
        e.render.receiveShadows = false;
        app.root.addChild(e);
        var sp = (speed || 2.6) * (0.4 + Math.random());
        particles.push({
          ent: e,
          vx: (Math.random() - 0.5) * 2 * sp,
          vy: Math.random() * sp * 0.9,
          vz: (Math.random() - 0.5) * 2 * sp,
          until: performance.now() + 320 + Math.random() * 380,
          size: size,
        });
      }
    }
    function stepParticles(now, dt) {
      for (var i = particles.length - 1; i >= 0; i--) {
        var pt = particles[i];
        if (pt.until < now) {
          pt.ent.destroy();
          particles.splice(i, 1);
          continue;
        }
        pt.vy -= 7.5 * dt;
        var pos = pt.ent.getPosition();
        pt.ent.setPosition(pos.x + pt.vx * dt, Math.max(0.03, pos.y + pt.vy * dt), pos.z + pt.vz * dt);
        var remain = (pt.until - now) / 500;
        var sc = pt.size * Math.max(0.15, Math.min(1, remain));
        pt.ent.setLocalScale(sc, sc, sc);
      }
    }

    // ---- 置いたものの実体 ----
    var entries = {}; // id -> {outer, scaler, assetKey, kind}
    var containerCache = {}; // assetKey -> {state, resource, error}
    var textureCache = {};

    function loadContainer(assetName, data) {
      var key = assetName + "|" + simpleHash(data);
      if (containerCache[key]) return containerCache[key];
      var entry = { state: "loading", resource: null, error: null };
      containerCache[key] = entry;
      var url;
      try {
        url = dataUrlToBlobUrl(data);
      } catch (e) {
        entry.state = "error";
        entry.error = e.message;
        return entry;
      }
      app.assets.loadFromUrlAndFilename(url, assetName, "container", function (err, asset) {
        if (err || !asset || !asset.resource) {
          entry.state = "error";
          entry.error = err ? String(err) : "モデルを読めませんでした";
          if (hooks.onError) hooks.onError("モデルを表示できません: " + entry.error);
          return;
        }
        entry.state = "ready";
        entry.resource = asset.resource;
        // 読み終わった置いたものに、実体を差し込む
        Object.keys(entries).forEach(function (id) {
          var en = entries[id];
          if (en.assetKey === key && !en.built) buildModelEntity(en, entry);
        });
      });
      return entry;
    }

    function buildModelEntity(en, containerEntry) {
      if (en.built) return;
      var resource = containerEntry.resource;
      var entity;
      try {
        entity = resource.instantiateRenderEntity({ castShadows: true });
      } catch (e) {
        entity = resource.instantiateRenderEntity();
      }
      entity.findComponents("render").forEach(function (r) {
        r.castShadows = true;
        r.receiveShadows = true;
      });
      // アニメーションがあれば最初のものを再生する
      var animations = resource.animations || [];
      if (animations.length) {
        try {
          entity.addComponent("anim", { activate: true });
          entity.anim.assignAnimation("default", animations[0].resource || animations[0]);
        } catch (e) { /* 動かなくても表示は続ける */ }
      }
      if (en.placeholder) {
        en.placeholder.destroy();
        en.placeholder = null;
      }
      en.scaler.addChild(entity);
      en.built = true;
    }

    function quadMesh() {
      var mesh = new pc.Mesh(app.graphicsDevice);
      mesh.setPositions([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]);
      mesh.setNormals([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
      mesh.setUvs(0, [0, 0, 1, 0, 1, 1, 0, 1]);
      mesh.setIndices([0, 1, 2, 0, 2, 3]);
      mesh.update();
      return mesh;
    }

    function buildBillboard(en, assetName, data) {
      var key = assetName + "|" + simpleHash(data);
      var mat = makeMaterial([1, 1, 1], { cull: pc.CULLFACE_NONE });
      mat.alphaTest = 0.35;
      mat.update();
      var mi = new pc.MeshInstance(quadMesh(), mat);
      mi.castShadow = true;
      mi.receiveShadow = false;
      var e = new pc.Entity("billboard");
      e.addComponent("render", { meshInstances: [mi] });
      en.scaler.addChild(e);
      en.built = true;
      if (en.placeholder) { en.placeholder.destroy(); en.placeholder = null; }
      if (textureCache[key]) {
        mat.diffuseMap = textureCache[key];
        mat.opacityMap = textureCache[key];
        mat.update();
        return;
      }
      app.assets.loadFromUrlAndFilename(dataUrlToBlobUrl(data), assetName, "texture", function (err, asset) {
        if (err || !asset) return;
        textureCache[key] = asset.resource;
        mat.diffuseMap = asset.resource;
        mat.opacityMap = asset.resource;
        mat.update();
      });
    }

    function ensureEntry(obj) {
      var assets = hooks.assets();
      var asset = assets[obj.asset];
      var kind = asset && asset.type === "model" ? "model" : "image";
      var assetKey = obj.asset + "|" + (asset ? simpleHash(asset.data || "") : "none");
      var en = entries[obj.id];
      if (en && en.assetKey === assetKey) return en;
      if (en) {
        en.outer.destroy();
        delete entries[obj.id];
      }
      var outer = new pc.Entity(obj.name || obj.id);
      var scaler = new pc.Entity("scaler");
      outer.addChild(scaler);
      app.root.addChild(outer);
      var placeholder = new pc.Entity("placeholder");
      placeholder.addComponent("render", {
        type: "box",
        material: makeMaterial([0.36, 0.42, 0.48]),
      });
      placeholder.setLocalPosition(0, 0.5, 0);
      placeholder.render.castShadows = true;
      placeholder.render.receiveShadows = true;
      scaler.addChild(placeholder);
      // チームの輪（足元）。色は sync で決める
      var ring = new pc.Entity("team-ring");
      ring.addComponent("render", { type: "cylinder", material: makeMaterial([0.4, 0.4, 0.4], { emissive: [0.2, 0.2, 0.2] }) });
      ring.setLocalScale(0.95, 0.03, 0.95);
      ring.setLocalPosition(0, 0.02, 0);
      ring.render.castShadows = false;
      ring.render.receiveShadows = false;
      ring.enabled = false;
      outer.addChild(ring);
      en = {
        outer: outer, scaler: scaler, placeholder: placeholder, ring: ring,
        assetKey: assetKey, kind: kind, built: false,
      };
      entries[obj.id] = en;
      if (asset && kind === "model") {
        var c = loadContainer(obj.asset, asset.data);
        if (c.state === "ready") buildModelEntity(en, c);
        else if (c.state === "error" && hooks.onError) {
          hooks.onError("モデルを表示できません: " + c.error);
        }
      } else if (asset && kind === "image") {
        buildBillboard(en, obj.asset, asset.data);
      }
      return en;
    }

    function cameraEye(target) {
      return orbitEye(hooks.camera, target || hooks.camera.target);
    }

    function clampNum(v, a, b) { return Math.max(a, Math.min(b, v)); }
    function sync() {
      var groundScale = 12;
      stepParticles(performance.now(), 1 / 60);
      var objects = hooks.objects() || [];
      var seen = {};
      var fps = hooks.fpsState ? hooks.fpsState() : null;
      var eye;
      if (fps && hooks.playing()) {
        // 一人称: プレイヤーの目から見る
        eye = fps.eye;
        cameraEnt.setPosition(eye[0], eye[1], eye[2]);
        cameraEnt.setEulerAngles(fps.pitch * 180 / Math.PI, fps.yaw * 180 / Math.PI, 0);
        var ads = fps.ads || 0;
        var zoomFov = fps.weapon === "sniper" ? 27 : 56;
        cameraEnt.camera.fov = 74 + (zoomFov - 74) * ads;
        var rec = fps.recoil || 0;
        var nowMs = performance.now();
        var dtMs = Math.min(50, nowMs - (sync.lastMs || nowMs));
        sync.lastMs = nowMs;
        var moveSpeed = fps.moveSpeed || 0;
        if (fps.grounded && moveSpeed > 0.5) bobT += dtMs * 0.001 * moveSpeed * 1.7;
        var bobAmt = (1 - ads * 0.85) * Math.min(1, moveSpeed / 5);
        var bobX = Math.sin(bobT) * 0.012 * bobAmt;
        var bobY = Math.abs(Math.cos(bobT)) * 0.014 * bobAmt;
        var yawDelta = fps.yaw - lastYaw;
        lastYaw = fps.yaw;
        sway += (clampNum(-yawDelta * 1.6, -0.06, 0.06) - sway) * 0.18;
        var dip = 0;
        if (fps.reloading > 0) dip = Math.sin(Math.min(1, fps.reloading) * Math.PI) * 0.09;
        if (fps.swapIn > 0) dip += Math.sin((0.28 - fps.swapIn) / 0.28 * Math.PI) * 0.16;
        Object.keys(guns).forEach(function (kind) {
          var g = guns[kind];
          var active = kind === (fps.weapon || "rifle");
          // スナイパーのスコープを覗いたら銃は消してスコープ画面にする
          g.enabled = !!fps.alive && active && !(kind === "sniper" && ads > 0.75);
          if (!g.enabled) return;
          var hipX = 0.24, hipY = -0.22, hipZ = kind === "sniper" ? -0.55 : -0.45;
          var adsX = 0, adsY = kind === "sniper" ? -0.105 : -0.148, adsZ = hipZ + 0.12;
          g.setLocalPosition(
            hipX + (adsX - hipX) * ads + bobX + sway * (1 - ads),
            hipY + (adsY - hipY) * ads + rec * 0.035 + bobY - dip,
            hipZ + (adsZ - hipZ) * ads + rec * 0.09
          );
          g.setLocalEulerAngles(rec * 7 + dip * 160, sway * 220 * (1 - ads), 0);
        });
        muzzle.light.intensity = rec > 0.55 ? 2.6 : 0;
        flash.enabled = !!fps.alive && rec > 0.72;
        if (flash.enabled) {
          var fx = 0.24 * (1 - ads);
          flash.setLocalPosition(fx, -0.16 + ads * 0.05, fps.weapon === "sniper" ? -1.75 : -1.18);
          flash.setLocalEulerAngles(90, 0, Math.random() * 90);
          var fs = 0.26 + Math.random() * 0.22;
          flash.setLocalScale(fs, fs, 1);
        }
        groundScale = 46;
        app.scene.fogStart = 34;
        app.scene.fogEnd = 110;
        scenery.enabled = true;
      } else {
        // 再生中はプレイヤー中心で見回す（構造物が公転して見えないように）。
        // 編集時の中心（hooks.camera.target）は書き換えない
        var target = orbitTarget(objects, hooks.playing(), hooks.camera.target);
        eye = cameraEye(target);
        cameraEnt.setPosition(eye[0], eye[1], eye[2]);
        cameraEnt.lookAt(target[0], target[1], target[2]);
        cameraEnt.camera.fov = 52;
        Object.keys(guns).forEach(function (kind) { guns[kind].enabled = false; });
        flash.enabled = false;
        muzzle.light.intensity = 0;
        groundScale = 12;
        app.scene.fogStart = 14;
        app.scene.fogEnd = 34;
      }
      // 地面の大きさが変わったときだけ素材を作り直す（毎フレームやらない）
      if (sync.groundScale !== groundScale) {
        sync.groundScale = groundScale;
        ground.setLocalScale(groundScale, 1, groundScale);
        groundMat.diffuseMapTiling = new pc.Vec2(groundScale, groundScale);
        groundMat.update();
      }
      var now = performance.now();
      for (var ti = tracers.length - 1; ti >= 0; ti--) {
        if (tracers[ti].until < now) { tracers[ti].ent.destroy(); tracers.splice(ti, 1); }
      }

      objects.forEach(function (obj) {
        seen[obj.id] = true;
        var en = ensureEntry(obj);
        var scale = obj.scale || 1;
        en.outer.enabled = obj.visible !== false &&
          !(fps && hooks.playing() && obj.role === "player") &&
          !(hooks.playing() && obj.role === "spawn");
        if (en.ring) {
          var showRing = !!(fps && hooks.playing() && (obj.role === "bot" || obj.role === "remote"));
          en.ring.enabled = showRing;
          if (showRing) {
            var teamColor = obj.team === "blue" ? [0.15, 0.45, 1] : [1, 0.25, 0.18];
            var ringKey = obj.team || "red";
            if (en.ringKey !== ringKey) {
              en.ringKey = ringKey;
              en.ring.render.material = makeMaterial(teamColor, { emissive: teamColor });
            }
          }
        }
        en.outer.setPosition(obj.x, obj.y, obj.z || 0);
        if (en.kind === "image") {
          // PNGはカメラの方を向く絵として置く
          var yaw = Math.atan2(eye[0] - obj.x, eye[2] - (obj.z || 0)) * 180 / Math.PI;
          en.outer.setEulerAngles(0, yaw, 0);
          en.scaler.setLocalScale(scale, scale, 1);
          en.scaler.setLocalPosition(0, 0, 0);
        } else {
          en.outer.setEulerAngles(0, obj.rotY || 0, 0);
          var b = hooks.bounds(obj.asset) || { center: [0, 0.5, 0], min: [-0.5, 0, -0.5], size: [1, 1, 1], maxDim: 1 };
          if (obj.fitBox && obj.w && obj.h && obj.d && b.size) {
            // 壁: w/h/d の大きさに合わせて伸ばす
            var sx = obj.w / (b.size[0] || 1), sy = obj.h / (b.size[1] || 1), sz = obj.d / (b.size[2] || 1);
            en.scaler.setLocalScale(sx, sy, sz);
            en.scaler.setLocalPosition(-b.center[0] * sx, -b.min[1] * sy, -b.center[2] * sz);
            if (en.placeholder) en.placeholder.setLocalScale(b.size[0], b.size[1], b.size[2]);
          } else {
            var s = scale / (b.maxDim || 1);
            en.scaler.setLocalScale(s, s, s);
            en.scaler.setLocalPosition(-b.center[0] * s, -b.min[1] * s, -b.center[2] * s);
            if (en.placeholder) en.placeholder.setLocalScale(b.maxDim, b.maxDim, b.maxDim);
          }
        }
      });
      Object.keys(entries).forEach(function (id) {
        if (!seen[id]) {
          entries[id].outer.destroy();
          delete entries[id];
        }
      });

      // 選択の箱
      var selId = hooks.playing() ? null : hooks.selectedId();
      var sel = null;
      objects.forEach(function (o) { if (o.id === selId) sel = o; });
      if (sel && sel.visible !== false) {
        var sc = sel.scale || 1;
        selectionBox.enabled = true;
        selectionBox.setPosition(sel.x, sel.y, sel.z || 0);
        selectionBox.setEulerAngles(0, sel.rotY || 0, 0);
        if (sel.fitBox && sel.w && sel.h && sel.d) {
          selectionBox.setLocalScale(sel.w * 1.02, sel.h * 1.02, sel.d * 1.02);
        } else {
          selectionBox.setLocalScale(sc * 1.04, sc * 1.04, sc * 1.04);
        }
      } else {
        selectionBox.enabled = false;
      }
    }

    // ---- 無言で真っ黒にしないための見張り ----
    var active = true;
    var framesRendered = 0;
    var fatalReported = false;
    var blackStreak = 0;
    var blackCheckDone = false;
    var watchdogTimer = null;
    function fatal(msg) {
      if (fatalReported) return;
      fatalReported = true;
      try { app.autoRender = false; } catch (e) { /* 知らせる方が先 */ }
      if (hooks.onError) hooks.onError(msg, true);
    }
    function guard(fn) {
      return function () {
        try { return fn.apply(null, arguments); }
        catch (e) {
          fatal("3D描画でエラーが起きました: " + (e && e.message ? e.message : e) +
            "（ページを再読み込みしてください）");
        }
      };
    }
    // WebGLコンテキスト喪失（GPUリセット等）。そのままだと真っ黒なだけになる
    canvas.addEventListener("webglcontextlost", function (ev) {
      ev.preventDefault(); // 復帰できるようにしておく
      fatal("3D描画が止まりました（WebGLが使えなくなりました）。" +
        "ページを再読み込みしてください。直らないときはブラウザの" +
        "ハードウェアアクセラレーション設定を確認してください。");
    });
    if (app.graphicsDevice && app.graphicsDevice.on) {
      app.graphicsDevice.on("devicelost", function () {
        fatal("3D描画が止まりました（GPUデバイスが失われました）。" +
          "ページを再読み込みしてください。");
      });
      app.graphicsDevice.on("devicerestored", function () {
        if (!fatalReported) return;
        fatalReported = false;
        blackStreak = 0;
        blackCheckDone = false;
        app.autoRender = active;
        app.renderNextFrame = true;
        if (hooks.onRecovered) hooks.onRecovered();
        armWatchdog();
      });
    }
    // 描画が一度も始まらないままなら理由を出す
    function armWatchdog() {
      if (framesRendered > 0 || watchdogTimer || typeof setTimeout === "undefined") return;
      var tries = 0;
      var check = function () {
        watchdogTimer = null;
        if (framesRendered > 0 || fatalReported) return;
        var hidden = typeof document !== "undefined" && document.hidden;
        if (!active || hidden) {
          if (++tries < 60) watchdogTimer = setTimeout(check, 1000);
          return;
        }
        fatal("3D描画が始まっていません（WebGLが使えないか止まっています）。" +
          "ブラウザのハードウェアアクセラレーション設定を確認して、" +
          "ページを再読み込みしてください。");
      };
      watchdogTimer = setTimeout(check, 3000);
    }
    // 描画は回っているのに結果が真っ黒のままなら理由を出す。
    // 空と地面が常にある画面なので、5点全部が純黒なら描画失敗とみなす。
    // 最初の数十フレームだけ見る（普通に映ればすぐ終わる）。
    app.on("frameend", function () {
      framesRendered++;
      if (blackCheckDone || fatalReported) return;
      if (framesRendered > 120) { blackCheckDone = true; return; }
      try {
        var gl = app.graphicsDevice && app.graphicsDevice.gl;
        if (!gl || !gl.readPixels || canvas.width < 4 || canvas.height < 4) {
          if (!gl || !gl.readPixels) blackCheckDone = true;
          return;
        }
        var pts = [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.85], [0.85, 0.85]];
        var px = new Uint8Array(4);
        var allBlack = true;
        for (var i = 0; i < pts.length; i++) {
          gl.readPixels(
            Math.floor(canvas.width * pts[i][0]),
            Math.floor(canvas.height * pts[i][1]),
            1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          if (px[0] > 4 || px[1] > 4 || px[2] > 4) { allBlack = false; break; }
        }
        if (!allBlack) { blackCheckDone = true; return; }
        if (++blackStreak >= 45) {
          blackCheckDone = true;
          fatal("3D画面が真っ黒のままです（GPU/WebGLの描画失敗の可能性）。" +
            "ページを再読み込みしてください。直らないときはブラウザの" +
            "ハードウェアアクセラレーション設定を確認してください。");
        }
      } catch (e) {
        blackCheckDone = true; // 読めない環境では見張りをやめるだけ
      }
    });

    var lastBufW = 0, lastBufH = 0;
    function resize() {
      // 親（画面の箱）の大きさで決める。canvas自身は inline style で
      // 100% に戻すため、canvas.clientWidth を読むと決め方がぶれる
      var parent = canvas.parentElement;
      var cssW = parent ? parent.clientWidth : canvas.clientWidth;
      var cssH = parent ? parent.clientHeight : canvas.clientHeight;
      var plan = resizePlan(cssW, cssH, global.devicePixelRatio || 1, lastBufW, lastBufH);
      if (!plan) return;
      lastBufW = plan.w;
      lastBufH = plan.h;
      app.resizeCanvas(plan.w, plan.h);
      canvas.style.width = "100%";
      canvas.style.height = "100%";
    }
    var safeResize = guard(resize);
    var safeSync = guard(sync);

    app.on("update", function () {
      safeResize();
      safeSync();
    });
    app.start();
    app.renderNextFrame = true;
    safeResize();
    safeSync();
    armWatchdog();

    return {
      app: app,
      resize: safeResize,
      sync: safeSync,
      addTracer: addTracer,
      addImpact: addImpact,
      framesRendered: function () { return framesRendered; },
      // 2Dの間は3Dの描画を止めて、弱いPCでも軽くする
      setActive: function (next) {
        active = !!next;
        if (!fatalReported) app.autoRender = active;
        if (active) {
          app.renderNextFrame = true;
          safeResize();
          safeSync();
          armWatchdog();
        }
      },
      destroy: function () {
        if (watchdogTimer) clearTimeout(watchdogTimer);
        try { app.destroy(); } catch (e) { /* 終わり */ }
      },
    };
  }

  global.GHubPC3D = {
    ensureEngine: ensureEngine,
    createView: createView,
    resizePlan: resizePlan,
    orbitTarget: orbitTarget,
    orbitEye: orbitEye,
    version: ENGINE_VERSION,
    source: function () { return engineSource; },
  };
  if (typeof module !== "undefined" && module.exports) module.exports = global.GHubPC3D;
})(typeof window !== "undefined" ? window : globalThis);
