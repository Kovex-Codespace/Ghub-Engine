// 合格ラインの確認: コイン集めが動き、.ghub で書き出して読み戻せるか。
// 実行: node test.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { transpile } = require("./ghubscript.js");
const runtime = require("./runtime.js");
const glb = require("./glb3d.js");
const sampleGame = require("./sample-game.js");
const fps = require("./fps.js");
const net = require("./netplay.js");
const sampleFps = require("./sample-fps.js");
const sampleCo2 = require("./sample-co2.js");
const convert = require("./convert.js");
const pack = require("./ghubpack.js");

let failed = 0;
function check(name, ok) {
  console.log((ok ? "OK  " : "NG  ") + name);
  if (!ok) failed++;
}

// 1. 例のスクリプトが変換できる
const script = [
  "score = 0",
  'player = load("hero.png")',
  "speed = 5",
  "on update:",
  '  if key("right"): player.x += speed',
  '  if key("left"): player.x -= speed',
  'coin = load("coin.png")',
  "on touch(player, coin):",
  "  score += 1",
  "  hide(coin)",
  "  sound()",
].join("\n");
const js = transpile(script);
check("GHubScriptが変換できる", js.includes("__onUpdate") && js.includes("__onTouch"));

// 2. if / else の塊も変換できる
const js2 = transpile("x = 1\nif x > 0:\n  x = 2\nelse:\n  x = 3\n");
check("if/elseの塊が変換できる", js2.includes("else"));

// 3. コイン集めが実際に動く
const project = {
  name: "コイン集め",
  scene: { width: 640, height: 400 },
  assets: {
    "hero.png": { type: "image", data: "data:image/png;base64,AAAA" },
    "coin.png": { type: "image", data: "data:image/png;base64,BBBB" },
  },
  objects: [
    { id: "p1", name: "player", asset: "hero.png", x: 60, y: 300, w: 56, h: 56, visible: true },
    { id: "c1", name: "coin", asset: "coin.png", x: 220, y: 310, w: 40, h: 40, visible: true },
    { id: "c2", name: "coin", asset: "coin.png", x: 500, y: 90, w: 40, h: 40, visible: true },
  ],
  script,
};
let sounds = 0;
const game = runtime.createGame(project, { onSound: () => sounds++ });
const startX = game.objects[0].x;
for (let i = 0; i < 60; i++) game.step({ right: true });
check("右キーでキャラが動く", game.objects[0].x > startX);
check("コインに触れてスコアが増える", game.getScore() === 1);
check("触れたコインが消える", game.objects[1].visible === false);
check("触れていないコインは残る", game.objects[2].visible === true);
check("効果音が鳴る", sounds === 1);
// 触れ続けて二重に増えない
for (let i = 0; i < 30; i++) game.step({});
check("スコアが二重に増えない", game.getScore() === 1);

// 4. .ghub 書き出し（第4版バイナリ）→ 読み込みで同じ内容に戻る
const bytes4 = await runtime.exportProject(project);
const back = await runtime.importProject(bytes4);
check(".ghub第4版バイナリに書き出せる（先頭GHUB）",
  pack.isBinaryGhub(bytes4) && convert.packageInfo(bytes4).version === 4);
check(".ghubを読み戻せる（素材・置いたもの・スクリプト）",
  back.assets["hero.png"].data === project.assets["hero.png"].data &&
  back.objects.length === 3 &&
  back.script === script);

// 5. 読み戻したゲームも遊べる
const game2 = runtime.createGame(back, {});
for (let i = 0; i < 60; i++) game2.step({ right: true });
check("読み戻したゲームでもコインが取れる", game2.getScore() === 1);

// 6. 3Dシーン: 種類と両方のシーンが .ghub に保たれる
const script3d = [
  "score = 0",
  'player = load("sample-hero.glb")',
  "speed = 0.08",
  "on update:",
  '  if key("right"): player.x += speed',
  '  if key("up"): player.z -= speed',
  'coin = load("sample-coin.glb")',
  "on touch(player, coin):",
  "  score += 1",
  "  hide(coin)",
  "  sound()",
].join("\n");
const project3d = {
  name: "3Dコイン集め",
  scene: { kind: "3d", width: 640, height: 400 },
  sceneStates: {
    "2d": { objects: project.objects, script },
    "3d": { objects: [], script: script3d },
  },
  assets: {
    "sample-hero.glb": { type: "model", data: glb.makeSampleDataURL("hero") },
    "sample-coin.glb": { type: "model", data: glb.makeSampleDataURL("coin") },
  },
  objects: [
    { id: "p3", name: "player", asset: "sample-hero.glb", x: 0, y: 0, z: 0, w: 1.5, h: 1.5, d: 1.5, scale: 1.5, rotY: 0, visible: true },
    { id: "c3", name: "coin", asset: "sample-coin.glb", x: 1.8, y: 0.25, z: 0, w: 0.55, h: 0.55, d: 0.55, scale: 0.55, rotY: 0, visible: true },
    { id: "c4", name: "coin", asset: "sample-coin.glb", x: -2, y: 0.25, z: -2, w: 0.55, h: 0.55, d: 0.55, scale: 0.55, rotY: 0, visible: true },
  ],
  script: script3d,
};
project3d.sceneStates["3d"].objects = project3d.objects;
const text3d = await runtime.exportProject(project3d);
const back3d = await runtime.importProject(text3d);
check(".ghubに3Dシーンの種類が保たれる", back3d.scene.kind === "3d");
check(".ghubに2Dと3D両方のシーンが保たれる",
  back3d.sceneStates["2d"].objects.length === 3 &&
  back3d.sceneStates["3d"].objects.length === 3 &&
  back3d.assets["sample-hero.glb"].type === "model");
// 古い .ghub（種類なし）は2Dとして読める
check("古い.ghubは2Dとして読める", back.scene.kind === "2d");

// 7. 3Dでもスクリプトで動き、触れたらスコアが増える
let sounds3d = 0;
const game3d = runtime.createGame(back3d, { onSound: () => sounds3d++ });
for (let i = 0; i < 30; i++) game3d.step({ right: true });
check("3Dで右キーでモデルが動く", game3d.objects[0].x > 1);
check("3Dでコインに触れてスコアが増える", game3d.getScore() === 1);
check("3Dで触れたコインが消える", game3d.objects[1].visible === false);
check("3Dで触れていないコインは残る", game3d.objects[2].visible === true);
check("3Dで効果音が鳴る", sounds3d === 1);
const zBefore = game3d.objects[0].z;
for (let i = 0; i < 10; i++) game3d.step({ up: true });
check("3Dで上キーで奥へ動く", game3d.objects[0].z < zBefore);

