// 一人称シューターの核（エンジン標準装備）。移動・当たり判定・撃つ・ボット・
// チーム・勝敗・リスポーン。描画は pc3d.js、入力とHUDは画面側、通信は
// netplay.js がやる。ここは計算だけなのでブラウザでも Node でも確認できる。
//
// 置いたものの役割（obj.role）:
//   "player" … 自分（一人称の目になる）
//   "bot"    … ボット（チーム obj.team: "blue" / "red"。味方は味方を撃たない）
//   "wall"   … 壁・箱（通り抜けられず、弾も止まる。大きさ w/h/d、向き rotY。
//              斜め壁も向き通りに当たる。obj.shape="ramp" で坂になる）
//   "spawn"  … リスポーン地点（obj.team でチーム分け。見えない）
//   "remote" … 通信相手（netplay が足す）
// ボットの難易度は obj.difficulty（"easy"/"normal"/"hard"）、既定は normal。
// 役割はエディタの詳細、ノード、スクリプト（firstPerson / makeBot /
// makeWall / makeSpawn）で付けられる。
//
// 武器は標準で2種（ライフル／スナイパー）。1・2キーとホイールで切替、
// 右クリックで ADS（覗き込み）。勝敗は opts.winScore（チームのキル数到達）。
(function (global) {
  "use strict";

  var EYE = 1.62;          // 目の高さ
  var EYE_CROUCH = 1.08;
  var RADIUS = 0.38;       // 体の半径
  var HEIGHT = 1.78;       // 体の高さ
  var WALK = 5.4, RUN = 8.2, CROUCH_SPEED = 2.7;
  var GRAVITY = 19, JUMP = 7.2;

  var WEAPONS = [
    {
      id: "rifle", name: "ライフル", mag: 30, interval: 0.105, reload: 1.45,
      damage: 34, headDamage: 68, auto: true,
      spreadHip: 0.011, spreadAds: 0.0022, recoilPitch: 0.0075, recoilKick: 0.5,
      zoomFov: 56, adsSpeed: 11,
    },
    {
      id: "sniper", name: "スナイパー", mag: 5, interval: 1.15, reload: 2.35,
      damage: 96, headDamage: 192, auto: false,
      spreadHip: 0.034, spreadAds: 0.00035, recoilPitch: 0.034, recoilKick: 1,
      zoomFov: 27, adsSpeed: 7,
    },
  ];

  var DIFFICULTY = {
    easy:   { reaction: 0.65, aimErr: 1.7, burst: [2, 3], pause: [1.1, 1.9], damage: [4, 8],  speed: 2.7, coverChance: 0.25 },
    normal: { reaction: 0.38, aimErr: 1.0, burst: [3, 5], pause: [0.8, 1.5], damage: [6, 12], speed: 3.2, coverChance: 0.55 },
    hard:   { reaction: 0.2,  aimErr: 0.55, burst: [4, 7], pause: [0.5, 1.0], damage: [8, 15], speed: 3.7, coverChance: 0.8 },
  };

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function dist2(ax, az, bx, bz) { var dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; }
  function teamOf(o, fallback) {
    return o && (o.team === "blue" || o.team === "red") ? o.team : fallback;
  }
  function teamName(team) { return team === "blue" ? "青" : team === "red" ? "赤" : ""; }

  // 壁の箱（向きなし）。互換のため残す。
  function wallBox(o) {
    var w = o.w || o.scale || 1, d = o.d || o.scale || 1;
    return {
      minX: o.x - w / 2, maxX: o.x + w / 2,
      minY: o.y || 0, maxY: (o.y || 0) + (o.h || o.scale || 1),
      minZ: (o.z || 0) - d / 2, maxZ: (o.z || 0) + d / 2,
      obj: o,
    };
  }
  function bodyBox(o) {
    var r = 0.42;
    var h = o.crouching ? 1.18 : HEIGHT;
    return {
      minX: o.x - r, maxX: o.x + r,
      minY: o.y || 0, maxY: (o.y || 0) + h,
      minZ: (o.z || 0) - r, maxZ: (o.z || 0) + r,
      obj: o,
    };
  }

  // 世界座標 <-> 壁の向きに合わせた座標（斜め壁・坂用）
  function toLocal(o, x, z) {
    var rot = (o.rotY || 0) * Math.PI / 180;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    var dx = x - o.x, dz = z - (o.z || 0);
    return [dx * cos - dz * sin, dx * sin + dz * cos];
  }
  function dirToLocal(o, dx, dz) {
    var rot = (o.rotY || 0) * Math.PI / 180;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    return [dx * cos - dz * sin, dx * sin + dz * cos];
  }
  function dirToWorld(o, lx, lz) {
    var rot = (o.rotY || 0) * Math.PI / 180;
    var cos = Math.cos(rot), sin = Math.sin(rot);
    return [lx * cos + lz * sin, -lx * sin + lz * cos];
  }
  function localBox(o) {
    var w = o.w || o.scale || 1, d = o.d || o.scale || 1;
    return {
      minX: -w / 2, maxX: w / 2,
      minY: o.y || 0, maxY: (o.y || 0) + (o.h || o.scale || 1),
      minZ: -d / 2, maxZ: d / 2,
      obj: o,
    };
  }

  // 光線と箱。当たれば距離、なければ Infinity。
  function rayBox(origin, dir, box) {
    var tmin = 0, tmax = Infinity;
    var axes = [
      [origin[0], dir[0], box.minX, box.maxX],
      [origin[1], dir[1], box.minY, box.maxY],
      [origin[2], dir[2], box.minZ, box.maxZ],
    ];
    for (var i = 0; i < 3; i++) {
      var o = axes[i][0], d = axes[i][1], lo = axes[i][2], hi = axes[i][3];
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) return Infinity;
      } else {
        var t1 = (lo - o) / d, t2 = (hi - o) / d;
        if (t1 > t2) { var tmp = t1; t1 = t2; t2 = tmp; }
        tmin = Math.max(tmin, t1);
        tmax = Math.min(tmax, t2);
        if (tmin > tmax) return Infinity;
      }
    }
    return tmin;
  }

  // 光線と壁（斜め壁・坂込み）。坂は斜面との交点を見る。
  function rayWall(origin, dir, o) {
    var lp = toLocal(o, origin[0], origin[2]);
    var ld = dirToLocal(o, dir[0], dir[2]);
    var lo = [lp[0], origin[1], lp[1]];
    var ldir = [ld[0], dir[1], ld[1]];
    if (o.shape === "ramp") {
      var w = o.w || 1, d = o.d || 1, h = o.h || 1, base = o.y || 0;
      // 斜面: y = base + h * (d/2 - lz) / d  （local -z 側が高い）
      var denom = ldir[1] + h * ldir[2] / d;
      var best = Infinity;
      if (Math.abs(denom) > 1e-9) {
        var t = (base + h * (0.5 - lo[2] / d) - lo[1]) / denom;
        if (t >= 0) {
          var hx = lo[0] + ldir[0] * t, hz = lo[2] + ldir[2] * t;
          if (Math.abs(hx) <= w / 2 && Math.abs(hz) <= d / 2) best = t;
        }
      }
      // 高い側の側面・低い側面は箱として見る（斜面より下の部分だけ近似）
      var tBox = rayBox(lo, ldir, localBox(o));
      if (tBox < best) {
        var px = lo[0] + ldir[0] * tBox, py = lo[1] + ldir[1] * tBox, pz = lo[2] + ldir[2] * tBox;
        var slopeY = base + h * clamp((d / 2 - pz) / d, 0, 1);
        if (py <= slopeY + 0.02 && Math.abs(px) <= w / 2 + 0.02) best = tBox;
      }
      return best;
    }
    return rayBox(lo, ldir, localBox(o));
  }

  // その場所の地面の高さ（坂と箱の上）。壁の中なら null。
  function groundHeightAt(walls, x, z, feetY) {
    var best = 0;
    for (var i = 0; i < walls.length; i++) {
      var o = walls[i];
      if (o.visible === false) continue;
      var lp = toLocal(o, x, z);
      var w = o.w || o.scale || 1, d = o.d || o.scale || 1, h = o.h || o.scale || 1;
      if (Math.abs(lp[0]) > w / 2 || Math.abs(lp[1]) > d / 2) continue;
      if (o.shape === "ramp") {
        var t = clamp((d / 2 - lp[1]) / d, 0, 1);
        best = Math.max(best, (o.y || 0) + h * t);
      } else if ((o.y || 0) + h <= feetY + 0.65) {
        best = Math.max(best, (o.y || 0) + h);
      }
    }
    return best;
  }

  function lookDir(yaw, pitch) {
    var cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }

  function createArena(objects, opts) {
    opts = opts || {};
    var random = opts.random || Math.random;
    var bounds = opts.bounds || 14;
    var events = [];

    var player = null;
    var bots = [];
    var walls = [];
    var spawns = [];
    objects.forEach(function (o) {
      if (o.role === "player" && !player) player = o;
      else if (o.role === "bot") bots.push(o);
      else if (o.role === "wall") walls.push(o);
      else if (o.role === "spawn") { spawns.push(o); o.visible = false; }
    });
    if (!player) {
      player = objects.filter(function (o) { return o.z !== undefined && o.role !== "spawn"; })[0] || objects[0];
      if (player) player.role = "player";
    }
    if (player) {
      player.team = teamOf(player, "blue");
      player.name = player.name || "あなた";
    }
    bots.forEach(function (b, i) {
      b.team = teamOf(b, "red");
      b.name = b.name || ("ボット" + (i + 1));
      if (!DIFFICULTY[b.difficulty]) b.difficulty = opts.difficulty && DIFFICULTY[opts.difficulty] ? opts.difficulty : "normal";
    });

    function spawnOf(o) {
      return {
        x: o.spawnX !== undefined ? o.spawnX : o.x,
        y: o.spawnY !== undefined ? o.spawnY : (o.y || 0),
        z: o.spawnZ !== undefined ? o.spawnZ : (o.z || 0),
        rotY: o.rotY || 0,
      };
    }
    [player].concat(bots).forEach(function (o) {
      if (!o) return;
      var s = spawnOf(o);
      o.spawnX = s.x; o.spawnY = s.y; o.spawnZ = s.z;
      if (o.maxHp === undefined) o.maxHp = 100;
      o.hp = o.maxHp;
      o.kills = 0; o.deaths = 0;
      o.visible = true;
    });

    var state = {
      time: 0,
      yaw: player ? ((player.rotY || 0) - 180) * Math.PI / 180 : 0,
      pitch: 0,
      vy: 0, grounded: true, crouching: false,
      hp: player ? player.maxHp : 100, maxHp: player ? player.maxHp : 100,
      // 武器（ammo / magSize は今の武器と同期する互換表示）
      weaponIndex: 0, weapon: WEAPONS[0], weaponName: WEAPONS[0].name,
      weapons: WEAPONS.map(function (w) { return { id: w.id, name: w.name, ammo: w.mag, magSize: w.mag }; }),
      ammo: WEAPONS[0].mag, magSize: WEAPONS[0].mag,
      reloading: 0, fireCooldown: 0, swapIn: 0,
      ads: 0, adsHeld: false, spread: WEAPONS[0].spreadHip,
      recoil: 0, hitmarker: 0, hitmarkerHead: false, hurtFlash: 0,
      lastHurtAt: -99,
      kills: 0, deaths: 0,
      team: player ? player.team : "blue",
      teamScore: { blue: 0, red: 0 },
      winScore: opts.winScore || 0, // 0 = 終わりなし
      winner: null, matchOver: false, matchTime: 0,
      alive: true, respawnIn: 0, moveSpeed: 0,
      killfeed: [],
      mode: opts.mode || "solo",
      remoteCount: 0,
      bounds: bounds,
    };
    var vel = { x: 0, z: 0 };
    var prevFire = false;
    var prevWeaponKeys = {};
    var botState = {};
    bots.forEach(function (b) {
      botState[b.id] = {
        vy: 0, cooldown: 0.6 + random() * 0.8, burst: 0, pause: 0,
        waypoint: null, strafe: 1, strafeT: 0, respawnIn: 0, seen: 0,
        targetId: null, lastSeen: null, lastSeenAt: -99, lastHp: b.hp,
        coverPoint: null, coverUntil: 0, coverCooldown: 0, aiState: "patrol",
      };
    });
    var remotes = {};

    function emit(ev) { events.push(ev); if (opts.onEvent) opts.onEvent(ev); }
    function feed(text) {
      state.killfeed.push({ text: text, until: state.time + 4.5 });
      if (state.killfeed.length > 6) state.killfeed.shift();
    }
    function syncWeapon() {
      state.weapon = WEAPONS[state.weaponIndex];
      state.weaponName = state.weapon.name;
      state.ammo = state.weapons[state.weaponIndex].ammo;
      state.magSize = state.weapon.mag;
    }
    function setAmmo(v) {
      state.weapons[state.weaponIndex].ammo = v;
      state.ammo = v;
    }

    function isEnemy(a, b) {
      if (!a || !b || a === b) return false;
      var ta = teamOf(a, null), tb = teamOf(b, null);
      if (ta && tb) return ta !== tb;
      return true;
    }
    function entities() {
      var list = [];
      if (player) list.push(player);
      bots.forEach(function (b) { list.push(b); });
      Object.keys(remotes).forEach(function (id) { list.push(remotes[id].obj); });
      return list;
    }
    function entityAlive(o) {
      if (!o || o.visible === false) return false;
      if (o === player) return state.alive;
      return o.hp === undefined || o.hp > 0;
    }

    // スポーン地点から選ぶ（敵から遠い所を優先）。無ければ置いた場所。
    function chooseSpawn(o) {
      var team = teamOf(o, null);
      var cands = spawns.filter(function (s) { return !team || !s.team || s.team === team; });
      if (!cands.length) return spawnOf(o);
      var foes = entities().filter(function (e) { return e !== o && isEnemy(o, e) && entityAlive(e); });
      var scored = cands.map(function (s) {
        var nearest = Infinity;
        foes.forEach(function (f) {
          nearest = Math.min(nearest, Math.sqrt(dist2(s.x, s.z || 0, f.x, f.z || 0)));
        });
        return { s: s, score: (nearest === Infinity ? 30 : nearest) + random() * 4 };
      }).sort(function (a, b) { return b.score - a.score; });
      var pick = scored[0].s;
      return { x: pick.x, y: pick.y || 0, z: pick.z || 0, rotY: pick.rotY || 0 };
    }

    // 円（体）と壁の押し戻し。坂は登り、低い段差は乗り、箱の上にも立てる。
    function collideBody(o, radius) {
      var feet = o.y || 0;
      var floor = groundHeightAt(walls, o.x, o.z || 0, feet);
      var grounded = feet <= floor + 0.02;
      for (var i = 0; i < walls.length; i++) {
        var wobj = walls[i];
        if (wobj.visible === false) continue;
        var w = wobj.w || wobj.scale || 1, d = wobj.d || wobj.scale || 1;
        var h = wobj.h || wobj.scale || 1;
        var baseY = wobj.y || 0, topY = baseY + h;
        var lp = toLocal(wobj, o.x, o.z || 0);
        if (wobj.shape === "ramp") {
          var t = clamp((d / 2 - lp[1]) / d, 0, 1);
          var slopeY = baseY + h * t;
          var inside = Math.abs(lp[0]) < w / 2 + radius * 0.5 && Math.abs(lp[1]) < d / 2 + radius * 0.5;
          if (inside && feet >= slopeY - 0.7) {
            if (o.y < slopeY) o.y = slopeY;
            grounded = true;
            continue;
          }
          if (!inside || feet >= slopeY || feet + HEIGHT <= baseY) continue;
          // 坂の高い側面にぶつかったら押し出す（下の箱処理へ）
        } else {
          if (feet >= topY - 0.02) {
            // 箱の上に立っている／段差を登る
            if (Math.abs(lp[0]) < w / 2 + radius * 0.6 && Math.abs(lp[1]) < d / 2 + radius * 0.6 &&
                feet <= topY + 0.6) {
              if (o.y < topY) o.y = topY;
              grounded = true;
            }
            continue;
          }
          if (feet + HEIGHT <= baseY) continue;
          if (topY - feet <= 0.55 &&
              Math.abs(lp[0]) < w / 2 + radius && Math.abs(lp[1]) < d / 2 + radius) {
            o.y = topY;
            grounded = true;
            continue;
          }
        }
        // 横からの押し戻し（向きに合わせた座標で）
        var cx = clamp(lp[0], -w / 2, w / 2);
        var cz = clamp(lp[1], -d / 2, d / 2);
        var dx = lp[0] - cx, dz = lp[1] - cz;
        var d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        var nlx, nlz;
        if (d2 > 1e-9) {
          var dist = Math.sqrt(d2);
          nlx = cx + dx / dist * radius;
          nlz = cz + dz / dist * radius;
        } else {
          var pushL = lp[0] + w / 2, pushR = w / 2 - lp[0];
          var pushB = lp[1] + d / 2, pushF = d / 2 - lp[1];
          var m = Math.min(pushL, pushR, pushB, pushF);
          nlx = lp[0]; nlz = lp[1];
          if (m === pushL) nlx = -w / 2 - radius;
          else if (m === pushR) nlx = w / 2 + radius;
          else if (m === pushB) nlz = -d / 2 - radius;
          else nlz = d / 2 + radius;
        }
        var wd = dirToWorld(wobj, nlx, nlz);
        o.x = wobj.x + wd[0];
        o.z = (wobj.z || 0) + wd[1];
      }
      o.x = clamp(o.x, -bounds + radius, bounds - radius);
      o.z = clamp(o.z || 0, -bounds + radius, bounds - radius);
      floor = groundHeightAt(walls, o.x, o.z || 0, o.y || 0);
      if ((o.y || 0) < floor) { o.y = floor; grounded = true; }
      if ((o.y || 0) < 0) o.y = 0;
      return grounded || (o.y || 0) <= floor + 0.02;
    }

    function losClear(from, to) {
      var dir = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
      var len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      dir = [dir[0] / len, dir[1] / len, dir[2] / len];
      for (var i = 0; i < walls.length; i++) {
        if (walls[i].visible === false) continue;
        if (rayWall(from, dir, walls[i]) < len - 0.05) return false;
      }
      return true;
    }

    function eyeOf(o) {
      var eye = o === player && state.crouching ? EYE_CROUCH : EYE;
      return [o.x, (o.y || 0) + eye, o.z || 0];
    }

    function traceShot(origin, dir, targets) {
      var bestT = 120, best = null, bestKind = null;
      walls.forEach(function (w) {
        if (w.visible === false) return;
        var t = rayWall(origin, dir, w);
        if (t < bestT) { bestT = t; best = w; bestKind = "wall"; }
      });
      targets.forEach(function (o) {
        if (!entityAlive(o)) return;
        var t = rayBox(origin, dir, bodyBox(o));
        if (t < bestT) { bestT = t; best = o; bestKind = "body"; }
      });
      return {
        hit: best, kind: bestKind, dist: bestT,
        point: [origin[0] + dir[0] * bestT, origin[1] + dir[1] * bestT, origin[2] + dir[2] * bestT],
      };
    }

    function checkWin() {
      if (!state.winScore || state.matchOver) return;
      ["blue", "red"].forEach(function (team) {
        if (state.teamScore[team] >= state.winScore) {
          state.winner = team;
          state.matchOver = true;
          feed(teamName(team) + "チームの勝ち！");
          emit({ type: "matchEnd", winner: team, teamScore: { blue: state.teamScore.blue, red: state.teamScore.red } });
        }
      });
    }
    function creditKill(attacker, victim, headshot) {
      if (attacker) {
        attacker.kills = (attacker.kills || 0) + 1;
        var team = teamOf(attacker, null);
        if (team) state.teamScore[team] += 1;
        if (attacker === player) state.kills = attacker.kills;
      }
      if (victim) {
        victim.deaths = (victim.deaths || 0) + 1;
        if (victim === player) state.deaths = victim.deaths;
      }
      feed((attacker ? attacker.name : "?") + " ▸ " + (victim ? victim.name : "?") +
        (headshot ? "（ヘッドショット）" : ""));
      checkWin();
    }

    function damageBot(bot, dmg, headshot, attacker) {
      if (bot.hp <= 0) return;
      bot.hp -= dmg;
      if (attacker === player) {
        state.hitmarker = headshot ? 0.4 : 0.22;
        state.hitmarkerHead = !!headshot;
      }
      emit({ type: "hit", targetId: bot.id, damage: dmg, headshot: !!headshot, hp: Math.max(0, bot.hp) });
      if (bot.hp <= 0) {
        bot.hp = 0;
        bot.visible = false;
        botState[bot.id].respawnIn = 3;
        creditKill(attacker || player, bot, headshot);
        emit({ type: "kill", targetId: bot.id, kills: state.kills, by: attacker ? attacker.id : null });
      }
    }

    function damagePlayer(dmg, fromName, attacker) {
      if (!state.alive || state.matchOver) return;
      state.hp -= dmg;
      state.hurtFlash = 0.45;
      state.lastHurtAt = state.time;
      if (player) player.hp = Math.max(0, state.hp);
      emit({ type: "hurt", damage: dmg, hp: Math.max(0, state.hp), from: fromName || "ボット" });
      if (state.hp <= 0) {
        state.hp = 0;
        state.alive = false;
        state.deaths += 1;
        if (player) { player.deaths = state.deaths; player.visible = false; }
        state.respawnIn = 2.2;
        // 通信相手に倒された場合は相手側で数える（二重にしない）
        if (!attacker || attacker.role !== "remote") {
          if (attacker) creditKill(attacker, null, false);
          else feed((fromName || "ボット") + "に倒された");
          if (player) player.deaths = state.deaths;
        } else {
          feed((fromName || "相手") + "に倒された");
        }
        emit({ type: "death", deaths: state.deaths });
      }
    }

    // 誰か（ボット等）が誰かを撃ったときのダメージ処理
    function damageEntity(target, dmg, headshot, attacker) {
      if (!target || state.matchOver) return;
      if (target === player) {
        damagePlayer(dmg, attacker ? attacker.name : "ボット", attacker);
      } else if (target.role === "bot") {
        if (state.mode === "guest") return; // ボットの体力はホストが持つ
        damageBot(target, dmg, headshot, attacker);
      } else if (target.role === "remote") {
        emit({
          type: "netDamage", targetId: target.id, remoteId: target.remoteId,
          damage: dmg, headshot: !!headshot, byBot: attacker && attacker.role === "bot" ? attacker.id : null,
        });
      }
    }

    function respawnPlayer() {
      var s = chooseSpawn(player);
      player.x = s.x; player.y = s.y; player.z = s.z;
      player.visible = true;
      state.yaw = (s.rotY - 180) * Math.PI / 180;
      state.pitch = 0;
      state.hp = state.maxHp;
      player.hp = state.maxHp;
      state.weapons.forEach(function (w, i) { w.ammo = WEAPONS[i].mag; });
      syncWeapon();
      state.reloading = 0;
      state.alive = true;
      vel.x = vel.z = 0; state.vy = 0;
      emit({ type: "respawn" });
    }

    function switchWeapon(index) {
      if (index === state.weaponIndex || index < 0 || index >= WEAPONS.length) return;
      if (!state.alive || state.matchOver) return;
      state.weaponIndex = index;
      state.reloading = 0;
      state.swapIn = 0.28;
      state.fireCooldown = Math.max(state.fireCooldown, 0.28);
      syncWeapon();
      emit({ type: "weaponSwitch", weapon: state.weapon.id, name: state.weapon.name });
    }

    function shoot(input) {
      var wpn = state.weapon;
      if (state.reloading > 0 || state.fireCooldown > 0 || state.swapIn > 0 ||
          !state.alive || state.matchOver) return;
      if (state.ammo <= 0) {
        state.fireCooldown = 0.3;
        emit({ type: "empty" });
        startReload();
        return;
      }
      setAmmo(state.ammo - 1);
      state.fireCooldown = wpn.interval;
      state.recoil = Math.min(1, state.recoil + wpn.recoilKick);
      state.pitch = clamp(state.pitch + wpn.recoilPitch, -1.45, 1.45);
      var moving = Math.hypot(vel.x, vel.z);
      var spread = wpn.spreadHip + (wpn.spreadAds - wpn.spreadHip) * state.ads;
      spread += moving * 0.0016 * (1 - state.ads * 0.7);
      if (!state.grounded) spread += 0.012;
      if (state.crouching) spread *= 0.7;
      state.spread = spread;
      var yaw = state.yaw + (random() - 0.5) * 2 * spread;
      var pitch = state.pitch + (random() - 0.5) * 2 * spread;
      var dir = lookDir(yaw, pitch);
      var origin = eyeOf(player);
      var targets = entities().filter(function (o) { return o !== player && isEnemy(player, o); });
      var tr = traceShot(origin, dir, targets);
      emit({
        type: "shot", from: origin, to: tr.point, weapon: wpn.id,
        hitId: tr.kind === "body" ? tr.hit.id : null,
        hitKind: tr.kind, dist: tr.dist,
      });
      if (tr.kind === "body") {
        var headY = (tr.hit.y || 0) + (tr.hit.crouching ? 0.92 : 1.32);
        var headshot = tr.point[1] > headY;
        var falloff = wpn.id === "sniper" ? 1 : clamp(1.15 - tr.dist / 70, 0.5, 1.1);
        var dmg = Math.round((headshot ? wpn.headDamage : wpn.damage) * falloff);
        if (tr.hit.role === "bot" && state.mode === "guest") {
          state.hitmarker = headshot ? 0.4 : 0.22;
          state.hitmarkerHead = headshot;
          emit({ type: "netDamage", targetId: tr.hit.id, damage: dmg, headshot: headshot });
        } else if (tr.hit.role === "remote") {
          state.hitmarker = headshot ? 0.4 : 0.22;
          state.hitmarkerHead = headshot;
          emit({
            type: "netDamage", targetId: tr.hit.id, remoteId: tr.hit.remoteId,
            damage: dmg, headshot: headshot,
          });
        } else {
          damageEntity(tr.hit, dmg, headshot, player);
        }
      }
      if (state.ammo === 0) startReload();
    }

    function startReload() {
      if (state.reloading > 0 || state.ammo >= state.weapon.mag || !state.alive || state.matchOver) return;
      state.reloading = state.weapon.reload;
      emit({ type: "reload", weapon: state.weapon.id });
    }

    function stepPlayer(input, dt) {
      if (!state.alive) {
        state.respawnIn -= dt;
        if (state.respawnIn <= 0 && !state.matchOver) respawnPlayer();
        return;
      }
      if (input.weapon1 && !prevWeaponKeys.weapon1) switchWeapon(0);
      if (input.weapon2 && !prevWeaponKeys.weapon2) switchWeapon(1);
      if (input.weaponNext && !prevWeaponKeys.weaponNext) {
        switchWeapon((state.weaponIndex + 1) % WEAPONS.length);
      }
      prevWeaponKeys = {
        weapon1: !!input.weapon1, weapon2: !!input.weapon2, weaponNext: !!input.weaponNext,
      };
      state.adsHeld = !!input.ads && !input.run;
      var adsTarget = state.adsHeld ? 1 : 0;
      var adsRate = state.weapon.adsSpeed * dt;
      state.ads += clamp(adsTarget - state.ads, -adsRate, adsRate);
      state.crouching = !!input.crouch && state.grounded;
      if (player) player.crouching = state.crouching;

      var speed = state.crouching ? CROUCH_SPEED : input.run && state.ads < 0.3 ? RUN : WALK;
      speed *= 1 - state.ads * 0.45;
      var f = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
      var r = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      var sin = Math.sin(state.yaw), cos = Math.cos(state.yaw);
      var wishX = -sin * f + cos * r;
      var wishZ = -cos * f - sin * r;
      var wl = Math.hypot(wishX, wishZ);
      if (wl > 0) { wishX = wishX / wl * speed; wishZ = wishZ / wl * speed; }
      var accel = state.grounded ? 14 : 3.5;
      vel.x += (wishX - vel.x) * Math.min(1, accel * dt);
      vel.z += (wishZ - vel.z) * Math.min(1, accel * dt);
      player.x += vel.x * dt;
      player.z = (player.z || 0) + vel.z * dt;
      if (input.jump && state.grounded && !state.crouching) {
        state.vy = JUMP;
        state.grounded = false;
      }
      state.vy -= GRAVITY * dt;
      player.y = (player.y || 0) + state.vy * dt;
      var wasGrounded = state.grounded;
      state.grounded = collideBody(player, RADIUS);
      if (state.grounded && state.vy < 0) state.vy = 0;
      if (!wasGrounded && state.grounded) emit({ type: "land" });
      player.rotY = state.yaw * 180 / Math.PI + 180;
      player.hp = state.hp;
      state.moveSpeed = Math.hypot(vel.x, vel.z);

      // 体力は少しずつ戻る（撃たれてから5秒後）
      if (state.hp > 0 && state.hp < state.maxHp && state.time - state.lastHurtAt > 5) {
        state.hp = Math.min(state.maxHp, state.hp + 22 * dt);
        player.hp = state.hp;
      }

      state.fireCooldown = Math.max(0, state.fireCooldown - dt);
      state.swapIn = Math.max(0, state.swapIn - dt);
      if (state.reloading > 0) {
        state.reloading -= dt;
        if (state.reloading <= 0) {
          setAmmo(state.weapon.mag);
          emit({ type: "reloaded", weapon: state.weapon.id });
        }
      }
      if (input.reload) startReload();
      var wantFire = !!input.fire && (state.weapon.auto || !prevFire);
      if (wantFire) shoot(input);
      prevFire = !!input.fire;
    }

    // 遮蔽の場所を探す: 敵から見えない壁の裏側
    function findCover(bot, threat) {
      var best = null, bestScore = Infinity;
      var threatEye = eyeOf(threat);
      for (var i = 0; i < walls.length; i++) {
        var wobj = walls[i];
        if (wobj.visible === false || (wobj.h || 1) < 1.1) continue;
        var dx = wobj.x - threat.x, dz = (wobj.z || 0) - (threat.z || 0);
        var dl = Math.hypot(dx, dz) || 1;
        var half = Math.hypot(wobj.w || 1, wobj.d || 1) / 2;
        var px = wobj.x + dx / dl * (half * 0.55 + 0.9);
        var pz = (wobj.z || 0) + dz / dl * (half * 0.55 + 0.9);
        if (Math.abs(px) > bounds - 1 || Math.abs(pz) > bounds - 1) continue;
        var dBot = Math.sqrt(dist2(bot.x, bot.z || 0, px, pz));
        if (dBot > 14) continue;
        if (losClear(threatEye, [px, (bot.y || 0) + 1.2, pz])) continue;
        var score = dBot + random() * 2;
        if (score < bestScore) { bestScore = score; best = [px, pz]; }
      }
      return best;
    }

    function stepBot(bot, dt) {
      var bs = botState[bot.id];
      var diff = DIFFICULTY[bot.difficulty] || DIFFICULTY.normal;
      if (bot.hp <= 0) {
        bs.respawnIn -= dt;
        if (bs.respawnIn <= 0 && !state.matchOver) {
          var s = chooseSpawn(bot);
          bot.x = s.x; bot.y = s.y; bot.z = s.z;
          bot.hp = bot.maxHp;
          bot.visible = true;
          bs.cooldown = 0.8;
          bs.lastHp = bot.hp;
          bs.coverPoint = null;
          emit({ type: "botRespawn", targetId: bot.id });
        }
        return;
      }
      if (state.matchOver) { bs.aiState = "idle"; return; }

      // 敵を選ぶ: 見える敵を優先、次に近い敵
      var foes = entities().filter(function (o) {
        return o !== bot && isEnemy(bot, o) && entityAlive(o);
      });
      var target = null, targetDist = Infinity, canSee = false;
      foes.forEach(function (foe) {
        var d = Math.sqrt(dist2(bot.x, bot.z || 0, foe.x, foe.z || 0));
        var sees = d < 42 && losClear(eyeOf(bot), [foe.x, (foe.y || 0) + 1.2, foe.z || 0]);
        var score = d - (sees ? 100 : 0);
        if (score < targetDist) { targetDist = score; target = foe; canSee = sees; }
      });
      var toTarget = target
        ? Math.sqrt(dist2(bot.x, bot.z || 0, target.x, target.z || 0)) : Infinity;
      if (canSee && target) {
        bs.seen += dt;
        bs.lastSeen = [target.x, target.z || 0];
        bs.lastSeenAt = state.time;
        bs.targetId = target.id;
      } else {
        bs.seen = 0;
      }

      // 撃たれたら遮蔽へ（難易度で確率が変わる）
      bs.coverCooldown -= dt;
      if (bot.hp < bs.lastHp && target && bs.coverCooldown <= 0 &&
          random() < diff.coverChance) {
        var cover = findCover(bot, target);
        if (cover) {
          bs.coverPoint = cover;
          bs.coverUntil = state.time + 1.1 + random() * 0.7;
          bs.coverCooldown = 3.5 + random() * 2;
        }
      }
      bs.lastHp = bot.hp;

      var moveX = 0, moveZ = 0, speed = 2.6;
      if (bs.coverPoint && state.time < bs.coverUntil) {
        bs.aiState = "cover";
        var cx = bs.coverPoint[0] - bot.x, cz = bs.coverPoint[1] - (bot.z || 0);
        var cl = Math.hypot(cx, cz);
        if (cl > 0.5) { moveX = cx / cl; moveZ = cz / cl; }
        speed = diff.speed + 0.5;
        if (target) {
          bot.rotY = Math.atan2(target.x - bot.x, (target.z || 0) - (bot.z || 0)) * 180 / Math.PI;
        }
      } else if (canSee && target) {
        bs.aiState = "combat";
        bs.coverPoint = null;
        var dx = (target.x - bot.x) / (toTarget || 1);
        var dz = ((target.z || 0) - (bot.z || 0)) / (toTarget || 1);
        bot.rotY = Math.atan2(dx, dz) * 180 / Math.PI;
        bs.strafeT -= dt;
        if (bs.strafeT <= 0) { bs.strafe = random() < 0.5 ? -1 : 1; bs.strafeT = 0.7 + random() * 1.1; }
        var keep = toTarget > 12 ? 1 : (toTarget < 6 ? -0.8 : 0);
        moveX = dx * keep + -dz * bs.strafe * 0.75;
        moveZ = dz * keep + dx * bs.strafe * 0.75;
        speed = diff.speed;
      } else if (bs.lastSeen && state.time - bs.lastSeenAt < 4) {
        // 最後に見た場所へ向かう
        bs.aiState = "hunt";
        var hx = bs.lastSeen[0] - bot.x, hz = bs.lastSeen[1] - (bot.z || 0);
        var hl = Math.hypot(hx, hz);
        if (hl > 1.2) { moveX = hx / hl; moveZ = hz / hl; }
        else bs.lastSeen = null;
        bot.rotY = Math.atan2(moveX, moveZ) * 180 / Math.PI;
        speed = diff.speed;
      } else {
        bs.aiState = "patrol";
        if (!bs.waypoint || dist2(bot.x, bot.z || 0, bs.waypoint[0], bs.waypoint[1]) < 1.2) {
          // 自チーム側から中央寄りを巡回する
          var side = bot.team === "blue" ? 1 : -1;
          bs.waypoint = [
            (random() * 2 - 1) * (bounds - 2.5),
            side * random() * (bounds - 3),
          ];
        }
        var wx = bs.waypoint[0] - bot.x, wz = bs.waypoint[1] - (bot.z || 0);
        var wl = Math.hypot(wx, wz) || 1;
        moveX = wx / wl; moveZ = wz / wl;
        bot.rotY = Math.atan2(moveX, moveZ) * 180 / Math.PI;
      }
      var ml = Math.hypot(moveX, moveZ);
      if (ml > 0.01) {
        bot.x += moveX / ml * speed * dt;
        bot.z = (bot.z || 0) + moveZ / ml * speed * dt;
      }
      bs.vy -= GRAVITY * dt;
      bot.y = (bot.y || 0) + bs.vy * dt;
      if (collideBody(bot, RADIUS) && bs.vy < 0) bs.vy = 0;

      // 撃つ: 見えて少ししてから、バースト射撃
      bs.cooldown -= dt;
      if (canSee && target && bs.seen > diff.reaction && bs.cooldown <= 0) {
        if (bs.burst <= 0) {
          bs.burst = diff.burst[0] + Math.floor(random() * (diff.burst[1] - diff.burst[0] + 1));
        }
        bs.burst -= 1;
        bs.cooldown = bs.burst > 0 ? 0.16
          : diff.pause[0] + random() * (diff.pause[1] - diff.pause[0]);
        var origin = eyeOf(bot);
        var targetSpeed = target === player ? Math.hypot(vel.x, vel.z) : 2.5;
        var err = (0.04 + toTarget * 0.011 + targetSpeed * 0.011) * diff.aimErr;
        var aim = [
          target.x + (random() - 0.5) * 2 * err * toTarget * 0.14,
          (target.y || 0) + 1.15 + (random() - 0.5) * 2 * err * toTarget * 0.1,
          (target.z || 0) + (random() - 0.5) * 2 * err * toTarget * 0.14,
        ];
        var dir = [aim[0] - origin[0], aim[1] - origin[1], aim[2] - origin[2]];
        var dl2 = Math.hypot(dir[0], dir[1], dir[2]) || 1;
        dir = [dir[0] / dl2, dir[1] / dl2, dir[2] / dl2];
        var tr = traceShot(origin, dir, [target]);
        emit({
          type: "botShot", from: origin, to: tr.point,
          hitPlayer: tr.kind === "body" && target === player,
          hitId: tr.kind === "body" ? target.id : null,
          hitKind: tr.kind, dist: toTarget, botId: bot.id,
        });
        if (tr.kind === "body") {
          var dmg = Math.round(diff.damage[0] + random() * (diff.damage[1] - diff.damage[0]));
          damageEntity(target, dmg, false, bot);
        }
      }
    }

    function stepRemotes(dt) {
      Object.keys(remotes).forEach(function (id) {
        var r = remotes[id], t = r.target, o = r.obj;
        if (!t) return;
        var k = Math.min(1, dt * 14);
        o.x += (t.x - o.x) * k;
        o.y += ((t.y || 0) - (o.y || 0)) * k;
        o.z += ((t.z || 0) - (o.z || 0)) * k;
        o.rotY = t.rotY !== undefined ? t.rotY : o.rotY;
        o.hp = t.hp;
        if (t.team) o.team = t.team;
        if (t.kills !== undefined) o.kills = t.kills;
        if (t.deaths !== undefined) o.deaths = t.deaths;
        o.crouching = !!t.crouching;
        o.visible = t.visible !== false && (t.hp === undefined || t.hp > 0);
      });
    }

    function restartMatch() {
      state.teamScore = { blue: 0, red: 0 };
      state.winner = null;
      state.matchOver = false;
      state.matchTime = 0;
      state.kills = 0; state.deaths = 0;
      if (player) { player.kills = 0; player.deaths = 0; }
      bots.forEach(function (b) {
        b.kills = 0; b.deaths = 0; b.hp = b.maxHp; b.visible = true;
        var s = spawnOf(b);
        b.x = s.x; b.y = s.y; b.z = s.z;
        botState[b.id].lastHp = b.hp;
        botState[b.id].coverPoint = null;
      });
      if (player) {
        var ps = spawnOf(player);
        player.x = ps.x; player.y = ps.y; player.z = ps.z;
        state.yaw = (ps.rotY - 180) * Math.PI / 180;
        state.pitch = 0;
        state.hp = state.maxHp;
        player.hp = state.maxHp;
        player.visible = true;
        state.alive = true;
      }
      state.weapons.forEach(function (w, i) { w.ammo = WEAPONS[i].mag; });
      syncWeapon();
      feed("新しい試合");
      emit({ type: "matchRestart" });
    }

    function step(input, dt) {
      input = input || {};
      dt = clamp(dt === undefined ? 1 / 60 : dt, 0.001, 0.05);
      state.time += dt;
      if (!state.matchOver) state.matchTime += dt;
      if (input.restart && state.matchOver) restartMatch();
      if (input.yaw !== undefined) state.yaw = input.yaw;
      if (input.pitch !== undefined) state.pitch = clamp(input.pitch, -1.45, 1.45);
      state.recoil = Math.max(0, state.recoil - dt * 7);
      state.hitmarker = Math.max(0, state.hitmarker - dt);
      state.hurtFlash = Math.max(0, state.hurtFlash - dt);
      state.killfeed = state.killfeed.filter(function (f) { return f.until > state.time; });
      if (player) stepPlayer(input, dt);
      if (state.mode !== "guest") bots.forEach(function (b) { stepBot(b, dt); });
      stepRemotes(dt);
      return state;
    }

    // ---- 通信相手 ----
    function addRemote(id, name, asset, team) {
      if (remotes[id]) return remotes[id].obj;
      var obj = {
        id: "remote-" + id, remoteId: id, name: name || "相手",
        asset: asset || "sample-enemy.glb", role: "remote",
        team: team === "blue" || team === "red" ? team : (state.team === "blue" ? "red" : "blue"),
        x: 0, y: 0, z: -6, w: 1, h: HEIGHT, d: 1, scale: 1, rotY: 0,
        visible: true, hp: 100, maxHp: 100, kills: 0, deaths: 0,
      };
      objects.push(obj);
      remotes[id] = { obj: obj, target: null };
      state.remoteCount = Object.keys(remotes).length;
      feed((name || "相手") + "が入ってきた");
      return obj;
    }
    function removeRemote(id) {
      var r = remotes[id];
      if (!r) return;
      var i = objects.indexOf(r.obj);
      if (i >= 0) objects.splice(i, 1);
      delete remotes[id];
      state.remoteCount = Object.keys(remotes).length;
    }
    function applyRemoteState(id, s) {
      var r = remotes[id];
      if (!r) addRemote(id, s && s.name, null, s && s.team);
      r = remotes[id];
      r.target = s;
      if (!r.seen) {
        r.obj.x = s.x; r.obj.y = s.y || 0; r.obj.z = s.z || 0;
        r.seen = true;
      }
    }
    function applyNetDamage(dmg, fromName, fromTeam) {
      // 相手に倒されたら、相手側でキルとチーム得点を数える
      var fakeAttacker = { role: "remote", name: fromName || "相手", team: fromTeam };
      damagePlayer(dmg, fromName || "相手", fakeAttacker);
    }
    function applyBotDamage(botId, dmg, headshot, fromName, fromTeam) {
      var bot = bots.filter(function (b) { return b.id === botId; })[0];
      if (!bot || bot.hp <= 0) return false;
      var attacker = { role: "remote", name: fromName || "相手", team: fromTeam || (bot.team === "blue" ? "red" : "blue"), kills: 0 };
      damageBot(bot, dmg, headshot, attacker);
      return true;
    }
    function remoteShot(id, shot) {
      emit({ type: "remoteShot", remoteId: id, from: shot.from, to: shot.to, weapon: shot.weapon });
    }
    // 自分のチームを決める（ホスト=青、ゲスト=赤 など）
    function setLocalTeam(team) {
      if (team !== "blue" && team !== "red") return;
      state.team = team;
      if (player) player.team = team;
    }

    function snapshot() {
      return {
        t: state.time,
        player: player ? {
          x: player.x, y: player.y || 0, z: player.z || 0,
          yaw: state.yaw, pitch: state.pitch,
          rotY: player.rotY || 0, hp: state.hp, visible: state.alive,
          kills: state.kills, deaths: state.deaths,
          team: state.team, weapon: state.weapon.id, crouching: state.crouching,
        } : null,
        bots: bots.map(function (b) {
          return {
            id: b.id, x: b.x, y: b.y || 0, z: b.z || 0, rotY: b.rotY || 0,
            hp: b.hp, visible: b.visible !== false, team: b.team,
            kills: b.kills || 0, deaths: b.deaths || 0,
          };
        }),
        match: {
          teamScore: { blue: state.teamScore.blue, red: state.teamScore.red },
          winner: state.winner, matchOver: state.matchOver, winScore: state.winScore,
        },
      };
    }
    function applyBotSnapshot(list) {
      (list || []).forEach(function (s) {
        var bot = bots.filter(function (b) { return b.id === s.id; })[0];
        if (!bot) return;
        bot.x = s.x; bot.y = s.y; bot.z = s.z; bot.rotY = s.rotY;
        bot.hp = s.hp; bot.visible = s.visible;
        if (s.team) bot.team = s.team;
        if (s.kills !== undefined) bot.kills = s.kills;
        if (s.deaths !== undefined) bot.deaths = s.deaths;
      });
    }
    function applyMatchSnapshot(match) {
      if (!match) return;
      if (match.teamScore) state.teamScore = { blue: match.teamScore.blue || 0, red: match.teamScore.red || 0 };
      state.winner = match.winner || null;
      state.matchOver = !!match.matchOver;
      if (match.winScore) state.winScore = match.winScore;
    }

    syncWeapon();
    return {
      state: state,
      player: player,
      bots: bots,
      walls: walls,
      spawns: spawns,
      objects: objects,
      events: events,
      step: step,
      shoot: function () { shoot({}); },
      startReload: startReload,
      switchWeapon: switchWeapon,
      restartMatch: restartMatch,
      damagePlayer: damagePlayer,
      addRemote: addRemote,
      removeRemote: removeRemote,
      applyRemoteState: applyRemoteState,
      applyNetDamage: applyNetDamage,
      applyBotDamage: applyBotDamage,
      remoteShot: remoteShot,
      snapshot: snapshot,
      applyBotSnapshot: applyBotSnapshot,
      applyMatchSnapshot: applyMatchSnapshot,
      setMode: function (mode) { state.mode = mode; },
      setLocalTeam: setLocalTeam,
      eye: function () { return player ? eyeOf(player) : [0, EYE, 0]; },
      lookDir: function () { return lookDir(state.yaw, state.pitch); },
      groundHeightAt: function (x, z, feetY) { return groundHeightAt(walls, x, z, feetY || 0); },
      drainEvents: function () { var e = events.slice(); events.length = 0; return e; },
    };
  }

  var api = {
    createArena: createArena,
    rayBox: rayBox,
    rayWall: rayWall,
    wallBox: wallBox,
    lookDir: lookDir,
    groundHeightAt: groundHeightAt,
    WEAPONS: WEAPONS,
    DIFFICULTY: DIFFICULTY,
    EYE: EYE, HEIGHT: HEIGHT, MAG: WEAPONS[0].mag,
  };
  global.GHubFPS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
