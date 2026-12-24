// オンライン対戦の通信部分。
//
// 仕組み:
// - ゲームのデータ（位置・撃つ・ダメージ）は WebRTC の P2P で直接やり取りする。
//   自前のゲームサーバーは無い。
// - 最初に相手を見つける「仲介」だけ、無料の公開サービス PeerJS Cloud
//   （peerjs.com の公開ブローカー）に頼る。部屋コードはその仲介に登録する名前。
//   ライブラリ本体は、部屋を作る／入るときだけ配布元（jsDelivr）から読み込む。
//   中継サーバー（TURN）は無いので、回線によっては直接つながらないことがある。
//   つまりオンライン対戦にはネット接続が要り、仲介サービスが止まれば
//   新しい部屋は作れない（つながった後のデータは P2P なので仲介を通らない）。
// - 部屋を作った人がホスト。入った人はホストにつながり、ホストが全員へ中継する。
//   ボットの計算はホストがやる。
//
// 送るもの（type）:
//   hello  … 名前
//   state  … 自分の位置・向き・体力（＋ホストはボットの状態も）
//   shot   … 撃った弾道（相手の画面で見せるため）
//   damage … 弾が当たった知らせ（当たった相手／ボットとダメージ量）
//   leave  … 部屋を出る
(function (global) {
  "use strict";

  var PEERJS_SRC = "https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js";
  var ROOM_PREFIX = "ghubfps-";

  function makeRoomCode(random) {
    var chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    var code = "";
    var rnd = random || Math.random;
    for (var i = 0; i < 6; i++) code += chars[Math.floor(rnd() * chars.length)];
    return code;
  }
  function normalizeRoomCode(text) {
    return String(text || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  }
  // 招待リンク: ...#room=ABC123
  function roomFromHash(hash) {
    var m = /[#&]room=([A-Za-z0-9]+)/.exec(hash || "");
    return m ? normalizeRoomCode(m[1]) : null;
  }
  function inviteLink(baseUrl, code) {
    return String(baseUrl).split("#")[0] + "#room=" + normalizeRoomCode(code);
  }

  // 送受信の芯。transport は {send(toId, msg), broadcast(msg), close()} を持ち、
  // 受け取ったものは session.receive(fromId, msg) に渡す。
  // テストでは偽の transport をつないで確認できる。
  function createSession(opts) {
    opts = opts || {};
    var role = opts.role || "host"; // host / guest
    var myId = opts.id || "me";
    var name = opts.name || "プレイヤー";
    var transport = opts.transport;
    var peers = {}; // id -> {name}
    var seq = 0;
    var closed = false;

    function send(type, data, toId) {
      if (closed) return;
      var msg = { v: 1, type: type, from: myId, name: name, seq: seq++, t: Date.now(), data: data || {} };
      if (toId) transport.send(toId, msg);
      else if (role === "host") transport.broadcast(msg);
      else transport.send(opts.hostId || "host", msg);
    }

    function receive(fromId, msg) {
      if (closed || !msg || msg.from === myId) return;
      // ホストは、入った人からの知らせを他の全員へ中継する
      if (role === "host" && fromId !== myId) {
        transport.broadcast(msg, fromId);
      }
      if (msg.type === "hello") {
        var isNew = !peers[msg.from];
        peers[msg.from] = { name: msg.name };
        if (isNew && opts.onPeerJoin) opts.onPeerJoin(msg.from, msg.name);
        if (role === "host") {
          // 後から入った人に、今いる全員を教える
          Object.keys(peers).forEach(function (id) {
            if (id !== msg.from) {
              transport.send(msg.from, {
                v: 1, type: "hello", from: id, name: peers[id].name, seq: 0, data: {},
              });
            }
          });
          send("hello", {}, msg.from);
        }
        return;
      }
      if (msg.type === "leave") {
        var was = peers[msg.from];
        delete peers[msg.from];
        if (was && opts.onPeerLeave) opts.onPeerLeave(msg.from, was.name);
        return;
      }
      if (!peers[msg.from]) {
        peers[msg.from] = { name: msg.name };
        if (opts.onPeerJoin) opts.onPeerJoin(msg.from, msg.name);
      }
      if (opts.onMessage) opts.onMessage(msg.from, msg.type, msg.data, msg.name);
    }

    return {
      role: role,
      id: myId,
      peers: function () { return Object.keys(peers).map(function (id) { return { id: id, name: peers[id].name }; }); },
      peerCount: function () { return Object.keys(peers).length; },
      hello: function () { send("hello", {}); },
      sendState: function (state) { send("state", state); },
      sendShot: function (shot) { send("shot", shot); },
      sendDamage: function (damage) { send("damage", damage); },
      send: function (type, data) { send(type, data); },
      receive: receive,
      peerGone: function (id) {
        var was = peers[id];
        delete peers[id];
        if (was && opts.onPeerLeave) opts.onPeerLeave(id, was.name);
      },
      leave: function () {
        if (closed) return;
        try { send("leave", {}); } catch (e) { /* 出るだけ */ }
        closed = true;
        if (transport.close) transport.close();
      },
    };
  }

  // ---- PeerJS（仲介は公開ブローカー、データは WebRTC P2P） ----
  var peerJsPromise = null;
  function loadPeerJS() {
    if (global.Peer) return Promise.resolve(global.Peer);
    if (peerJsPromise) return peerJsPromise;
    peerJsPromise = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = PEERJS_SRC;
      s.async = true;
      s.onload = function () {
        if (global.Peer) resolve(global.Peer);
        else reject(new Error("通信ライブラリを読み込めませんでした"));
      };
      s.onerror = function () {
        peerJsPromise = null;
        reject(new Error("通信ライブラリを読み込めませんでした（ネット接続を確認してください）"));
      };
      document.head.appendChild(s);
    });
    return peerJsPromise;
  }

  // 部屋を作る／入る。opts: {name, onStatus(text), onPeerJoin, onPeerLeave, onMessage}
  // 返り値: Promise<{session, code, role}>
  function joinOnline(code, opts) {
    opts = opts || {};
    var isHost = !code;
    var roomCode = isHost ? makeRoomCode() : normalizeRoomCode(code);
    var status = opts.onStatus || function () {};
    status(isHost ? "部屋を作っています…" : "部屋 " + roomCode + " に入っています…");
    return loadPeerJS().then(function (Peer) {
      return new Promise(function (resolve, reject) {
        var myId = isHost ? "host" : "guest-" + Math.random().toString(36).slice(2, 9);
        var peer = isHost ? new Peer(ROOM_PREFIX + roomCode) : new Peer();
        var conns = {}; // 相手のpeer id -> DataConnection
        var settled = false;
        var session = null;

        function fail(err) {
          if (!settled) { settled = true; reject(err); }
          else status("通信エラー: " + (err && err.message ? err.message : err));
        }

        var transport = {
          send: function (toId, msg) {
            // toId は session 上の id。ホスト宛ては部屋コードの peer へ。
            var target = toId === "host" ? ROOM_PREFIX + roomCode : toId;
            var conn = conns[target];
            if (!conn) {
              Object.keys(conns).forEach(function (pid) {
                if (conns[pid].__sessionId === toId) conn = conns[pid];
              });
            }
            if (conn && conn.open) conn.send(msg);
          },
          broadcast: function (msg, exceptSessionId) {
            Object.keys(conns).forEach(function (pid) {
              var conn = conns[pid];
              if (!conn.open) return;
              if (exceptSessionId && conn.__sessionId === exceptSessionId) return;
              conn.send(msg);
            });
          },
          close: function () {
            Object.keys(conns).forEach(function (pid) { try { conns[pid].close(); } catch (e) {} });
            try { peer.destroy(); } catch (e) {}
          },
        };

        session = createSession({
          role: isHost ? "host" : "guest",
          id: myId,
          name: opts.name || "プレイヤー",
          transport: transport,
          onPeerJoin: opts.onPeerJoin,
          onPeerLeave: opts.onPeerLeave,
          onMessage: opts.onMessage,
        });

        function wireConn(conn) {
          conns[conn.peer] = conn;
          conn.on("data", function (msg) {
            if (msg && msg.from) conn.__sessionId = msg.from;
            session.receive(msg && msg.from, msg);
          });
          conn.on("close", function () {
            delete conns[conn.peer];
            if (conn.__sessionId) session.peerGone(conn.__sessionId);
            if (!isHost) status("ホストとの通信が切れました");
            else status("相手が部屋を出ました");
          });
          conn.on("error", function (err) { status("通信エラー: " + err); });
        }

        peer.on("error", function (err) {
          var type = err && err.type;
          if (type === "unavailable-id") {
            fail(new Error("その部屋コードは使われています。もう一度「部屋を作る」を押してください"));
          } else if (type === "peer-unavailable") {
            fail(new Error("部屋 " + roomCode + " が見つかりません。コードと、相手が部屋を開いているか確認してください"));
          } else if (type === "network" || type === "server-error" || type === "socket-error") {
            fail(new Error("仲介サーバー（PeerJS）につながりませんでした。ネット接続を確認してください"));
          } else {
            fail(err instanceof Error ? err : new Error(String(err && err.message || err)));
          }
        });

        if (isHost) {
          peer.on("open", function () {
            status("部屋 " + roomCode + " を開きました。相手にコードか招待リンクを渡してください");
            if (!settled) { settled = true; resolve({ session: session, code: roomCode, role: "host" }); }
          });
          peer.on("connection", function (conn) {
            wireConn(conn);
            conn.on("open", function () { session.hello(); });
          });
        } else {
          peer.on("open", function () {
            var conn = peer.connect(ROOM_PREFIX + roomCode, { reliable: true });
            wireConn(conn);
            conn.on("open", function () {
              status("部屋 " + roomCode + " に入りました");
              session.hello();
              if (!settled) { settled = true; resolve({ session: session, code: roomCode, role: "guest" }); }
            });
          });
        }
        // つながらないまま固まらないように
        setTimeout(function () {
          if (!settled) fail(new Error("つながりませんでした。コードとネット接続を確認してください"));
        }, 20000);
      });
    });
  }

  var api = {
    createSession: createSession,
    joinOnline: joinOnline,
    makeRoomCode: makeRoomCode,
    normalizeRoomCode: normalizeRoomCode,
    roomFromHash: roomFromHash,
    inviteLink: inviteLink,
    brokerNote: "仲介は無料の公開サービス PeerJS Cloud、ゲームデータは WebRTC P2P",
  };
  global.GHubNet = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