// 8. GLBが読めて、モデルの面と大きさが取れる
const heroModel = glb.buildModel(project3d.assets["sample-hero.glb"].data);
check("GLBの面が読める", heroModel.primitives.length >= 1 && heroModel.primitives[0].indices.length > 0);
check("GLBの大きさが取れる", heroModel.bounds.maxDim > 1 && heroModel.bounds.min[1] === 0);
const coinModel = glb.buildModel(project3d.assets["sample-coin.glb"].data);
check("コインのGLBも読める", coinModel.bounds.size[0] > 0.9 && coinModel.primitives[0].colors !== null);
// 入れ子と回転のあるGLB（置き場所の焼き込み）
const nested = glb.buildModel(glb.makeSampleDataURL("hero"));
check("見本GLBに頂点の色がある", nested.primitives[0].colors.length === nested.primitives[0].positions.length);

// 9. 投稿情報が入った古い .ghub も読める
const oldText = JSON.stringify({
  ...JSON.parse(runtime.serializeProject(project)),
  publish: { title: "旧", description: "説明", tags: ["2D"], coverName: "c.png", coverData: "data:image/png;base64,CCCC" },
});
const backOld = await runtime.importProject(new TextEncoder().encode(oldText));
check("投稿情報入りの古い.ghub（第3版JSON）も読める",
  backOld.name === "コイン集め" && backOld.objects.length === 3 && backOld.script === script);
check("新しい.ghubの目録に投稿情報は入らない",
  !("publish" in convert.packageInfo(await runtime.exportProject(project)).manifest));

// 10. 見本プロジェクト「3Dコインラッシュ」が実際に遊べる
const rushProject = sampleGame.makeProject(glb);
check("見本ゲームは3Dシーンで、置いたものが揃っている",
  rushProject.scene.kind === "3d" && rushProject.objects.length === 25 &&
  rushProject.assets["sample-enemy.glb"] && rushProject.assets["sample-block.glb"]);
const enemyModel = glb.buildModel(rushProject.assets["sample-enemy.glb"].data);
const blockModel = glb.buildModel(rushProject.assets["sample-block.glb"].data);
check("敵とブロックのGLBも読める",
  enemyModel.primitives[0].indices.length > 0 && blockModel.bounds.maxDim > 0.9);

let rushSounds = 0;
const rush = runtime.createGame(rushProject, { onSound: () => rushSounds++ });
const hero = rush.objects[0];
check("見本ゲームの初期表示（ライフ・残り時間・メッセージ）",
  rush.getVar("lives") === 3 && rush.getVar("state") === 0 &&
  rush.getVar("message").includes("コインを10枚"));
// 奥へ進むとコインが取れる
for (let i = 0; i < 30; i++) rush.step({ up: true });
check("見本ゲームでコインが取れる", rush.getScore() >= 1 && rushSounds >= 1);
// ジャンプして着地する
let maxY = 0;
for (let i = 0; i < 40; i++) { rush.step({ space: i < 3 }); maxY = Math.max(maxY, hero.y); }
check("ジャンプして着地する", maxY > 0.8 && hero.y === 0);
// 箱にぶつかると通り抜けない
hero.x = 0; hero.z = 2.6; hero.y = 0;
const block1 = rush.objects.find((o) => o.name === "block2");
hero.x = block1.x; hero.z = block1.z + 1.4;
for (let i = 0; i < 30; i++) rush.step({ up: true });
check("箱を通り抜けない", hero.z > block1.z + 0.8);
// 敵に触れるとライフが減ってスタートに戻る
const enemy1 = rush.objects.find((o) => o.name === "enemy1");
hero.x = enemy1.x; hero.z = enemy1.z; hero.y = 0;
for (let i = 0; i < 130 && rush.getVar("lives") === 3; i++) rush.step({});
check("敵に触れるとライフが減る", rush.getVar("lives") === 2);
// 全部集めるとクリア（敵は遠くへどけて確認する）
for (const n of ["enemy1", "enemy2", "enemy3"]) {
  const e = rush.objects.find((o) => o.name === n);
  e.x = 4.4; e.z = -4.4;
}
for (let i = 1; i <= 10; i++) {
  const c = rush.objects.find((o) => o.name === "coin" + i);
  if (c.visible) { hero.x = c.x; hero.z = c.z; hero.y = 0; rush.step({}); }
}
check("コイン10枚でクリアになる",
  rush.getScore() === 10 && rush.getVar("state") === 1 &&
  rush.getVar("message").includes("クリア"));
// スペースでもう一度
rush.step({});
rush.step({ space: true });
check("クリア後にスペースで最初から遊べる",
  rush.getVar("state") === 0 && rush.getScore() === 0 && rush.getVar("lives") === 3 &&
  rush.objects.filter((o) => o.name.startsWith("coin") && o.visible).length === 10);
// 放っておくとゲームオーバーになる（敵に捕まるか時間切れ）
let idleFrames = 0;
while (rush.getVar("state") === 0 && idleFrames < 3000) { rush.step({}); idleFrames++; }
check("放っておくとゲームオーバーになる",
  rush.getVar("state") === 2 && rush.getVar("message").includes("ゲームオーバー"));
// .ghub に書き出して読み戻しても遊べる
const rushBack = await runtime.importProject(await runtime.exportProject(rushProject));
const rush2 = runtime.createGame(rushBack, {});
for (let i = 0; i < 30; i++) rush2.step({ up: true });
check("見本ゲームを.ghubで往復しても遊べる",
  rushBack.scene.kind === "3d" && rushBack.objects.length === 25 && rush2.getScore() >= 1);

// 11. 一人称: 移動・走る・ジャンプ・壁
function fpsObjects() {
  return [
    { id: "p", name: "player", asset: "sample-hero.glb", role: "player", x: 0, y: 0, z: 8, w: 1, h: 1.78, d: 1, scale: 1, rotY: 180, visible: true },
    { id: "b1", name: "bot1", asset: "sample-enemy.glb", role: "bot", x: 0, y: 0, z: -2, w: 1, h: 1.78, d: 1, scale: 1, rotY: 0, visible: true, maxHp: 100 },
    { id: "w1", name: "wall1", asset: "sample-wall.glb", role: "wall", x: 0, y: 0, z: 4, w: 8, h: 2.6, d: 0.7, scale: 8, rotY: 0, visible: true, fitBox: true },
  ];
}
{
  const objs = fpsObjects();
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13 });
  check("一人称の向き（北を向く）", Math.abs(arena.lookDir()[2] + 1) < 0.001);
  for (let i = 0; i < 180; i++) arena.step({ forward: true }, 1 / 60);
  check("壁を通り抜けない", objs[0].z > 4.6 && objs[0].z < 5.2);
  const zWalk = objs[0].z;
  objs[0].x = 8; objs[0].z = 8;
  for (let i = 0; i < 60; i++) arena.step({ forward: true }, 1 / 60);
  const walked = 8 - objs[0].z;
  objs[0].z = 8;
  for (let i = 0; i < 60; i++) arena.step({ forward: true, run: true }, 1 / 60);
  check("走ると速い", 8 - objs[0].z > walked + 1);
  let maxY = 0;
  for (let i = 0; i < 90; i++) { arena.step({ jump: i < 2 }, 1 / 60); maxY = Math.max(maxY, objs[0].y); }
  check("ジャンプして着地する（FPS）", maxY > 0.9 && objs[0].y === 0);
}

