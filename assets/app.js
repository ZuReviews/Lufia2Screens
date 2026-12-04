'use strict';
// Lufia II Dual: the companion page. GPL-3.0-or-later. Data helpers are in lufia2.js, area notes in guide.js.
(function () {
var N = window.Native, $ = function (id) { return document.getElementById(id); };
var P = L2.PARTY, MP = L2.MAPS;
function each(sel, f) { Array.prototype.forEach.call(document.querySelectorAll(sel), f); }
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function jsonStore(k, dflt) { try { return JSON.parse(store(k) || '') || dflt; } catch (e) { return dflt; } }
function setHtml(el, h) { if (el._h !== h) { el.innerHTML = h; el._h = h; } }

var page = 'map', sub = 'main', view = store('view') || 'room';
var showTrail = store('trail') !== '0', showMarks = store('marks') !== '0', showFog = store('fog') !== '0';
var names = null, st = null;
var shot = null;                 // the drawn field map: {loc, sig, canvas, used, w, h}
var world = null, kind = 'other', settings = [];
var NOCOLOURS = new Uint8Array(512), drawn = {}, drawnKeys = [];
var live = false;
var trails = jsonStore('trails', {}), unsaved = 0;
var fogs = {}, fogDirty = {}, fogPic = {};
var objects = {}, chestsByMap = null, opened = new Uint8Array(32);
var chars = [], gone = {}, goneLoc = -1, near = [], expSum = -1;
var marks = [], picked = null, peek = false;

function mem(off, len) { return L2.hexToBytes(N.mem(off.toString(16) + ':' + len)); }
function vid(off, len) { return L2.hexToBytes(N.video(off, len)); }
function rom(off, len) { var b = N.rom(off, len); return b ? L2.b64ToBytes(b) : new Uint8Array(0); }

// ---------------------------------------------------------------- tables from the player's ROM
function loadNames() {
  if (names) return;
  var b = rom(L2.ROM.WINDOW_OFF, L2.ROM.WINDOW_LEN);
  if (b.length) names = b;
}
function nameOf(loc) { return loc === 0 ? 'World Map' : (names && L2.decodeName(names, loc)) || 'Area ' + loc; }
var itemTable = null, spellNames = {};
function itemName(id) {
  if (!itemTable) { var b = rom(P.ITEMS, P.ITEM_COUNT * P.ITEM_LEN); if (b.length) itemTable = b; }
  return L2.itemName(itemTable, id);
}
function spellName(id) {
  if (spellNames[id] === undefined && id < P.SPELLS.length) spellNames[id] = L2.ascii(rom(P.SPELLS[id], 8), 0, 8);
  return spellNames[id] || 'Spell ' + id;
}
function mapData(loc) {
  if (objects[loc] !== undefined) return objects[loc];
  var p = rom(MP.PTRS + 3 * loc, 3);
  if (p.length < 3) return null;
  var at = L2.lorom(L2.u24(p, 0)), head = rom(at, 2);
  if (head.length < 2) return null;
  var n = L2.u16(head, 0), block = n >= 44 && n < 0x4000 ? rom(at, n) : null;
  return (objects[loc] = block && block.length === n ? L2.mapObjects(block) : { exits: [], npcs: [], chests: [] });
}
function chestsOf(loc) {          // [{x, y, flag, item}]
  if (!chestsByMap) {
    var region = rom(MP.CHESTS, MP.CHESTS_LEN);
    if (!region.length) return [];
    var spots = [];
    for (var m = 0; m < MP.COUNT; m++) { var d = mapData(m); spots.push(d ? d.chests : []); }
    chestsByMap = L2.joinChests(spots, L2.chestLists(region));
  }
  return chestsByMap[loc] || [];
}

// ---------------------------------------------------------------- the game's state
function readState() {
  var cam = mem(L2.A.CAM, 4), loc = mem(L2.A.LOC, 1), xs = mem(L2.A.PX, 40), ys = mem(L2.A.PY, 40);
  if (cam.length < 4 || !loc.length || xs.length < 40 || ys.length < 40) return null;
  var s = { camX: L2.s16(cam, 0), camY: L2.s16(cam, 2), loc: loc[0], x: xs[0], y: ys[0], xs: xs, ys: ys };
  settings = vid(0x10200, 10);
  kind = L2.screenKind(settings);
  s.world = s.loc === 0;
  if (s.world) { var w = mem(L2.A.WX, 4); s.px = L2.u16(w, 0); s.py = L2.u16(w, 2); s.x = (s.px >> 4) & 255; s.y = (s.py >> 4) & 255; }
  var op = mem(MP.OPENED, 32);
  if (op.length === 32) opened = op;
  return s;
}

function readMap() {
  var info = L2.mapInfo(mem(L2.A.MAP, 10));
  live = false;
  if (!info || kind !== 'field' || st.world) return null;
  var bank = mem(L2.A.MAP, info.len), tm = vid(L2.TILEMAP0, 0x800);
  if (bank.length < info.len || tm.length < 0x800) return null;
  live = L2.onScreen(bank, info, tm, st.camX, st.camY) >= 0.55;
  return { info: info, bank: bank };
}
function toCanvas(px, w, h) {
  var c = document.createElement('canvas');
  c.width = w; c.height = h;
  var g = c.getContext('2d'), d = g.createImageData(w, h);
  d.data.set(px); g.putImageData(d, 0, 0);
  return c;
}
// The world's own art, built once from the ROM's block tables and the tiles and palette the game has loaded.
function updateWorld() {
  live = kind === 'world' && settings[1] === 15;
  if (!live || world) return;
  var cg = vid(0x10000, 512);
  if (cg.length < 512 || L2.paletteIsDark(cg)) return;
  var blocks = mem(L2.A.WORLD, 0x8000), vram = vid(0, 0x10000);
  if (blocks.length < 0x8000 || vram.length < 0x10000) return;
  var sea = L2.seaShare(blocks);
  if (sea < 0.2 || sea > 0.8) return;
  var chunks = rom(L2.WORLD.CHUNKS, L2.WORLD.CHUNKS_LEN), squares = rom(L2.WORLD.SQUARES, L2.WORLD.SQUARES_LEN);
  if (!chunks.length || !squares.length) return;
  // Only draw if the block under the player matches the tiles on screen (so nothing else in mode 7 is mistaken for the world).
  var bx = st.px >> 5, by = st.py >> 5;
  var t = L2.chunkTiles(chunks, squares, L2.u16(blocks, ((by & 127) * 128 + ((bx + L2.WORLD.SHIFT) & 127)) * 2)), good = 0;
  for (var j = 0; j < 4; j++) for (var i = 0; i < 4; i++)
    if (vram[2 * ((((by * 4 + j) & 127) * 128) + ((bx * 4 + i) & 127))] === t[j * 4 + i]) good++;
  if (good < 14) return;
  var r = L2.renderWorldArt(blocks, chunks, squares, vram, cg, 16);
  world = toCanvas(r.px, r.size, r.size);
}
function updateMap() {
  if (st.world) { updateWorld(); return; }
  var m = readMap();
  if (!m || !live) return;
  var cg = vid(0x10000, 512);
  if (cg.length < 512 || L2.paletteIsDark(cg)) return;
  // The layout decides when to draw. Colours alone don't: animated water and torches would keep it waiting for ever.
  var sig = L2.signature(m.bank, m.info, NOCOLOURS, st.loc);
  if (shot && shot.sig === sig && L2.paletteChange(shot.cg, cg) <= 24) return;
  var kept = drawn[sig];
  if (kept && L2.paletteChange(kept.cg, cg) <= 24) { shot = kept; return; }      // been here: instant
  var vram = vid(0, 0x10000);
  if (vram.length < 0x10000) return;
  var r = L2.render(m.bank, m.info, vram, cg);
  shot = { loc: st.loc, sig: sig, cg: cg, canvas: toCanvas(r.px, r.width, r.height), used: r.used, w: m.info.w, h: m.info.h };
  if (!drawn[sig]) drawnKeys.push(sig);
  drawn[sig] = shot;
  if (drawnKeys.length > 8) delete drawn[drawnKeys.shift()];
}

function current() {        // what the map tab is showing: its size in tiles and a key for trail and fog, or null
  if (st.world) return world ? { w: 256, h: 256, key: 'world' } : null;
  return shot && shot.loc === st.loc ? { w: shot.w, h: shot.h, key: st.loc + ':' + shot.w + 'x' + shot.h } : null;
}
function addTrail() {
  var m = current();
  if (!live || !m || st.x >= m.w || st.y >= m.h) return;
  var p = trails[m.key] || (trails[m.key] = []), i = st.y * m.w + st.x;
  if (p.indexOf(i) >= 0) return;
  p.push(i);
  if (++unsaved >= 10) saveTrails();
}
function saveTrails() { unsaved = 0; store('trails', JSON.stringify(trails)); }

// ---------------------------------------------------------------- fog of war
function fogFor(m) {
  var f = fogs[m.key];
  if (f) return f;
  f = L2.fogNew(m.w, m.h);
  var saved = store('fog:' + m.key);
  if (saved) { var b = L2.b64ToBytes(saved); if (b.length === f.length) f.set(b); }
  return (fogs[m.key] = f);
}
function reveal() {
  var m = current();
  if (!live || !m) return;
  if (L2.fogReveal(fogFor(m), m.w, m.h, st.x, st.y, st.world ? 12 : 8, st.world ? 10 : 7, st.world)) { fogDirty[m.key] = 1; delete fogPic[m.key]; }
}
function saveFog() {
  Object.keys(fogDirty).forEach(function (k) {
    var f = fogs[k], s = '';
    for (var i = 0; i < f.length; i++) s += String.fromCharCode(f[i]);
    store('fog:' + k, btoa(s));
  });
  fogDirty = {};
}
function fogCanvas(m) {       // one pixel per tile: black where you have not been
  if (fogPic[m.key]) return fogPic[m.key];
  var f = fogFor(m), px = new Uint8ClampedArray(m.w * m.h * 4);
  for (var i = 0; i < m.w * m.h; i++) if (!L2.fogSeen(f, i)) { px[i * 4] = 10; px[i * 4 + 1] = 8; px[i * 4 + 2] = 20; px[i * 4 + 3] = 255; }
  return (fogPic[m.key] = toCanvas(px, m.w, m.h));
}
function seen(m, x, y) { return !showFog || (x >= 0 && y >= 0 && x < m.w && y < m.h && L2.fogSeen(fogFor(m), y * m.w + x)); }

// ---------------------------------------------------------------- markers
function updateCharacters() {
  if (st.loc !== goneLoc) { gone = {}; goneLoc = st.loc; near = []; chars = []; }
  if (st.world || !live) return;
  var d = mapData(st.loc);
  if (!d) return;
  chars = L2.liveCharacters(d.npcs, st.xs, st.ys).filter(function (c) { return !gone[c.slot]; });
  var far = function (c) { return Math.abs(c.x - st.x) + Math.abs(c.y - st.y); };
  near = chars.filter(function (c) { return far(c) <= 2; }).sort(function (a, b) { return far(a) - far(b); });
}
// A monster you beat stays in memory where it stood. When experience goes up, drop whatever was next to you.
function watchExperience(members) {
  var sum = members.reduce(function (a, c) { return a + c.exp; }, 0);
  if (expSum >= 0 && sum > expSum && members.length) near.slice(0, 1).forEach(function (c) { gone[c.slot] = 1; });
  expSum = sum;
}
function collectMarks(m) {
  var out = [];
  if (!showMarks) return out;
  if (st.world) {
    var w = mapData(0);
    (w ? w.exits : []).forEach(function (e) {
      var x = e.x0, y = e.y0, any = false;
      for (var yy = e.y0; yy < e.y1; yy++) for (var xx = e.x0; xx < e.x1; xx++) if (seen(m, xx, yy)) any = true;
      if (any) out.push({ type: 'exit', x: (e.x0 + e.x1) / 2, y: (e.y0 + e.y1) / 2, label: nameOf(e.map), key: 'w' + x + ',' + y });
    });
    return out;
  }
  var d = mapData(st.loc);
  if (!d) return out;
  d.exits.forEach(function (e, i) {
    if (e.x1 > m.w || e.y1 > m.h || !seen(m, e.x0, e.y0)) return;
    out.push({ type: 'exit', x: (e.x0 + e.x1) / 2, y: (e.y0 + e.y1) / 2, label: e.map === st.loc || e.map === 0xFF ? 'Stairs or door' : 'To ' + nameOf(e.map), key: 'e' + i });
  });
  chestsOf(st.loc).forEach(function (c, i) {
    if (c.x < m.w && c.y < m.h && seen(m, c.x, c.y)) out.push({ type: 'chest', x: c.x + .5, y: c.y + .5, open: L2.isOpened(opened, c.flag), item: c.item, key: 'c' + i });
  });
  chars.forEach(function (c) { if (c.x < m.w && c.y < m.h && seen(m, c.x, c.y)) out.push({ type: 'char', x: c.x + .5, y: c.y + .5, key: 'n' + c.slot }); });
  return out;
}
function drawMarks(g, ox, oy, t, dpr) {
  var r = Math.max(5 * dpr, Math.min(t * .42, 14 * dpr));
  marks.forEach(function (k) {
    var x = ox + k.x * t, y = oy + k.y * t;
    k.sx = x; k.sy = y;
    g.lineWidth = 2 * dpr;
    if (k.type === 'chest') {
      g.fillStyle = k.open ? 'rgba(60,60,70,.75)' : '#ffc53d'; g.strokeStyle = k.open ? '#b9b9c8' : '#4a2b00';
      g.fillRect(x - r, y - r * .75, r * 2, r * 1.5); g.strokeRect(x - r, y - r * .75, r * 2, r * 1.5);
      if (!k.open) { g.fillStyle = '#4a2b00'; g.fillRect(x - r * .18, y - r * .2, r * .36, r * .55); }
    } else if (k.type === 'exit') {
      g.fillStyle = 'rgba(80,190,255,.9)'; g.strokeStyle = '#06283d';
      g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); g.fill(); g.stroke();
    } else {
      g.fillStyle = '#c58bff'; g.strokeStyle = '#fff';
      g.beginPath(); g.arc(x, y, r * .6, 0, 7); g.fill(); g.stroke();
    }
    if (picked === k.key) { g.strokeStyle = '#fff'; g.beginPath(); g.arc(x, y, r * 1.5, 0, 7); g.stroke(); }
  });
}
function markInfo() {
  var k = null;
  for (var i = 0; i < marks.length; i++) if (marks[i].key === picked) k = marks[i];
  if (k) {
    if (k.type === 'chest') return k.open ? 'Chest (opened): ' + itemName(k.item) : peek ? 'Chest: ' + itemName(k.item) : 'Chest, not opened. Tap it again to see inside.';
    if (k.type === 'exit') return k.label;
    return 'Someone here: a person or a monster.';
  }
  if (!st || st.world) return showMarks ? 'Tap a blue diamond for its name.' : '';
  var list = chestsOf(st.loc), n = 0;
  list.forEach(function (c) { if (L2.isOpened(opened, c.flag)) n++; });
  return list.length ? 'Chests here: ' + n + ' of ' + list.length + ' opened' : 'No chests listed for this area.';
}
$('map').onclick = function (e) {
  var cv = $('map'), r = cv.getBoundingClientRect();
  var x = (e.clientX - r.left) * (cv.width / r.width), y = (e.clientY - r.top) * (cv.height / r.height);
  var best = null, bd = 30 * (window.devicePixelRatio || 1);
  marks.forEach(function (k) {
    var d = Math.hypot(k.sx - x, k.sy - y) - (k.type === 'char' ? 0 : 4);      // fixed things win a near tie
    if (d < bd) { bd = d; best = k; }
  });
  peek = !!best && picked === best.key;
  picked = best ? best.key : null;
  drawMap();
};

function drawMap() {
  var cv = $('map'), box = $('mapbox'), dpr = window.devicePixelRatio || 1;
  var W = Math.round(box.clientWidth * dpr), H = Math.round(box.clientHeight * dpr);
  if (!W || !H) return;
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  var g = cv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  var m = st && current();
  $('mapnote').textContent = !st ? '' : m ? (live ? '' : 'Battle or menu: showing the map as last seen') :
    (live ? 'Drawing the map...' : 'Waiting for the map...');
  if (!m) { marks = []; $('mapinfo').textContent = ''; return; }
  var all = { x0: 0, y0: 0, x1: m.w - 1, y1: m.h - 1 }, b;
  if (view === 'floor') b = all;
  else if (st.world) { var r0 = view === 'near' ? 20 : 48; b = { x0: st.x - r0, y0: st.y - r0, x1: st.x + r0, y1: st.y + r0 }; }
  else if (view === 'near') b = { x0: st.x - 8, y0: st.y - 7, x1: st.x + 8, y1: st.y + 7 };
  else {
    b = L2.roomBox(shot.used, shot.w, shot.h, st.x, st.y);
    // Cave chambers often touch, so the "room" can come out as most of the floor: then stay close to the player.
    var empty = 0;
    for (var u = 0; u < shot.used.length; u++) if (!shot.used[u]) empty++;
    if (empty > shot.used.length * .3 && (b.x1 - b.x0 > 29 || b.y1 - b.y0 > 29))
      b = { x0: Math.max(b.x0, st.x - 11), y0: Math.max(b.y0, st.y - 11), x1: Math.min(b.x1, st.x + 11), y1: Math.min(b.y1, st.y + 11) };
  }
  var pic = st.world ? world : shot.canvas;
  var bw = (b.x1 - b.x0 + 1) * 16, bh = (b.y1 - b.y0 + 1) * 16;
  var s = Math.min(W / bw, H / bh), ox = (W - bw * s) / 2 - b.x0 * 16 * s, oy = (H - bh * s) / 2 - b.y0 * 16 * s;
  var t = 16 * s;
  g.imageSmoothingEnabled = s * (m.w * 16 / pic.width) < 1;
  g.save();
  if (view === 'room' && !st.world) { g.beginPath(); g.rect(ox + b.x0 * t, oy + b.y0 * t, bw * s, bh * s); g.clip(); }
  g.drawImage(pic, 0, 0, pic.width, pic.height, ox, oy, m.w * t, m.h * t);
  if (showFog) { g.imageSmoothingEnabled = false; g.drawImage(fogCanvas(m), ox, oy, m.w * t, m.h * t); }
  if (showTrail) {
    var p = trails[m.key] || [];
    g.fillStyle = 'rgba(255,214,90,.75)';
    var dot = Math.max(2 * dpr, t * .28);
    for (var i = 0; i < p.length; i++) g.fillRect(ox + (p[i] % m.w + .5) * t - dot / 2, oy + (Math.floor(p[i] / m.w) + .5) * t - dot / 2, dot, dot);
  }
  g.restore();
  marks = collectMarks(m);
  drawMarks(g, ox, oy, t, dpr);
  var cx = ox + (st.x + .5) * t, cy = oy + (st.y + .5) * t, r = Math.max(6 * dpr, Math.min(t * .42, 16 * dpr));
  var pulse = 1 + .25 * Math.sin(Date.now() / 250);
  g.beginPath(); g.arc(cx, cy, r * pulse, 0, 7); g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr; g.stroke();
  g.beginPath(); g.arc(cx, cy, r * .55, 0, 7); g.fillStyle = '#ff3b57'; g.fill(); g.stroke();
  $('mapinfo').textContent = markInfo();
}

// ---------------------------------------------------------------- party
var partyOpen = {}, bagOpen = false, members = [];
function readParty() {
  var slots = mem(P.SLOTS, 8), all = mem(P.CHARS, P.SIZE * P.COUNT);
  if (slots.length < 8 || all.length < P.SIZE * P.COUNT) return null;
  return L2.party(slots, all);
}
function bar(label, cur, max, cls) {
  var pct = max ? Math.max(0, Math.min(100, cur * 100 / max)) : 0;
  return '<div class="bar ' + cls + (cls === 'hp' && pct < 30 ? ' low' : '') + '"><em>' + label + '</em><i><b style="width:' + pct.toFixed(0) + '%"></b></i><u>' + cur + ' / ' + max + '</u></div>';
}
function partyHtml() {
  if (!members.length) return '<p class="dim">Your party appears here once the game is under way.</p>';
  var h = '';
  members.forEach(function (c, i) {
    var open = !!partyOpen[c.name];
    h += '<div class="card" data-member="' + i + '"><div class="top"><b>' + esc(c.name) + '</b><span>Lv ' + c.level + '</span><span>' + (open ? '&#9650;' : '&#9660;') + '</span></div>' +
      bar('HP', c.hp, c.maxHp, 'hp') + bar('MP', c.mp, c.maxMp, 'mp') +
      '<div class="dim">EXP ' + c.exp + (c.nextExp > c.exp ? ' &middot; ' + (c.nextExp - c.exp) + ' to next level' : '') + '</div>';
    if (open) {
      h += '<div class="grid">' + c.stats.map(function (s) { return '<div><em>' + s[0] + '</em><span>' + s[1] + '</span></div>'; }).join('') + '</div>';
      h += '<h3>Gear</h3><div class="two">' + c.gear.map(function (g) { return '<div><span class="dim">' + g[0] + ':</span> ' + (g[1] ? esc(itemName(g[1])) : '-') + '</div>'; }).join('') + '</div>';
      h += '<h3>Spells</h3><div class="grid">' + (c.spells.length ? c.spells.map(function (id) { return '<div>' + esc(spellName(id)) + '</div>'; }).join('') : '<div class="dim">None yet</div>') + '</div>';
    }
    h += '</div>';
  });
  var gold = mem(P.GOLD, 3), items = L2.bag(mem(P.BAG, 192));
  h += '<div class="card" data-bag="1"><div class="top"><b>' + (gold.length === 3 ? L2.u24(gold, 0) : 0) + ' G</b><span>' + items.length + ' kinds of item ' + (bagOpen ? '&#9650;' : '&#9660;') + '</span></div>';
  if (bagOpen) h += '<div class="two">' + items.map(function (it) { return '<div>' + esc(itemName(it[0])) + ' <span class="dim">x' + it[1] + '</span></div>'; }).join('') + '</div>';
  return h + '</div>';
}
$('party').onclick = function (e) {
  var c = e.target.closest('[data-member]');
  if (c) { var n = members[+c.getAttribute('data-member')].name; partyOpen[n] = !partyOpen[n]; }
  else if (e.target.closest('[data-bag]')) bagOpen = !bagOpen;
  else return;
  setHtml($('party'), partyHtml());
};

// ---------------------------------------------------------------- guide
var guideAll = false, guideTips = false, guidePeek = false, guidePicked = -1, guideLoc = -1;
function areaNotes(name) {
  var list = (window.GUIDE && GUIDE.areas) || [];
  for (var i = 0; i < list.length; i++) if (list[i].at.test(name)) return list[i];
  return null;
}
function notesHtml(a) {
  if (!a) return '';
  var h = '';
  if (a.boss) h += '<h3>Boss</h3><ul>' + a.boss.map(function (b) { return '<li><b>' + esc(b[0]) + '</b>: ' + esc(b[1]) + '</li>'; }).join('') + '</ul>';
  if (a.notes) h += '<h3>Notes</h3><ul>' + a.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
  return h;
}
function guideHtml() {
  if (!window.GUIDE) return '<p class="dim">Guide data missing.</p>';
  var h = '';
  if (st && !st.world) {
    var name = nameOf(st.loc), list = chestsOf(st.loc), d = mapData(st.loc);
    var done = list.filter(function (c) { return L2.isOpened(opened, c.flag); }).length;
    h += '<div class="card"><div class="top"><b>' + esc(name) + '</b><span>you are here</span></div>' + (notesHtml(areaNotes(name)) || '<p class="dim">No notes for this area.</p>');
    if (list.length) {
      h += '<h3>Chests on this map: ' + done + ' of ' + list.length + ' opened</h3><ul>' + list.map(function (c) {
        var o = L2.isOpened(opened, c.flag);
        return '<li>' + (o ? '&#10003; ' + esc(itemName(c.item)) : guidePeek ? esc(itemName(c.item)) : '<span class="dim">not opened yet</span>') + '</li>';
      }).join('') + '</ul>';
      if (done < list.length) h += '<button data-peek="1">' + (guidePeek ? 'HIDE CONTENTS' : 'SHOW CONTENTS') + '</button>';
    }
    var to = [];
    (d ? d.exits : []).forEach(function (e) { if (e.map !== st.loc && e.map !== 0xFF) { var n = nameOf(e.map); if (to.indexOf(n) < 0) to.push(n); } });
    if (to.length) h += '<h3>Exits lead to</h3><div>' + to.map(esc).join(', ') + '</div>';
    h += '</div>';
  } else {
    h += '<div class="card"><div class="top"><b>' + (st ? 'World Map' : 'Guide') + '</b></div><p class="dim">Enter a town or dungeon and its notes open here.</p></div>';
  }
  h += '<button class="wide" data-tips="1">GENERAL TIPS</button>';
  if (guideTips) h += '<ul>' + GUIDE.tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
  h += '<button class="wide" data-all="1">ALL AREAS<small>May spoil places you have not reached</small></button>';
  if (guideAll) GUIDE.areas.forEach(function (a, i) {
    if (a.name === 'On the road') return;
    h += '<button class="wide" data-area="' + i + '">' + esc(a.name) + '</button>';
    if (guidePicked === i) h += '<div class="card">' + notesHtml(a) + '</div>';
  });
  return h;
}
$('guide').onclick = function (e) {
  var a = e.target.closest('[data-area]');
  if (a) guidePicked = guidePicked === +a.getAttribute('data-area') ? -1 : +a.getAttribute('data-area');
  else if (e.target.closest('[data-peek]')) guidePeek = !guidePeek;
  else if (e.target.closest('[data-tips]')) guideTips = !guideTips;
  else if (e.target.closest('[data-all]')) guideAll = !guideAll;
  else return;
  setHtml($('guide'), guideHtml());
};

// ---------------------------------------------------------------- battle
var inBattle = false, foes = [], foeOpen = {}, monsters = null, monsterAt = null;
var autoBattle = store('autobattle') !== '0';
function readBattle() {
  var was = inBattle;
  if (L2.battleScreen(settings)) inBattle = true;
  else if (kind === 'field' || kind === 'world') inBattle = false;     // menus and fades during a fight keep it
  if (inBattle) {
    if (!monsters) {
      var t = rom(L2.BATTLE.TABLE, L2.BATTLE.TABLE_LEN);
      if (t.length) { monsters = t; monsterAt = L2.monsterTable(t); }
    }
    var b = mem(L2.BATTLE.BASE, L2.BATTLE.COUNT * L2.BATTLE.STRIDE);
    foes = monsters && b.length ? L2.enemies(b, monsters, monsterAt) : [];
  } else foes = [];
  if (inBattle === was || !autoBattle) return;
  if (inBattle) { if (page !== 'battle' && page !== 'gear') show('battle'); }
  else if (page === 'battle') show('map');                              // the fight is over: back to the map
}
function battleHtml() {
  if (!inBattle) return '<p class="dim">No battle right now. Enemy HP, MP and weaknesses show here when one starts.</p>';
  if (!foes.length) return '<p class="dim">Reading the enemies...</p>';
  return foes.map(function (f) {
    var open = !!foeOpen[f.slot], down = !f.hp;
    var h = '<div class="card' + (down ? ' down' : '') + '" data-foe="' + f.slot + '"><div class="top"><b>' + esc(f.name) + '</b><span>Lv ' + f.level + '</span><span>' + (down ? 'DEFEATED' : open ? '&#9650;' : '&#9660;') + '</span></div>' +
      '<div class="vitals">' + bar('HP', f.hp, f.maxHp, 'hp') + bar('MP', f.mp, f.maxMp, 'mp') + '</div>' +
      '<div class="chips"><em>Weak to</em>' + (f.weak.length ? f.weak.map(function (w) { return '<b>' + esc(w) + '</b>'; }).join('') : '<span>' + (f.more ? 'nothing named' : 'nothing listed') + '</span>') +
      (f.more ? '<span class="dim">+' + f.more + ' more not identified</span>' : '') + '</div>';
    if (open) h += '<div class="grid">' + f.stats.map(function (s) { return '<div><em>' + s[0] + '</em><span>' + s[1] + '</span></div>'; }).join('') + '</div>' +
      '<div class="two"><div><span class="dim">EXP:</span> ' + f.xp + '</div><div><span class="dim">Gold:</span> ' + f.gold + '</div><div><span class="dim">Drops:</span> ' + (f.drop ? esc(itemName(f.drop)) : '-') + '</div></div>';
    return h + '</div>';
  }).join('');
}
$('battle').onclick = function (e) {
  var c = e.target.closest('[data-foe]');
  if (!c) return;
  var k = c.getAttribute('data-foe'); foeOpen[k] = !foeOpen[k];
  setHtml($('battle'), battleHtml());
};

// ---------------------------------------------------------------- the game's own font (read from the player's ROM)
var gameFont = false;
function loadGameFont() {
  if (gameFont || !window.FontFace) return;
  var b = rom(L2.FONT.OFF, L2.FONT.LEN);
  if (b.length !== L2.FONT.LEN) return;
  gameFont = true;
  var face = new FontFace('Game', L2.buildFont(b).buffer);
  document.fonts.add(face);
  face.load().then(null, function () { gameFont = false; });
}

// ---------------------------------------------------------------- credit where it is due
var GARY = ['Codeded by Gary', 'Codeings by Gary', 'Gary made this', 'Gary did make this app', 'Programmered by Gary', 'App was maked by Gary',
  'All code is from Gary', 'Gary has did the codes', 'This app, it is Gary', 'Made with hands of Gary', 'Computered by Gary', 'Gary is the make of this',
  'Codes writed by Gary himself', 'Thank you for use app of Gary', 'Gary done a program', 'Developmented by Gary', 'Gary, he code it very much',
  'Copyrights Gary all of them', 'By Gary (the coding one)', 'Gary builded this from scratches', 'Softwares engineering: Gary',
  'Gary make app so you not have to', 'Proudly codified by Gary', 'No bugs, Gary promise mostly'];
var garyWas = -1;
function gary() {
  var i;
  do i = Math.floor(Math.random() * GARY.length); while (i === garyWas);
  garyWas = i;
  $('gary').textContent = $('gary2').textContent = GARY[i];
}

// ---------------------------------------------------------------- cheat actions (one-shot writes into the game's memory)
var GROUPS = [['ITEMS', 1, 53, 10], ['WEAPONS', 54, 163, 1], ['ARMOR', 164, 226, 1], ['SHIELDS', 227, 271, 1],
  ['HELMETS', 272, 322, 1], ['RINGS', 323, 360, 1], ['JEWELS', 361, 393, 1], ['SPECIAL', 398, 421, 1]];
var group = 0, maxArmed = false;
function le16(v) { return L2.hex(v & 255, 2).toLowerCase() + L2.hex(v >> 8, 2).toLowerCase(); }
function memberAddresses() {
  var slots = mem(P.SLOTS, 8), out = [];
  for (var i = 0; i < 4 && slots.length === 8; i++) {
    var a = L2.u16(slots, i * 2), n = (a - P.CHARS) / P.SIZE;
    if (n >= 0 && n < P.COUNT && n === Math.floor(n) && L2.character(mem(a, P.SIZE))) out.push(a);
  }
  return out;
}
function poke(writes) { return writes.length > 0 && N.poke(writes.map(function (w) { return w[0].toString(16) + ':' + w[1]; }).join(';')); }
function note(t) { $('actnote').textContent = t; }
function healParty() {
  var w = [];
  memberAddresses().forEach(function (a) { var m = mem(a + 0x25, 4); if (m.length === 4) w.push([a + 0x11, le16(L2.u16(m, 0)) + le16(L2.u16(m, 2))]); });
  note(poke(w) ? 'HP and MP restored.' : 'Nobody to heal yet.');
}
function maxStats() {
  var w = [], n = le16(999);
  memberAddresses().forEach(function (a) {
    w.push([a + 0x11, n + n]);                                  // HP, MP
    w.push([a + 0x25, n + n + n + n + n + n + n + n + n]);      // maximums and the seven shown stats
    w.push([a + 0x51, n + n + n + n + n + n + n]);              // the base values the game recalculates from
  });
  note(poke(w) ? 'Party maxed to 999.' : 'Nobody to max yet.');
}
function giveItem(id, count) {
  var b = mem(P.BAG, 192), at = -1, free = -1, have = 0;
  if (b.length !== 192 || !memberAddresses().length) return note('Start or continue a game first.');
  for (var i = 0; i < 96; i++) {
    var v = L2.u16(b, i * 2);
    if (v >> 9 && (v & 0x1FF) === id) { at = i; have = v >> 9; break; }
    if (free < 0 && !(v >> 9)) free = i;
  }
  if (at < 0) at = free;
  if (at < 0) return note('The bag is full.');
  var total = Math.min(99, have + count);
  if (total === have) return note('Already holding 99 ' + itemName(id) + '.');
  if (poke([[P.BAG + at * 2, le16(id | total << 9)]])) note(itemName(id) + ': now ' + total + '.');
}
function itemsUI() {
  var g = GROUPS[group], h = '<div class="row">' + GROUPS.map(function (x, i) { return '<button data-group="' + i + '"' + (i === group ? ' class="on"' : '') + '>' + x[0] + '</button>'; }).join('') + '</div>';
  h += '<div class="dim">Tap to add ' + g[3] + '.</div><div id="itemlist">';
  for (var id = g[1]; id <= g[2]; id++) { var nm = itemName(id); if (nm !== 'Item ' + id) h += '<button data-item="' + id + '">' + esc(nm) + '</button>'; }
  setHtml($('items'), h + '</div>');
}
$('heal').onclick = healParty;
$('maxstats').onclick = function () {
  if (!maxArmed) { maxArmed = true; this.textContent = 'MAX STATS? TAP AGAIN'; note('This cannot be undone. Make a save state first.'); return; }
  maxArmed = false; this.textContent = 'MAX STATS'; maxStats();
};
$('giver').onclick = function () { var el = $('items'); el.hidden = !el.hidden; this.classList.toggle('on', !el.hidden); if (!el.hidden) itemsUI(); };
$('items').onclick = function (e) {
  var g = e.target.closest('[data-group]'), it = e.target.closest('[data-item]');
  if (g) { group = +g.getAttribute('data-group'); itemsUI(); }
  else if (it) giveItem(+it.getAttribute('data-item'), GROUPS[group][3]);
};

// ---------------------------------------------------------------- cheats
var CHEATS = [
  ['gold', 'Max gold', '7E0A8A7F 7E0A8B96 7E0A8C98'],
  ['coins', 'Max casino coins', '7E0B557F 7E0B5696 7E0B5798'],
  ['noworld', 'No battles on the world map', '7E11E300 7E117000'],
  ['nofoes', 'No monsters in dungeons', '818476FF'],
  ['win', 'Instant win in battle', '7E11E783'],
  ['onehit', 'One-hit kills', '81FC38FF'],
  ['hp', '999 HP', '81F4F4FF'],
  ['miss', 'Enemies always miss', '81FC34FF'],
  ['exp', 'About 700 EXP after each battle', '7E1605FF'],
  ['gp', 'Lots of gold after battles', '81FC05FF'],
  ['lv99', 'Level 99 after one battle', '81F99F8F'],
  ['warp', 'All Warp destinations', '7E097BFF 7E097CFF 7E097DFF 7E097EFF 7E097FFF 7E0980FF 7E0981FF 7E0982FF 7E0983FF 7E0986FF 7E0988FF 7E0989FF 7E098AFF 7E098BFF 7E098CFF 7E098DFF 7E098EFF 7E098FFF 7E0990FF 7E0991FF 7E0992FF 7E0996FF']
];
function cheatOn(c) { return (' ' + N.cheats() + ' ').indexOf(' ' + c[2] + ' ') >= 0; }
function cheatsUI() {
  setHtml($('cheats'), CHEATS.map(function (c, i) { var on = cheatOn(c); return '<button class="wide' + (on ? ' on' : '') + '" data-cheat="' + i + '">' + (on ? '&#10003; ' : '') + esc(c[1]) + '</button>'; }).join(''));
}
$('cheats').onclick = function (e) {
  var b = e.target.closest('[data-cheat]');
  if (!b) return;
  var i = +b.getAttribute('data-cheat');
  N.setCheats(CHEATS.filter(function (c, k) { return k === i ? !cheatOn(c) : cheatOn(c); }).map(function (c) { return c[2]; }).join(' '));
  cheatsUI();
};

// ---------------------------------------------------------------- RetroAchievements
var raSt = null, raList = null, raAt = 0, raUnlocked = -1, toasts = [], toasting = false;
function raPull(force) {
  var now = Date.now();
  if (!force && now - raAt < 1000) return;
  raAt = now;
  try { raSt = JSON.parse(N.raStatus()); } catch (e) { raSt = null; return; }
  if (raSt.game !== 2) { raList = null; raUnlocked = -1; return; }
  if (!raList || raSt.unlocked !== raUnlocked) { try { raList = JSON.parse(N.raList()); } catch (e) { raList = []; } raUnlocked = raSt.unlocked; }
}
function raHtml() {
  var s = raSt, off = N.cheated() ? '<p style="color:#ffdf8a">Achievements are off: a cheat has been used. Close the app and open it again with all cheats off.</p>' : '';
  if (!s) return '<p class="dim">RetroAchievements is not available.</p>';
  if (s.login === 1) return '<p class="dim">Signing in...</p>';
  if (s.login !== 2) return off + '<p class="dim">Sign in with your retroachievements.org account. Softcore only, since save states and cheats stay available. Your password is sent once and not kept; only a login token is stored on this device.</p>' +
    (s.lerr ? '<p style="color:#ff8f86">' + esc(s.lerr) + '</p>' : '') + '<button data-ra="login">SIGN IN</button>';
  var h = off + '<div class="row"><b>' + esc(s.name || s.user) + '</b><button data-ra="logout">SIGN OUT</button></div>';
  if (s.game === 0) return h + '<p class="dim">No game loaded yet.</p>';
  if (s.game === 1) return h + '<p class="dim">Loading achievements...</p>';
  if (s.game === 3) return h + '<p style="color:#ff8f86">' + esc(s.gerr || 'Could not load this game.') + '</p>';
  h += '<h3>' + esc(s.title) + '</h3><div class="dim">' + s.unlocked + ' / ' + s.count + ' achievements &middot; ' + s.ptsu + ' / ' + s.pts + ' points</div>';
  (raList || []).forEach(function (b) {
    h += '<h3>' + esc(b.b) + '</h3>';
    b.a.forEach(function (a) {
      h += '<div class="ra' + (a.u ? '' : ' lk') + '"><img src="' + esc(a.img) + '" alt=""><div><b>' + esc(a.t) + '</b>' + esc(a.d) + (a.pr ? ' &middot; ' + esc(a.pr) : '') + '</div><span>' + (+a.p) + '</span></div>';
    });
  });
  return h;
}
$('ra').onclick = function (e) {
  var b = e.target.closest('[data-ra]');
  if (!b) return;
  if (b.getAttribute('data-ra') === 'login') N.raPrompt(); else N.raLogout();
  raPull(true); setHtml($('ra'), raHtml());
};
function toastNext() {
  var t = $('toast');
  if (!toasts.length) { toasting = false; return; }
  toasting = true;
  var e = toasts.shift();
  t.innerHTML = (e.img ? '<img src="' + esc(e.img) + '" alt="">' : '') + '<div><b>' + esc(e.title) + '</b><br>' + esc(e.sub) + '</div>';
  t.className = 'show';
  setTimeout(function () { t.className = ''; setTimeout(toastNext, 400); }, 5000);
}
function raEvents() {
  for (var i = 0; i < 6; i++) {
    var r = N.raPoll();
    if (!r) break;
    var e;
    try { e = JSON.parse(r); } catch (x) { continue; }
    if (e.t === 'ach') toasts.push({ title: 'Achievement unlocked: ' + e.title, sub: e.desc + ' (' + e.pts + ' pts)', img: e.img });
    else if (e.t === 'done') toasts.push({ title: 'All achievements earned!', sub: 'Game mastered.' });
    else if (e.t === 'game') { raPull(true); if (raSt) toasts.push({ title: raSt.title, sub: raSt.unlocked + ' / ' + raSt.count + ' achievements', img: raSt.img }); }
    else if (e.t === 'err') toasts.push({ title: 'RetroAchievements error', sub: e.msg });
    else if (e.t === 'off') toasts.push({ title: 'RetroAchievements offline', sub: 'Unlocks are sent when the connection is back.' });
  }
  if (toasts.length && !toasting) toastNext();
}

// ---------------------------------------------------------------- settings and debug
var FONTS = ['', 'f-pixel', 'f-serif', 'f-optima', 'f-game'];
function applyFont() { document.documentElement.className = FONTS[+store('font') || 0] || ''; }
function gear() {
  each('#p-gear > div', function (d) { d.hidden = d.id !== 'g-' + sub; });
  if (sub === 'cheats') { maxArmed = false; $('maxstats').textContent = 'MAX STATS'; note(''); cheatsUI(); return; }
  if (sub === 'ra') { raPull(true); setHtml($('ra'), raHtml()); return; }
  if (sub !== 'main') return;
  var f = N.filter();
  each('#filters button', function (b, i) { b.classList.toggle('on', i === f); b.onclick = function () { N.setFilter(i); gear(); }; });
  var sp = N.ffSpeed();
  each('#speeds button', function (b) { var v = parseInt(b.textContent, 10); b.classList.toggle('on', v === sp); b.onclick = function () { N.setFfSpeed(v); gear(); }; });
  each('#fonts button', function (b, i) { b.classList.toggle('on', i === (+store('font') || 0)); b.onclick = function () { store('font', i); applyFont(); gear(); }; });
  $('ffmusic').classList.toggle('on', N.ffMusic());
  $('autobattle').classList.toggle('on', autoBattle);
  $('amb').classList.toggle('on', N.ambient());
  $('map-label').classList.toggle('on', N.labelButtons()); $('map-pos').classList.toggle('on', !N.labelButtons());
  $('about').textContent = N.romName() + '\nLufia II Dual ' + N.version();
  var on = CHEATS.filter(cheatOn).length;
  $('cheat-line').textContent = on ? on + ' switched on' : 'All off';
  raPull(true);
  $('ra-line').textContent = raSt && raSt.login === 2 ? 'RetroAchievements: ' + (raSt.name || raSt.user) + (raSt.game === 2 ? ' · ' + raSt.unlocked + '/' + raSt.count : '') : 'RetroAchievements: signed out';
}
each('[data-g]', function (b) { b.onclick = function () { sub = b.getAttribute('data-g'); if (sub === 'main') gary(); gear(); $('p-gear').scrollTop = 0; }; });
$('ffmusic').onclick = function () { N.setFfMusic(!N.ffMusic()); gear(); };
$('autobattle').onclick = function () { autoBattle = !autoBattle; store('autobattle', autoBattle ? '1' : '0'); gear(); };
$('amb').onclick = function () { N.setAmbient(!N.ambient()); gear(); };
$('map-label').onclick = function () { N.setLabelButtons(true); gear(); };
$('map-pos').onclick = function () { N.setLabelButtons(false); gear(); };
$('change').onclick = $('pick').onclick = function () { N.pickRom(); };
$('go').onclick = function () { N.begin(); };

var snapshot = null;
function debug() {
  $('diag').textContent = N.diag() + ' | map ' + (live ? 'on screen' : 'not on screen') + ' (' + kind + ')';
  if (!st) return;
  var head = mem(L2.A.MAP, 10);
  $('vals').textContent = 'loc ' + st.loc + '  tile ' + st.x + ',' + st.y + '  camera ' + st.camX + ',' + st.camY +
    '\nmap header ' + Array.from(head, function (v) { return L2.hex(v, 2); }).join(' ') +
    '\ncharacters ' + chars.map(function (c) { return c.slot + '@' + c.x + ',' + c.y; }).join(' ');
  var a = parseInt($('addr').value, 16) || 0, b = mem(a, 96), out = '';
  for (var i = 0; i < b.length; i += 8)
    out += L2.hex(a + i, 5) + '  ' + Array.from(b.slice(i, i + 8), function (v) { return L2.hex(v, 2); }).join(' ') + '\n';
  $('memview').textContent = out;
}
$('snap').onclick = function () { snapshot = mem(0, 0x20000); $('diffview').textContent = snapshot.length ? 'Snapshot taken.' : 'Game not running.'; };
$('diff').onclick = function () {
  if (!snapshot) { $('diffview').textContent = 'Take a snapshot first.'; return; }
  var d = L2.diffBytes(snapshot, mem(0, 0x20000), 0);
  $('diffview').textContent = d.length + ' bytes changed\n' + d.slice(0, 300).map(function (x) { return L2.hex(x.addr, 5) + ' ' + L2.hex(x.from, 2) + '>' + L2.hex(x.to, 2); }).join('\n');
};
$('dump').onclick = function () { var f = N.dumpRam(); $('diffview').textContent = f ? 'Saved ' + f : 'Could not save.'; };

// ---------------------------------------------------------------- tabs, buttons, the loop
function show(p) {
  if (p === 'gear') { sub = 'main'; gary(); }
  page = p;
  each('.page', function (s) { s.classList.toggle('on', s.id === 'p-' + p); });
  each('header [data-p]', function (b) { b.classList.toggle('on', b.getAttribute('data-p') === p); });
  if (p === 'gear') gear();
  slow = 0;
  tick();
}
each('header [data-p]', function (b) { b.onclick = function () { show(b.getAttribute('data-p')); }; });

function forget() {          // a different game position: drop what was worked out about the old one
  shot = null; chars = []; near = []; gone = {}; goneLoc = -1; expSum = -1; picked = null;
  inBattle = false; foes = []; foeOpen = {};
}
window.onRom = function () { forget(); names = null; world = null; drawn = {}; drawnKeys = []; objects = {}; chestsByMap = null; itemTable = null; spellNames = {}; monsters = null; monsterAt = null; gameFont = false; tick(); };

each('[data-view]', function (b) {
  b.classList.toggle('on', b.getAttribute('data-view') === view);
  b.onclick = function () {
    view = b.getAttribute('data-view'); store('view', view);
    each('[data-view]', function (o) { o.classList.toggle('on', o === b); });
    drawMap();
  };
});
function toggle(id, value, set) {
  $(id).classList.toggle('on', value);
  $(id).onclick = function () { var v = !this.classList.contains('on'); this.classList.toggle('on', v); set(v); drawMap(); };
}
toggle('marksbtn', showMarks, function (v) { showMarks = v; picked = null; store('marks', v ? '1' : '0'); });
toggle('fogbtn', showFog, function (v) { showFog = v; store('fog', v ? '1' : '0'); });
toggle('trailbtn', showTrail, function (v) { showTrail = v; store('trail', v ? '1' : '0'); });
$('trailclear').onclick = function () { var m = st && current(); if (m) { delete trails[m.key]; saveTrails(); drawMap(); } };

$('ff').onclick = function () { this.classList.toggle('on', N.toggleFastForward()); };
function statesUI() {
  var s = $('states'), times = N.slots().split(',');
  s.innerHTML = '';
  var close = document.createElement('button'); close.textContent = 'BACK TO GAME';
  close.onclick = function () { s.style.display = 'none'; N.stateMenu(false); };
  s.appendChild(close);
  var h = document.createElement('h3'); h.textContent = 'Save states'; s.appendChild(h);
  times.forEach(function (t, i) {
    var row = document.createElement('div'); row.className = 'slot';
    var data = +t ? N.slotImage(i + 1) : '', pic = document.createElement(data ? 'img' : 'div');
    if (data) pic.src = 'data:image/png;base64,' + data; else pic.className = 'nopic';
    row.appendChild(pic);
    var label = document.createElement('span');
    label.textContent = (i + 1) + '. ' + (+t ? new Date(+t).toLocaleString() : 'empty');
    row.appendChild(label);
    [['SAVE', true], ['LOAD', !!+t]].forEach(function (a) {
      if (!a[1]) return;
      var b = document.createElement('button'), armed = false; b.textContent = a[0];
      b.onclick = function () {                       // two taps: the first asks
        if (!armed && (a[0] === 'LOAD' || +t)) { armed = true; b.textContent = a[0] + '? TAP AGAIN'; b.classList.add('on'); return; }
        if (a[0] === 'SAVE') N.saveSlot(i + 1); else { N.loadSlot(i + 1); forget(); if (autoBattle && page === 'battle') show('map'); }
        s.style.display = 'none'; N.stateMenu(false);
      };
      row.appendChild(b);
    });
    s.appendChild(row);
  });
}
$('stbtn').onclick = function () { if (N.problem()) return; N.stateMenu(true); statesUI(); $('states').style.display = 'block'; };

var COVER = {
  norom: 'Choose your Lufia II (USA) ROM to begin.',
  badrom: 'That file is not the USA release of Lufia II (CRC32 20F2AC29).',
  start: 'Press START or A to continue.',
  loading: 'Loading...',
  error: 'The emulator stopped. Choose the ROM again or restart the app.'
};
var slow = 0, ticks = 0, covered = false;
function tick() {
  var p = N.problem();
  $('cover').style.display = p ? 'flex' : 'none';
  if (p) {
    if (!covered) { covered = true; gary(); }
    $('msg').textContent = COVER[p] || p;
    $('go').style.display = p === 'start' ? '' : 'none';
    $('pick').style.display = p === 'loading' ? 'none' : '';
    $('pick').textContent = p === 'start' ? 'CHANGE ROM' : 'CHOOSE ROM';
    $('ver').textContent = 'version ' + N.version();
    return;
  }
  covered = false;
  loadNames();
  loadGameFont();
  raEvents();
  st = readState();
  $('ff').classList.toggle('on', N.fastForward());
  if (!st) return;
  if (st.loc !== guideLoc) { guideLoc = st.loc; guidePeek = false; picked = null; }
  readBattle();
  updateMap();
  updateCharacters();
  addTrail();
  reveal();
  if (ticks % 4 === 0) { var m = readParty(); if (m) { members = m; watchExperience(m); } }
  if (++ticks % 20 === 0) saveFog();
  var nm = nameOf(st.loc);
  $('locname').textContent = nm;
  $('pos').textContent = st.x + ', ' + st.y;
  if (page === 'map') drawMap();
  if (--slow <= 0) {                 // the text pages don't need the map's pace
    slow = 5;
    if (page === 'party') setHtml($('party'), partyHtml());
    if (page === 'battle') setHtml($('battle'), battleHtml());
    if (page === 'guide') setHtml($('guide'), guideHtml());
    if (page === 'gear' && sub === 'ra') { raPull(false); setHtml($('ra'), raHtml()); }
    if (page === 'gear' && sub === 'debug') debug();
  }
}
applyFont();
setInterval(tick, 150);
document.addEventListener('visibilitychange', function () { saveTrails(); saveFog(); });
window.addEventListener('resize', function () { if (page === 'map') drawMap(); });
tick();
})();
