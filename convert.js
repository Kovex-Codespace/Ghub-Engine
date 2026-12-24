// いろんな形式のゲームを .ghub パッケージに変換する部品。
// ブラウザでも Node でも使える。
//
// .ghub は G-HUB のパッケージファイル。今の書き出しは第4版バイナリ
// （ヘッダ＋チャンク表＋チャンク本体。ghubpack.js / GHUB-FORMAT.md）。
// 変換したゲームのファイル群も、base64文字列ではなく生バイナリのチャンクで入る。
// 第1〜3版のJSON .ghub も読み込みだけはできる。
//
// 変換できるもの:
//   - HTMLゲーム: 単一HTML、または index.html を含むフォルダ一式
//   - PlayCanvasで書き出したゲーム: 書き出しフォルダ一式（HTMLとして包む）
//   - 上記を固めた zip（無圧縮と deflate のみ展開できる。unzip / zipToGhub）
// 変換できないもの（正直に出す）:
//   - Godotの書き出し: .pck と .wasm をサーバー配信前提で読む作りのため、
//     1ファイルに包んでそのまま遊ぶ形にはまだできない
//   - UnityのWeb書き出し: 専用対応はしない（検出して理由を出して断る）
//   - サーバー側の処理が要るゲーム、外部URLの素材に頼る部分はそのままでは動かない
//
// 独立ツール converter.html（ブラウザ）と convert-cli.mjs（Node）もこの部品を使う。
(function (global) {
  "use strict";

  function ext(path) {
    var m = /\.([a-z0-9]+)$/i.exec(path || "");
    return m ? m[1].toLowerCase() : "";
  }
  function isText(path) {
    return ["html", "htm", "js", "mjs", "css", "json", "svg", "txt", "xml"].indexOf(ext(path)) >= 0;
  }
  function baseName(path) {
    return String(path || "").split("/").pop();
  }
  // フォルダで渡されたときの共通の頭を取り除く（game/index.html → index.html）
  function stripCommonRoot(files) {
    var paths = Object.keys(files);
    if (!paths.length) return files;
    var first = paths[0].split("/");
    if (first.length < 2) return files;
    var root = first[0] + "/";
    if (!paths.every(function (p) { return p.indexOf(root) === 0; })) return files;
    var out = {};
    paths.forEach(function (p) { out[p.slice(root.length)] = files[p]; });
    return out;
  }

  function textOf(files, p) {
    return typeof files[p] === "string" ? files[p] : "";
  }

  function detectKind(files) {
    var paths = Object.keys(files);
    var joined = paths.join("\n").toLowerCase();
    var hasWasm = paths.some(function (p) { return /\.wasm$/i.test(p); });
    if (/\.pck(\n|$)/.test(joined) || paths.some(function (p) { return /godot/i.test(p); }) ||
        (hasWasm && paths.some(function (p) {
          return ext(p) === "html" && /godot/i.test(textOf(files, p));
        }))) return "godot";
    // UnityのWeb書き出し（専用対応はしない。検出して断るためだけに見る）
    var unity =
      paths.some(function (p) { return /\.unityweb$/i.test(p); }) ||
      paths.some(function (p) { return /(^|\/)Build\/[^/]+\.(loader|framework)\.js$/i.test(p); }) ||
      paths.some(function (p) { return /(^|\/)TemplateData\//i.test(p); }) ||
      paths.some(function (p) {
        return (ext(p) === "html" || ext(p) === "js") &&
          /createUnityInstance|UnityLoader\.instantiate/.test(textOf(files, p));
      });
    if (unity) return "unity";
    var playcanvas =
      paths.some(function (p) { return /(^|\/)playcanvas[^/]*\.js$/i.test(p); }) ||
      paths.some(function (p) { return /(^|\/)__settings__\.js$/i.test(p); }) ||
      paths.some(function (p) {
        return isText(p) && typeof files[p] === "string" &&
          (files[p].indexOf("pc.Application") >= 0 || files[p].indexOf("PlayCanvas") >= 0) &&
          ext(p) === "html";
      });
    return playcanvas ? "playcanvas-game" : "html-game";
  }

  function findEntry(files) {
    var paths = Object.keys(files);
    var htmls = paths.filter(function (p) { return ext(p) === "html" || ext(p) === "htm"; });
    if (!htmls.length) return null;
    var index = htmls.filter(function (p) { return baseName(p).toLowerCase() === "index.html"; });
    index.sort(function (a, b) { return a.length - b.length; });
    if (index.length) return index[0];
    htmls.sort(function (a, b) { return a.length - b.length; });
    return htmls[0];
  }

  var KIND_LABELS = {
    "html-game": "HTMLゲーム",
    "playcanvas-game": "PlayCanvasの書き出し",
    "godot": "Godotの書き出し",
    "unity": "UnityのWeb書き出し",
  };

  // ゲーム名: 指定 → 入口HTMLの <title> → 入口ファイル名 → 既定
  function resolveName(files, entry, given) {
    if (given) return given;
    var html = entry ? textOf(files, entry) : "";
    var m = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
    if (m) {
      var title = m[1]
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
        .replace(/\s+/g, " ").trim();
      if (title) return title.slice(0, 80);
    }
    var name = entry ? entry.replace(/\.[^.]+$/, "") : "";
    if (!name || baseName(name).toLowerCase() === "index") return "変換したゲーム";
    return baseName(name);
  }

  function byteLengthOf(value) {
    if (typeof value === "string") {
      if (value.indexOf("data:") === 0) {
        var comma = value.indexOf(",");
        var body = comma >= 0 ? value.slice(comma + 1) : "";
        return /;base64/i.test(value.slice(0, comma)) ? Math.floor(body.length * 3 / 4) : body.length;
      }
      return typeof TextEncoder !== "undefined"
        ? new TextEncoder().encode(value).length : value.length;
    }
    if (value && typeof value.length === "number") return value.length;
    if (value && typeof value.byteLength === "number") return value.byteLength;
    return 0;
  }

  // 変換前に「何を変換するか」を数字で出す（画面・コマンドの表示用）
  function describeFiles(files, opts) {
    opts = opts || {};
    var stripped = stripCommonRoot(files || {});
    var paths = Object.keys(stripped);
    var kind = detectKind(stripped);
    var entry = findEntry(stripped);
    var total = 0;
    paths.forEach(function (p) { total += byteLengthOf(stripped[p]); });
    return {
      kind: kind,
      kindLabel: KIND_LABELS[kind] || kind,
      name: resolveName(stripped, entry, opts.name),
      entry: entry,
      fileCount: paths.length,
      totalBytes: total,
    };
  }

  // files: { "index.html": "<html>…", "game.js": "…", "img/hero.png": Uint8Array }
  // 文字のファイルは文字列、画像などは Uint8Array（data URL文字列でも可）で渡す。
  // 戻り値は Promise<Uint8Array>（.ghub 第4版バイナリ）。
  function htmlToGhub(opts) {
    opts = opts || {};
    var files = stripCommonRoot(opts.files || {});
    var paths = Object.keys(files);
    if (!paths.length) throw new Error("変換するファイルがありません");
    var kind = detectKind(files);
    if (kind === "godot") {
      throw new Error(
        "Godotの書き出しはまだ変換できません。.pckと.wasmをサーバーから配る前提の作りで、" +
        "1つの.ghubに包んでそのまま遊ぶ形にできないためです。今はHTML／PlayCanvasの書き出しに対応しています。"
      );
    }
    if (kind === "unity") {
      throw new Error(
        "UnityのWeb書き出しは変換できません。専用対応をしていないためです。" +
        "今は単一HTML／HTMLフォルダ／PlayCanvasの書き出しに対応しています。"
      );
    }
    var entry = findEntry(files);
    if (!entry) throw new Error("HTMLファイルが見つかりません。index.htmlを含む形で渡してください");
    var name = resolveName(files, entry, opts.name);
    var runtime = global.GHubRuntime ||
      (typeof require !== "undefined" ? require("./runtime.js") : null);
    if (!runtime) throw new Error("実行部分（runtime.js）が読み込まれていません");
    return runtime.exportProject({
      name: name,
      scene: { kind: "2d", mode: "web", width: 960, height: 540 },
      objects: [], script: "", assets: {},
      web: {
        entry: entry,
        files: files,
        kind: kind,
        source: kind === "playcanvas-game" ? "PlayCanvasの書き出しから変換" : "HTMLゲームから変換",
      },
    });
  }

  // .ghub の中身の目録だけを読む（開かずに何が入っているか分かる）
  // 第4版バイナリ（Uint8Array）と第1〜3版JSON（文字列/バイト列）の両対応。同期。
  function packageInfo(input) {
    var pack = global.GHubPack ||
      (typeof require !== "undefined" ? require("./ghubpack.js") : null);
    if (pack && typeof input !== "string") {
      var bytes = pack.toBytes(input);
      if (pack.isBinaryGhub(bytes)) {
        var read = pack.readManifest(bytes);
        return {
          version: read.version,
          name: read.manifest.name,
          kind: read.manifest.kind || "ghub-game",
          manifest: read.manifest,
          chunks: read.chunks,
        };
      }
      input = pack.utf8Decode(bytes);
    }
    var data = JSON.parse(input);
    if (data.format !== "ghub") throw new Error("これは .ghub ファイルではありません");
    if (data.manifest) {
      return {
        version: data.version,
        name: (data.package && data.package.name) || data.manifest.name || data.name,
        kind: (data.package && data.package.kind) || data.manifest.kind || "ghub-game",
        manifest: data.manifest,
      };
    }
    // 古い形式（版1・2）: 中身から目録を作る
    return {
      version: data.version || 1,
      name: data.name || "わたしのゲーム",
      kind: "ghub-game",
      manifest: {
        name: data.name || "わたしのゲーム",
        kind: "ghub-game",
        scenes: [{ kind: (data.scene && data.scene.kind) || "2d", objects: (data.objects || []).length }],
        scripts: data.script ? [{ name: "GHubScript", bytes: data.script.length }] : [],
        assets: Object.keys(data.assets || {}).sort().map(function (n) {
          return { name: n, type: (data.assets[n] && data.assets[n].type) || "image" };
        }),
      },
    };
  }

  function resolvePath(fromDir, ref) {
    if (/^(https?:)?\/\//i.test(ref) || ref.indexOf("data:") === 0 || ref[0] === "#") return null;
    var clean = ref.split(/[?#]/)[0];
    var parts = (fromDir ? fromDir.split("/") : []).concat(clean.split("/"));
    var out = [];
    parts.forEach(function (p) {
      if (p === "..") out.pop();
      else if (p && p !== ".") out.push(p);
    });
    return out.join("/");
  }

  // Webパッケージを、1枚のHTMLとして遊べる形に組み立てる。
  // 同じパッケージ内の .js / .css / 画像への参照を、その場に埋め込む。
  // 外部URLへの参照はそのまま残す（ネットが要る）。
  function buildPlayableHtml(web) {
    if (!web || !web.files || !web.files[web.entry]) {
      throw new Error("遊べるHTMLがパッケージに入っていません");
    }
    var files = web.files;
    var entryDir = web.entry.indexOf("/") >= 0 ? web.entry.slice(0, web.entry.lastIndexOf("/")) : "";
    var html = String(files[web.entry]);

    // scriptタグの src 参照 → 中身を埋め込む
    html = html.replace(/<script([^>]*)\ssrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
      function (m, pre, src) {
        var path = resolvePath(entryDir, src);
        if (!path || typeof files[path] !== "string" || files[path].indexOf("data:") === 0) return m;
        return "<script>\n" + files[path].replace(/<\/script>/gi, "<\\/script>") + "\n<\/script>";
      });
    // <link rel="stylesheet" href="x.css"> → <style> に
    html = html.replace(/<link([^>]*)\shref=["']([^"']+\.css)["']([^>]*)>/gi,
      function (m, pre, href) {
        var path = resolvePath(entryDir, href);
        if (!path || typeof files[path] !== "string" || files[path].indexOf("data:") === 0) return m;
        return "<style>\n" + files[path] + "\n</style>";
      });
    // src="img/x.png" など、data URLで入っている素材への参照を差し替える
    html = html.replace(/\b(src|href)=["']([^"']+)["']/gi, function (m, attr, ref) {
      var path = resolvePath(entryDir, ref);
      if (!path || typeof files[path] !== "string" || files[path].indexOf("data:") !== 0) return m;
      return attr + '="' + files[path] + '"';
    });
    return html;
  }

  // ---- zip展開（外部依存なし。無圧縮とdeflateだけ） ----
  // ブラウザは DecompressionStream、Nodeは zlib を使う。
  // bzip2 / LZMA / Zstandard 等の圧縮方式と暗号化zipは、正直に断る。

  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = [];
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE.push(c >>> 0);
      }
    }
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function decodeText(bytes, encoding) {
    if (typeof TextDecoder !== "undefined") {
      try { return new TextDecoder(encoding || "utf-8").decode(bytes); } catch (e) { /* 下へ */ }
    }
    var s = "";
    for (var i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }

  function inflateRaw(bytes) {
    if (typeof require !== "undefined") {
      try {
        var zlib = require("node:zlib");
        return Promise.resolve(new Uint8Array(zlib.inflateRawSync(bytes)));
      } catch (e) {
        if (e && e.code !== "MODULE_NOT_FOUND") return Promise.reject(e);
      }
    }
    if (typeof DecompressionStream !== "undefined") {
      var stream = new DecompressionStream("deflate-raw");
      var writer = stream.writable.getWriter();
      var reader = stream.readable.getReader();
      var parts = [];
      var total = 0;
      writer.write(bytes).then(function () { return writer.close(); }, function () {});
      return (function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            var out = new Uint8Array(total);
            var pos = 0;
            parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
            return out;
          }
          parts.push(r.value);
          total += r.value.length;
          return pump();
        });
      })();
    }
    return Promise.reject(new Error(
      "この環境ではzipのdeflate圧縮を展開できません（DecompressionStreamがありません）。" +
      "フォルダのまま渡すか、無圧縮のzipにしてください。"
    ));
  }

  var ZIP_METHODS = {
    9: "Deflate64", 12: "bzip2", 14: "LZMA", 93: "Zstandard", 95: "XZ", 98: "PPMd",
  };
  var ZIP_MAX_FILES = 10000;
  var ZIP_MAX_TOTAL = 200 * 1024 * 1024; // 展開後200MiB（GHUB-FORMAT.mdの受け付け上限の推奨に合わせる）

  // zipのバイト列 → files（htmlToGhubにそのまま渡せる形）。戻り値: Promise<files>
  function unzip(input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function u16(o) { return view.getUint16(o, true); }
    function u32(o) { return view.getUint32(o, true); }

    // 終端レコード（EOCD）を後ろから探す
    var eocd = -1;
    var minPos = Math.max(0, bytes.length - 22 - 65535);
    for (var i = bytes.length - 22; i >= minPos; i--) {
      if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === bytes.length) { eocd = i; break; }
    }
    if (eocd < 0) {
      return Promise.reject(new Error("zipファイルとして読めません（終端が見つかりません。壊れているか、zipではありません）"));
    }
    var count = u16(eocd + 10);
    var cdOffset = u32(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) {
      // zip64: 終端の手前にある位置レコードから本当の終端を読む
      var loc = eocd - 20;
      if (loc < 0 || u32(loc) !== 0x07064b50) {
        return Promise.reject(new Error("zip64の終端が見つかりません"));
      }
      var rec = Number(view.getBigUint64(loc + 8, true));
      if (rec + 56 > bytes.length || u32(rec) !== 0x06064b50) {
        return Promise.reject(new Error("zip64の終端が壊れています"));
      }
      count = Number(view.getBigUint64(rec + 32, true));
      cdOffset = Number(view.getBigUint64(rec + 48, true));
    }
    if (count > ZIP_MAX_FILES) {
      return Promise.reject(new Error("zipの中のファイルが多すぎます（" + count + "件、上限" + ZIP_MAX_FILES + "件）"));
    }

    // 中央目録を読む
    var entries = [];
    var pos = cdOffset;
    var totalRaw = 0;
    for (var n = 0; n < count; n++) {
      if (pos + 46 > bytes.length || u32(pos) !== 0x02014b50) {
        return Promise.reject(new Error("zipの目録が壊れています"));
      }
      var flags = u16(pos + 8);
      var method = u16(pos + 10);
      var crc = u32(pos + 16);
      var compSize = u32(pos + 20);
      var rawSize = u32(pos + 24);
      var nameLen = u16(pos + 28);
      var extraLen = u16(pos + 30);
      var commentLen = u16(pos + 32);
      var localOffset = u32(pos + 42);
      var nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
      var extra = bytes.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
      // zip64の追加情報（値が上限に張り付いた項目だけ、順に8バイトずつ）
      for (var e = 0; e + 4 <= extra.length;) {
        var tag = extra[e] | (extra[e + 1] << 8);
        var len = extra[e + 2] | (extra[e + 3] << 8);
        if (tag === 0x0001) {
          var ev = new DataView(extra.buffer, extra.byteOffset + e + 4, len);
          var ep = 0;
          if (rawSize === 0xffffffff) { rawSize = Number(ev.getBigUint64(ep, true)); ep += 8; }
          if (compSize === 0xffffffff) { compSize = Number(ev.getBigUint64(ep, true)); ep += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(ev.getBigUint64(ep, true)); ep += 8; }
        }
        e += 4 + len;
      }
      var name = decodeText(nameBytes, flags & 0x800 ? "utf-8" : "shift_jis")
        .replace(/\\/g, "/");
      pos += 46 + nameLen + extraLen + commentLen;
      if (/\/$/.test(name)) continue; // フォルダ自体
      if (name.indexOf("__MACOSX/") === 0 || baseName(name) === ".DS_Store") continue;
      if (/^([a-z]:)?\//i.test(name) || name.split("/").indexOf("..") >= 0) {
        return Promise.reject(new Error("zipの中に危険なパスがあります: " + name));
      }
      if (flags & 1) {
        return Promise.reject(new Error("暗号化されたzipは展開できません: " + name));
      }
      if (method !== 0 && method !== 8) {
        return Promise.reject(new Error(
          "zipの圧縮方式（" + (ZIP_METHODS[method] || "方式" + method) + "）は展開できません: " + name +
          "。deflateか無圧縮で作り直してください。"
        ));
      }
      totalRaw += rawSize;
      if (totalRaw > ZIP_MAX_TOTAL) {
        return Promise.reject(new Error("zipを展開すると大きすぎます（上限200MiB）"));
      }
      entries.push({
        name: name, method: method, crc: crc,
        compSize: compSize, rawSize: rawSize, localOffset: localOffset,
      });
    }

    // 本体を1つずつ展開する
    var files = {};
    var chain = Promise.resolve();
    entries.forEach(function (entry) {
      chain = chain.then(function () {
        var o = entry.localOffset;
        if (o + 30 > bytes.length || u32(o) !== 0x04034b50) {
          throw new Error("zipの中身の位置が壊れています: " + entry.name);
        }
        var dataStart = o + 30 + u16(o + 26) + u16(o + 28);
        var stored = bytes.subarray(dataStart, dataStart + entry.compSize);
        if (stored.length !== entry.compSize) {
          throw new Error("zipが途中で切れています: " + entry.name);
        }
        var expand = entry.method === 0
          ? Promise.resolve(new Uint8Array(stored))
          : inflateRaw(stored);
        return expand.then(function (raw) {
          if (raw.length !== entry.rawSize) {
            throw new Error("zipの展開結果の大きさが合いません: " + entry.name);
          }
          if (crc32(raw) !== entry.crc) {
            throw new Error("zipの中身が壊れています（検証値が合いません）: " + entry.name);
          }
          files[entry.name] = isText(entry.name) ? decodeText(raw, "utf-8") : raw;
        });
      });
    });
    return chain.then(function () { return files; });
  }

  // zip（HTMLゲーム／PlayCanvas書き出しを固めたもの）→ .ghub 第4版バイナリ
  function zipToGhub(bytes, opts) {
    return unzip(bytes).then(function (files) {
      return htmlToGhub({ files: files, name: opts && opts.name });
    });
  }

  var api = {
    htmlToGhub: htmlToGhub,
    zipToGhub: zipToGhub,
    unzip: unzip,
    describeFiles: describeFiles,
    packageInfo: packageInfo,
    buildPlayableHtml: buildPlayableHtml,
    detectKind: detectKind,
    isTextFile: isText,
  };
  global.GHubConvert = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
