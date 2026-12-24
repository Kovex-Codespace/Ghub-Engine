// 部品ファイル（自前の部品＋PlayCanvasエンジン本体 vendor/playcanvas.min.js）を
// index.html と converter.html の中に入れる。画面と部品がずれないようにするための道具。
// 使い方: node build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const targets = [
  {
    file: "index.html",
    parts: ["ghubscript.js", "convert.js", "fps.js", "netplay.js", "ghubpack.js", "runtime.js", "glb3d.js", "vendor/playcanvas.min.js", "pc3d.js", "sample-game.js", "sample-fps.js", "sample-co2.js"],
  },
  {
    // 変換ツール単体。エンジン本体（PlayCanvas）は入れない
    file: "converter.html",
    parts: ["ghubpack.js", "runtime.js", "convert.js"],
  },
];

for (const target of targets) {
  let html = readFileSync(join(here, target.file), "utf8");
  for (const name of target.parts) {
    const code = readFileSync(join(here, name), "utf8");
    if (code.includes("</script>")) throw new Error(name + " に閉じタグが入っています");
    const pattern = new RegExp(
      "(<!-- embed:" + name.replace(/\./g, "\\.") + " -->\\n)<script>[\\s\\S]*?</script>(\\n<!-- /embed:" +
        name.replace(/\./g, "\\.") + " -->)"
    );
    if (!pattern.test(html)) throw new Error(target.file + " に " + name + " の目印がありません");
    html = html.replace(pattern, (m, a, b) => a + "<script>\n" + code + "</script>" + b);
  }
  writeFileSync(join(here, target.file), html);
  console.log(target.file + " に部品を入れました（" + html.length + " 文字）");
}