// 12. 撃つ: 壁が弾を止める / 当たる / 倒れる / リスポーン / リロード
{
  const objs = fpsObjects();
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13 });
  arena.step({ fire: true }, 1 / 60);
  check("壁の向こうのボットには当たらない", objs[1].hp === 100 && arena.state.ammo === 29);
  objs[0].z = 2; // 壁の向こう側へ
  for (let i = 0; i < 20 && objs[1].hp === 100; i++) {
    arena.state.fireCooldown = 0;
    arena.step({ fire: true }, 1 / 60);
  }
  check("撃つとボットの体力が減る", objs[1].hp < 100);
  for (let i = 0; i < 40 && arena.state.kills === 0; i++) {
    arena.state.fireCooldown = 0;
    arena.step({ fire: true }, 1 / 60);
  }
  check("ボットを倒すとキルが増えて消える",
    arena.state.kills === 1 && objs[1].visible === false);
  for (let i = 0; i < 60 * 4; i++) arena.step({}, 1 / 60);
  check("ボットがリスポーンする", objs[1].visible === true && objs[1].hp === 100);
  arena.state.ammo = 3;
  arena.step({ reload: true }, 1 / 60);
  for (let i = 0; i < 120; i++) arena.step({}, 1 / 60);
  check("リロードで弾が満タンになる", arena.state.ammo === arena.state.magSize);
}

// 13. ボットが撃ってきて、倒されるとリスポーンする
{
  const objs = fpsObjects().filter((o) => o.role !== "wall");
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13 });
  let hurt = false;
  for (let i = 0; i < 60 * 6 && !hurt; i++) {
    arena.step({}, 1 / 60);
    hurt = arena.state.hp < 100;
  }
  check("ボットが撃ってきて体力が減る", hurt);
  arena.damagePlayer(999, "ボット");
  check("倒れるとデスが増える", arena.state.alive === false && arena.state.deaths === 1);
  for (let i = 0; i < 60 * 3; i++) arena.step({}, 1 / 60);
  check("プレイヤーがリスポーンする",
    arena.state.alive === true && arena.state.hp > 0 && objs[0].z === 8);
}

// 14. 見本「FPSアリーナ」が遊べて、.ghubで往復できる
const fpsProject = sampleFps.makeProject(glb);
check("FPS見本は一人称で、壁とボットが揃っている",
  fpsProject.scene.mode === "fps" &&
  fpsProject.objects.filter((o) => o.role === "wall").length >= 20 &&
  fpsProject.objects.filter((o) => o.role === "bot").length === 4 &&
  fpsProject.assets["sample-wall.glb"]);
check("壁のGLBも読める", glb.buildModel(fpsProject.assets["sample-wall.glb"].data).bounds.maxDim > 0.9);
{
  const g = runtime.createGame(fpsProject, { random: () => 0.5 });
  check("FPS見本が一人称で始まる", g.isFPS() && g.arena.state.hp === 100);
  const z0 = g.arena.player.z;
  for (let i = 0; i < 60; i++) g.step({ up: true }, {});
  check("FPS見本で前へ進める", g.arena.player.z < z0 - 2);
  g.step({}, { fire: true });
  check("FPS見本で撃てる", g.arena.state.ammo === 29);
  const backFps = await runtime.importProject(await runtime.exportProject(fpsProject));
  check("FPS見本を.ghubで往復しても役割と一人称が保たれる",
    backFps.scene.mode === "fps" &&
    backFps.objects.filter((o) => o.role === "bot").length === 4 &&
    runtime.createGame(backFps, {}).isFPS());
}

// 15. スクリプトから役割を付けられる（見本だけの特別仕様ではない）
{
  const proj = {
    name: "自作FPS", scene: { kind: "3d", width: 640, height: 400 },
    assets: {},
    objects: fpsObjects().map((o) => ({ ...o, role: undefined })),
    script: [
      'player = load("player")', 'bot = load("bot1")', 'wall = load("wall1")',
      "firstPerson(player)", "makeBot(bot)", "makeWall(wall)",
    ].join("\n"),
  };
  const g = runtime.createGame(proj, { random: () => 0.5 });
  check("firstPerson/makeBot/makeWallで一人称になる",
    g.isFPS() && g.arena.bots.length === 1 && g.arena.walls.length === 1);
}

// 16. 通信の芯: ホスト中継・状態・ダメージ・招待リンク（偽の配線で確認）
{
  const ends = {};
  const makeTransport = (id) => ({
    send: (to, msg) => { if (ends[to]) ends[to].receive(msg.from, JSON.parse(JSON.stringify(msg))); },
    broadcast: (msg, except) => {
      Object.keys(ends).forEach((k) => {
        if (k !== id && k !== except) ends[k].receive(msg.from, JSON.parse(JSON.stringify(msg)));
      });
    },
    close: () => {},
  });
  const got = { host: [], g1: [], g2: [] };
  const joins = { host: [], g1: [], g2: [] };
  const mk = (role, id) => {
    const s = net.createSession({
      role, id, name: id, transport: makeTransport(id),
      onPeerJoin: (pid) => joins[id].push(pid),
      onMessage: (from, type, data) => got[id].push({ from, type, data }),
    });
    ends[id] = s;
    return s;
  };
  const host = mk("host", "host"), g1 = mk("guest", "g1"), g2 = mk("guest", "g2");
  g1.hello(); g2.hello(); host.hello();
  check("部屋に入ると全員が全員を知る",
    host.peerCount() === 2 && g1.peerCount() === 2 && g2.peerCount() === 2);
  g1.sendState({ player: { x: 1, y: 0, z: 2 } });
  check("ゲストの状態がホストと他のゲストに届く（中継）",
    got.host.some((m) => m.type === "state" && m.from === "g1") &&
    got.g2.some((m) => m.type === "state" && m.from === "g1"));
  host.sendState({ player: { x: 9 }, bots: [] });
  check("ホストの状態が全ゲストに届く",
    got.g1.some((m) => m.from === "host") && got.g2.some((m) => m.from === "host"));
  g2.sendDamage({ remoteId: "g1", damage: 34 });
  check("ダメージの知らせが届く",
    got.g1.some((m) => m.type === "damage" && m.data.damage === 34));
  g1.leave();
  check("部屋を出ると相手から消える", host.peerCount() === 1);
  check("招待リンクと部屋コード",
    net.roomFromHash("#room=abc123") === "ABC123" &&
    net.inviteLink("https://example.com/game#old", "abc123") === "https://example.com/game#room=ABC123" &&
    net.normalizeRoomCode(" ab-c123 ") === "ABC123");
}

