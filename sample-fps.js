// 見本プロジェクト「FPSアリーナ」。
// 一人称でボットと撃ち合う小さな対戦ゲーム。オンラインで部屋を作れば
// 相手とも撃ち合える（ボットはホストが計算する）。
// 中身は普通のプロジェクト（置いたもの＋役割＋GHubScript）で、
// エディタで壁を増やしたり、ボットを増やしたりできる。
(function (global) {
  "use strict";

  var SCRIPT = [
    "# FPSアリーナ",
    "# 画面を押してマウスを掴む。WASDで移動、Shiftで走る、スペースでジャンプ。",
    "# クリックで撃つ、Rでリロード。ボットを倒してキルを稼ごう。",
    "# オンラインは再生画面の「部屋を作る」から。コードを渡せば相手が入れる。",
    "score = 0",
    'message = ""',
    'player = load("sample-hero.glb")',
    "firstPerson(player)",
    "",
  ].join("\n");

  function obj(id, name, asset, role, x, y, z, w, h, d, rotY) {
    return {
      id: id, name: name, asset: asset, role: role,
      x: x, y: y, z: z, w: w, h: h, d: d,
      scale: Math.max(w, h, d), rotY: rotY || 0, visible: true,
      fitBox: role === "wall",
    };
  }

  function makeObjects() {
    var objects = [];
    // 自分（南側から北を向く）
    objects.push(obj("fps-player", "player", "sample-hero.glb", "player", 0, 0, 10.5, 1, 1.78, 1, 180));
    // ボット4体
    var bots = [[-8, -9], [8, -9], [-9, 2], [9, 2]];
    bots.forEach(function (p, i) {
      var b = obj("fps-bot" + (i + 1), "bot" + (i + 1), "sample-enemy.glb", "bot", p[0], 0, p[1], 1, 1.78, 1, 0);
      b.maxHp = 100;
      objects.push(b);
    });
    // 外壁（26×26のアリーナ）
    var walls = [
      [0, -13, 26.8, 3.2, 0.8], [0, 13, 26.8, 3.2, 0.8],
      [-13, 0, 0.8, 3.2, 26.8], [13, 0, 0.8, 3.2, 26.8],
      // 中央の十字と部屋分け
      [0, -4, 8, 2.6, 0.7], [0, 4, 8, 2.6, 0.7],
      [-6, 0, 0.7, 2.6, 7], [6, 0, 0.7, 2.6, 7],
      [-9.5, -7, 6, 2.2, 0.7], [9.5, -7, 6, 2.2, 0.7],
      [-9.5, 7, 6, 2.2, 0.7], [9.5, 7, 6, 2.2, 0.7],
      [0, 0, 2.4, 1.1, 2.4],
    ];
    walls.forEach(function (p, i) {
      objects.push(obj("fps-wall" + (i + 1), "wall" + (i + 1), "sample-wall.glb", "wall", p[0], 0, p[1], p[2], p[3], p[4], 0));
    });
    // 箱の遮蔽（低いのと積んだの）
    var crates = [
      [-3.5, -8.5, 1.1], [3.5, -8.5, 1.1], [-3.5, 8.5, 1.1], [3.5, 8.5, 1.1],
      [-10.5, -3, 1.1], [10.5, -3, 1.1], [-10.5, 4.5, 1.1], [10.5, 4.5, 1.1],
      [-6, -10.5, 1.6], [6, 10.5, 1.6],
    ];
    crates.forEach(function (p, i) {
      objects.push(obj("fps-crate" + (i + 1), "crate" + (i + 1), "sample-block.glb", "wall", p[0], 0, p[1], p[2], p[2], p[2], 0));
    });
    // 積んだ箱（上に乗れる）
    objects.push(obj("fps-crate-top1", "crateTop1", "sample-block.glb", "wall", -6, 1.6, -10.5, 1.1, 1.1, 1.1, 0));
    objects.push(obj("fps-crate-top2", "crateTop2", "sample-block.glb", "wall", 6, 1.6, 10.5, 1.1, 1.1, 1.1, 0));
    return objects;
  }

  function makeProject(glb) {
    var objects = makeObjects();
    return {
      name: "FPSアリーナ",
      scene: { kind: "3d", mode: "fps", width: 640, height: 400 },
      sceneStates: {
        "2d": { objects: [], script: "" },
        "3d": { objects: JSON.parse(JSON.stringify(objects)), script: SCRIPT },
      },
      assets: {
        "sample-hero.glb": { type: "model", data: glb.makeSampleDataURL("hero") },
        "sample-enemy.glb": { type: "model", data: glb.makeSampleDataURL("enemy") },
        "sample-block.glb": { type: "model", data: glb.makeSampleDataURL("block") },
        "sample-wall.glb": { type: "model", data: glb.makeSampleDataURL("wall") },
      },
      objects: objects,
      script: SCRIPT,
    };
  }

  var api = { SCRIPT: SCRIPT, makeObjects: makeObjects, makeProject: makeProject };
  global.GHubSampleFPS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
