// .ghub パッケージ形式 第4版（バイナリ）の読み書き。
// Godotの.pck / Unrealの.pak のような形: 固定ヘッダ＋チャンク表（索引）＋チャンク本体。
// JSONにソースを詰め込む形ではない。素材は生バイナリ、シーンはバイナリ符号化、
// スクリプトは変換済み（実行用）が主で、編集用ソースは別チャンク。
// 仕様は GHUB-FORMAT.md。ブラウザでも Node でも使える。
(function (global) {
  "use strict";

  var MAGIC = "GHUB";
  var VERSION = 4;
  var HEADER_SIZE = 32;
  var FOOTER_SIZE = 16;
  var INDEX_ENTRY_FIXED = 24;
  var ALIGN = 8;
  // 読み側の安全上限（G-HUB側はもっと厳しくしてよい。仕様書参照）
  var LIMITS = {
    maxChunks: 10000,
    maxChunkRawBytes: 256 * 1024 * 1024,
    maxTotalRawBytes: 512 * 1024 * 1024,
    maxNameBytes: 1024,
    maxManifestBytes: 1024 * 1024,
  };
  var FLAG_COMPRESSED = 1;
  var FLAG_EDITABLE_SOURCE = 2;
  var FLAG_WEB = 4;
  var FLAG_THUMBNAIL = 8;
  var COMP_NONE = 0;
  var COMP_DEFLATE = 1; // zlib形式（RFC 1950）。CompressionStream("deflate")

  // ---------- CRC32 ----------
  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Int32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c;
      }
    }
    var crc = -1;
    for (var i = 0; i < bytes.length; i++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 0xff];
    }
    return (crc ^ -1) >>> 0;
  }

  // ---------- 文字・バイト変換 ----------
  var encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
  var decoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8", { fatal: true }) : null;
  function utf8Encode(text) {
    if (encoder) return encoder.encode(String(text));
    var s = unescape(encodeURIComponent(String(text)));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function utf8Decode(bytes) {
    if (decoder) return decoder.decode(bytes);
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }
  function toBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer) return new Uint8Array(value);
    if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    if (typeof value === "string") return utf8Encode(value);
    throw new Error("バイト列にできない値です");
  }
  function base64ToBytes(b64) {
    var clean = String(b64).replace(/\s/g, "");
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(clean, "base64"));
    var bin = atob(clean);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToBase64(bytes) {
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
    var s = "";
    var CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(s);
  }
  // "data:image/png;base64,...." → { mime, bytes }。data URLでなければ null。
  function parseDataUrl(text) {
    if (typeof text !== "string") return null;
    var m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(text);
    if (!m) return null;
    var mime = m[1] || "application/octet-stream";
    if (m[2]) return { mime: mime, bytes: base64ToBytes(m[3]) };
    return { mime: mime, bytes: utf8Encode(decodeURIComponent(m[3])) };
  }
  function makeDataUrl(mime, bytes) {
    return "data:" + (mime || "application/octet-stream") + ";base64," + bytesToBase64(bytes);
  }
  var MIME_BY_EXT = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", svg: "image/svg+xml", glb: "model/gltf-binary",
    gltf: "model/gltf+json", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
    html: "text/html", htm: "text/html", js: "text/javascript", mjs: "text/javascript",
    css: "text/css", json: "application/json", txt: "text/plain", wasm: "application/wasm",
  };
  function mimeForName(name) {
    var m = /\.([a-z0-9]+)$/i.exec(name || "");
    return (m && MIME_BY_EXT[m[1].toLowerCase()]) || "application/octet-stream";
  }

  // ---------- 圧縮（deflate / zlib形式） ----------
  function nodeZlib() {
    if (typeof require !== "undefined") {
      try { return require("node:zlib"); } catch (e) { /* ブラウザ */ }
    }
    return null;
  }
  function streamThrough(stream, bytes) {
    return new Promise(function (resolve, reject) {
      var writer = stream.writable.getWriter();
      var reader = stream.readable.getReader();
      var parts = [];
      var total = 0;
      function pump() {
        reader.read().then(function (r) {
          if (r.done) {
            var out = new Uint8Array(total);
            var pos = 0;
            parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
            resolve(out);
            return;
          }
          parts.push(r.value);
          total += r.value.length;
          pump();
        }, reject);
      }
      pump();
      writer.write(bytes).then(function () { return writer.close(); }, reject);
    });
  }
  // 圧縮できなければ null（無圧縮で格納する）
  function deflate(bytes) {
    var zlib = nodeZlib();
    if (zlib) {
      try { return Promise.resolve(new Uint8Array(zlib.deflateSync(bytes, { level: 9 }))); }
      catch (e) { return Promise.resolve(null); }
    }
    if (typeof CompressionStream !== "undefined") {
      try { return streamThrough(new CompressionStream("deflate"), bytes).catch(function () { return null; }); }
      catch (e) { return Promise.resolve(null); }
    }
    return Promise.resolve(null);
  }
  function inflate(bytes, expectedLength) {
    var zlib = nodeZlib();
    if (zlib) {
      return Promise.resolve().then(function () {
        var out = new Uint8Array(zlib.inflateSync(bytes));
        if (expectedLength !== undefined && out.length !== expectedLength) {
          throw new Error("展開後の長さが合いません");
        }
        return out;
      });
    }
    if (typeof DecompressionStream !== "undefined") {
      return streamThrough(new DecompressionStream("deflate"), bytes).then(function (out) {
        if (expectedLength !== undefined && out.length !== expectedLength) {
          throw new Error("展開後の長さが合いません");
        }
        return out;
      });
    }
    return Promise.reject(new Error("この環境では圧縮された .ghub を展開できません（DecompressionStream がありません）"));
  }

  // ---------- シーン等のバイナリ符号化 ----------
  // JSONで表せる値を、型タグ付きのバイナリにする。文字列の繰り返しは圧縮が効く。
  // タグ: 0=null 1=false 2=true 3=整数(varint zigzag) 4=小数(float64 LE)
  //       5=文字列(u32長+UTF-8) 6=配列(u32個数+要素) 7=オブジェクト(u32個数+キー文字列+値)
  function encodeValue(value) {
    var parts = [];
    var total = 0;
    function push(bytes) { parts.push(bytes); total += bytes.length; }
    function pushByte(b) { push(new Uint8Array([b])); }
    function pushU32(n) {
      var b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n, true);
      push(b);
    }
    function pushVarint(n) {
      // zigzag: 負数も正の varint に
      var zz = n >= 0 ? n * 2 : -n * 2 - 1;
      var bytes = [];
      do {
        var b = zz % 128;
        zz = Math.floor(zz / 128);
        if (zz > 0) b += 128;
        bytes.push(b);
      } while (zz > 0);
      push(new Uint8Array(bytes));
    }
    function write(v) {
      if (v === null || v === undefined) { pushByte(0); return; }
      if (v === false) { pushByte(1); return; }
      if (v === true) { pushByte(2); return; }
      if (typeof v === "number") {
        if (Number.isSafeInteger(v)) { pushByte(3); pushVarint(v); }
        else {
          pushByte(4);
          var b = new Uint8Array(8);
          new DataView(b.buffer).setFloat64(0, v, true);
          push(b);
        }
        return;
      }
      if (typeof v === "string") {
        var s = utf8Encode(v);
        pushByte(5); pushU32(s.length); push(s);
        return;
      }
      if (Array.isArray(v)) {
        pushByte(6); pushU32(v.length);
        v.forEach(write);
        return;
      }
      if (typeof v === "object") {
        var keys = Object.keys(v).filter(function (k) { return v[k] !== undefined; });
        pushByte(7); pushU32(keys.length);
        keys.forEach(function (k) {
          var kb = utf8Encode(k);
          pushU32(kb.length); push(kb);
          write(v[k]);
        });
        return;
      }
      pushByte(0);
    }
    write(value);
    var out = new Uint8Array(total);
    var pos = 0;
    parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  function decodeValue(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var pos = 0;
    var depth = 0;
    function need(n) {
      if (pos + n > bytes.length) throw new Error("シーンのデータが途中で切れています");
    }
    function readU32() { need(4); var n = view.getUint32(pos, true); pos += 4; return n; }
    function readString() {
      var len = readU32();
      need(len);
      var s = utf8Decode(bytes.subarray(pos, pos + len));
      pos += len;
      return s;
    }
    function read() {
      if (++depth > 200) throw new Error("シーンのデータが深すぎます");
      need(1);
      var tag = bytes[pos++];
      var result;
      if (tag === 0) result = null;
      else if (tag === 1) result = false;
      else if (tag === 2) result = true;
      else if (tag === 3) {
        var zz = 0, shift = 1, b;
        do {
          need(1);
          b = bytes[pos++];
          zz += (b & 127) * shift;
          shift *= 128;
          if (shift > Math.pow(2, 56)) throw new Error("シーンの数値が大きすぎます");
        } while (b & 128);
        result = zz % 2 === 0 ? zz / 2 : -(zz + 1) / 2;
      } else if (tag === 4) {
        need(8);
        result = view.getFloat64(pos, true);
        pos += 8;
      } else if (tag === 5) {
        result = readString();
      } else if (tag === 6) {
        var count = readU32();
        if (count > 1000000) throw new Error("シーンの要素が多すぎます");
        result = [];
        for (var i = 0; i < count; i++) result.push(read());
      } else if (tag === 7) {
        var n = readU32();
        if (n > 100000) throw new Error("シーンの項目が多すぎます");
        result = {};
        for (var j = 0; j < n; j++) {
          var key = readString();
          if (key === "__proto__" || key === "constructor" || key === "prototype") {
            throw new Error("シーンに使えない項目名があります: " + key);
          }
          result[key] = read();
        }
      } else {
        throw new Error("シーンのデータ形式が分かりません（タグ " + tag + "）");
      }
      depth--;
      return result;
    }
    var value = read();
    if (pos !== bytes.length) throw new Error("シーンのデータに余分なバイトがあります");
    return value;
  }

  // ---------- 名前の安全確認 ----------
  // チャンク名はパッケージ内の相対パス。外へ出る名前は受け付けない。
  function checkChunkName(name) {
    if (!name || typeof name !== "string") throw new Error("チャンク名がありません");
    if (utf8Encode(name).length > LIMITS.maxNameBytes) throw new Error("チャンク名が長すぎます: " + name);
    if (name[0] === "/" || name.indexOf("\\") >= 0 || name.indexOf("\0") >= 0) {
      throw new Error("使えないチャンク名です: " + name);
    }
    var segments = name.split("/");
    for (var i = 0; i < segments.length; i++) {
      if (segments[i] === ".." || segments[i] === ".") {
        throw new Error("使えないチャンク名です: " + name);
      }
    }
  }

  function alignUp(n) { return Math.ceil(n / ALIGN) * ALIGN; }

  // ---------- 書き出し ----------
  // chunks: [{ type:"MANI", name:"manifest", data:Uint8Array, compress:false }, ...]
  // 先頭チャンクは MANI（目録、無圧縮）でなければならない。
  // 戻り値: Promise<Uint8Array>
  function pack(chunks, flags) {
    if (!chunks || !chunks.length || chunks[0].type !== "MANI") {
      return Promise.reject(new Error("先頭チャンクは目録（MANI）でなければなりません"));
    }
    if (chunks.length > LIMITS.maxChunks) {
      return Promise.reject(new Error("チャンクが多すぎます"));
    }
    var seen = {};
    var prepared = chunks.map(function (c) {
      if (!/^[A-Z0-9]{4}$/.test(c.type)) throw new Error("チャンク種類が不正です: " + c.type);
      checkChunkName(c.name);
      var key = c.type + "\n" + c.name;
      if (seen[key]) throw new Error("同じチャンクが重なっています: " + c.type + " " + c.name);
      seen[key] = true;
      var raw = toBytes(c.data);
      if (raw.length > LIMITS.maxChunkRawBytes) throw new Error("チャンクが大きすぎます: " + c.name);
      return { type: c.type, name: c.name, raw: raw, wantCompress: c.compress !== false && c.type !== "MANI" };
    });

    return Promise.all(prepared.map(function (c) {
      if (!c.wantCompress || c.raw.length < 64) {
        c.stored = c.raw; c.compression = COMP_NONE;
        return null;
      }
      return deflate(c.raw).then(function (compressed) {
        if (compressed && compressed.length < c.raw.length) {
          c.stored = compressed; c.compression = COMP_DEFLATE;
        } else {
          c.stored = c.raw; c.compression = COMP_NONE;
        }
      });
    })).then(function () {
      var indexLength = 0;
      prepared.forEach(function (c) {
        c.nameBytes = utf8Encode(c.name);
        c.crc = crc32(c.raw);
        indexLength += INDEX_ENTRY_FIXED + c.nameBytes.length;
      });
      var offset = alignUp(HEADER_SIZE + indexLength);
      prepared.forEach(function (c) {
        c.offset = offset;
        offset += alignUp(c.stored.length);
      });
      var totalLength = offset + FOOTER_SIZE;
      var out = new Uint8Array(totalLength);
      var view = new DataView(out.buffer);

      var anyCompressed = prepared.some(function (c) { return c.compression !== COMP_NONE; });
      var headerFlags = (flags || 0) | (anyCompressed ? FLAG_COMPRESSED : 0);

      // ヘッダ（32バイト）
      out.set(utf8Encode(MAGIC), 0);
      view.setUint16(4, VERSION, true);
      view.setUint16(6, HEADER_SIZE, true);
      view.setUint32(8, headerFlags, true);
      view.setUint32(12, prepared.length, true);
      view.setUint32(16, HEADER_SIZE, true); // チャンク表の位置
      view.setUint32(20, indexLength, true); // チャンク表の長さ
      view.setUint32(24, prepared[0].offset, true); // 目録チャンクの位置
      view.setUint32(28, prepared[0].stored.length, true); // 目録チャンクの長さ（無圧縮）

      // チャンク表
      var p = HEADER_SIZE;
      prepared.forEach(function (c) {
        out.set(utf8Encode(c.type), p);
        view.setUint16(p + 4, c.nameBytes.length, true);
        out[p + 6] = 0; // チャンク個別フラグ（将来用、今は0）
        out[p + 7] = c.compression;
        view.setUint32(p + 8, c.offset, true);
        view.setUint32(p + 12, c.stored.length, true);
        view.setUint32(p + 16, c.raw.length, true);
        view.setUint32(p + 20, c.crc, true);
        out.set(c.nameBytes, p + INDEX_ENTRY_FIXED);
        p += INDEX_ENTRY_FIXED + c.nameBytes.length;
      });
      var indexCrc = crc32(out.subarray(HEADER_SIZE, HEADER_SIZE + indexLength));

      // チャンク本体
      prepared.forEach(function (c) { out.set(c.stored, c.offset); });

      // フッター（16バイト）: 途中で切れたファイルの検出用
      var f = totalLength - FOOTER_SIZE;
      out.set(utf8Encode("GHUB"), f);
      view.setUint32(f + 4, totalLength, true);
      view.setUint32(f + 8, indexCrc, true);
      view.setUint32(f + 12, 0, true);
      return out;
    });
  }

  // ---------- 読み込み（ヘッダ＋チャンク表だけ。同期） ----------
  function isBinaryGhub(bytes) {
    return bytes && bytes.length >= 4 &&
      bytes[0] === 0x47 && bytes[1] === 0x48 && bytes[2] === 0x55 && bytes[3] === 0x42; // GHUB
  }

  function parseIndex(bytes) {
    bytes = toBytes(bytes);
    if (!isBinaryGhub(bytes)) throw new Error("これは .ghub ファイルではありません（先頭が GHUB ではありません）");
    if (bytes.length < HEADER_SIZE + FOOTER_SIZE) throw new Error(".ghub ファイルが短すぎます（壊れています）");
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var version = view.getUint16(4, true);
    if (version !== VERSION) {
      throw new Error(version > VERSION
        ? "この .ghub は新しい形式（第" + version + "版）です。エンジンを新しくしてください"
        : "この .ghub の版（第" + version + "版）は読めません");
    }
    var headerSize = view.getUint16(6, true);
    if (headerSize < HEADER_SIZE || headerSize > bytes.length) throw new Error(".ghub のヘッダが壊れています");
    var flags = view.getUint32(8, true);
    var chunkCount = view.getUint32(12, true);
    var indexOffset = view.getUint32(16, true);
    var indexLength = view.getUint32(20, true);
    var manifestOffset = view.getUint32(24, true);
    var manifestLength = view.getUint32(28, true);
    if (chunkCount < 1 || chunkCount > LIMITS.maxChunks) throw new Error(".ghub のチャンク数が不正です");
    if (indexOffset < headerSize || indexOffset + indexLength > bytes.length) {
      throw new Error(".ghub のチャンク表がファイルの外を指しています（壊れています）");
    }

    // フッター確認（書き出し側は必ず付ける）
    var f = bytes.length - FOOTER_SIZE;
    if (!(bytes[f] === 0x47 && bytes[f + 1] === 0x48 && bytes[f + 2] === 0x55 && bytes[f + 3] === 0x42)) {
      throw new Error(".ghub の末尾がありません（途中で切れたか、壊れています）");
    }
    if (view.getUint32(f + 4, true) !== bytes.length) {
      throw new Error(".ghub の長さが合いません（途中で切れたか、改変されています）");
    }
    if (view.getUint32(f + 8, true) !== crc32(bytes.subarray(indexOffset, indexOffset + indexLength))) {
      throw new Error(".ghub のチャンク表が改変されています（検証値が合いません）");
    }

    var chunks = [];
    var seen = {};
    var totalRaw = 0;
    var p = indexOffset;
    var indexEnd = indexOffset + indexLength;
    for (var i = 0; i < chunkCount; i++) {
      if (p + INDEX_ENTRY_FIXED > indexEnd) throw new Error(".ghub のチャンク表が途中で切れています");
      var type = utf8Decode(bytes.subarray(p, p + 4));
      if (!/^[A-Z0-9]{4}$/.test(type)) throw new Error(".ghub のチャンク種類が不正です");
      var nameLength = view.getUint16(p + 4, true);
      var compression = bytes[p + 7];
      var offset = view.getUint32(p + 8, true);
      var storedLength = view.getUint32(p + 12, true);
      var rawLength = view.getUint32(p + 16, true);
      var crc = view.getUint32(p + 20, true);
      if (nameLength < 1 || nameLength > LIMITS.maxNameBytes) throw new Error(".ghub のチャンク名の長さが不正です");
      if (p + INDEX_ENTRY_FIXED + nameLength > indexEnd) throw new Error(".ghub のチャンク表が途中で切れています");
      var name = utf8Decode(bytes.subarray(p + INDEX_ENTRY_FIXED, p + INDEX_ENTRY_FIXED + nameLength));
      checkChunkName(name);
      var key = type + "\n" + name;
      if (seen[key]) throw new Error(".ghub に同じチャンクが重なっています: " + type + " " + name);
      seen[key] = true;
      if (compression !== COMP_NONE && compression !== COMP_DEFLATE) {
        throw new Error(".ghub の圧縮方式が分かりません: " + name);
      }
      if (rawLength > LIMITS.maxChunkRawBytes) throw new Error(".ghub のチャンクが大きすぎます: " + name);
      totalRaw += rawLength;
      if (totalRaw > LIMITS.maxTotalRawBytes) throw new Error(".ghub の中身が大きすぎます");
      if (offset < indexEnd || offset + storedLength > bytes.length - FOOTER_SIZE) {
        throw new Error(".ghub のチャンクがファイルの外を指しています: " + name);
      }
      if (compression === COMP_NONE && storedLength !== rawLength) {
        throw new Error(".ghub のチャンク長が合いません: " + name);
      }
      chunks.push({
        type: type, name: name, offset: offset,
        storedLength: storedLength, rawLength: rawLength,
        crc: crc, compression: compression,
      });
      p += INDEX_ENTRY_FIXED + nameLength;
    }
    if (p !== indexEnd) throw new Error(".ghub のチャンク表の長さが合いません");

    var manifest = chunks[0];
    if (!manifest || manifest.type !== "MANI") throw new Error(".ghub に目録チャンクがありません");
    if (manifest.compression !== COMP_NONE) throw new Error(".ghub の目録は無圧縮でなければなりません");
    if (manifest.offset !== manifestOffset || manifest.storedLength !== manifestLength) {
      throw new Error(".ghub の目録の位置がヘッダと合いません（改変されています）");
    }
    if (manifest.rawLength > LIMITS.maxManifestBytes) throw new Error(".ghub の目録が大きすぎます");

    return {
      version: version, flags: flags, chunks: chunks,
      manifestOffset: manifestOffset, manifestLength: manifestLength,
    };
  }

  // 目録だけ読む（開かずにタイトル・サムネイル情報などが分かる）。同期。
  function readManifest(bytes) {
    bytes = toBytes(bytes);
    var index = parseIndex(bytes);
    var entry = index.chunks[0];
    var raw = bytes.subarray(entry.offset, entry.offset + entry.storedLength);
    if (crc32(raw) !== entry.crc) throw new Error(".ghub の目録が改変されています（検証値が合いません）");
    var manifest;
    try { manifest = JSON.parse(utf8Decode(raw)); }
    catch (e) { throw new Error(".ghub の目録が読めません: " + e.message); }
    if (!manifest || typeof manifest !== "object") throw new Error(".ghub の目録が不正です");
    return { version: index.version, flags: index.flags, manifest: manifest, chunks: index.chunks };
  }

  // 全チャンクを展開して検証する。戻り値: Promise<{version,flags,manifest,chunks:Map-like}>
  // chunks は "TYPE\nname" → {type,name,data:Uint8Array}
  function unpack(bytes) {
    bytes = toBytes(bytes);
    var index;
    try { index = parseIndex(bytes); }
    catch (e) { return Promise.reject(e); }
    return Promise.all(index.chunks.map(function (entry) {
      var stored = bytes.subarray(entry.offset, entry.offset + entry.storedLength);
      var expand = entry.compression === COMP_DEFLATE
        ? inflate(stored, entry.rawLength)
        : Promise.resolve(new Uint8Array(stored));
      return expand.then(function (raw) {
        if (raw.length !== entry.rawLength) {
          throw new Error(".ghub のチャンク長が合いません: " + entry.name);
        }
        if (crc32(raw) !== entry.crc) {
          throw new Error(".ghub の中身が壊れているか改変されています（検証値が合いません）: " + entry.type + " " + entry.name);
        }
        return { type: entry.type, name: entry.name, data: raw };
      }, function (e) {
        if (/DecompressionStream/.test(e.message)) throw e; // 環境の問題で、ファイルの壊れではない
        throw new Error(".ghub の中身が壊れているか改変されています（展開できません）: " + entry.name + "（" + e.message + "）");
      });
    })).then(function (list) {
      var map = {};
      list.forEach(function (c) { map[c.type + "\n" + c.name] = c; });
      var manifest;
      try { manifest = JSON.parse(utf8Decode(map["MANI\n" + list[0].name].data)); }
      catch (e) { throw new Error(".ghub の目録が読めません: " + e.message); }
      return { version: index.version, flags: index.flags, manifest: manifest, chunks: map, list: list };
    });
  }

  var api = {
    VERSION: VERSION,
    LIMITS: LIMITS,
    FLAG_COMPRESSED: FLAG_COMPRESSED,
    FLAG_EDITABLE_SOURCE: FLAG_EDITABLE_SOURCE,
    FLAG_WEB: FLAG_WEB,
    FLAG_THUMBNAIL: FLAG_THUMBNAIL,
    crc32: crc32,
    utf8Encode: utf8Encode,
    utf8Decode: utf8Decode,
    toBytes: toBytes,
    parseDataUrl: parseDataUrl,
    makeDataUrl: makeDataUrl,
    mimeForName: mimeForName,
    encodeValue: encodeValue,
    decodeValue: decodeValue,
    pack: pack,
    parseIndex: parseIndex,
    readManifest: readManifest,
    unpack: unpack,
    isBinaryGhub: isBinaryGhub,
  };
  global.GHubPack = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