// 17. 相手の姿とダメージ（通信相手が画面に出て撃ち合える芯）
{
  const objs = fpsObjects().filter((o) => o.role !== "wall");
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13 });
  arena.addRemote("g1", "相手");
  arena.applyRemoteState("g1", { x: 0, y: 0, z: 2, rotY: 0, hp: 100, visible: true });
  const remote = objs.find((o) => o.role === "remote");
  check("相手が置いたものとして出る", !!remote && remote.z === 2);
  let netDmg = null;
  arena.step({ fire: true }, 1 / 60);
  arena.drainEvents().forEach((e) => { if (e.type === "netDamage") netDmg = e; });
  check("相手に当てるとダメージの知らせが出る",
    !!netDmg && netDmg.remoteId === "g1" && netDmg.damage > 0);
  arena.applyNetDamage(40, "相手");
  check("相手の弾で体力が減る", arena.state.hp === 60);
  arena.removeRemote("g1");
  check("相手が抜けると姿が消える", !objs.some((o) => o.role === "remote"));
  // ゲスト側はボットを計算せず、ホストの写しを受ける
  arena.setMode("guest");
  arena.applyBotSnapshot([{ id: "b1", x: 5, y: 0, z: 5, rotY: 90, hp: 42, visible: true }]);
  check("ホストのボット状態を写せる", objs[1].x === 5 && objs[1].hp === 42);
}


// .ghub パッケージ（第4版バイナリ）と変換
{
  const pkgBytes = await runtime.exportProject(project);
  const info = convert.packageInfo(pkgBytes);
  check(".ghub第4版に目録が付く",
    info.version === 4 && info.kind === "ghub-game" &&
    info.manifest.scenes.length >= 1 && info.manifest.assets.length >= 1 &&
    info.manifest.scripts.length === 1);
  check("目録だけ読める（タイトル・サムネイル情報つき）",
    info.manifest.title === "コイン集め" && info.manifest.thumbnail === null &&
    info.chunks[0].type === "MANI" && info.chunks.some((c) => c.type === "SCPT"));
  // 古い形式（版2・目録なし）も読める
  const v2 = JSON.stringify({ format: "ghub", version: 2, name: "旧", scene: { kind: "2d", width: 640, height: 400 }, objects: [], script: "", assets: {} });
  check("版2の.ghubも読める", runtime.deserializeProject(v2).name === "旧");
  check("版2の目録も作れる", convert.packageInfo(v2).version === 2);

  // HTMLゲーム（フォルダ一式）を変換して、遊べる1枚HTMLに組み立てられる
  const htmlText = await convert.htmlToGhub({
    name: "ミニゲーム",
    files: {
      "mygame/index.html": '<html><head><link rel="stylesheet" href="style.css"></head>' +
        '<body><img src="img/hero.png"><script src="game.js"></script></body></html>',
      "mygame/style.css": "body{background:#000}",
      "mygame/game.js": "window.__played = true;",
      "mygame/img/hero.png": "data:image/png;base64,AAAA",
    },
  });
  const webProject = await runtime.importProject(htmlText);
  check("HTML変換でWebプロジェクトになる",
    webProject.name === "ミニゲーム" && webProject.scene.mode === "web" &&
    webProject.web.entry === "index.html");
  const playable = convert.buildPlayableHtml(webProject.web);
  check("変換した.ghubが遊べる1枚HTMLになる",
    playable.includes("window.__played = true") && playable.includes("background:#000") &&
    playable.includes("data:image/png;base64,AAAA") && !playable.includes('src="game.js"'));
  check("Webパッケージの目録が読める",
    convert.packageInfo(htmlText).manifest.files.length === 4);
  // 書き出し直しても保たれる
  const webBack = await runtime.importProject(await runtime.exportProject(webProject));
  check("Webパッケージを書き出し直しても保たれる",
    webBack.web.entry === "index.html" && !!webBack.web.files["game.js"]);

  // PlayCanvasの書き出しは種類を見分ける
  const pcText = await convert.htmlToGhub({
    files: {
      "index.html": "<html><body><script src='playcanvas-stable.min.js'></script>" +
        "<script src='__settings__.js'></script></body></html>",
      "playcanvas-stable.min.js": "/* engine */",
      "__settings__.js": "var SETTINGS = {};",
    },
  });
  check("PlayCanvas書き出しを見分ける",
    convert.packageInfo(pcText).kind === "playcanvas-game");
  check("PlayCanvas変換も遊べる形になる",
    convert.buildPlayableHtml((await runtime.importProject(pcText)).web).includes("var SETTINGS"));

  // Godotはできないと正直に出す
  let godotError = "";
  try {
    await convert.htmlToGhub({ files: { "index.html": "<html></html>", "game.pck": "data:application/octet-stream;base64,AAAA" } });
  } catch (e) { godotError = e.message; }
  check("Godot変換はできないと出る", godotError.includes("Godot") && godotError.includes("まだ変換できません"));
  // HTMLが無いものも正直に出す
  let noHtmlError = "";
  try { await convert.htmlToGhub({ files: { "game.js": "1" } }); } catch (e) { noHtmlError = e.message; }
  check("HTMLが無いと変換できないと出る", noHtmlError.includes("HTMLファイルが見つかりません"));
}

// 15. エンジン標準: 武器2種・ADS・切替・スナイパーの単発
{
  const objs = fpsObjects().filter((o) => o.role !== "wall");
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13 });
  check("武器はライフルとスナイパーの2種",
    fps.WEAPONS.length === 2 && arena.state.weaponName === "ライフル" && arena.state.magSize === 30);
  for (let i = 0; i < 30; i++) arena.step({ ads: true }, 1 / 60);
  check("右クリックADSで覗き込みが進む", arena.state.ads > 0.9);
  arena.step({ weapon2: true }, 1 / 60);
  for (let i = 0; i < 30; i++) arena.step({}, 1 / 60);
  check("2キーでスナイパーに切り替わる",
    arena.state.weaponName === "スナイパー" && arena.state.magSize === 5 && arena.state.ammo === 5);
  // スナイパーは押しっぱなしで連射しない
  arena.step({ fire: true }, 1 / 60);
  const afterOne = arena.state.ammo;
  for (let i = 0; i < 90; i++) arena.step({ fire: true }, 1 / 60);
  check("スナイパーは単発（押しっぱなしで連射しない）", afterOne === 4 && arena.state.ammo === 4);
  arena.step({ weapon1: true }, 1 / 60);
  for (let i = 0; i < 30; i++) arena.step({}, 1 / 60);
  check("1キーでライフルに戻る", arena.state.weaponName === "ライフル");
}

