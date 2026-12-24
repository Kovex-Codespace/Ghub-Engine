// GHubScript を JavaScript に変換する、小さな変換器。
// ブラウザでも Node でも使える。
(function (global) {
  "use strict";

  // 文字列の中身を壊さずに、言葉の置き換えをする
  function replaceWordsOutsideStrings(text) {
    var parts = text.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g);
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) continue; // 文字列の中は触らない
      parts[i] = parts[i]
        .replace(/\band\b/g, "&&")
        .replace(/\bor\b/g, "||")
        .replace(/\bnot\b/g, "!")
        .replace(/\btrue\b/g, "true")
        .replace(/\bfalse\b/g, "false");
    }
    return parts.join("");
  }

  function indentOf(line) {
    var n = 0;
    for (var i = 0; i < line.length; i++) {
      if (line[i] === " ") n += 1;
      else if (line[i] === "\t") n += 2;
      else break;
    }
    return n;
  }

  // 1行を JavaScript の文に変える。開く波かっこで終わる場合は close を返す。
  function convertLine(text) {
    var m;
    text = replaceWordsOutsideStrings(text);

    // on update: / on start:
    m = text.match(/^on\s+(update|start)\s*:\s*$/);
    if (m) {
      var arr = m[1] === "update" ? "__onUpdate" : "__onStart";
      return { code: arr + ".push(function () {", close: "});", kind: "on" };
    }
    // on touch(a, b):
    m = text.match(/^on\s+touch\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*:\s*$/);
    if (m) {
      return {
        code:
          "__onTouch.push({ getA: function () { return " + m[1] +
          "; }, getB: function () { return " + m[2] +
          "; }, fn: function (" + m[1] + ", " + m[2] + ") {",
        close: "} });",
        kind: "on",
      };
    }
    // func name(args):
    m = text.match(/^func\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:\s*$/);
    if (m) {
      return { code: "function " + m[1] + "(" + m[2] + ") {", close: "}", kind: "func" };
    }
    // if 条件: 文   （1行で済む形）
    m = text.match(/^if\s+(.+?):\s+(.+)$/);
    if (m) return { code: "if (" + m[1] + ") { " + ensureSemi(m[2]) + " }", kind: "stmt" };
    // if 条件:
    m = text.match(/^if\s+(.+?):\s*$/);
    if (m) return { code: "if (" + m[1] + ") {", close: "}", kind: "if" };
    // elif 条件: 文
    m = text.match(/^elif\s+(.+?):\s+(.+)$/);
    if (m) return { code: "else if (" + m[1] + ") { " + ensureSemi(m[2]) + " }", kind: "else" };
    // elif 条件:
    m = text.match(/^elif\s+(.+?):\s*$/);
    if (m) return { code: "else if (" + m[1] + ") {", close: "}", kind: "else" };
    // else: 文
    m = text.match(/^else\s*:\s+(.+)$/);
    if (m) return { code: "else { " + ensureSemi(m[1]) + " }", kind: "else" };
    // else:
    if (/^else\s*:\s*$/.test(text)) return { code: "else {", close: "}", kind: "else" };
    // while 条件:
    m = text.match(/^while\s+(.+?):\s*$/);
    if (m) return { code: "while (" + m[1] + ") {", close: "}", kind: "block" };
    // repeat 回数:
    m = text.match(/^repeat\s+(.+?):\s*$/);
    if (m) {
      return {
        code: "for (var __i = 0; __i < (" + m[1] + "); __i++) {",
        close: "}",
        kind: "block",
      };
    }
    // return 値
    m = text.match(/^return(?:\s+(.+))?$/);
    if (m) return { code: "return" + (m[1] ? " " + m[1] : "") + ";", kind: "stmt" };

    // ふつうの文（代入や呼び出し）
    return { code: ensureSemi(text), kind: "stmt" };
  }

  function ensureSemi(text) {
    text = text.trim();
    return /[;}]$/.test(text) ? text : text + ";";
  }

  function transpile(source) {
    var rawLines = String(source).replace(/\r\n?/g, "\n").split("\n");

    // 代入されている名前を集めて、先に宣言しておく
    var vars = {};
    rawLines.forEach(function (line) {
      var t = line.trim();
      var m = t.match(/^([A-Za-z_]\w*)\s*(?:\+|-|\*|\/)?=(?!=)/);
      if (m) vars[m[1]] = true;
    });

    var out = [];
    var names = Object.keys(vars);
    if (names.length) out.push("var " + names.join(", ") + ";");

    var stack = []; // {indent, close, kind}

    function closeDownTo(indent, keepIfForElse) {
      var prefix = "";
      while (stack.length && stack[stack.length - 1].indent >= indent) {
        var top = stack.pop();
        if (keepIfForElse && top.kind === "if" && top.indent === indent) {
          prefix = "} ";
          break;
        }
        out.push(top.close);
      }
      return prefix;
    }

    rawLines.forEach(function (raw, index) {
      var text = raw.trim();
      if (!text || text[0] === "#") return;
      var indent = indentOf(raw);
      var isElse = /^(else|elif)\b/.test(text);
      var prefix = closeDownTo(indent, isElse);
      var converted;
      try {
        converted = convertLine(text);
      } catch (e) {
        throw new Error((index + 1) + "行目: " + e.message);
      }
      out.push(prefix + converted.code);
      if (converted.close) {
        stack.push({ indent: indent, close: converted.close, kind: converted.kind });
      }
    });
    while (stack.length) out.push(stack.pop().close);

    // 外から score などを見られるようにする
    if (names.length) {
      out.push(
        "__setExports({" +
          names.map(function (n) { return n + ": function () { return " + n + "; }"; }).join(", ") +
          "});"
      );
    }
    return out.join("\n");
  }

  var api = { transpile: transpile };
  global.GHubScript = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
