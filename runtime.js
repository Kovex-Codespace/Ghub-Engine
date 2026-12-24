// ゲームの実行部分。描画は画面側がやる。ここは動きと当たり判定だけ。
// ブラウザでも Node でも使える。
(function (global) {
  "use strict";

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function overlaps(a, b) {
    if (a.visible === false || b.visible === false) return false;
    // 3D: x/z は中心、y は下端。大きさは scale（なければ w）で見る。
    if (a.z !== undefined || b.z !== undefined) {
      var aw = a.scale || a.w || 1, bw = b.scale || b.w || 1;
      var ah = a.scale || a.h || 1, bh = b.scale || b.h || 1;
      return (
        Math.abs(a.x - b.x) < (aw + bw) / 2 &&
        Math.abs((a.z || 0) - (b.z || 0)) < (aw + bw) / 2 &&
        a.y < b.y + bh &&
        a.y + ah > b.y
      );
    }
    return (
      a.x < b.x + b.w &&
      a.x + a.w > b.x &&
      a.y < b.y + b.h &&
      a.y + a.h > b.y
    );
  }

  function sceneKind(project) {
    return project.scene && project.scene.kind === "3d" ? "3d" : "2d";
  }

  // .ghub は G-HUB のパッケージファイル。今の書き出しは第4版バイナリ
  // （ヘッダ＋チャンク表＋チャンク本体。ghubpack.js / GHUB-FORMAT.md）。
  // 素材は生バイナリ、シーンはバイナリ符号化、スクリプトは変換済みが主で
  // 編集用ソースは別チャンク。JSONに全部詰める形ではない。
  // 第1〜3版のJSON .ghub も読み込みだけは今まで通りできる。
  // serializeProject / deserializeProject は旧JSON形式の読み書きで、
  // ブラウザ内保存と旧ファイル読み込み用。.ghub 書き出しは exportProject。
  function manifestForNative(project) {
    var scenes = [{ kind: sceneKind(project), objects: (project.objects || []).length }];
    if (project.sceneStates) {
      ["2d", "3d"].forEach(function (k) {
        var st = project.sceneStates[k];
        if (st && k !== sceneKind(project)) {
          scenes.push({ kind: k, objects: (st.objects || []).length });
        }
      });
    }
    return {
      name: project.name || "わたしのゲーム",
      kind: "ghub-game",
      scenes: scenes,
      scripts: project.script ? [{ name: "GHubScript", bytes: project.script.length }] : [],
      assets: Object.keys(project.assets || {}).sort().map(function (n) {
        return { name: n, type: (project.assets[n] && project.assets[n].type) || "image" };
      }),
      settings: { width: project.scene.width, height: project.scene.height, mode: project.scene.mode || null,
        bounds: project.scene.bounds || null, winScore: project.scene.winScore || null },
    };
  }

  // 旧JSON形式（第3版）の中身を作る。ブラウザ内保存用で、.ghub 書き出しではない。
  function serializeProject(project) {
    if (project.web) {
      // 変換したWebゲームは、パッケージの形のまま書き出す
      return JSON.stringify(
        {
          format: "ghub",
          version: 3,
          package: {
            name: project.name || "変換したゲーム",
            kind: project.web.kind || "html-game",
            source: project.web.source || "HTMLゲームから変換",
          },
          manifest: {
            name: project.name || "変換したゲーム",
            kind: project.web.kind || "html-game",
            entry: project.web.entry,
            files: Object.keys(project.web.files || {}).sort().map(function (p) {
              return { path: p, bytes: String(project.web.files[p]).length };
            }),
          },
          web: { entry: project.web.entry, files: project.web.files },
        },
        null,
        2
      );
    }
    return JSON.stringify(
      {
        format: "ghub",
        version: 3,
        package: { name: project.name || "わたしのゲーム", kind: "ghub-game", source: "GHub Engineで作成" },
        manifest: manifestForNative(project),
        name: project.name || "わたしのゲーム",
        scene: {
          kind: sceneKind(project),
          mode: project.scene.mode || null,
          width: project.scene.width,
          height: project.scene.height,
          bounds: project.scene.bounds || null,
          winScore: project.scene.winScore || null,
          difficulty: project.scene.difficulty || null,
        },
        // 2Dと3D、両方のシーンを保つ（切り替えても消えない）
        sceneStates: project.sceneStates || null,
        objects: project.objects,
        script: project.script,
        assets: project.assets,
      },
      null,
      2
    );
  }

  function deserializeProject(text) {
    var data = JSON.parse(text);
    if (data.format !== "ghub") throw new Error("これは .ghub ファイルではありません");
    if (data.web && data.web.files) {
      // 変換したWebゲームのパッケージ
      return {
        name: (data.package && data.package.name) || data.name || "変換したゲーム",
        scene: { kind: "2d", mode: "web", width: 960, height: 540 },
        sceneStates: null,
        objects: [],
        script: "",
        assets: {},
        web: {
          entry: data.web.entry,
          files: data.web.files,
          kind: (data.package && data.package.kind) || "html-game",
          source: (data.package && data.package.source) || "",
        },
      };
    }
    var scene = data.scene || { width: 640, height: 400 };
    // 古い .ghub（種類が書かれていないもの）は2Dとして読む
    scene.kind = scene.kind === "3d" ? "3d" : "2d";
    if (scene.mode !== "fps") scene.mode = null;
    scene.width = scene.width || 640;
    scene.height = scene.height || 400;
    scene.bounds = scene.bounds || null;
    scene.winScore = scene.winScore || null;
    scene.difficulty = scene.difficulty || null;
    return {
      name: data.name || (data.package && data.package.name) || "わたしのゲーム",
      // 投稿情報が入った古い .ghub も、その部分を無視して読める
      scene: scene,
      sceneStates: data.sceneStates || null,
      objects: data.objects || [],
      script: data.script || "",
      assets: data.assets || {},
    };
  }

  function packApi() {
    var pack = global.GHubPack ||
      (typeof require !== "undefined" ? require("./ghubpack.js") : null);
    if (!pack) throw new Error(".ghub パッケージ部品（ghubpack.js）が読み込まれていません");
    return pack;
  }
  function transpileApi() {
    var t = (global.GHubScript && global.GHubScript.transpile) ||
      (typeof require !== "undefined" ? require("./ghubscript.js").transpile : null);
    if (!t) throw new Error("GHubScript 変換が読み込まれていません");
    return t;
  }

  // プロジェクトを .ghub 第4版バイナリに書き出す。戻り値: Promise<Uint8Array>
  // チャンク: MANI目録 / SCENシーン(バイナリ) / SCPT変換済みスクリプト /
  // GSRC編集用ソース / ASST素材(生バイナリ) / THMBサムネイル / WEBF変換ゲームのファイル
  function exportProject(project) {
    var pack = packApi();
    var chunks = [];
    var flags = 0;
    var name = project.name || (project.web ? "変換したゲーム" : "わたしのゲーム");

    // サムネイル（明示されたものだけ。無ければ目録に null と書く）
    var thumb = null;
    var thumbData = project.thumbnail || project.coverData || null;
    if (thumbData) {
      var parsedThumb = pack.parseDataUrl(thumbData);
      if (parsedThumb) {
        var ext = parsedThumb.mime === "image/jpeg" ? "jpg" : parsedThumb.mime === "image/webp" ? "webp" : "png";
        thumb = { chunk: "THMB", name: "cover." + ext, mime: parsedThumb.mime, bytes: parsedThumb.bytes.length };
        chunks.push({ type: "THMB", name: thumb.name, data: parsedThumb.bytes, compress: false });
        flags |= pack.FLAG_THUMBNAIL;
      }
    }

    if (project.web) {
      flags |= pack.FLAG_WEB;
      var webFiles = project.web.files || {};
      var fileInfos = Object.keys(webFiles).sort().map(function (path) {
        var value = webFiles[path];
        var dataUrl = typeof value === "string" ? pack.parseDataUrl(value) : null;
        var bytes, encoding, mime;
        if (dataUrl) {
          bytes = dataUrl.bytes; encoding = "binary"; mime = dataUrl.mime;
        } else if (typeof value === "string") {
          bytes = pack.utf8Encode(value); encoding = "text"; mime = pack.mimeForName(path);
        } else {
          bytes = pack.toBytes(value); encoding = "binary"; mime = pack.mimeForName(path);
        }
        chunks.push({ type: "WEBF", name: path, data: bytes });
        return { path: path, bytes: bytes.length, mime: mime, encoding: encoding };
      });
      var webManifest = {
        format: "ghub", version: 4,
        name: name, title: name,
        kind: project.web.kind || "html-game",
        source: project.web.source || "HTMLゲームから変換",
        entry: project.web.entry,
        thumbnail: thumb,
        scenes: [], scripts: [], assets: [],
        files: fileInfos,
        settings: null,
      };
      chunks.unshift({ type: "MANI", name: "manifest", data: pack.utf8Encode(JSON.stringify(webManifest)), compress: false });
      return pack.pack(chunks, flags);
    }

    var transpile = transpileApi();
    var activeKind = sceneKind(project);
    // シーン状態（2D/3D両方）。無い側は作らない。アクティブ側は project 本体が正。
    var states = {};
    if (project.sceneStates) {
      ["2d", "3d"].forEach(function (k) {
        if (project.sceneStates[k]) states[k] = project.sceneStates[k];
      });
    }
    states[activeKind] = { objects: project.objects || [], script: project.script || "" };

    var sceneInfos = [];
    var scriptInfos = [];
    ["2d", "3d"].forEach(function (k) {
      var st = states[k];
      if (!st) return;
      var objects = st.objects || [];
      var source = st.script || "";
      var scenePayload = { kind: k, objects: objects };
      if (k === activeKind) {
        scenePayload.scene = {
          kind: activeKind,
          mode: project.scene.mode || null,
          width: project.scene.width,
          height: project.scene.height,
          bounds: project.scene.bounds || null,
          winScore: project.scene.winScore || null,
          difficulty: project.scene.difficulty || null,
        };
      }
      chunks.push({ type: "SCEN", name: k, data: pack.encodeValue(scenePayload) });
      sceneInfos.push({ kind: k, objects: objects.length, chunk: "SCEN", name: k });

      var compiled;
      try { compiled = transpile(source); }
      catch (e) { throw new Error("スクリプトを変換できないため書き出せません（" + k + "）: " + e.message); }
      chunks.push({ type: "SCPT", name: k, data: pack.utf8Encode(compiled) });
      chunks.push({ type: "GSRC", name: k, data: pack.utf8Encode(source) });
      flags |= pack.FLAG_EDITABLE_SOURCE;
      scriptInfos.push({
        scene: k, chunk: "SCPT", sourceChunk: "GSRC",
        sourceBytes: pack.utf8Encode(source).length,
        sourceCrc32: pack.crc32(pack.utf8Encode(source)),
      });
    });

    var assetInfos = Object.keys(project.assets || {}).sort().map(function (assetName) {
      var asset = project.assets[assetName] || {};
      var dataUrl = typeof asset.data === "string" ? pack.parseDataUrl(asset.data) : null;
      var bytes, encoding, mime;
      if (dataUrl) {
        bytes = dataUrl.bytes; encoding = "binary"; mime = dataUrl.mime;
      } else if (typeof asset.data === "string") {
        bytes = pack.utf8Encode(asset.data); encoding = "text"; mime = pack.mimeForName(assetName);
      } else if (asset.data) {
        bytes = pack.toBytes(asset.data); encoding = "binary"; mime = pack.mimeForName(assetName);
      } else {
        bytes = new Uint8Array(0); encoding = "binary"; mime = pack.mimeForName(assetName);
      }
      chunks.push({ type: "ASST", name: assetName, data: bytes });
      return {
        name: assetName, type: asset.type || "image", mime: mime,
        bytes: bytes.length, encoding: encoding, chunk: "ASST",
      };
    });

    var manifest = {
      format: "ghub", version: 4,
      name: name, title: name,
      kind: "ghub-game",
      source: "GHub Engineで作成",
      entry: activeKind,
      thumbnail: thumb,
      scenes: sceneInfos,
      scripts: scriptInfos,
      assets: assetInfos,
      files: [],
      settings: {
        width: project.scene.width, height: project.scene.height,
        mode: project.scene.mode || null,
        bounds: project.scene.bounds || null,
        winScore: project.scene.winScore || null,
        difficulty: project.scene.difficulty || null,
      },
    };
    chunks.unshift({ type: "MANI", name: "manifest", data: pack.utf8Encode(JSON.stringify(manifest)), compress: false });
    return pack.pack(chunks, flags);
  }

  // .ghub を読み込む。第4版バイナリと第1〜3版JSONの両対応。
  // 入力: Uint8Array / ArrayBuffer / 文字列。戻り値: Promise<project>
  function importProject(input) {
    var pack = packApi();
    if (typeof input === "string") {
      return Promise.resolve().then(function () { return deserializeProject(input); });
    }
    var bytes = pack.toBytes(input);
    if (!pack.isBinaryGhub(bytes)) {
      // 旧JSON形式（第1〜3版）
      return Promise.resolve().then(function () { return deserializeProject(pack.utf8Decode(bytes)); });
    }
    return pack.unpack(bytes).then(function (pkg) {
      var manifest = pkg.manifest;
      function chunkData(type, chunkName) {
        var c = pkg.chunks[type + "\n" + chunkName];
        return c ? c.data : null;
      }
      var thumbData = null;
      if (manifest.thumbnail && manifest.thumbnail.name) {
        var thumbBytes = chunkData("THMB", manifest.thumbnail.name);
        if (thumbBytes) thumbData = pack.makeDataUrl(manifest.thumbnail.mime, thumbBytes);
      }

      if (manifest.kind !== "ghub-game") {
        // 変換したWebゲーム
        var files = {};
        (manifest.files || []).forEach(function (info) {
          var data = chunkData("WEBF", info.path);
          if (!data) throw new Error(".ghub にファイルが入っていません: " + info.path);
          files[info.path] = info.encoding === "text"
            ? pack.utf8Decode(data)
            : pack.makeDataUrl(info.mime || pack.mimeForName(info.path), data);
        });
        // 目録に無いWEBFチャンクも拾う（目録と中身のずれに強く）
        pkg.list.forEach(function (c) {
          if (c.type === "WEBF" && !(c.name in files)) {
            files[c.name] = pack.makeDataUrl(pack.mimeForName(c.name), c.data);
          }
        });
        if (!manifest.entry || !files[manifest.entry]) {
          throw new Error(".ghub の入口ファイルが入っていません: " + manifest.entry);
        }
        return {
          name: manifest.name || "変換したゲーム",
          scene: { kind: "2d", mode: "web", width: 960, height: 540 },
          sceneStates: null,
          objects: [],
          script: "",
          assets: {},
          thumbnail: thumbData,
          web: {
            entry: manifest.entry,
            files: files,
            kind: manifest.kind || "html-game",
            source: manifest.source || "",
          },
        };
      }

      var activeKind = manifest.entry === "3d" ? "3d" : "2d";
      var sceneStates = {};
      var compiledScripts = {};
      var activeScene = null;
      (manifest.scenes || []).forEach(function (info) {
        var sceneBytes = chunkData("SCEN", info.name || info.kind);
        if (!sceneBytes) throw new Error(".ghub にシーンが入っていません: " + info.kind);
        var payload = pack.decodeValue(sceneBytes);
        var sourceBytes = chunkData("GSRC", info.kind);
        var source = sourceBytes ? pack.utf8Decode(sourceBytes) : "";
        var compiledBytes = chunkData("SCPT", info.kind);
        if (compiledBytes) {
          // 変換済みスクリプトは、編集用ソースと一致するときだけ実行に使う
          var scriptInfo = (manifest.scripts || []).filter(function (s) { return s.scene === info.kind; })[0];
          if (!scriptInfo || scriptInfo.sourceCrc32 === pack.crc32(pack.utf8Encode(source))) {
            compiledScripts[info.kind] = pack.utf8Decode(compiledBytes);
          }
        }
        sceneStates[info.kind] = { objects: payload.objects || [], script: source };
        if (info.kind === activeKind && payload.scene) activeScene = payload.scene;
      });
      if (!sceneStates[activeKind]) {
        throw new Error(".ghub に開くシーン（" + activeKind + "）が入っていません");
      }
      var scene = activeScene || {
        kind: activeKind,
        mode: manifest.settings && manifest.settings.mode,
        width: (manifest.settings && manifest.settings.width) || 640,
        height: (manifest.settings && manifest.settings.height) || 400,
        bounds: manifest.settings && manifest.settings.bounds,
        winScore: manifest.settings && manifest.settings.winScore,
        difficulty: manifest.settings && manifest.settings.difficulty,
      };
      scene.kind = activeKind;
      if (scene.mode !== "fps") scene.mode = null;
      scene.width = scene.width || 640;
      scene.height = scene.height || 400;
      scene.bounds = scene.bounds || null;
      scene.winScore = scene.winScore || null;
      scene.difficulty = scene.difficulty || null;

      var assets = {};
      (manifest.assets || []).forEach(function (info) {
        var data = chunkData("ASST", info.name);
        if (!data) throw new Error(".ghub に素材が入っていません: " + info.name);
        assets[info.name] = {
          type: info.type || "image",
          data: info.encoding === "text"
            ? pack.utf8Decode(data)
            : pack.makeDataUrl(info.mime || pack.mimeForName(info.name), data),
        };
      });

      var activeState = sceneStates[activeKind];
      return {
        name: manifest.name || "わたしのゲーム",
        scene: scene,
        sceneStates: sceneStates,
        objects: activeState.objects,
        script: activeState.script,
        // 実行は変換済みスクリプトを使う（ソースを直したら変換し直す）
        compiledScript: compiledScripts[activeKind] || null,
        compiledScripts: compiledScripts,
        compiledSource: activeState.script,
        assets: assets,
        thumbnail: thumbData,
      };
    });
  }

  // project から遊べるゲームを作る。opts.onSound があれば効果音のときに呼ぶ。
  function createGame(project, opts) {
    opts = opts || {};
    var transpile =
      (global.GHubScript && global.GHubScript.transpile) ||
      (typeof require !== "undefined" ? require("./ghubscript.js").transpile : null);
    if (!transpile) throw new Error("GHubScript 変換が読み込まれていません");

    var objects = clone(project.objects || []);
    var onUpdate = [];
    var onStart = [];
    var onTouch = [];
    var exports_ = {};
    var currentKeys = {};
    var activeTouches = {};
    var nextId = 1000;
    var fpsWanted = !!(project.scene && project.scene.mode === "fps");
    var arena = null;

    function wrapOne(obj) {
      var w = { __one: obj, name: obj.name, asset: obj.asset };
      ["x", "y", "z", "w", "h", "d", "scale", "rotY", "visible", "role", "hp", "maxHp", "team", "difficulty", "shape"].forEach(function (prop) {
        Object.defineProperty(w, prop, {
          get: function () { return obj[prop]; },
          set: function (v) { obj[prop] = v; },
          enumerable: true,
        });
      });
      return w;
    }

    function matching(assetName) {
      var base = assetName.replace(/\.[^.]+$/, "");
      return objects.filter(function (o) {
        return o.asset === assetName || o.name === base || o.name === assetName;
      });
    }

    // load("coin.png") は、その素材を使っている置いたもの全部を指す。
    // x や y は最初の1つ。触れたときは、触れた相手そのものが渡る。
    function load(assetName) {
      var found = matching(assetName);
      if (!found.length) {
        var is3d = sceneKind(project) === "3d";
        var obj = is3d
          ? {
              id: "obj" + nextId++,
              name: assetName.replace(/\.[^.]+$/, ""),
              asset: assetName,
              x: 0, y: 0, z: 0, w: 1, h: 1, d: 1, scale: 1, rotY: 0,
              visible: true,
            }
          : {
              id: "obj" + nextId++,
              name: assetName.replace(/\.[^.]+$/, ""),
              asset: assetName,
              x: project.scene.width / 2 - 24,
              y: project.scene.height / 2 - 24,
              w: 48,
              h: 48,
              visible: true,
            };
        objects.push(obj);
        found = [obj];
      }
      var group = { __group: assetName, name: found[0].name, asset: assetName };
      ["x", "y", "z", "w", "h", "d", "scale", "rotY", "visible", "role", "hp", "maxHp", "team", "difficulty", "shape"].forEach(function (prop) {
        Object.defineProperty(group, prop, {
          get: function () {
            var list = matching(assetName);
            var first = list.filter(function (o) { return o.visible !== false; })[0] || list[0];
            return first ? first[prop] : 0;
          },
          set: function (v) {
            var list = matching(assetName);
            if (list[0]) list[0][prop] = v;
          },
          enumerable: true,
        });
      });
      return group;
    }

    function expand(value) {
      if (!value) return [];
      if (value.__one) return [value.__one];
      if (value.__group) return matching(value.__group);
      return [];
    }

    function hide(value) {
      expand(value).forEach(function (o) { o.visible = false; });
    }
    function show(value) {
      expand(value).forEach(function (o) { o.visible = true; });
    }
    function key(name) {
      return !!currentKeys[name];
    }
    function sound() {
      if (opts.onSound) opts.onSound();
    }
    function random(min, max) {
      return min + Math.random() * (max - min);
    }
    // 一人称シューターの入口。置いたものに役割を付ける。
    function setRole(value, role) {
      expand(value).forEach(function (o) { o.role = role; });
    }
    function firstPerson(value, team) {
      if (value) {
        setRole(value, "player");
        if (team) expand(value).forEach(function (o) { o.team = team; });
      }
      fpsWanted = true;
    }
    function makeBot(value, team, difficulty) {
      expand(value).forEach(function (o) {
        o.role = "bot";
        if (team) o.team = team;
        if (difficulty) o.difficulty = difficulty;
      });
    }
    function makeWall(value) {
      expand(value).forEach(function (o) { o.role = "wall"; o.fitBox = true; });
    }
    function makeRamp(value) {
      expand(value).forEach(function (o) { o.role = "wall"; o.fitBox = true; o.shape = "ramp"; });
    }
    function makeSpawn(value, team) {
      expand(value).forEach(function (o) {
        o.role = "spawn";
        if (team) o.team = team;
      });
    }

    // .ghub から読んだ変換済みスクリプトが今のソースと一致すれば、それを実行する。
    // ソースを直した後は一致しなくなるので、変換し直す。
    var js = (project.compiledScript && project.compiledSource === (project.script || ""))
      ? project.compiledScript
      : transpile(project.script || "");
    var run = new Function(
      "load", "key", "hide", "show", "sound", "random",
      "firstPerson", "makeBot", "makeWall", "makeRamp", "makeSpawn",
      "__onUpdate", "__onStart", "__onTouch", "__setExports",
      js
    );
    run(load, key, hide, show, sound, random, firstPerson, makeBot, makeWall, makeRamp, makeSpawn,
      onUpdate, onStart, onTouch, function (e) {
        exports_ = e;
      });
    onStart.forEach(function (fn) { fn(); });

    if (fpsWanted) {
      var fpsApi = global.GHubFPS ||
        (typeof require !== "undefined" ? require("./fps.js") : null);
      if (!fpsApi) throw new Error("一人称の部品（fps.js）が読み込まれていません");
      arena = fpsApi.createArena(objects, {
        bounds: opts.bounds || (project.scene && project.scene.bounds) || 13,
        winScore: opts.winScore || (project.scene && project.scene.winScore) || 0,
        difficulty: opts.difficulty || (project.scene && project.scene.difficulty) || null,
        mode: opts.fpsMode || "solo",
        random: opts.random,
        onEvent: opts.onFpsEvent,
      });
    }

    function step(keys, input) {
      currentKeys = keys || {};
      if (arena) {
        input = input || {};
        arena.step({
          forward: !!(input.forward || currentKeys.up),
          back: !!(input.back || currentKeys.down),
          left: !!(input.left || currentKeys.left),
          right: !!(input.right || currentKeys.right),
          jump: !!(input.jump || currentKeys.space),
          run: !!(input.run || currentKeys.run),
          fire: !!(input.fire || currentKeys.fire),
          ads: !!(input.ads || currentKeys.ads),
          crouch: !!(input.crouch || currentKeys.crouch),
          weapon1: !!(input.weapon1 || currentKeys.weapon1),
          weapon2: !!(input.weapon2 || currentKeys.weapon2),
          weaponNext: !!(input.weaponNext || currentKeys.weaponNext),
          restart: !!(input.restart || currentKeys.restart),
          reload: !!(input.reload || currentKeys.reload),
          yaw: input.yaw,
          pitch: input.pitch,
        }, input.dt);
      }
      onUpdate.forEach(function (fn) { fn(); });
      onTouch.forEach(function (handler, hi) {
        var listA = expand(handler.getA());
        var listB = expand(handler.getB());
        listA.forEach(function (a) {
          listB.forEach(function (b) {
            if (a === b) return;
            var pairKey = hi + ":" + a.id + ":" + b.id;
            if (overlaps(a, b)) {
              if (!activeTouches[pairKey]) {
                activeTouches[pairKey] = true;
                handler.fn(wrapOne(a), wrapOne(b));
              }
            } else {
              delete activeTouches[pairKey];
            }
          });
        });
      });
    }

    return {
      objects: objects,
      step: step,
      getScore: function () {
        return exports_.score ? exports_.score() : null;
      },
      getVar: function (name) {
        return exports_[name] ? exports_[name]() : undefined;
      },
      arena: arena,
      isFPS: function () { return !!arena; },
    };
  }

  var api = {
    createGame: createGame,
    serializeProject: serializeProject,
    deserializeProject: deserializeProject,
    exportProject: exportProject,
    importProject: importProject,
    overlaps: overlaps,
  };
  global.GHubRuntime = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
