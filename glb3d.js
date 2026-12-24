// GLB（立体モデル）の読み込みと、3D表示に必要な計算。
// 外部ライブラリなし。ブラウザでも Node でも使える。
// 対応: 三角形の面、位置・法線・色・画像の貼り付け、置き場所の入れ子。
// 未対応: アニメーション、骨による変形、圧縮されたモデル（Dracoなど）。
(function (global) {
  "use strict";

  // ---------- 行列（列優先。WebGLにそのまま渡せる形） ----------
  function identity() {
    return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  }
  function multiply(a, b) {
    var out = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        var s = 0;
        for (var k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        out[c * 4 + r] = s;
      }
    }
    return out;
  }
  function translation(x, y, z) {
    var m = identity(); m[12] = x; m[13] = y; m[14] = z; return m;
  }
  function scaling(x, y, z) {
    var m = identity(); m[0] = x; m[5] = y; m[10] = z; return m;
  }
  function rotationY(rad) {
    var c = Math.cos(rad), s = Math.sin(rad);
    return [c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1];
  }
  function perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var m = new Array(16).fill(0);
    m[0] = f / aspect; m[5] = f;
    m[10] = (far + near) / (near - far); m[11] = -1;
    m[14] = (2 * far * near) / (near - far);
    return m;
  }
  function normalize3(v) {
    var len = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }
  function cross(a, b) {
    return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  }
  function lookAt(eye, target, up) {
    var z = normalize3([eye[0]-target[0], eye[1]-target[1], eye[2]-target[2]]);
    var x = normalize3(cross(up, z));
    var y = cross(z, x);
    return [
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -(x[0]*eye[0]+x[1]*eye[1]+x[2]*eye[2]),
      -(y[0]*eye[0]+y[1]*eye[1]+y[2]*eye[2]),
      -(z[0]*eye[0]+z[1]*eye[1]+z[2]*eye[2]), 1,
    ];
  }
  function transformPoint(m, p) {
    var x = p[0], y = p[1], z = p[2];
    var w = m[3]*x + m[7]*y + m[11]*z + m[15] || 1;
    return [
      (m[0]*x + m[4]*y + m[8]*z + m[12]) / w,
      (m[1]*x + m[5]*y + m[9]*z + m[13]) / w,
      (m[2]*x + m[6]*y + m[10]*z + m[14]) / w,
    ];
  }
  // 画面上の位置（ピクセル）に直す。選ぶ操作に使う。
  function projectPoint(mvp, p, width, height) {
    var q = transformPoint(mvp, p);
    return { x: (q[0] * 0.5 + 0.5) * width, y: (0.5 - q[1] * 0.5) * height, z: q[2] };
  }
  function quaternionMatrix(q) {
    var x = q[0], y = q[1], z = q[2], w = q[3];
    var x2=x+x, y2=y+y, z2=z+z;
    var xx=x*x2, xy=x*y2, xz=x*z2, yy=y*y2, yz=y*z2, zz=z*z2, wx=w*x2, wy=w*y2, wz=w*z2;
    return [
      1-(yy+zz), xy+wz, xz-wy, 0,
      xy-wz, 1-(xx+zz), yz+wx, 0,
      xz+wy, yz-wx, 1-(xx+yy), 0,
      0,0,0,1,
    ];
  }

  // ---------- GLB の読み込み ----------
  function decodeDataURL(data) {
    if (data instanceof ArrayBuffer) return data;
    if (typeof data !== "string") throw new Error("モデルのデータがありません");
    var comma = data.indexOf(",");
    var base64 = comma >= 0 ? data.slice(comma + 1) : data;
    var binary;
    if (typeof atob !== "undefined") {
      binary = atob(base64);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    }
    return Buffer.from(base64, "base64").buffer;
  }

  function parseGLB(data) {
    var buffer = decodeDataURL(data);
    var view = new DataView(buffer);
    if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) {
      throw new Error("GLBファイルではありません");
    }
    var json = null, bin = null;
    var offset = 12;
    while (offset + 8 <= buffer.byteLength) {
      var length = view.getUint32(offset, true);
      var type = view.getUint32(offset + 4, true);
      var start = offset + 8;
      if (type === 0x4e4f534a) { // JSON
        json = JSON.parse(new TextDecoder("utf-8").decode(new Uint8Array(buffer, start, length)));
      } else if (type === 0x004e4942) { // BIN
        bin = new Uint8Array(buffer, start, length);
      }
      offset = start + length;
    }
    if (!json) throw new Error("GLBの中身が読めませんでした");
    return { json: json, bin: bin || new Uint8Array(0) };
  }

  var COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  function readAccessor(json, bin, index) {
    var accessor = json.accessors[index];
    if (!accessor) throw new Error("モデルのデータが欠けています");
    if (accessor.sparse) throw new Error("この形式のモデルにはまだ対応していません");
    var count = accessor.count;
    var size = COMPONENTS[accessor.type];
    if (!size) throw new Error("この形式のモデルにはまだ対応していません");
    var out = new Float32Array(count * size);
    if (accessor.bufferView === undefined) return out;
    var bv = json.bufferViews[accessor.bufferView];
    if (!bv || (bv.buffer || 0) !== 0) throw new Error("外のファイルを参照するモデルには対応していません");
    var typeSize = { 5120:1, 5121:1, 5122:2, 5123:2, 5125:4, 5126:4 }[accessor.componentType];
    if (!typeSize) throw new Error("この形式のモデルにはまだ対応していません");
    var stride = bv.byteStride || size * typeSize;
    var base = (bv.byteOffset || 0) + (accessor.byteOffset || 0);
    var dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (var i = 0; i < count; i++) {
      for (var c = 0; c < size; c++) {
        var at = base + i * stride + c * typeSize;
        var v;
        switch (accessor.componentType) {
          case 5120: v = dv.getInt8(at); if (accessor.normalized) v = Math.max(v / 127, -1); break;
          case 5121: v = dv.getUint8(at); if (accessor.normalized) v /= 255; break;
          case 5122: v = dv.getInt16(at, true); if (accessor.normalized) v = Math.max(v / 32767, -1); break;
          case 5123: v = dv.getUint16(at, true); if (accessor.normalized) v /= 65535; break;
          case 5125: v = dv.getUint32(at, true); break;
          default: v = dv.getFloat32(at, true);
        }
        out[i * size + c] = v;
      }
    }
    return out;
  }
  function readIndices(json, bin, index, vertexCount) {
    if (index === undefined) {
      var seq = new Uint32Array(vertexCount);
      for (var i = 0; i < vertexCount; i++) seq[i] = i;
      return seq;
    }
    var raw = readAccessor(json, bin, index);
    var out = new Uint32Array(raw.length);
    for (var j = 0; j < raw.length; j++) out[j] = raw[j];
    return out;
  }
  function expandTriangles(indices, mode) {
    if (mode === undefined || mode === 4) return indices;
    var out = [];
    if (mode === 5) { // strip
      for (var i = 0; i + 2 < indices.length; i++) {
        if (i % 2) out.push(indices[i+1], indices[i], indices[i+2]);
        else out.push(indices[i], indices[i+1], indices[i+2]);
      }
      return new Uint32Array(out);
    }
    if (mode === 6) { // fan
      for (var j = 1; j + 1 < indices.length; j++) out.push(indices[0], indices[j], indices[j+1]);
      return new Uint32Array(out);
    }
    throw new Error("三角形ではないモデルにはまだ対応していません");
  }
  function computeNormals(positions, indices) {
    var normals = new Float32Array(positions.length);
    for (var i = 0; i + 2 < indices.length; i += 3) {
      var a = indices[i] * 3, b = indices[i+1] * 3, c = indices[i+2] * 3;
      var u = [positions[b]-positions[a], positions[b+1]-positions[a+1], positions[b+2]-positions[a+2]];
      var v = [positions[c]-positions[a], positions[c+1]-positions[a+1], positions[c+2]-positions[a+2]];
      var n = cross(u, v);
      [a, b, c].forEach(function (at) {
        normals[at] += n[0]; normals[at+1] += n[1]; normals[at+2] += n[2];
      });
    }
    for (var j = 0; j < normals.length; j += 3) {
      var len = Math.hypot(normals[j], normals[j+1], normals[j+2]) || 1;
      normals[j] /= len; normals[j+1] /= len; normals[j+2] /= len;
    }
    return normals;
  }

  // GLBを、描ける形（面の集まり＋大きさ）に直す。入れ子の置き場所は焼き込む。
  function buildModel(data) {
    var parsed = parseGLB(data);
    var json = parsed.json, bin = parsed.bin;
    if (json.extensionsRequired && json.extensionsRequired.length) {
      throw new Error("圧縮など特別な形式のモデルにはまだ対応していません");
    }
    var images = (json.images || []).map(function (image) {
      if (image.bufferView === undefined) return null;
      var bv = json.bufferViews[image.bufferView];
      if (!bv || (bv.buffer || 0) !== 0) return null;
      var start = bv.byteOffset || 0;
      return { mime: image.mimeType || "image/png", bytes: bin.slice(start, start + bv.byteLength) };
    });

    var primitives = [];
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];

    function addMesh(meshIndex, world) {
      var mesh = json.meshes[meshIndex];
      if (!mesh) return;
      mesh.primitives.forEach(function (prim) {
        if (!prim.attributes || prim.attributes.POSITION === undefined) return;
        var rawPos = readAccessor(json, bin, prim.attributes.POSITION);
        var count = rawPos.length / 3;
        var positions = new Float32Array(rawPos.length);
        for (var i = 0; i < count; i++) {
          var p = transformPoint(world, [rawPos[i*3], rawPos[i*3+1], rawPos[i*3+2]]);
          positions[i*3] = p[0]; positions[i*3+1] = p[1]; positions[i*3+2] = p[2];
          for (var a = 0; a < 3; a++) {
            if (p[a] < min[a]) min[a] = p[a];
            if (p[a] > max[a]) max[a] = p[a];
          }
        }
        var indices = expandTriangles(readIndices(json, bin, prim.indices, count), prim.mode);
        var normals;
        if (prim.attributes.NORMAL !== undefined) {
          var rawN = readAccessor(json, bin, prim.attributes.NORMAL);
          normals = new Float32Array(rawN.length);
          for (var j = 0; j < count; j++) {
            // 向きだけ回す（大きさの違いは正規化で吸収する）
            var n = [
              world[0]*rawN[j*3] + world[4]*rawN[j*3+1] + world[8]*rawN[j*3+2],
              world[1]*rawN[j*3] + world[5]*rawN[j*3+1] + world[9]*rawN[j*3+2],
              world[2]*rawN[j*3] + world[6]*rawN[j*3+1] + world[10]*rawN[j*3+2],
            ];
            n = normalize3(n);
            normals[j*3] = n[0]; normals[j*3+1] = n[1]; normals[j*3+2] = n[2];
          }
        } else {
          normals = computeNormals(positions, indices);
        }
        var uvs = prim.attributes.TEXCOORD_0 !== undefined
          ? readAccessor(json, bin, prim.attributes.TEXCOORD_0) : null;
        var colors = null;
        if (prim.attributes.COLOR_0 !== undefined) {
          var rawC = readAccessor(json, bin, prim.attributes.COLOR_0);
          var per = rawC.length / count;
          colors = new Float32Array(count * 3);
          for (var k = 0; k < count; k++) {
            colors[k*3] = rawC[k*per]; colors[k*3+1] = rawC[k*per+1]; colors[k*3+2] = rawC[k*per+2];
          }
        }
        var material = { color: [1,1,1,1], image: null, doubleSided: false, blend: false };
        if (prim.material !== undefined && json.materials && json.materials[prim.material]) {
          var mat = json.materials[prim.material];
          var pbr = mat.pbrMetallicRoughness || {};
          if (pbr.baseColorFactor) material.color = pbr.baseColorFactor.slice();
          if (pbr.baseColorTexture && json.textures) {
            var tex = json.textures[pbr.baseColorTexture.index];
            if (tex && images[tex.source]) material.image = images[tex.source];
          }
          material.doubleSided = !!mat.doubleSided;
          material.blend = mat.alphaMode === "BLEND" || material.color[3] < 1;
        }
        primitives.push({
          positions: positions, normals: normals, uvs: uvs, colors: colors,
          indices: indices, material: material,
        });
      });
    }

    function walk(nodeIndex, parent) {
      var node = json.nodes[nodeIndex];
      if (!node) return;
      var local;
      if (node.matrix) local = node.matrix.slice();
      else {
        local = translation.apply(null, node.translation || [0,0,0]);
        if (node.rotation) local = multiply(local, quaternionMatrix(node.rotation));
        if (node.scale) local = multiply(local, scaling.apply(null, node.scale));
      }
      var world = multiply(parent, local);
      if (node.mesh !== undefined) addMesh(node.mesh, world);
      (node.children || []).forEach(function (child) { walk(child, world); });
    }

    var scene = (json.scenes || [])[json.scene || 0];
    if (scene && scene.nodes) scene.nodes.forEach(function (n) { walk(n, identity()); });
    else (json.nodes || []).forEach(function (_, i) { walk(i, identity()); });

    if (!primitives.length) throw new Error("描ける面がモデルにありませんでした");
    var size = [max[0]-min[0], max[1]-min[1], max[2]-min[2]];
    return {
      primitives: primitives,
      bounds: {
        min: min, max: max, size: size,
        center: [(min[0]+max[0])/2, (min[1]+max[1])/2, (min[2]+max[2])/2],
        maxDim: Math.max(size[0], size[1], size[2]) || 1,
      },
      hasAnimation: !!(json.animations && json.animations.length),
      hasSkin: !!(json.skins && json.skins.length),
    };
  }

  // ---------- 見本のモデル（最初から置けるGLBをその場で作る） ----------
  function makeSampleDataURL(kind) {
    var positions = [], normals = [], colors = [], indices = [];
    function quad(a, b, c, d, color) {
      var base = positions.length / 3;
      var u = [b[0]-a[0], b[1]-a[1], b[2]-a[2]];
      var v = [d[0]-a[0], d[1]-a[1], d[2]-a[2]];
      var n = normalize3(cross(u, v));
      [a, b, c, d].forEach(function (p) {
        positions.push(p[0], p[1], p[2]);
        normals.push(n[0], n[1], n[2]);
        colors.push(color[0], color[1], color[2]);
      });
      indices.push(base, base+1, base+2, base, base+2, base+3);
    }
    function tri(a, b, c, color) {
      var base = positions.length / 3;
      var u = [b[0]-a[0], b[1]-a[1], b[2]-a[2]];
      var v = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
      var n = normalize3(cross(u, v));
      [a, b, c].forEach(function (p) {
        positions.push(p[0], p[1], p[2]);
        normals.push(n[0], n[1], n[2]);
        colors.push(color[0], color[1], color[2]);
      });
      indices.push(base, base+1, base+2);
    }
    function box(cx, cy, cz, sx, sy, sz, color) {
      var x0=cx-sx/2, x1=cx+sx/2, y0=cy-sy/2, y1=cy+sy/2, z0=cz-sz/2, z1=cz+sz/2;
      quad([x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1], color);
      quad([x1,y0,z0],[x0,y0,z0],[x0,y1,z0],[x1,y1,z0], color);
      quad([x1,y0,z1],[x1,y0,z0],[x1,y1,z0],[x1,y1,z1], color);
      quad([x0,y0,z0],[x0,y0,z1],[x0,y1,z1],[x0,y1,z0], color);
      quad([x0,y1,z1],[x1,y1,z1],[x1,y1,z0],[x0,y1,z0], color);
      quad([x0,y0,z0],[x1,y0,z0],[x1,y0,z1],[x0,y0,z1], color);
    }
    if (kind === "coin") {
      var seg = 28, r = 0.5, half = 0.09;
      var gold = [0.89, 0.69, 0.17], dark = [0.66, 0.49, 0.05];
      for (var i = 0; i < seg; i++) {
        var a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
        var p = function (a, z) { return [Math.cos(a)*r, Math.sin(a)*r + 0.5, z]; };
        quad(p(a1, half), p(a0, half), p(a0, -half), p(a1, -half), dark);
        tri([0, 0.5, half], p(a0, half), p(a1, half), gold);
        tri([0, 0.5, -half], p(a1, -half), p(a0, -half), gold);
      }
    } else if (kind === "wall") {
      // 壁（1×1×1）。伸ばして使うので、継ぎ目と縁で壁らしく見せる
      var wb = [0.45, 0.5, 0.55], wd = [0.3, 0.34, 0.4], wt = [0.58, 0.62, 0.66];
      box(0, 0.5, 0, 1, 1, 1, wb);
      box(0, 0.98, 0, 1.02, 0.05, 1.02, wt);
      box(0, 0.5, 0.505, 1, 0.045, 0.012, wd);
      box(0, 0.5, -0.505, 1, 0.045, 0.012, wd);
      box(0.505, 0.5, 0, 0.012, 0.045, 1, wd);
      box(-0.505, 0.5, 0, 0.012, 0.045, 1, wd);
      box(0, 0.25, 0.505, 0.045, 0.5, 0.012, wd);
      box(0, 0.75, 0.505, 0.045, 0.5, 0.012, wd);
      box(0, 0.25, -0.505, 0.045, 0.5, 0.012, wd);
      box(0, 0.75, -0.505, 0.045, 0.5, 0.012, wd);
    } else if (kind === "block") {
      // 障害物の箱（1×1×1）。縁取りで箱らしく見せる
      var base = [0.32, 0.42, 0.47], edge = [0.2, 0.28, 0.32], top = [0.42, 0.54, 0.59];
      box(0, 0.5, 0, 0.96, 0.96, 0.96, base);
      box(0, 0.97, 0, 1, 0.06, 1, top);
      box(0, 0.03, 0, 1, 0.06, 1, edge);
      [-0.47, 0.47].forEach(function (x) {
        [-0.47, 0.47].forEach(function (z) { box(x, 0.5, z, 0.06, 1, 0.06, edge); });
      });
      box(0, 0.5, 0.49, 0.6, 0.12, 0.02, edge);
      box(0, 0.5, -0.49, 0.6, 0.12, 0.02, edge);
    } else if (kind === "ramp") {
      // 坂（1×1×1）。-z 側が高く、+z 側が地面。伸ばして使う
      var rc = [0.42, 0.47, 0.52], rd = [0.3, 0.34, 0.4], rt = [0.55, 0.6, 0.64];
      quad([-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5], rt); // 斜面
      quad([-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5], rd); // 背面
      tri([-0.5, 0, 0.5], [-0.5, 1, -0.5], [-0.5, 0, -0.5], rc);
      tri([0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], rc);
      quad([-0.5, 0, 0.5], [-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], rd);
      // 斜面の滑り止めの線
      [0.28, 0.02, -0.24].forEach(function (z) {
        var y = (0.5 - z);
        box(0, y + 0.012, z, 1.0, 0.025, 0.05, rd);
      });
    } else if (kind === "spawn") {
      // スポーン地点の目印（平たい台。再生中は見えない）
      box(0, 0.04, 0, 1, 0.08, 1, [0.2, 0.55, 0.35]);
      box(0, 0.1, 0, 0.7, 0.05, 0.7, [0.35, 0.8, 0.5]);
      box(0, 0.35, 0, 0.12, 0.5, 0.12, [0.9, 0.95, 0.9]);
    } else {
      // 主人公（青）と敵（赤）。同じ形で色と目つきを変える
      var enemy = kind === "enemy";
      var body = enemy ? [0.78, 0.24, 0.2] : [0.23, 0.48, 0.84];
      var limb = enemy ? [0.55, 0.16, 0.14] : [0.17, 0.37, 0.64];
      var head = enemy ? [0.3, 0.16, 0.16] : [0.86, 0.91, 0.97];
      box(0, 0.95, 0, 0.62, 0.78, 0.36, body);                      // 体
      box(0, 1.58, 0, 0.44, 0.44, 0.4, head);                       // 頭
      if (enemy) {
        box(0, 1.62, 0.21, 0.14, 0.14, 0.02, [1, 0.78, 0.15]);      // 一つ目
        box(-0.3, 1.86, 0, 0.1, 0.18, 0.1, limb);                   // 角
        box(0.3, 1.86, 0, 0.1, 0.18, 0.1, limb);
      } else {
        box(0, 1.62, 0.21, 0.3, 0.1, 0.02, [0.13, 0.2, 0.3]);       // 目の帯
        if (kind === "ally") box(0, 1.12, 0.19, 0.64, 0.14, 0.02, [0.98, 0.62, 0.1]); // 味方の帯
      }
      box(-0.44, 0.98, 0, 0.2, 0.66, 0.24, limb);                   // 腕
      box(0.44, 0.98, 0, 0.2, 0.66, 0.24, limb);
      box(-0.17, 0.28, 0, 0.24, 0.56, 0.28, [0.16, 0.22, 0.32]);    // 脚
      box(0.17, 0.28, 0, 0.24, 0.56, 0.28, [0.16, 0.22, 0.32]);
    }

    var posArr = new Float32Array(positions);
    var norArr = new Float32Array(normals);
    var colArr = new Float32Array(colors);
    var idxArr = new Uint32Array(indices);
    var chunks = [posArr, norArr, colArr, idxArr];
    var binLength = 0;
    chunks.forEach(function (c) { binLength += c.byteLength; });
    var bin = new Uint8Array(binLength);
    var offsets = [], at = 0;
    chunks.forEach(function (c) {
      offsets.push(at);
      bin.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), at);
      at += c.byteLength;
    });
    var min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
    for (var j = 0; j < positions.length; j += 3) {
      for (var a2 = 0; a2 < 3; a2++) {
        min[a2] = Math.min(min[a2], positions[j+a2]);
        max[a2] = Math.max(max[a2], positions[j+a2]);
      }
    }
    var json = {
      asset: { version: "2.0", generator: "ghub-engine sample" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0, name: kind }],
      meshes: [{ primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 },
        indices: 3, material: 0,
      }] }],
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [1,1,1,1] } }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: posArr.length/3, type: "VEC3", min: min, max: max },
        { bufferView: 1, componentType: 5126, count: norArr.length/3, type: "VEC3" },
        { bufferView: 2, componentType: 5126, count: colArr.length/3, type: "VEC3" },
        { bufferView: 3, componentType: 5125, count: idxArr.length, type: "SCALAR" },
      ],
      bufferViews: chunks.map(function (c, i) {
        return { buffer: 0, byteOffset: offsets[i], byteLength: c.byteLength };
      }),
      buffers: [{ byteLength: binLength }],
    };
    var jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    var jsonPad = (4 - jsonBytes.length % 4) % 4;
    var binPad = (4 - bin.length % 4) % 4;
    var total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.length + binPad;
    var out = new Uint8Array(total);
    var dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonBytes.length + jsonPad, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    for (var p1 = 0; p1 < jsonPad; p1++) out[20 + jsonBytes.length + p1] = 0x20;
    var binAt = 20 + jsonBytes.length + jsonPad;
    dv.setUint32(binAt, bin.length + binPad, true);
    dv.setUint32(binAt + 4, 0x004e4942, true);
    out.set(bin, binAt + 8);

    var base64;
    if (typeof btoa !== "undefined") {
      var s = "";
      for (var k = 0; k < out.length; k += 8192) {
        s += String.fromCharCode.apply(null, out.subarray(k, k + 8192));
      }
      base64 = btoa(s);
    } else {
      base64 = Buffer.from(out).toString("base64");
    }
    return "data:model/gltf-binary;base64," + base64;
  }

  var api = {
    parseGLB: parseGLB,
    buildModel: buildModel,
    makeSampleDataURL: makeSampleDataURL,
    identity: identity,
    multiply: multiply,
    translation: translation,
    scaling: scaling,
    rotationY: rotationY,
    perspective: perspective,
    lookAt: lookAt,
    transformPoint: transformPoint,
    projectPoint: projectPoint,
  };
  global.GHubGLB = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