// 16. エンジン標準: チーム（味方を撃たない・味方ボットが敵と戦う・勝敗）
{
  const objs = [
    { id: "p", name: "あなた", asset: "sample-hero.glb", role: "player", team: "blue", x: 0, y: 0, z: 8, w: 1, h: 1.78, d: 1, scale: 1, rotY: 180, visible: true },
    { id: "ally", name: "味方", asset: "sample-ally.glb", role: "bot", team: "blue", x: 0, y: 0, z: 4, w: 1, h: 1.78, d: 1, scale: 1, rotY: 180, visible: true, maxHp: 100 },
    { id: "foe", name: "敵", asset: "sample-enemy.glb", role: "bot", team: "red", x: 6, y: 0, z: -4, w: 1, h: 1.78, d: 1, scale: 1, rotY: 0, visible: true, maxHp: 30, difficulty: "easy" },
  ];
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13, winScore: 1 });
  arena.step({ fire: true }, 1 / 60); // 正面の味方を撃つ
  check("味方は撃っても当たらない", objs[1].hp === 100);
  let guard = 0;
  while (!arena.state.matchOver && guard++ < 60 * 30) arena.step({}, 1 / 60);
  check("味方ボットが敵と戦って勝敗が付く",
    arena.state.matchOver && arena.state.winner === "blue" && arena.state.teamScore.blue >= 1);
  arena.step({ restart: true }, 1 / 60);
  check("勝敗のあとEnterで再試合できる",
    !arena.state.matchOver && arena.state.teamScore.blue === 0 && objs[2].hp === 30);
}

// 17. エンジン標準: 斜め壁の当たり・坂を登る・スポーン地点
{
  const diag = { id: "d", name: "diag", asset: "sample-wall.glb", role: "wall", x: 0, y: 0, z: 0, w: 8, h: 3, d: 0.7, scale: 8, rotY: 45, visible: true, fitBox: true };
  // 斜め壁の面に垂直な光線は当たる、壁の端の外は当たらない
  const hitT = fps.rayWall([-4, 1.5, 4], [Math.SQRT1_2, 0, -Math.SQRT1_2], diag);
  const missT = fps.rayWall([-4, 1.5, 12], [Math.SQRT1_2, 0, -Math.SQRT1_2], diag);
  check("斜め壁に光線が向き通り当たる", hitT < 10 && missT === Infinity);

  const objs = [
    { id: "p", name: "あなた", asset: "sample-hero.glb", role: "player", team: "blue", x: 0, y: 0, z: 7, w: 1, h: 1.78, d: 1, scale: 1, rotY: 180, visible: true },
    { id: "r", name: "ramp", asset: "sample-ramp.glb", role: "wall", shape: "ramp", x: 0, y: 0, z: 0, w: 3, h: 2.6, d: 7, scale: 7, rotY: 0, visible: true, fitBox: true },
    { id: "deck", name: "deck", asset: "sample-wall.glb", role: "wall", x: 0, y: 2.6, z: -6, w: 6, h: 0.35, d: 5, scale: 6, rotY: 0, visible: true, fitBox: true },
    { id: "sp", name: "spawn", asset: "sample-spawn.glb", role: "spawn", team: "blue", x: -8, y: 0, z: 9, w: 1.4, h: 0.6, d: 1.4, scale: 1.4, rotY: 180, visible: true },
  ];
  const arena = fps.createArena(objs, { random: () => 0.5, bounds: 13 });
  let maxY = 0;
  for (let i = 0; i < 60 * 4; i++) {
    arena.step({ forward: true, run: true }, 1 / 60);
    maxY = Math.max(maxY, objs[0].y);
  }
  check("坂を登って高台に立てる", maxY > 2.4 && objs[0].z < -3);
  arena.damagePlayer(999, "敵");
  for (let i = 0; i < 60 * 3; i++) arena.step({}, 1 / 60);
  check("スポーン地点からリスポーンする",
    arena.state.alive && objs[0].x === -8 && objs[0].z === 9);
}

// 18. エンジン標準: ボットの遮蔽移動と難易度
{
  const objs = [
    { id: "p", name: "あなた", asset: "sample-hero.glb", role: "player", team: "blue", x: 0, y: 0, z: 10, w: 1, h: 1.78, d: 1, scale: 1, rotY: 180, visible: true },
    { id: "b", name: "敵", asset: "sample-enemy.glb", role: "bot", team: "red", x: 0, y: 0, z: -6, w: 1, h: 1.78, d: 1, scale: 1, rotY: 0, visible: true, maxHp: 100, difficulty: "hard" },
    { id: "w", name: "wall", asset: "sample-wall.glb", role: "wall", x: 2.5, y: 0, z: -8.5, w: 5, h: 2.6, d: 0.7, scale: 5, rotY: 0, visible: true, fitBox: true },
  ];
  const arena = fps.createArena(objs, { random: () => 0.1, bounds: 13 });
  check("難易度がボットに付く", objs[1].difficulty === "hard" && !!fps.DIFFICULTY.hard);
  // 撃たれたボットは遮蔽へ動く
  objs[1].hp = 40;
  let sawCover = false;
  for (let i = 0; i < 180; i++) {
    arena.step({}, 1 / 60);
    // aiStateは内部状態なので、壁の裏へ近づいたかで見る
    if (objs[1].z < -7.5) sawCover = true;
  }
  check("撃たれたボットが遮蔽へ動く", sawCover);
}

// 19. 見本「CO2デモ」がチーム戦として遊べて、.ghubで往復できる
{
  const co2Project = sampleCo2.makeProject(glb);
  const blue = co2Project.objects.filter((o) => o.team === "blue" && o.role === "bot").length;
  const red = co2Project.objects.filter((o) => o.team === "red" && o.role === "bot").length;
  check("CO2デモは5対5・15キル先取・広いマップ",
    co2Project.scene.mode === "fps" && co2Project.scene.winScore === 15 &&
    co2Project.scene.bounds > 20 && blue === 4 && red === 5 &&
    co2Project.objects.filter((o) => o.role === "spawn").length === 8 &&
    co2Project.objects.filter((o) => o.shape === "ramp").length >= 4);
  check("坂とスポーンと味方のGLBも読める",
    glb.buildModel(co2Project.assets["sample-ramp.glb"].data).bounds.maxDim > 0.9 &&
    glb.buildModel(co2Project.assets["sample-spawn.glb"].data).bounds.maxDim > 0.9 &&
    glb.buildModel(co2Project.assets["sample-ally.glb"].data).bounds.maxDim > 1.5);
  const g = runtime.createGame(co2Project, { random: Math.random });
  check("CO2デモが青チームで始まる", g.isFPS() && g.arena.state.team === "blue");
  for (let i = 0; i < 60 * 20; i++) {
    g.step({ up: true, run: true }, { dt: 1 / 60, yaw: 0, pitch: 0 });
  }
  const totalKills = g.arena.state.teamScore.blue + g.arena.state.teamScore.red;
  check("CO2デモでチーム戦が進む（キルが発生する）", totalKills >= 1);
  const back = await runtime.importProject(await runtime.exportProject(co2Project));
  check("CO2デモを.ghubで往復しても勝敗と広さと坂が保たれる",
    back.scene.winScore === 15 && back.scene.bounds === co2Project.scene.bounds &&
    back.objects.filter((o) => o.shape === "ramp").length >= 4 &&
    runtime.createGame(back, {}).isFPS());
}


