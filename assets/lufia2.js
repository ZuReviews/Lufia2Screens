'use strict';
// Lufia II page logic: pure functions, no DOM, so Node tests can run them. GPL-3.0-or-later.
// Offsets are work-RAM offsets from 0 (offset 05AC is bus 7E:05AC; 10000 is 7F:0000). The ROM is the USA release.
var L2 = (function () {
  var A = {
    CAM: 0x05A4,   // camera: x, y as signed 16-bit pixels (NOT the player; it only follows him)
    LOC: 0x05AC,   // location ID, index into the ROM name table
    PX: 0x06BA,    // player tile x
    PY: 0x06E2,    // player tile y
    WX: 0x11E8,    // world map: your position in pixels, x then y, 16 per tile (the tile bytes above go stale there)
    WORLD: 0x14000,// world map: 128 x 128 u16 blocks of 2 x 2 tiles, 1 = open sea
    MAP: 0x10000   // current map: [0] layer count, [8] width, [9] height, layer 0 from +0A
  };
  var ROM = { WINDOW_OFF: 0x38000, WINDOW_LEN: 0x8000, RECS: 0x16, REC_SIZE: 8 };
  var TILES = 0x8000;        // video RAM byte address of the map layers' 4bpp tiles
  var TILEMAP0 = 0x800;      // video RAM byte address of the screen tilemap that shows map layer 0 (32x32 words)

  function hexToBytes(h) {
    var u = new Uint8Array(h.length >> 1);
    for (var i = 0; i < u.length; i++) u[i] = parseInt(h.substr(i * 2, 2), 16);
    return u;
  }
  function b64ToBytes(b64) {
    var s = atob(b64), u = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  function hex(n, w) { var s = (n >>> 0).toString(16).toUpperCase(); while (s.length < w) s = '0' + s; return s; }
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function s16(b, o) { var v = u16(b, o); return v & 0x8000 ? v - 0x10000 : v; }

  // Location names: zero-terminated ASCII; 0x0A starts a back-reference (see the project's ROM findings).
  function decodeName(win, id) {
    var rec = ROM.RECS + id * ROM.REC_SIZE;
    if (!win || id > 240 || rec + 2 > win.length) return '';
    var x = win[rec] | (win[rec + 1] << 8), out = '';
    for (var guard = 0; guard < 400 && x < win.length; guard++) {
      var c = win[x];
      if (c === 0) break;
      if (c === 0x0A) {
        var b1 = win[x + 1], b2 = win[x + 2];
        x += 3;
        var len = (b2 >> 4) + 2, src = ((b2 << 8) | b1) & 0x0FFF;
        if (src < 0x800) src += 0x1000;
        for (var k = 0; k < len && src + k < win.length; k++) out += String.fromCharCode(win[src + k]);
      } else { out += String.fromCharCode(c); x++; }
    }
    return out;
  }

  // The map header at 7F:0000 -> where everything is. null if it doesn't look like a map this app can draw.
  // Layers are 2 bytes per cell, 4 bytes apart; the tile table starts 0x10 after the last one.
  function mapInfo(head) {
    if (!head || head.length < 10) return null;
    var n = head[0], w = head[8], h = head[9];
    if (n < 1 || n > 2 || w < 8 || h < 8) return null;
    var size = w * h * 2, layers = [];
    for (var i = 0; i < n; i++) layers.push(0x0A + i * (size + 4));
    var table = layers[n - 1] + size + 0x10, len = table + 1024 * 8;
    if (len > 0x10000) len = 0x10000;
    if (table + 8 > len) return null;
    return { w: w, h: h, layers: layers, table: table, len: len };
  }
  function cell(bank, info, layer, x, y) { return u16(bank, info.layers[layer] + (y * info.w + x) * 2) & 0x3FF; }
  // The four screen-tile words of a 16x16 map tile, as [top left, bottom left, top right, bottom right].
  function quad(bank, info, id) {
    var t = info.table + id * 8;
    return [u16(bank, t), u16(bank, t + 2), u16(bank, t + 4), u16(bank, t + 6)];
  }

  // Is the game showing this map right now? Compares the screen's tilemap with what layer 0 says should be there.
  // Returns the matching share, 0..1 (battles, menus and the world map don't match).
  function onScreen(bank, info, tilemap, camX, camY) {
    var good = 0, total = 0;
    for (var sy = 1; sy <= 11; sy++) for (var sx = 1; sx <= 12; sx++) {
      var wx = (camX >> 4) + sx, wy = (camY >> 4) + sy;
      if (wx < 0 || wy < 0 || wx >= info.w || wy >= info.h) continue;
      var q = quad(bank, info, cell(bank, info, 0, wx, wy));
      if (q[0] === q[1] && q[1] === q[2] && q[2] === q[3]) continue;   // blank filler
      for (var i = 0; i < 4; i++) {
        var dx = i >> 1, dy = i & 1;
        var at = ((((wy * 2 + dy) & 31) * 32) + ((wx * 2 + dx) & 31)) * 2;
        total++;
        if (u16(tilemap, at) === q[i]) good++;
      }
    }
    return total >= 24 ? good / total : 0;
  }

  // Screen settings (16 bytes): mode, brightness, then BG1 map, BG1 tiles, BG2 map, BG2 tiles as video RAM word addresses.
  // Towns, buildings and caves share one set-up; battles and menus move things, and the world map is mode 7.
  function screenKind(s) {
    if (!s || s.length < 10) return 'other';
    if (s[0] === 7) return 'world';
    if (s[0] === 1 && s[1] === 15 && u16(s, 2) === 0 && u16(s, 4) === 0x4000 && u16(s, 6) === 0x400 && u16(s, 8) === 0x4000) return 'field';
    return 'other';
  }

  function paletteRGB(cg) {
    var out = [];
    for (var i = 0; i < 256; i++) {
      var c = u16(cg, i * 2), r = c & 31, g = (c >> 5) & 31, b = (c >> 10) & 31;
      out.push([(r << 3) | (r >> 2), (g << 3) | (g >> 2), (b << 3) | (b >> 2)]);
    }
    return out;
  }
  function paletteIsDark(cg) {                       // mid-fade: don't draw the map from this
    var max = 0;
    for (var i = 0; i < 128; i++) { var c = u16(cg, i * 2); max = Math.max(max, (c & 31) + ((c >> 5) & 31) + ((c >> 10) & 31)); }
    return max < 45;
  }

  // Draws the whole map into RGBA pixels. Also returns which cells have anything in them.
  function render(bank, info, vram, cg) {
    var W = info.w * 16, px = new Uint8ClampedArray(W * info.h * 16 * 4), used = new Uint8Array(info.w * info.h);
    var pal = paletteRGB(cg), cache = {};
    function tile(word) {
      var t = cache[word];
      if (t) return t;
      var n = word & 0x3FF, p = (word >> 10) & 7, base = (TILES + n * 32) & 0xFFFF;
      t = cache[word] = new Uint8Array(64);
      for (var y = 0; y < 8; y++) {
        var yy = word & 0x8000 ? 7 - y : y;
        var b0 = vram[base + yy * 2], b1 = vram[base + yy * 2 + 1], b2 = vram[base + 16 + yy * 2], b3 = vram[base + 17 + yy * 2];
        for (var x = 0; x < 8; x++) {
          var bit = word & 0x4000 ? x : 7 - x;
          var c = ((b0 >> bit) & 1) | (((b1 >> bit) & 1) << 1) | (((b2 >> bit) & 1) << 2) | (((b3 >> bit) & 1) << 3);
          t[y * 8 + x] = c ? p * 16 + c : 0;
        }
      }
      return t;
    }
    for (var L = 0; L < info.layers.length; L++)
      for (var my = 0; my < info.h; my++)
        for (var mx = 0; mx < info.w; mx++) {
          var q = quad(bank, info, cell(bank, info, L, mx, my));
          for (var i = 0; i < 4; i++) {
            var tp = tile(q[i]), ox = mx * 16 + (i >> 1) * 8, oy = my * 16 + (i & 1) * 8;
            for (var k = 0; k < 64; k++) {
              var ci = tp[k];
              if (!ci) continue;
              var o = ((oy + (k >> 3)) * W + ox + (k & 7)) * 4, rgb = pal[ci];
              px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = 255;
              if (rgb[0] + rgb[1] + rgb[2] > 32) used[my * info.w + mx] = 1;       // cave void is a very dark brown, not black
            }
          }
        }
    return { px: px, width: W, height: info.h * 16, used: used };
  }

  // Interiors put several rooms on one map with black between them: the box (in tiles) of the room around (x, y).
  function roomBox(used, w, h, x, y) {
    var whole = { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
    if (x < 0 || y < 0 || x >= w || y >= h || !used[y * w + x]) return whole;
    var seen = new Uint8Array(w * h), stack = [y * w + x], b = { x0: x, y0: y, x1: x, y1: y };
    seen[y * w + x] = 1;
    while (stack.length) {
      var i = stack.pop(), cx = i % w, cy = (i / w) | 0;
      if (cx < b.x0) b.x0 = cx; if (cx > b.x1) b.x1 = cx;
      if (cy < b.y0) b.y0 = cy; if (cy > b.y1) b.y1 = cy;
      var near = [cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, cy > 0 ? i - w : -1, cy < h - 1 ? i + w : -1];
      for (var k = 0; k < 4; k++) { var j = near[k]; if (j >= 0 && !seen[j] && used[j]) { seen[j] = 1; stack.push(j); } }
    }
    return b;
  }

  // Changes when the map's layout or colours change (not when water animates).
  function signature(bank, info, cg, loc) {
    var h = 2166136261 ^ loc;
    function mix(v) { h = Math.imul(h ^ v, 16777619); }
    mix(info.w); mix(info.h);
    for (var i = 0x0A; i < info.table; i++) mix(bank[i]);
    for (var j = 0; j < 256; j++) mix(cg[j]);       // the background palettes
    return h >>> 0;
  }

  // How many of the 128 background colours differ. Water and torches cycle a handful; a real change moves many.
  function paletteChange(a, b) {
    var n = 0;
    for (var i = 0; i < 128; i++) if (u16(a, i * 2) !== u16(b, i * 2)) n++;
    return n;
  }

  // ---- Party -------------------------------------------------------------------------------------------------------
  // Offsets are work RAM. Names of items and spells are read from the player's ROM at run time.
  var PARTY = {
    SLOTS: 0x0A80,   // four u16 pointers to character structs, 0 = empty
    GOLD: 0x0A8A,    // u24
    BAG: 0x0A8D,     // 96 u16: item id in the low 9 bits, count in the high 7
    CHARS: 0x0BAD, SIZE: 0xBE, COUNT: 7,
    ITEMS: 0xF47E8, ITEM_LEN: 12, ITEM_COUNT: 512,   // ROM
    SPELLS: [0xAFAAB, 0xAFACD, 0xAFAEF, 0xAFB11, 0xAFB33, 0xAFB55, 0xAFB77, 0xAFB99, 0xAFBBB, 0xAFBDD, 0xAFBFF, 0xAFC21, 0xAFC43, 0xAFC5C, 0xAFC75, 0xAFC8E, 0xAFCA7, 0xAFCC0, 0xAFCD9, 0xAFCF8,
      0xAFD15, 0xAFD32, 0xAFD4B, 0xAFD64, 0xAFD7D, 0xAFD96, 0xAFDB2, 0xAFDCE, 0xAFDEA, 0xAFE03, 0xAFE22, 0xAFE41, 0xAFE5B, 0xAFE75, 0xAFE8E, 0xAFEA7, 0xAFEC0, 0xAFED6, 0xAFEEC, 0xAFF02]
  };
  function u24(b, o) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
  function ascii(b, o, n) {
    var s = '';
    for (var i = 0; i < n && b[o + i]; i++) { var c = b[o + i]; s += c >= 32 && c < 127 ? String.fromCharCode(c) : ''; }
    return s.replace(/\s+$/, '');
  }
  function itemName(table, id) { return (table && id < PARTY.ITEM_COUNT && ascii(table, id * PARTY.ITEM_LEN, PARTY.ITEM_LEN)) || 'Item ' + id; }
  // rec: one 0xBE-byte character struct. null if it doesn't look like one.
  function character(rec) {
    if (!rec || rec.length < PARTY.SIZE) return null;
    var name = ascii(rec, 0, 12), level = rec[0x0E];
    if (!name || level < 1 || level > 99) return null;
    var c = { name: name, level: level, hp: u16(rec, 0x11), mp: u16(rec, 0x13), maxHp: u16(rec, 0x25), maxMp: u16(rec, 0x27),
      stats: [['ATP', u16(rec, 0x29)], ['DFP', u16(rec, 0x2B)], ['STR', u16(rec, 0x2D)], ['AGL', u16(rec, 0x2F)], ['INT', u16(rec, 0x31)], ['GUT', u16(rec, 0x33)], ['MGR', u16(rec, 0x35)]],
      exp: u24(rec, 0x5F), nextExp: u24(rec, 0x62), gear: [], spells: [] };
    ['Weapon', 'Armor', 'Shield', 'Helmet', 'Ring', 'Jewel'].forEach(function (slot, i) { c.gear.push([slot, u16(rec, 0x66 + i * 2) & 0x1FF]); });
    for (var k = 0; k < 36 && rec[0x96 + k] !== 0xFF; k++) c.spells.push(rec[0x96 + k]);
    return c;
  }
  // slots: 8 bytes from PARTY.SLOTS; chars: all seven structs.
  function party(slots, chars) {
    var out = [];
    for (var i = 0; i < 4; i++) {
      var at = u16(slots, i * 2) - PARTY.CHARS;
      if (at < 0 || at % PARTY.SIZE || at / PARTY.SIZE >= PARTY.COUNT) continue;
      var c = character(chars.subarray(at, at + PARTY.SIZE));
      if (c) out.push(c);
    }
    return out;
  }
  function bag(b) {
    var out = [];
    for (var i = 0; i + 1 < b.length; i += 2) { var v = u16(b, i); if (v >> 9 && v & 0x1FF) out.push([v & 0x1FF, v >> 9]); }
    return out;
  }

  // ---- What is on a map: chests, exits, characters ------------------------------------------------------------------
  var MAPS = { PTRS: 0x27FCBC, COUNT: 242, CHESTS: 0x8BABB, CHESTS_LEN: 0x600, OPENED: 0x093B };
  function lorom(p) { return ((p >>> 1) & 0x3F8000) | (p & 0x7FFF); }
  // The 21 u16 section offsets at the start of a map's data block.
  function sections(head) {
    var o = [];
    for (var i = 0; i < 21; i++) o.push(u16(head, 2 + i * 2));
    return o;
  }
  // block: the whole data block of one map. Returns its exits, characters and chest spots.
  function mapObjects(block) {
    var off = sections(block), ends = off.slice().sort(function (a, b) { return a - b; });
    function section(i) {
      var from = off[i], to = block.length;
      for (var k = 0; k < ends.length; k++) if (ends[k] > from) { to = ends[k]; break; }
      return block.subarray(from, to);
    }
    function records(sec, size) {
      var out = [];
      for (var i = 0; i + size <= sec.length && sec[i] !== 0xFF; i += size) out.push(sec.subarray(i, i + size));
      return out;
    }
    var exits = records(section(2), 9).map(function (r) { return { x0: r[1], y0: r[2], x1: r[3], y1: r[4], map: r[8] }; })
      .filter(function (e) { return e.x0 < e.x1 && e.y0 < e.y1 && e.x1 !== 0xFF && e.y1 !== 0xFF; });
    var npcs = records(section(7), 8).map(function (r) { return { x: r[1], y: r[2], w: r[3], n: r[4], e: r[5], s: r[6] }; });
    var sec = section(18), chests = [];
    for (var i = 0; i + 4 <= sec.length; i += 4) {
      if (sec[i] === 0xFF) break;
      if (sec[i + 1] !== 0xFF && sec[i + 2] !== 0xFF) chests.push({ id: sec[i] & 0x1F, x: sec[i + 1], y: sec[i + 2] });
    }
    return { exits: exits, npcs: npcs, chests: chests };
  }
  // The contents of the chests: one list per map that has any, in map order, empty entries between them.
  // region: ROM bytes from MAPS.CHESTS. Each entry is (local id | flags, opened-flag number, item low byte).
  function chestLists(region) {
    var out = [], i = 0;
    while (i < region.length) {
      var list = [];
      while (i + 3 <= region.length && region[i] !== 0xFF) {
        list.push({ id: region[i] & 0x1F, flag: region[i + 1], item: region[i + 2] | (region[i] & 0x40 ? 0x100 : 0) });
        i += 3;
      }
      i++;
      if (list.length) out.push(list);
    }
    return out;
  }
  // Joins the chest spots of every map with the lists. spots[map] = mapObjects(...).chests
  function joinChests(spots, lists) {
    var out = {}, k = 0;
    for (var m = 0; m < spots.length; m++) {
      if (!spots[m] || !spots[m].length) continue;
      var list = lists[k++] || [];
      out[m] = spots[m].map(function (s) {
        var hit = null;
        for (var j = 0; j < list.length; j++) if (list[j].id === s.id) hit = list[j];
        return { x: s.x, y: s.y, flag: hit ? hit.flag : -1, item: hit ? hit.item : 0 };
      });
    }
    return out;
  }
  // opened: the 32 bytes at MAPS.OPENED
  function isOpened(opened, flag) { return flag >= 0 && !!(opened[flag >> 3] & (1 << (flag & 7))); }

  // Which live character slots belong to this map: slots 8+ whose position fits a character the map lists. Slots past the
  // map's own keep stale positions from earlier maps, so each listed character claims at most one slot.
  function liveCharacters(npcs, xs, ys) {
    var claimed = {}, out = [], left = [];
    function claim(i) { claimed[i] = 1; out.push({ slot: i, x: xs[i], y: ys[i] }); }
    npcs.forEach(function (n) {
      for (var i = 8; i < xs.length; i++) if (!claimed[i] && xs[i] === n.x && ys[i] === n.y) { claim(i); return; }
      left.push(n);
    });
    left.forEach(function (n) {
      if (n.e <= n.w || n.s <= n.n || n.e === 0xFF) return;
      for (var i = 8; i < Math.min(xs.length, 9 + npcs.length * 2); i++)
        if (!claimed[i] && xs[i] >= n.w && xs[i] < n.e && ys[i] >= n.n && ys[i] < n.s) { claim(i); return; }
    });
    return out;
  }

  // ---- World map art ------------------------------------------------------------------------------------------------
  // 7F:4000 is a 128 x 128 grid of block numbers. A block is 2 x 2 squares (ROM CHUNKS, 4 u16: TL TR BL BR), a square is
  // 2 x 2 mode-7 tiles (ROM SQUARES, 5 bytes: TL BL TR BR, terrain). The grid is stored 32 blocks to the right of the map.
  var WORLD = { CHUNKS: 0xD0000, CHUNKS_LEN: 0x8000, SQUARES: 0xF3000, SQUARES_LEN: 0x17E8, SHIFT: 32 };
  function chunkTiles(chunks, squares, id) {
    var out = new Uint8Array(16);
    for (var q = 0; q < 4; q++) {
      var m = u16(chunks, id * 8 + q * 2), e = m * 5, x = (q & 1) * 2, y = (q >> 1) * 2;
      out[y * 4 + x] = squares[e]; out[(y + 1) * 4 + x] = squares[e + 1];
      out[y * 4 + x + 1] = squares[e + 2]; out[(y + 1) * 4 + x + 1] = squares[e + 3];
    }
    return out;
  }
  // The whole world at `size` pixels per block (8, 16 or 32), as RGBA of (128*size)^2. vram: mode-7 tiles (high bytes).
  function renderWorldArt(blocks, chunks, squares, vram, cg, size) {
    var W = 128 * size, px = new Uint8ClampedArray(W * W * 4), pal = paletteRGB(cg), cache = {};
    var step = 32 / size, maxId = (chunks.length >> 3) - 1;
    function art(id) {
      var a = cache[id];
      if (a) return a;
      var t = chunkTiles(chunks, squares, id);
      a = cache[id] = new Uint8Array(size * size * 3);
      for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) {
        var r = 0, g = 0, b = 0, n = 0;
        for (var j = 0; j < step; j++) for (var i = 0; i < step; i++) {
          var sx = x * step + i, sy = y * step + j;
          var tile = t[(sy >> 3) * 4 + (sx >> 3)], c = pal[vram[2 * (tile * 64 + (sy & 7) * 8 + (sx & 7)) + 1]];
          r += c[0]; g += c[1]; b += c[2]; n++;
        }
        var o = (y * size + x) * 3;
        a[o] = r / n; a[o + 1] = g / n; a[o + 2] = b / n;
      }
      return a;
    }
    for (var by = 0; by < 128; by++) for (var bx = 0; bx < 128; bx++) {
      var id = u16(blocks, (by * 128 + bx) * 2);
      if (by === 0 || id > maxId) id = 1;                  // the first row holds other data
      var a2 = art(id), left = ((bx - WORLD.SHIFT) & 127) * size, top = by * size;
      for (var y2 = 0; y2 < size; y2++) {
        var o2 = ((top + y2) * W + left) * 4, s = y2 * size * 3;
        for (var x2 = 0; x2 < size; x2++, o2 += 4, s += 3) { px[o2] = a2[s]; px[o2 + 1] = a2[s + 1]; px[o2 + 2] = a2[s + 2]; px[o2 + 3] = 255; }
      }
    }
    return { px: px, size: W };
  }
  // Is this the world grid? Mostly sea (block 1) with a fair share of land.
  function seaShare(blocks) {
    var sea = 0;
    for (var i = 0; i < 128 * 128; i++) if (u16(blocks, i * 2) === 1) sea++;
    return sea / (128 * 128);
  }

  // ---- Fog of war: one bit per tile ---------------------------------------------------------------------------------
  function fogNew(w, h) { return new Uint8Array((w * h + 7) >> 3); }
  function fogSeen(f, i) { return !!(f[i >> 3] & (1 << (i & 7))); }
  // Marks the tiles within rx, ry of (x, y) as seen; returns how many were new.
  function fogReveal(f, w, h, x, y, rx, ry, wrap) {
    var n = 0;
    for (var dy = -ry; dy <= ry; dy++) for (var dx = -rx; dx <= rx; dx++) {
      var cx = x + dx, cy = y + dy;
      if (wrap) { cx = (cx + w) % w; cy = (cy + h) % h; }
      else if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
      var i = cy * w + cx;
      if (!fogSeen(f, i)) { f[i >> 3] |= 1 << (i & 7); n++; }
    }
    return n;
  }

  function diffBytes(a, b, base) {
    var out = [];
    for (var i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) out.push({ addr: base + i, from: a[i], to: b[i] });
    return out;
  }

    // ---------------------------------------------------------------- battle
  // Six enemy records in work RAM; each starts with the name and carries a pointer back to the monster's ROM record.
  var BATTLE = { BASE: 0x161B, STRIDE: 0xBE, COUNT: 6, TABLE: 0xB05C0, TABLE_LEN: 0x4A00, MONSTERS: 224 };
  // Attack types listed in a monster's defence script (0x42 type 0). Named ones checked against player guides.
  var WEAK = { 0: 'Fire', 1: 'Thunder', 2: 'Water', 3: 'Ice', 4: 'Anti-flying', 5: 'Light', 8: 'Anti-sea', 12: 'Anti-dragon', 15: 'Anti-hard', 16: 'Anti-insect' };
  function battleScreen(s) { return !!s && s.length >= 10 && s[0] === 1 && u16(s, 4) === 0x2000 && u16(s, 6) === 0x5C00; }
  function monsterTable(t) {             // t = ROM from BATTLE.TABLE: file offset of each record, relative to the table
    var at = [];
    for (var i = 0; i < BATTLE.MONSTERS; i++) at.push(u16(t, i * 2));
    return at;
  }
  function monster(t, at, id) {
    var a = at[id];
    if (!(a >= 0) || a + 36 > t.length) return null;
    var next = t.length;
    for (var i = 0; i < at.length; i++) if (at[i] > a && at[i] < next) next = at[i];
    var p = a + 13, m = { level: t[p], xp: u16(t, p + 16), gold: u16(t, p + 18), drop: 0, weak: [], more: 0 };
    var q = p + 20, script = 0;
    while (q + 2 < next && t[q]) { if (t[q] === 3) m.drop = u16(t, q + 1) & 0x1FF; if (t[q] === 8) script = a + u16(t, q + 1); q += 3; }
    var seen = {};
    for (var k = script; script && k + 2 < next; k++) {
      var type = t[k + 1];
      if (t[k] !== 0x42 || t[k + 2] !== 0 || type > 17 || seen[type]) continue;
      seen[type] = 1;
      if (WEAK[type]) m.weak.push(WEAK[type]); else m.more++;
      k += 2;
    }
    return m;
  }
  function enemies(ram, t, at) {         // ram = BATTLE.COUNT * BATTLE.STRIDE bytes from BATTLE.BASE
    var out = [];
    for (var i = 0; i < BATTLE.COUNT; i++) {
      var r = i * BATTLE.STRIDE;
      if (ram.length < r + BATTLE.STRIDE) break;
      var snes = ram[r + 69] | ram[r + 70] << 8 | ram[r + 71] << 16;
      var file = ((snes >> 16 & 0x7F) * 0x8000 + (snes & 0x7FFF)) - BATTLE.TABLE;
      var id = at.indexOf(file);
      if (id < 0) continue;
      var name = ascii(ram, r, 13);
      if (!name || name !== ascii(t, file, 13)) continue;
      var m = monster(t, at, id);
      var e = { slot: i, id: id, name: name, hp: u16(ram, r + 17), mp: u16(ram, r + 19), maxHp: u16(ram, r + 37), maxMp: u16(ram, r + 39),
        stats: [['ATK', u16(ram, r + 41)], ['DEF', u16(ram, r + 43)], ['AGI', u16(ram, r + 47)], ['INT', u16(ram, r + 49)], ['GUT', u16(ram, r + 51)], ['MGR', u16(ram, r + 53)]] };
      for (var k in m) e[k] = m[k];
      out.push(e);
    }
    return out;
  }

  // ---------------------------------------------------------------- the game's own font, made into a TrueType font in memory
  // ROM 0xF8500 + 16 * code: 8x8, 2 bits per pixel, ASCII 0x20 - 0x7E.
  var FONT = { OFF: 0xF8500 + 32 * 16, LEN: 95 * 16 };
  function fontGlyphs(b) {
    var out = [];
    for (var g = 0; g < 95; g++) {
      var rows = [], right = 0;
      for (var y = 0; y < 8; y++) {
        var lo = b[g * 16 + 2 * y], hi = b[g * 16 + 2 * y + 1], bits = lo & hi;          // colour 3 is the letter itself
        rows.push(bits);
        for (var x = 0; x < 8; x++) if (bits & (0x80 >> x)) right = Math.max(right, x + 1);
      }
      out.push({ rows: rows, width: g === 0 ? 4 : (g >= 16 && g <= 25 ? 7 : Math.max(3, right)) });
    }
    return out;
  }
  function buildFont(b) {
    var G = fontGlyphs(b), U = 100, EM = 900, N = G.length + 1;
    function W() {
      var a = [];
      var w = { a: a, u8: function (v) { a.push(v & 255); return w; }, u16: function (v) { return w.u8(v >> 8).u8(v); },
        u32: function (v) { return w.u16(v >>> 16).u16(v & 0xFFFF); }, tag: function (t) { for (var i = 0; i < 4; i++) w.u8(t.charCodeAt(i)); return w; } };
      return w;
    }
    var glyf = W(), loca = W(), hmtx = W(), maxW = 0, maxPts = 0, maxCon = 0;
    loca.u32(0);
    for (var i = 0; i < N; i++) {
      var g = i === 0 ? { rows: [0, 0, 0, 0, 0, 0, 0, 0], width: 4 } : G[i - 1], runs = [];
      for (var y = 0; y < 8; y++) for (var x = 0; x < 8; x++) {          // one rectangle per horizontal run of pixels
        if (!(g.rows[y] & (0x80 >> x))) continue;
        var e = x; while (e < 7 && (g.rows[y] & (0x80 >> (e + 1)))) e++;
        runs.push([x * U, (6 - y) * U, (e + 1) * U, (7 - y) * U]); x = e;
      }
      if (runs.length) {
        var x0 = 9999, y0 = 9999, x1 = -9999, y1 = -9999;
        runs.forEach(function (r) { x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[2]); y1 = Math.max(y1, r[3]); });
        glyf.u16(runs.length).u16(x0).u16(y0).u16(x1).u16(y1);
        for (var c = 0; c < runs.length; c++) glyf.u16(c * 4 + 3);
        glyf.u16(0);
        var pts = [];
        runs.forEach(function (r) { pts.push([r[0], r[1]], [r[0], r[3]], [r[2], r[3]], [r[2], r[1]]); });    // clockwise
        pts.forEach(function () { glyf.u8(1); });
        var px = 0, py = 0;
        pts.forEach(function (p) { glyf.u16(p[0] - px); px = p[0]; });
        pts.forEach(function (p) { glyf.u16(p[1] - py); py = p[1]; });
        if (glyf.a.length & 1) glyf.u8(0);
        maxPts = Math.max(maxPts, pts.length); maxCon = Math.max(maxCon, runs.length);
        hmtx.u16(g.width * U).u16(x0);
      } else hmtx.u16(g.width * U).u16(0);
      maxW = Math.max(maxW, g.width * U);
      loca.u32(glyf.a.length);
    }
    var head = W().u32(0x10000).u32(0x10000).u32(0).u32(0x5F0F3CF5).u16(3).u16(EM).u32(0).u32(0).u32(0).u32(0)
      .u16(0).u16(-100).u16(800).u16(700).u16(0).u16(8).u16(2).u16(1).u16(0);
    var hhea = W().u32(0x10000).u16(750).u16(-150).u16(0).u16(maxW).u16(0).u16(0).u16(800).u16(1).u16(0).u16(0).u32(0).u32(0).u16(0).u16(N);
    var maxp = W().u32(0x10000).u16(N).u16(maxPts).u16(maxCon).u16(0).u16(0).u16(2).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0);
    var cmap = W().u16(0).u16(1).u16(3).u16(1).u32(12)
      .u16(4).u16(32).u16(0).u16(4).u16(4).u16(1).u16(0).u16(0x7E).u16(0xFFFF).u16(0).u16(0x20).u16(0xFFFF).u16(1 - 0x20).u16(1).u16(0).u16(0);
    var os2 = W().u16(3).u16(600).u16(400).u16(5).u16(0);
    [650, 600, 0, 75, 650, 600, 0, 350, 50, 250, 0].forEach(function (v) { os2.u16(v); });
    for (var z = 0; z < 10; z++) os2.u8(0);
    os2.u32(1).u32(0).u32(0).u32(0).tag('NONE').u16(0x40).u16(0x20).u16(0x7E).u16(750).u16(-150).u16(0).u16(800).u16(150)
      .u32(1).u32(0).u16(500).u16(700).u16(0).u16(0x20).u16(0);
    var strings = [[1, 'Game'], [2, 'Regular'], [4, 'Game'], [6, 'Game']], name = W(), text = W(), off = 0;
    name.u16(0).u16(strings.length).u16(6 + 12 * strings.length);
    strings.forEach(function (s) {
      name.u16(3).u16(1).u16(0x409).u16(s[0]).u16(s[1].length * 2).u16(off); off += s[1].length * 2;
      for (var i = 0; i < s[1].length; i++) text.u16(s[1].charCodeAt(i));
    });
    name.a.push.apply(name.a, text.a);
    var post = W().u32(0x30000).u32(0).u16(-100).u16(50).u32(0).u32(0).u32(0).u32(0).u32(0);
    var tables = [['OS/2', os2], ['cmap', cmap], ['glyf', glyf], ['head', head], ['hhea', hhea], ['hmtx', hmtx], ['loca', loca], ['maxp', maxp], ['name', name], ['post', post]];
    var out = W().u32(0x10000).u16(tables.length).u16(128).u16(3).u16(tables.length * 16 - 128), at = 12 + 16 * tables.length, body = [];
    function sum(a) { var s = 0; for (var i = 0; i < a.length; i += 4) s = (s + ((a[i] << 24 | (a[i + 1] || 0) << 16 | (a[i + 2] || 0) << 8 | (a[i + 3] || 0)) >>> 0)) >>> 0; return s; }
    var headAt = 0;
    tables.forEach(function (t) {
      var a = t[1].a, len = a.length;
      out.tag(t[0]).u32(sum(a)).u32(at + body.length).u32(len);
      if (t[0] === 'head') headAt = at + body.length;
      for (var i = 0; i < len; i++) body.push(a[i]);
      while (body.length & 3) body.push(0);
    });
    var file = new Uint8Array(out.a.length + body.length);
    file.set(out.a); file.set(body, out.a.length);
    var adj = (0xB1B0AFBA - sum(file)) >>> 0;
    file[headAt + 8] = adj >>> 24; file[headAt + 9] = adj >> 16; file[headAt + 10] = adj >> 8; file[headAt + 11] = adj;
    return file;
  }

  return { A: A, ROM: ROM, TILEMAP0: TILEMAP0, hexToBytes: hexToBytes, b64ToBytes: b64ToBytes, hex: hex, u16: u16, s16: s16,
    decodeName: decodeName, mapInfo: mapInfo, cell: cell, quad: quad, onScreen: onScreen, paletteIsDark: paletteIsDark,
    BATTLE: BATTLE, battleScreen: battleScreen, monsterTable: monsterTable, monster: monster, enemies: enemies, FONT: FONT, fontGlyphs: fontGlyphs, buildFont: buildFont,
    screenKind: screenKind, PARTY: PARTY, u24: u24, ascii: ascii, itemName: itemName, character: character, party: party, bag: bag,
    MAPS: MAPS, lorom: lorom, mapObjects: mapObjects, chestLists: chestLists, joinChests: joinChests, isOpened: isOpened, liveCharacters: liveCharacters,
    WORLD: WORLD, chunkTiles: chunkTiles, renderWorldArt: renderWorldArt, seaShare: seaShare,
    fogNew: fogNew, fogSeen: fogSeen, fogReveal: fogReveal, paletteRGB: paletteRGB,
    render: render, roomBox: roomBox, signature: signature, paletteChange: paletteChange, diffBytes: diffBytes };
})();
if (typeof module !== 'undefined') module.exports = L2;
