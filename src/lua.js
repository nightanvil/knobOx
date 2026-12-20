/*
 * Lua script preparation for the E16.
 *
 *   strip(source)    -> the script as sent to the E16: all comments (including the --@assign
 *                       directives) removed, indentation and blank lines dropped. Strings and long
 *                       strings are copied unchanged. The result compiles to the same bytecode.
 *   assigns(source)  -> the --@assign directives as [{ id, abbr, name, desc, ... }]
 *   scriptName(file) -> the script name the OXI App stores for a file name ("var-demo.e16script" -> "var-demo")
 *
 * The OXI App also minifies (renames locals); knobOx only strips, which is enough for most scripts.
 * Works in the browser (window.E16Lua) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  const SCRIPT_NAME_LEN = 18;   // bytes of the script name field in the scene header
  const LIMIT = 8000;           // script size limit given in the E16 manual

  /* Length of the long bracket opening at i ("[[" -> level 0, "[==[" -> level 2), or -1. */
  function longOpen(src, i) {
    if (src[i] !== '[') return -1;
    let j = i + 1;
    while (src[j] === '=') j++;
    return src[j] === '[' ? j - i - 1 : -1;
  }
  /* Index just after the long bracket of the given level closing at or after i (or src.length). */
  function longEnd(src, i, level) {
    const close = ']' + '='.repeat(level) + ']';
    const k = src.indexOf(close, i);
    return k < 0 ? src.length : k + close.length;
  }

  function strip(source) {
    const src = String(source || '').replace(/\r\n?/g, '\n');
    let out = '';
    let ws = '';          // pending whitespace outside strings: '', ' ' or '\n'
    let i = 0;
    // A shebang line is a comment for the Lua loader.
    if (src.startsWith('#')) { const nl = src.indexOf('\n'); i = nl < 0 ? src.length : nl; }
    const flush = () => {
      if (ws === '\n') { if (out && !out.endsWith('\n')) out += '\n'; }
      else if (ws === ' ') { if (out && !out.endsWith('\n') && !out.endsWith(' ')) out += ' '; }
      ws = '';
    };
    const space = c => { if (c === '\n') ws = '\n'; else if (ws !== '\n') ws = ' '; };
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f') { space(c); i++; continue; }
      if (c === '-' && src[i + 1] === '-') {
        const level = longOpen(src, i + 2);
        if (level >= 0) { i = longEnd(src, i + 4 + level, level); space(' '); }
        else { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; }
        continue;
      }
      flush();
      if (c === '"' || c === "'") {
        let j = i + 1;
        // To the closing quote; an escape skips the next character, so "\"" and "\<newline>" stay inside.
        while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
        out += src.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      const level = longOpen(src, i);
      if (level >= 0) {
        const end = longEnd(src, i + 2 + level, level);
        out += src.slice(i, end);
        i = end;
        continue;
      }
      out += c;
      i++;
    }
    // flush() never writes whitespace at the start, the end or before a newline, so nothing is trimmed
    // here: a trim would also change strings and long strings, which are copied unchanged.
    return out;
  }

  /* --@assign key=value ... with values as numbers, true/false or "quoted strings". */
  function assigns(source) {
    const list = [];
    String(source || '').split(/\r?\n/).forEach(line => {
      const m = /^\s*--@assign\s+(.*)$/.exec(line);
      if (!m) return;
      const a = {};
      const re = /(\w+)\s*=\s*("(?:[^"\\]|\\.)*"|\S+)/g;
      let k;
      while ((k = re.exec(m[1]))) {
        let v = k[2];
        if (v[0] === '"') v = v.slice(1, -1).replace(/\\(.)/g, '$1');
        else if (v === 'true' || v === 'false') v = v === 'true';
        else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
        a[k[1]] = v;
      }
      list.push(a);
    });
    return list;
  }

  function utf8Length(s) { return new TextEncoder().encode(String(s || '')).length; }

  /* Script name from a file name, cut to the 18 bytes of the header field. */
  function scriptName(fileName) {
    let n = String(fileName || 'script').replace(/^.*[\\/]/, '').replace(/(\.e16script)?(\.txt|\.lua)?$/i, '').replace(/\.e16script$/i, '');
    while (utf8Length(n) > SCRIPT_NAME_LEN) n = n.slice(0, -1);
    return n || 'script';
  }

  const api = { strip, assigns, scriptName, utf8Length, LIMIT, SCRIPT_NAME_LEN };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.E16Lua = api;
})(typeof window !== 'undefined' ? window : globalThis);