// 20. .ghub 第4版バイナリの細部（素材の生バイナリ・破損検出・旧版・圧縮）
{
  // 素材はbase64文字列でなく生バイナリで入り、読み戻すとバイト一致する
  const pngBytes = new Uint8Array(512);
  for (let i = 0; i < pngBytes.length; i++) pngBytes[i] = (i * 37 + 11) % 256;
  pngBytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  const binProject = {
    name: "素材テスト",
    scene: { kind: "2d", width: 640, height: 400 },
    assets: { "hero.png": { type: "image", data: pack.makeDataUrl("image/png", pngBytes) } },
    objects: [{ id: "p1", name: "player", asset: "hero.png", x: 0, y: 0, w: 48, h: 48, visible: true }],
    script: "score = 0\nplayer = load(\"hero.png\")\n",
    thumbnail: pack.makeDataUrl("image/png", pngBytes),
  };
  const binBytes = await runtime.exportProject(binProject);
  const binInfo = convert.packageInfo(binBytes);
  check("目録にサムネイル情報が付く",
    binInfo.manifest.thumbnail && binInfo.manifest.thumbnail.mime === "image/png" &&
    binInfo.chunks.some((c) => c.type === "THMB"));
  check("素材チャンクは生バイナリ（base64で膨らまない）",
    binInfo.chunks.find((c) => c.type === "ASST").rawLength === pngBytes.length);
  const binBack = await runtime.importProject(binBytes);
  const backPng = pack.parseDataUrl(binBack.assets["hero.png"].data).bytes;
  check("素材がバイト一致で読み戻せる",
    backPng.length === pngBytes.length && backPng.every((b, i) => b === pngBytes[i]));
  check("サムネイルも読み戻せる", !!binBack.thumbnail);

  // 変換済みスクリプトが実行に使われ、ソースを直すと変換し直す
  check("変換済みスクリプトが入って実行できる",
    !!binBack.compiledScript && runtime.createGame(binBack, {}).getScore() === 0);
  const edited = { ...binBack, script: "score = 7\n" };
  check("ソースを直したら変換し直して実行する",
    runtime.createGame(edited, {}).getScore() === 7);

  // 壊れたファイル・改変は検証値で検出してエラーになる
  const broken = new Uint8Array(binBytes);
  const scen = binInfo.chunks.find((c) => c.type === "SCEN");
  broken[scen.offset + 2] ^= 0xff;
  let brokenError = "";
  try { await runtime.importProject(broken); } catch (e) { brokenError = e.message; }
  check("中身を改変すると検出できる（検証値か展開失敗）",
    brokenError.includes("検証値") || brokenError.includes("壊れているか改変"));
  let truncError = "";
  try { await runtime.importProject(binBytes.subarray(0, binBytes.length - 40)); }
  catch (e) { truncError = e.message; }
  check("途中で切れたファイルはエラーになる", truncError.length > 0);
  let magicError = "";
  try { await runtime.importProject(new TextEncoder().encode("{\"format\":\"nope\"}")); }
  catch (e) { magicError = e.message; }
  check(".ghubでないものはエラーになる", magicError.includes(".ghub"));

  // 第1版（目録なし・種類なし）JSONも読める
  const v1 = JSON.stringify({ format: "ghub", version: 1, name: "最古", scene: { width: 640, height: 400 }, objects: [], script: "", assets: {} });
  check("第1版の.ghubも読める", (await runtime.importProject(v1)).name === "最古");

  // 繰り返しの多いシーンは圧縮され、旧JSONより小さい
  const manyObjects = [];
  for (let i = 0; i < 200; i++) {
    manyObjects.push({ id: "o" + i, name: "coin", asset: "hero.png", x: i * 3, y: 100, w: 40, h: 40, visible: true });
  }
  const bigProject = { ...binProject, objects: manyObjects, thumbnail: null };
  const bigBytes = await runtime.exportProject(bigProject);
  const bigInfo = convert.packageInfo(bigBytes);
  check("シーンは圧縮されて旧JSONより小さい",
    bigInfo.chunks.find((c) => c.type === "SCEN").compression === 1 &&
    bigBytes.length < runtime.serializeProject(bigProject).length);

  // 変換ゲームのバイナリファイルも生バイナリのチャンクで入る
  const webBytes = await convert.htmlToGhub({
    name: "素材入り",
    files: {
      "index.html": '<html><body><img src="img/hero.png"></body></html>',
      "img/hero.png": pngBytes,
    },
  });
  const webInfo = convert.packageInfo(webBytes);
  check("変換ゲームの画像は生バイナリのチャンク",
    webInfo.chunks.find((c) => c.type === "WEBF" && c.name === "img/hero.png").rawLength === pngBytes.length);
  const webBack2 = await runtime.importProject(webBytes);
  const webPng = pack.parseDataUrl(webBack2.web.files["img/hero.png"]).bytes;
  check("変換ゲームの画像がバイト一致で戻る",
    webPng.length === pngBytes.length && webPng.every((b, i) => b === pngBytes[i]));
  check("変換ゲームが遊べる1枚HTMLになる（画像埋め込み）",
    convert.buildPlayableHtml(webBack2.web).includes("data:image/png;base64,"));
}


