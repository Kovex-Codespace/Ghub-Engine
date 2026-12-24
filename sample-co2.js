// 見本プロジェクト「CO2デモ」。
// Venge.io / Combat Online 2 級を狙うエンジンの実証見本。
// 青チーム（自分＋味方ボット4）対 赤チーム（敵ボット5）、15キル先取。
// 中身は普通のプロジェクト（置いたもの＋役割＋チーム＋GHubScript）で、
// エディタで壁・坂・スポーン・ボットを増やしたり直したりできる。
(function (global) {
  "use strict";

  var SCRIPT = [
    "# CO2デモ（青 対 赤、15キル先取）",
    "# 画面を押してマウスを掴む。WASD移動、Shiftで走る、スペースでジャンプ、Cでしゃがむ。",
    "# 左クリックで撃つ、右クリックで覗く（ADS）。1=ライフル、2=スナイパー、ホイールでも切替。Rでリロード。",
    "# 味方（青い輪）は撃たないで。敵は赤い輪。ミニマップで味方の位置が見える。",
    "# オンラインは再生画面の「部屋を作る」から。ホストが青、入った人が赤になる。",
    "score = 0",
    'message = ""',
    'player = load("sample-hero.glb")',
    'firstPerson(player, "blue")',
    "",
  ].join("\n");

  function obj(id, name, asset, role, x, y, z, w, h, d, rotY, extra) {
    var o = {
      id: id, name: name, asset: asset, role: role,
      x: x, y: y, z: z, w: w, h: h, d: d,
      scale: Math.max(w, h, d), rotY: rotY || 0, visible: true,
      fitBox: role === "wall",
    };
    if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }
  function wall(objects, name, x, z, w, h, d, rotY, y) {
    objects.push(obj("co2-" + name, name, "sample-wall.glb", "wall",
      x, y || 0, z, w, h, d, rotY || 0));
  }
  function crate(objects, name, x, z, size, y) {
    objects.push(obj("co2-" + name, name, "sample-block.glb", "wall",
      x, y || 0, z, size, size, size, 0));
  }
  function ramp(objects, name, x, z, w, h, d, rotY) {
    objects.push(obj("co2-" + name, name, "sample-ramp.glb", "wall",
      x, 0, z, w, h, d, rotY || 0, { shape: "ramp" }));
  }
  function spawn(objects, name, team, x, z, rotY) {
    objects.push(obj("co2-" + name, name, "sample-spawn.glb", "spawn",
      x, 0, z, 1.4, 0.6, 1.4, rotY, { team: team, fitBox: false, scale: 1.4 }));
  }

  function makeObjects() {
    var objects = [];
    // 自分（青、南側から北を向く）
    objects.push(obj("co2-player", "あなた", "sample-hero.glb", "player",
      0, 0, 18.5, 1, 1.78, 1, 180, { team: "blue", maxHp: 100, scale: 1 }));
    // 味方ボット4体（青）
    var allies = [
      ["味方アオ", -7, 16, "normal"], ["味方ソラ", 7, 16, "normal"],
      ["味方カイ", -13, 12, "easy"], ["味方リン", 13, 12, "hard"],
    ];
    allies.forEach(function (p, i) {
      objects.push(obj("co2-ally" + (i + 1), p[0], "sample-ally.glb", "bot",
        p[1], 0, p[2], 1, 1.78, 1, 180,
        { team: "blue", maxHp: 100, scale: 1, difficulty: p[3] }));
    });
    // 敵ボット5体（赤）
    var enemies = [
      ["敵アカ", 0, -17, "normal"], ["敵ヒイロ", -8, -15, "normal"],
      ["敵シュウ", 8, -15, "hard"], ["敵ベニ", -14, -10, "easy"],
      ["敵ダン", 14, -10, "normal"],
    ];
    enemies.forEach(function (p, i) {
      objects.push(obj("co2-enemy" + (i + 1), p[0], "sample-enemy.glb", "bot",
        p[1], 0, p[2], 1, 1.78, 1, 0,
        { team: "red", maxHp: 100, scale: 1, difficulty: p[3] }));
    });

    // スポーン地点（チーム別）
    spawn(objects, "spawnBlue1", "blue", -4, 19.5, 180);
    spawn(objects, "spawnBlue2", "blue", 4, 19.5, 180);
    spawn(objects, "spawnBlue3", "blue", -11, 18, 180);
    spawn(objects, "spawnBlue4", "blue", 11, 18, 180);
    spawn(objects, "spawnRed1", "red", -4, -19.5, 0);
    spawn(objects, "spawnRed2", "red", 4, -19.5, 0);
    spawn(objects, "spawnRed3", "red", -11, -18, 0);
    spawn(objects, "spawnRed4", "red", 11, -18, 0);

    // 外壁（44×44）
    wall(objects, "outerN", 0, -21.6, 44, 4.2, 0.8);
    wall(objects, "outerS", 0, 21.6, 44, 4.2, 0.8);
    wall(objects, "outerW", -21.6, 0, 0.8, 4.2, 44);
    wall(objects, "outerE", 21.6, 0, 0.8, 4.2, 44);

    // 中央の建物（入口が4方向、屋上は坂で登れる）
    wall(objects, "midN1", -3.4, -4.5, 4.4, 3.1, 0.7);
    wall(objects, "midN2", 3.4, -4.5, 4.4, 3.1, 0.7);
    wall(objects, "midS1", -3.4, 4.5, 4.4, 3.1, 0.7);
    wall(objects, "midS2", 3.4, 4.5, 4.4, 3.1, 0.7);
    wall(objects, "midW1", -5.5, -2.6, 0.7, 3.1, 3.2);
    wall(objects, "midW2", -5.5, 2.6, 0.7, 3.1, 3.2);
    wall(objects, "midE1", 5.5, -2.6, 0.7, 3.1, 3.2);
    wall(objects, "midE2", 5.5, 2.6, 0.7, 3.1, 3.2);
    wall(objects, "midRoof", 0, 0, 11.8, 0.35, 9.8, 0, 3.1); // 屋上の床
    crate(objects, "midRoofCrate1", -3.5, -2, 1.2, 3.45);
    crate(objects, "midRoofCrate2", 3.5, 2, 1.2, 3.45);
    wall(objects, "midRoofLipN", 0, -4.7, 11.8, 0.7, 0.35, 0, 3.45);
    wall(objects, "midRoofLipS", 0, 4.7, 11.8, 0.7, 0.35, 0, 3.45);
    // 屋上への坂（西／東から登る。高い側が中央を向く）
    ramp(objects, "rampMidW", -9.2, 0, 3.2, 3.45, 7.4, -90);
    ramp(objects, "rampMidE", 9.2, 0, 3.2, 3.45, 7.4, 90);
    // 建物の中の遮蔽
    crate(objects, "midCrate1", -2.2, 0, 1.3);
    crate(objects, "midCrate2", 2.2, 0, 1.3);
    wall(objects, "midInner", 0, -1.8, 3.4, 1.5, 0.6);

    // 西の高台（2階）と坂
    wall(objects, "westDeck", -16, -2, 9, 0.35, 12, 0, 2.5);
    wall(objects, "westPillar1", -19.5, -7, 0.9, 2.5, 0.9);
    wall(objects, "westPillar2", -12.5, -7, 0.9, 2.5, 0.9);
    wall(objects, "westPillar3", -19.5, 3, 0.9, 2.5, 0.9);
    wall(objects, "westPillar4", -12.5, 3, 0.9, 2.5, 0.9);
    wall(objects, "westLip", -20.3, -2, 0.4, 0.8, 12, 0, 2.85);
    crate(objects, "westDeckCrate", -17.5, -5, 1.3, 2.85);
    crate(objects, "westDeckCrate2", -14, 1, 1.1, 2.85);
    ramp(objects, "rampWest", -16, 7.6, 3.4, 2.85, 7, 0); // 南から登る（高い側が北）
    crate(objects, "westUnder1", -16, -4, 1.4);
    crate(objects, "westUnder2", -14.5, 0.5, 1.1);

    // 東の高台（2階）と坂
    wall(objects, "eastDeck", 16, 2, 9, 0.35, 12, 0, 2.5);
    wall(objects, "eastPillar1", 19.5, 7, 0.9, 2.5, 0.9);
    wall(objects, "eastPillar2", 12.5, 7, 0.9, 2.5, 0.9);
    wall(objects, "eastPillar3", 19.5, -3, 0.9, 2.5, 0.9);
    wall(objects, "eastPillar4", 12.5, -3, 0.9, 2.5, 0.9);
    wall(objects, "eastLip", 20.3, 2, 0.4, 0.8, 12, 0, 2.85);
    crate(objects, "eastDeckCrate", 17.5, 5, 1.3, 2.85);
    crate(objects, "eastDeckCrate2", 14, -1, 1.1, 2.85);
    ramp(objects, "rampEast", 16, -7.6, 3.4, 2.85, 7, 180); // 北から登る
    crate(objects, "eastUnder1", 16, 4, 1.4);
    crate(objects, "eastUnder2", 14.5, -0.5, 1.1);

    // 斜め壁とコンテナ風の長い遮蔽
    wall(objects, "diag1", -8.5, -11, 7, 2.6, 0.7, 35);
    wall(objects, "diag2", 8.5, 11, 7, 2.6, 0.7, 35);
    wall(objects, "diag3", 8.5, -11, 7, 2.6, 0.7, -35);
    wall(objects, "diag4", -8.5, 11, 7, 2.6, 0.7, -35);
    wall(objects, "containerN", 6, -13.5, 8.5, 2.6, 2.4);
    wall(objects, "containerS", -6, 13.5, 8.5, 2.6, 2.4);
    crate(objects, "containerTopN", 3.5, -13.5, 1.2, 2.6);
    crate(objects, "containerTopS", -3.5, 13.5, 1.2, 2.6);

    // 箱の遮蔽（積んだものは上に乗れる）
    var crates = [
      [-4, -8], [4, -8], [-4, 8], [4, 8],
      [-11, -15], [11, 15], [-11, 15], [11, -15],
      [-18, -13], [18, 13], [-18, 13], [18, -13],
      [-6, -17.5], [6, 17.5],
    ];
    crates.forEach(function (p, i) {
      crate(objects, "crate" + (i + 1), p[0], p[1], 1.25);
    });
    crate(objects, "crateStack1", -4, -8, 1.1, 1.25);
    crate(objects, "crateStack2", 4, 8, 1.1, 1.25);
    crate(objects, "crateStack3", 11, -15, 1.1, 1.25);
    crate(objects, "crateStack4", -11, 15, 1.1, 1.25);
    // 低い遮蔽（しゃがむと隠れる）
    wall(objects, "lowN", -7, -6.5, 4.5, 1.05, 0.6);
    wall(objects, "lowS", 7, 6.5, 4.5, 1.05, 0.6);
    wall(objects, "lowW", -10, 5.5, 0.6, 1.05, 4.5);
    wall(objects, "lowE", 10, -5.5, 0.6, 1.05, 4.5);

    return objects;
  }

  function makeProject(glb) {
    var objects = makeObjects();
    return {
      name: "CO2デモ",
      scene: { kind: "3d", mode: "fps", width: 640, height: 400, bounds: 21.2, winScore: 15 },
      sceneStates: {
        "2d": { objects: [], script: "" },
        "3d": { objects: JSON.parse(JSON.stringify(objects)), script: SCRIPT },
      },
      assets: {
        "sample-hero.glb": { type: "model", data: glb.makeSampleDataURL("hero") },
        "sample-ally.glb": { type: "model", data: glb.makeSampleDataURL("ally") },
        "sample-enemy.glb": { type: "model", data: glb.makeSampleDataURL("enemy") },
        "sample-block.glb": { type: "model", data: glb.makeSampleDataURL("block") },
        "sample-wall.glb": { type: "model", data: glb.makeSampleDataURL("wall") },
        "sample-ramp.glb": { type: "model", data: glb.makeSampleDataURL("ramp") },
        "sample-spawn.glb": { type: "model", data: glb.makeSampleDataURL("spawn") },
      },
      objects: objects,
      script: SCRIPT,
    };
  }

  var api = { SCRIPT: SCRIPT, makeObjects: makeObjects, makeProject: makeProject };
  global.GHubSampleCO2 = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
