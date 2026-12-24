#!/usr/bin/env node
// 他の形式のゲームを .ghub（第4版バイナリ）に変換するコマンド。
// G-HUBサーバー側でもそのまま使える形（依存なし、Node標準だけ）。
//
// 使い方:
//   node convert-cli.mjs 入力 [出力.ghub] [--name ゲーム名]
//
// 入力にできるもの:
//   - 単一HTMLファイル（game.html）
//   - HTMLフォルダ（index.html入り）／PlayCanvas書き出しフォルダ
//   - 上記を固めた zip（無圧縮と deflate）
// 変換できないものは理由を出して終了コード1で終わる:
//   - Godotの書き出し（.pck / .wasm）
//   - UnityのWeb書き出し（専用対応なし）
//
// 終了コード: 0=成功 / 1=変換できない・失敗 / 2=使い方の間違い
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";

const require = createRequire(import.meta.url);
const convert = require("./convert.js");

const USAGE = `使い方: node convert-cli.mjs 入力 [出力.ghub] [--name ゲーム名]

入力: 単一HTML / index.html入りのフォルダ / PlayCanvas書き出しフォルダ / それらのzip
出力: 省くと「ゲーム名.ghub」を今のフォルダに書きます
`;

function fail(message, code) {
  console.error("変換できません: " + message);
  process.exit(code);
}

// フォルダを再帰的に読む（.git は除く。リンクは辿らない）
function readFolder(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const rel = relative(root, full).split(sep).join("/");
        const bytes = readFileSync(full);
        files[rel] = convert.isTextFile(rel) ? bytes.toString("utf8") : new Uint8Array(bytes);
      }
    }
  };
  walk(root);
  return files;
}

function formatBytes(n) {
  if (n < 1024) return n + " バイト";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KiB（" + n.toLocaleString("ja-JP") + " バイト）";
  return (n / 1024 / 1024).toFixed(2) + " MiB（" + n.toLocaleString("ja-JP") + " バイト）";
}

async function main(argv) {
  const positional = [];
  let givenName = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      console.log(USAGE);
      return 0;
    } else if (a === "--name") {
      givenName = argv[++i];
      if (!givenName) { console.error(USAGE); return 2; }
    } else if (a.startsWith("-")) {
      console.error("知らない指定です: " + a + "\n" + USAGE);
      return 2;
    } else positional.push(a);
  }
  if (positional.length < 1 || positional.length > 2) {
    console.error(USAGE);
    return 2;
  }
  const input = positional[0];
  let stat;
  try {
    stat = statSync(input);
  } catch {
    fail("入力が見つかりません: " + input, 1);
  }

  let files;
  let defaultName = givenName;
  const ext = extname(input).toLowerCase();
  if (stat.isDirectory()) {
    files = readFolder(resolve(input));
    if (!defaultName) defaultName = basename(resolve(input));
  } else if (ext === ".zip") {
    files = await convert.unzip(new Uint8Array(readFileSync(input)));
    if (!defaultName) {
      // zipの中に共通のフォルダがあればその名前、無ければzipの名前
      const paths = Object.keys(files);
      const root = paths.length && paths.every((p) => p.startsWith(paths[0].split("/")[0] + "/"))
        ? paths[0].split("/")[0] : null;
      defaultName = root || basename(input, ext);
    }
  } else if (ext === ".html" || ext === ".htm") {
    files = { [basename(input)]: readFileSync(input, "utf8") };
    // 名前は入口HTMLの <title> に任せる（無ければファイル名）
  } else {
    fail(
      "この入力は変換できません: " + input +
      "（単一HTML / index.html入りのフォルダ / PlayCanvas書き出し / それらのzip に対応しています）",
      1
    );
  }

  const info = convert.describeFiles(files, { name: defaultName });
  const bytes = await convert.htmlToGhub({ files, name: defaultName });
  const outPath = positional[1] ||
    join(process.cwd(), info.name.replace(/[\\/:*?"<>|]/g, "_") + ".ghub");
  writeFileSync(outPath, bytes);

  console.log("ゲーム名: " + info.name);
  console.log("種類: " + info.kindLabel);
  console.log("ファイル数: " + info.fileCount);
  console.log("大きさ: " + formatBytes(info.totalBytes) + " → .ghub " + formatBytes(bytes.length) +
    (info.totalBytes ? "（" + Math.round(bytes.length / info.totalBytes * 100) + "%）" : ""));
  console.log("書き出し: " + outPath);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => fail(e && e.message ? e.message : String(e), 1)
);