// 変換ツール（converter.html / convert-cli.mjs が使う部品）: zip展開と種類の見分け
{
  const zlib = await import("node:zlib");
  // テスト用のzipを作る（method: 0=無圧縮 / 8=deflate / それ以外は中身そのまま入れて断られるか見る）
  function makeZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, data, method = 8] of entries) {
      const raw = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
      const stored = method === 8 ? zlib.deflateRawSync(raw) : raw;
      const nameBuf = Buffer.from(name, "utf8");
      const crc = pack.crc32(new Uint8Array(raw));
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x800, 6); // 名前はUTF-8
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(stored.length, 18);
      local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      locals.push(local, nameBuf, stored);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x800, 8);
      central.writeUInt16LE(method, 10);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(stored.length, 20);
      central.writeUInt32LE(raw.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      centrals.push(central, nameBuf);
      offset += 30 + nameBuf.length + stored.length;
    }
    const cd = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
  }
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);

  // 単一HTML: 名前は <title> から、変換して読み戻すと中身一致
  const singleHtml = "<html><head><title>ひとりゲーム</title></head><body><script>window.__x=1</script></body></html>";
  const singleInfo = convert.describeFiles({ "game.html": singleHtml });
  check("単一HTMLの説明（名前はタイトル・種類・数）",
    singleInfo.name === "ひとりゲーム" && singleInfo.kind === "html-game" && singleInfo.fileCount === 1);
  const singleBack = await runtime.importProject(
    await convert.htmlToGhub({ files: { "game.html": singleHtml } }));
  check("単一HTML変換を読み戻すと中身一致",
    singleBack.name === "ひとりゲーム" && singleBack.web.files["game.html"] === singleHtml);

  // フォルダ: 共通の頭を外して数える
  const folderInfo = convert.describeFiles({
    "mygame/index.html": "<html></html>", "mygame/game.js": "1", "mygame/img/a.png": png,
  }, { name: "mygame" });
  check("フォルダの説明（入口・数・合計）",
    folderInfo.entry === "index.html" && folderInfo.fileCount === 3 && folderInfo.totalBytes > png.length);

  // PlayCanvas書き出しのzip（deflate＋無圧縮の画像）→ 変換 → 読み戻して一致
  const pcZip = makeZip([
    ["pcgame/index.html", "<html><body><script src='playcanvas-stable.min.js'></script>" +
      "<script src='__settings__.js'></script><img src='img/a.png'></body></html>", 8],
    ["pcgame/playcanvas-stable.min.js", "/* engine */".repeat(50), 8],
    ["pcgame/__settings__.js", "var SETTINGS = { a: 1 };", 8],
    ["pcgame/img/a.png", png, 0],
  ]);
  const pcUnzipped = await convert.unzip(pcZip);
  check("zipを展開できる（deflateと無圧縮、画像は生バイト）",
    pcUnzipped["pcgame/__settings__.js"] === "var SETTINGS = { a: 1 };" &&
    pcUnzipped["pcgame/img/a.png"] instanceof Uint8Array &&
    pcUnzipped["pcgame/img/a.png"].every((b, i) => b === png[i]));
  const pcGhub = await convert.zipToGhub(pcZip, { name: "pcgame" });
  const pcBack = await runtime.importProject(pcGhub);
  check("PlayCanvasのzip変換を読み戻すと中身一致",
    convert.packageInfo(pcGhub).kind === "playcanvas-game" &&
    pcBack.web.files["__settings__.js"] === "var SETTINGS = { a: 1 };" &&
    pack.parseDataUrl(pcBack.web.files["img/a.png"]).bytes.every((b, i) => b === png[i]) &&
    convert.buildPlayableHtml(pcBack.web).includes("var SETTINGS"));

  // 対応していない圧縮方式・壊れたzip・zipでないものは正直に断る
  let methodError = "";
  try { await convert.unzip(makeZip([["index.html", "<html></html>", 12]])); }
  catch (e) { methodError = e.message; }
  check("bzip2のzipは理由を出して断る", methodError.includes("bzip2") && methodError.includes("展開できません"));
  const broken = makeZip([["index.html", "<html>hello</html>", 0]]);
  broken[40] ^= 0xff; // 本体の文字を1バイト壊す
  let brokenError = "";
  try { await convert.unzip(broken); } catch (e) { brokenError = e.message; }
  check("壊れたzipは検証値で検出する", brokenError.includes("壊れています"));
  let notZipError = "";
  try { await convert.unzip(new Uint8Array([1, 2, 3])); } catch (e) { notZipError = e.message; }
  check("zipでないものは読めないと出る", notZipError.includes("zipファイルとして読めません"));

  // Godot風・Unity風は検出して理由付きで断る（zipでもフォルダでも）
  let godotZipError = "";
  try {
    await convert.zipToGhub(makeZip([
      ["index.html", "<html><title>Godot Engine</title></html>"],
      ["index.pck", png, 0], ["index.wasm", png, 0],
    ]));
  } catch (e) { godotZipError = e.message; }
  check("Godot風zipは理由を出して断る", godotZipError.includes("Godot") && godotZipError.includes("まだ変換できません"));
  const unityFiles = {
    "index.html": "<html><script>createUnityInstance(canvas, {})</script></html>",
    "Build/game.loader.js": "x", "Build/game.framework.js": "x",
    "Build/game.data": png, "Build/game.wasm": png,
  };
  check("Unity風を見分ける", convert.detectKind(unityFiles) === "unity" &&
    convert.describeFiles(unityFiles).kindLabel === "UnityのWeb書き出し");
  let unityError = "";
  try { await convert.htmlToGhub({ files: unityFiles }); } catch (e) { unityError = e.message; }
  check("Unity風は理由を出して断る", unityError.includes("Unity") && unityError.includes("変換できません"));

  // コマンド版: 単一HTML・フォルダ・zip・Godot拒否・使い方
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-convert-"));
  const cli = new URL("./convert-cli.mjs", import.meta.url).pathname;
  const runCli = (args) => {
    try {
      return { code: 0, out: execFileSync("node", [cli, ...args], { encoding: "utf8", cwd: tmp }) };
    } catch (e) {
      return { code: e.status, out: (e.stdout || "") + (e.stderr || "") };
    }
  };
  fs.writeFileSync(path.join(tmp, "solo.html"), singleHtml);
  const cliSingle = runCli(["solo.html", "solo.ghub"]);
  check("コマンド版: 単一HTMLを変換できる",
    cliSingle.code === 0 && cliSingle.out.includes("ひとりゲーム") &&
    convert.packageInfo(new Uint8Array(fs.readFileSync(path.join(tmp, "solo.ghub")))).kind === "html-game");
  fs.mkdirSync(path.join(tmp, "foldergame", "img"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "foldergame", "index.html"),
    "<html><body><script src='game.js'></script></body></html>");
  fs.writeFileSync(path.join(tmp, "foldergame", "game.js"), "window.__y = 2;");
  fs.writeFileSync(path.join(tmp, "foldergame", "img", "a.png"), png);
  const cliFolder = runCli(["foldergame"]);
  check("コマンド版: フォルダを変換できる（出力名はフォルダ名）",
    cliFolder.code === 0 && cliFolder.out.includes("ファイル数: 3") &&
    fs.existsSync(path.join(tmp, "foldergame.ghub")));
  fs.writeFileSync(path.join(tmp, "pcgame.zip"), pcZip);
  const cliZip = runCli(["pcgame.zip", "pc.ghub"]);
  check("コマンド版: PlayCanvasのzipを変換できる",
    cliZip.code === 0 && cliZip.out.includes("PlayCanvasの書き出し") &&
    convert.packageInfo(new Uint8Array(fs.readFileSync(path.join(tmp, "pc.ghub")))).kind === "playcanvas-game");
  fs.mkdirSync(path.join(tmp, "godotgame"));
  fs.writeFileSync(path.join(tmp, "godotgame", "index.html"), "<html></html>");
  fs.writeFileSync(path.join(tmp, "godotgame", "index.pck"), png);
  const cliGodot = runCli(["godotgame"]);
  check("コマンド版: Godot風は終了コード1で理由を出す",
    cliGodot.code === 1 && cliGodot.out.includes("Godot"));
  const cliUsage = runCli([]);
  check("コマンド版: 引数なしは終了コード2で使い方を出す",
    cliUsage.code === 2 && cliUsage.out.includes("使い方"));
  fs.rmSync(tmp, { recursive: true, force: true });
}


// 黒画面対策とFPSタッチボタンの出し分け（実機で真っ黒＋武器ボタン漏れ）
{
  const pc3d = require("./pc3d.js");
  const fs2 = require("node:fs");
  // resizePlan: 大きさが取れない・同じ大きさでは何もしない（canvas消去を避ける）
  check("resizePlan: 大きさ0では何もしない",
    pc3d.resizePlan(0, 400, 2, 0, 0) === null && pc3d.resizePlan(640, 0, 2, 0, 0) === null);
  check("resizePlan: 前回と同じ大きさでは何もしない",
    pc3d.resizePlan(640, 400, 1, 640, 400) === null);
  const plan = pc3d.resizePlan(1000, 600, 2, 0, 0);
  check("resizePlan: バッファは最大1.5倍まで（弱いPCで大きくしすぎない）",
    plan.w === 1500 && plan.h === 900);
  const plan1 = pc3d.resizePlan(1000, 600, 1, 0, 0);
  check("resizePlan: 等倍ではそのまま", plan1.w === 1000 && plan1.h === 600);

  const pc3dSrc = fs2.readFileSync("./pc3d.js", "utf8");
  check("黒画面対策: 例外・コンテキスト喪失・無描画・真っ黒フレームを理由付きで知らせる",
    pc3dSrc.includes("webglcontextlost") &&
    pc3dSrc.includes("devicelost") &&
    pc3dSrc.includes("3D描画が始まっていません") &&
    pc3dSrc.includes("3D画面が真っ黒のままです") &&
    pc3dSrc.includes("hooks.onError(msg, true)"));

  const html = fs2.readFileSync("./index.html", "utf8");
  check("FPSボタンは一人称のときだけ出す（武器/覗く/R/撃つ）",
    html.includes('data-key="weaponNext" class="fps-only"') &&
    html.includes('data-key="ads" class="fps-only"') &&
    html.includes('data-key="reload" class="fps-only"') &&
    html.includes('data-key="fire" class="fire fps-only"') &&
    html.includes("#touch button.fps-only { display: none; }") &&
    html.includes("body.fps-playing #touch button.fps-only { display: block; }"));
  check("移動とジャンプのボタンはFPS以外でも出る",
    html.includes('<button data-key="left">') &&
    html.includes('<button data-key="space" class="jump">'));
  check("致命的エラーは理由を画面中央のオーバーレイに出す",
    html.includes("pcErrorMsg = msg;") &&
    html.includes("overlay.textContent = pcErrorMsg ||"));
  check("index.htmlに新しいpc3dが埋め込まれている",
    html.includes("3D画面が真っ黒のままです") &&
    html.includes("resizePlan"));
}

// 見回しで構造物が動いて見える問題（実機報告）: 再生中の周回中心はプレイヤー
{
  const pc3d = require("./pc3d.js");
  const fs2 = require("node:fs");
  const objs = [
    { name: "wall", role: "wall", x: 5, y: 0, z: -5 },
    { name: "player", x: 2, y: 1, z: 3.6 },
  ];
  const t = pc3d.orbitTarget(objs, true, [0, 0.35, -0.2]);
  check("見回し中心: 再生中はプレイヤー（名前player）",
    t[0] === 2 && Math.abs(t[1] - 1.6) < 1e-9 && t[2] === 3.6);
  const t2 = pc3d.orbitTarget(
    [{ name: "hero", role: "player", x: -3, y: 0, z: 4 },
     { name: "player", x: 9, y: 9, z: 9 }], true, [0, 0, 0]);
  check("見回し中心: role=playerが名前playerより優先",
    t2[0] === -3 && t2[2] === 4);
  check("見回し中心: 編集時は指定の中心のまま（書き換えない）",
    pc3d.orbitTarget(objs, false, [0, 0.35, -0.2])[2] === -0.2);
  check("見回し中心: プレイヤーが居なければ指定の中心",
    pc3d.orbitTarget([{ name: "wall", x: 1, y: 0, z: 1 }], true, [7, 8, 9])[0] === 7);
  // 中心がプレイヤーなら、yawを変えても中心までの距離は一定で、
  // 構造物（壁）の位置はカメラ操作で変わらない
  const cam = { yaw: 0, pitch: 0.56, dist: 9.6 };
  const wallBefore = JSON.stringify(objs[0]);
  let distOk = true;
  for (const yaw of [0, 1.2, 3.1, -2.4]) {
    cam.yaw = yaw;
    const eye = pc3d.orbitEye(cam, t);
    const d = Math.hypot(eye[0] - t[0], eye[1] - t[1], eye[2] - t[2]);
    if (Math.abs(d - 9.6) > 1e-9) distOk = false;
  }
  check("見回し: yawを変えても中心までの距離は一定・構造物は不動",
    distOk && JSON.stringify(objs[0]) === wallBefore);
  const html = fs2.readFileSync("./index.html", "utf8");
  check("index.htmlにプレイヤー中心の見回しが埋め込まれている",
    html.includes("orbitTarget(objects, hooks.playing(), hooks.camera.target)"));
}

// ドラッグ方向の符号（実機報告「ドラッグしようとすると逆に動く」）
{
  const fs2 = require("node:fs");
  const html = fs2.readFileSync("./index.html", "utf8");
  // 物体ドラッグ: 地面座標の右ベクトルは cross(fwd,上)=[-fwd[2],0,fwd[0]]
  check("物体ドラッグ: 右ベクトルの符号が正しい（逆だと左右上下とも逆に動く）",
    html.includes("var right = [-fwd[2], 0, fwd[0]];") &&
    !html.includes("var right = [fwd[2], 0, -fwd[0]];"));
  // 数値確認: yaw0（カメラは+z側から-z向き）で画面右は世界+x、画面下は手前+z
  const fwd = [0, -0.53, -0.85];
  const right = [-fwd[2], 0, fwd[0]];
  const up = [right[1]*fwd[2]-right[2]*fwd[1], right[2]*fwd[0]-right[0]*fwd[2], right[0]*fwd[1]-right[1]*fwd[0]];
  check("物体ドラッグ: 画面右→世界+x、画面下（-up）→手前+z",
    right[0] > 0 && -up[2] > 0);
  // エディタのオービット: 掴んで回す形（ドラッグ右で手前の景色が右へ、
  // ドラッグ下で景色が下へ）。yaw-=dx / pitch+=dy がその符号
  check("オービット: ドラッグ方向にシーンが付いてくる符号",
    html.includes("camera.yaw -= (ev.clientX - drag3d.x) * 0.008;") &&
    html.includes("camera.pitch = Math.max(0.05, Math.min(1.35, camera.pitch + (ev.clientY - drag3d.y) * 0.008));"));
  // FPS視点: ドラッグ/マウス方向に視線が向く（右で右、下で下）。
  // 前方=[-sin(yaw), sin(pitch), -cos(yaw)] なので yaw-=dx / pitch-=dy
  check("FPS視点ドラッグ: 引いた方向に視線が向く符号",
    html.includes("look.yaw -= (ev.clientX - drag3d.x) * 0.006;") &&
    html.includes("look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch - (ev.clientY - drag3d.y) * 0.006));"));
  check("FPSマウス: 動かした方向に視線が向く符号",
    html.includes("look.yaw -= ev.movementX * sens;") &&
    html.includes("look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch - ev.movementY * sens));"));
  const fwdX = (yaw) => -Math.sin(yaw);
  check("FPS視点: ドラッグ右（yaw減少）で前方xが増える=右を向く",
    fwdX(-0.2) > 0 && Math.sin(-0.2) < 0);
}

console.log(failed ? `\n${failed}件 失敗` : "\n全部OK");
process.exit(failed ? 1 : 0);
