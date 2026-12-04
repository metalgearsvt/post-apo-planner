import { RESOURCES, RES_LABEL, CAT_COLORS, GAME_SOURCE } from './data.js';
import {
  catalog, bColor, abbr, saveBuilding, resetBuilding, deleteCustomBuilding, saveTerrain,
  deleteCustomTerrain, exportCatalog, importCatalog, resetCatalog, isDefaultBuilding,
  getProfile, profileActive, setProfile, setProfileEnabled, clearProfile,
} from './catalog.js';
import { analyze, effRadius, waterRange, needsRoad, ISSUE_KINDS } from './analyze.js';
import { icons, loadIcons, iconURL, exportPack, importPack, removeImportedPack, connVariant, RIVER, RIVER_TREES, RAILS, FIELDS, FISH } from './icons.js';
import { TF } from './income.js';
import { readGrid, gridBounds, gridToPlan, landmarkName } from './gamemap.js';
import { loadPlans, savePlans, deletePlan } from './store.js';
import { findSwapAreas, BASE_SWAP_RANGE } from './swap.js';
import { rectFrom, tilesInRect, packPattern, evaluate } from './blueprint.js';
import { RECIPES } from './recipes.js';
import { EVENTS, EVENT_SHIP, SHIP_RADIUS, LIGHTHOUSE_BONUS, BASE_SHIP_SLOTS, shipScores, planShips } from './eventships.js';

// =====================================================================
// Persistence
// =====================================================================
const LS = { cur: 'pat.current.v1', settings: 'pat.settings.v1', views: 'pat.views.v1' };
const MAX_SIDE = 1000; // largest plan width/height
const DEFAULT_SETTINGS = {
  level: 0, hideLocked: false, showGrid: true, showLabels: true, showFields: true, showFish: true, checkRoads: true,
  upgrades: { bigFarms: false, farmImplements: false, advSaw: false, roadless: false, farmWatering: false },
  palKind: 'building', collapsed: {}, useIcons: true,
  hiddenIssues: {}, // issue categories (ISSUE_KINDS) hidden from the Issues tab and the map
  swapRangeSet: null, // a swapper range typed in by hand; null = your account's range, or the base 20
  swapSkipBld: true, swapType: 'wateroil',
  bpRecipe: 'copper_saf', bpOpts: {}, bpSkipBld: true, // Layout tab (blueprints)
  eventPick: null, // Event tab: the event picked by hand; null = the last one your account values say you played
  evSlots: null, evMove: false, evHeat: false, // Event Ships: slots typed in by hand (null = your account's), move existing ships, heat map
};
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let settings = { ...DEFAULT_SETTINGS, ...readJSON(LS.settings, {}) };
settings.upgrades = { ...DEFAULT_SETTINGS.upgrades, ...(settings.upgrades || {}) };
settings.hiddenIssues = settings.hiddenIssues || {};
const saveSettings = () => localStorage.setItem(LS.settings, JSON.stringify(settings));

const plans = await loadPlans(); // id -> encoded plan (IndexedDB, see store.js)
const storePlans = (...list) => savePlans(...list).catch((e) => { console.error('Saving plans failed', e); toast('Could not save — storage full?'); });
const uid = () => Math.random().toString(36).slice(2, 10);

function encodePlan(p) {
  const t = []; let prev = null, run = 0;
  for (const id of p.terrain) { if (id === prev) run++; else { if (prev !== null) t.push(prev, run); prev = id; run = 1; } }
  if (prev !== null) t.push(prev, run);
  const b = []; p.bld.forEach((id, i) => { if (id) b.push([i, id]); });
  const pv = []; p.pave.forEach((v, i) => { if (v) pv.push(i); });
  const rx = []; p.rail.forEach((v, i) => { if (v) rx.push(i); });
  const fl = []; p.forest.forEach((v, i) => { if (v) fl.push([i, v]); });
  const tl = []; p.town.forEach((v, i) => { if (v) tl.push([i, v]); });
  const tf = []; p.tflag.forEach((v, i) => { if (v) tf.push([i, v]); });
  const lm = []; p.landmark.forEach((v, i) => { if (v) lm.push([i, v]); });
  return { id: p.id, name: p.name, w: p.w, h: p.h, t, b, p: pv, x: rx, f: fl, tl, tf, lm, updated: Date.now(), view: p.view, ...(p.src ? { src: p.src } : {}) };
}
function decodePlan(e) {
  const n = e.w * e.h;
  const terrain = new Array(n); let k = 0;
  for (let j = 0; j < e.t.length; j += 2) for (let r = 0; r < e.t[j + 1]; r++) terrain[k++] = e.t[j];
  while (k < n) terrain[k++] = 'grass';
  const bld = new Array(n).fill(null); for (const [i, id] of e.b || []) if (i < n) bld[i] = id;
  const pave = new Array(n).fill(0); for (const i of e.p || []) if (i < n) pave[i] = 1;
  const rail = new Array(n).fill(0); for (const i of e.x || []) if (i < n) rail[i] = 1;
  const forest = new Array(n).fill(0); for (const [i, v] of e.f || []) if (i < n) forest[i] = v;
  const town = new Array(n).fill(0); for (const [i, v] of e.tl || []) if (i < n) town[i] = v;
  const tflag = new Array(n).fill(0); for (const [i, v] of e.tf || []) if (i < n) tflag[i] = v;
  const landmark = new Array(n).fill(0); for (const [i, v] of e.lm || []) if (i < n) landmark[i] = v;
  return { id: e.id, name: e.name, w: e.w, h: e.h, terrain, bld, pave, rail, forest, town, tflag, landmark, view: readJSON(LS.views, {})[e.id] || e.view, ...(e.src ? { src: e.src } : {}) };
}
function makePlan(name, w, h, fill = 'grass', withMain = true) {
  const n = w * h;
  const p = { id: uid(), name, w, h, terrain: new Array(n).fill(fill), bld: new Array(n).fill(null), pave: new Array(n).fill(0), rail: new Array(n).fill(0),
    forest: new Array(n).fill(0), town: new Array(n).fill(0), tflag: new Array(n).fill(0), landmark: new Array(n).fill(0) };
  if (withMain) p.terrain[((h / 2) | 0) * w + ((w / 2) | 0)] = 'mainsettlement';
  return p;
}

let plan;
function loadInitial() {
  const curId = localStorage.getItem(LS.cur);
  if (curId && plans[curId]) plan = decodePlan(plans[curId]);
  else if (Object.keys(plans).length) plan = decodePlan(Object.values(plans).sort((a, b) => b.updated - a.updated)[0]);
  else plan = makePlan('My base', 25, 25); // saved after the first fit()
}
let saveTimer = 0;
function persistPlan(now = false) {
  clearTimeout(saveTimer);
  const go = () => {
    plan.view = { scale: view.scale, ox: view.ox, oy: view.oy };
    storePlans(encodePlan(plan));
    try { localStorage.setItem(LS.cur, plan.id); } catch {}
  };
  if (now) go(); else saveTimer = setTimeout(go, 400);
  saveView();
}
// Zooming and panning only change the view: keep that in a small localStorage entry instead of
// re-saving the whole plan, which takes a noticeable moment on big maps.
let viewTimer = 0;
function saveView() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => {
    plan.view = { scale: view.scale, ox: view.ox, oy: view.oy };
    const all = readJSON(LS.views, {}); all[plan.id] = plan.view;
    try { localStorage.setItem(LS.views, JSON.stringify(all)); localStorage.setItem(LS.cur, plan.id); } catch {}
  }, 400);
}

// =====================================================================
// State
// =====================================================================
const view = { scale: 24, ox: 0, oy: 0 };
let tool = 'build';
let rectMode = false;
let selTerrain = 'grass';
let selBuilding = 'farm';
let selCell = -1;       // inspected cell
let hoverCell = -1;
let result = null;      // analysis
let undoStack = [], redoStack = [];

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const canvas = $('#canvas'), ctx = canvas.getContext('2d');
const stage = $('#stage');
const isMobile = () => matchMedia('(max-width: 899px)').matches;

// With account values on, upgrade effects already in those numbers are switched off so they aren't counted
// twice, and the remaining toggles come from the upgrades the account owns.
function analysisSettings() {
  if (!profileActive()) return settings;
  const p = getProfile(), up = { ...settings.upgrades, ...(p.upgrades || {}) };
  for (const k of p.baked || []) up[k] = false;
  return { ...settings, upgrades: up, pollution: p.pollution, power: p.power, rates: p.rates };
}
function reanalyze() { result = analyze(plan, analysisSettings()); hlCache = null; }
// On big plans a full re-check on every pointer move makes painting stutter; it runs once when the stroke ends instead.
const liveAnalysis = () => plan.w * plan.h <= 200 * 200;

// =====================================================================
// Editing + history
// =====================================================================
let stroke = null; // { changes: Map(key -> {i, layer, before, after}) }
function beginStroke() { stroke = { changes: new Map() }; }
function setCell(i, layer, val) {
  const arr = plan[layer];
  if (arr[i] === val) return false;
  const key = layer + i;
  if (stroke) {
    const ex = stroke.changes.get(key);
    if (ex) ex.after = val; else stroke.changes.set(key, { i, layer, before: arr[i], after: val });
  }
  arr[i] = val;
  ovSet(i);
  return true;
}
// Removing the road of a level crossing leaves the rails behind.
function removeBuilding(i) {
  if (plan.rail[i]) { setCell(i, 'bld', 'rail'); setCell(i, 'rail', 0); } else setCell(i, 'bld', null);
}
function endStroke() {
  if (!stroke) return;
  const ch = [...stroke.changes.values()].filter(c => c.before !== c.after);
  stroke = null;
  if (!ch.length) return;
  undoStack.push(ch); if (undoStack.length > 300) undoStack.shift();
  redoStack = [];
  changed();
}
function cancelStroke() {
  if (!stroke) return;
  for (const c of stroke.changes.values()) plan[c.layer][c.i] = c.before;
  stroke = null; invalidateOverview(); changed(false);
}
function undo() {
  const ch = undoStack.pop(); if (!ch) return;
  for (const c of ch) plan[c.layer][c.i] = c.before;
  redoStack.push(ch); invalidateOverview(); changed();
}
function redo() {
  const ch = redoStack.pop(); if (!ch) return;
  for (const c of ch) plan[c.layer][c.i] = c.after;
  undoStack.push(ch); invalidateOverview(); changed();
}
function changed(save = true) {
  reanalyze();
  if (save) persistPlan();
  updateChrome();
  renderStats(); renderInfo(); renderIssues(); renderFind(); renderHlBar(); bpRefresh();
  evPlanChanged(); if (!$('#tab-event').hidden) renderEvent();
  draw();
}

function applyTool(i, mode) {
  if (i < 0) return;
  // New terrain drops the imported forest / town level of the tile (painted Forest counts as level 1).
  if (tool === 'terrain') { if (setCell(i, 'terrain', selTerrain)) { setCell(i, 'forest', 0); setCell(i, 'town', 0); setCell(i, 'tflag', 0); setCell(i, 'landmark', 0); } }
  else if (tool === 'build') {
    const b = catalog.bMap.get(selBuilding);
    const cur = catalog.bMap.get(plan.bld[i]);
    if (b?.isPavement) setCell(i, 'pave', 1);
    // Rails and a road can share a tile (a level crossing): the road stays in `bld`, the rails go in the `rail` layer.
    else if (b?.isRail && cur?.isRoad) setCell(i, 'rail', 1);
    else {
      const crossing = b?.isRoad && (cur?.isRail || (cur?.isRoad && plan.rail[i]));
      setCell(i, 'bld', selBuilding); setCell(i, 'rail', crossing ? 1 : 0);
    }
  } else if (tool === 'erase') { setCell(i, 'bld', null); setCell(i, 'pave', 0); setCell(i, 'rail', 0); }
  else if (tool === 'pave') setCell(i, 'pave', mode);
}

// =====================================================================
// View / rendering
// =====================================================================
let dpr = 1;
let needFit = false; // fit once the stage has a real size (first load / new plan)
function resizeCanvas() {
  dpr = window.devicePixelRatio || 1;
  const r = stage.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  if (needFit && r.width > 50 && r.height > 50) { needFit = false; fit(); return; }
  draw();
}
function fit() {
  const r = stage.getBoundingClientRect();
  if (r.width < 50 || r.height < 50) { needFit = true; return; }
  const pad = 16;
  const availH = r.height - (isMobile() && !panel.classList.contains('closed') ? r.height * 0.58 : 0);
  view.scale = Math.max(0.5, Math.min(64, Math.min((r.width - pad * 2) / plan.w, (Math.max(availH, 120) - pad * 2) / plan.h)));
  view.ox = (r.width - plan.w * view.scale) / 2;
  view.oy = (Math.max(availH, 120) - plan.h * view.scale) / 2;
  draw(); saveView();
}
const cellAt = (sx, sy) => {
  const x = Math.floor((sx - view.ox) / view.scale), y = Math.floor((sy - view.oy) / view.scale);
  return (x < 0 || y < 0 || x >= plan.w || y >= plan.h) ? -1 : y * plan.w + x;
};
function zoomAt(sx, sy, factor) {
  const ns = Math.max(0.5, Math.min(120, view.scale * factor));
  const f = ns / view.scale;
  view.ox = sx - (sx - view.ox) * f; view.oy = sy - (sy - view.oy) * f; view.scale = ns;
}

function lum(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v + amt * 255)));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

let rectPreview = null; // {a, b} cell indices
let raf = 0;

// Zoomed-out overview: the whole plan as one picture, one pixel per tile (terrain, pavement, building colour),
// scaled up in a single drawImage. Drawing every tile and building separately is far too slow on big maps.
const OVERVIEW_BELOW = 8; // px per tile; icons and decorations only start at 8 anyway
let ov = null; // { plan, canvas, img, dirty }
const rgbCache = new Map();
function rgbOf(col) {
  let v = rgbCache.get(col);
  if (!v) {
    const c = document.createElement('canvas').getContext('2d'); c.fillStyle = '#000'; c.fillStyle = col;
    const n = parseInt(c.fillStyle.slice(1), 16) || 0; // canvas normalises any colour to #rrggbb
    v = [n >> 16, (n >> 8) & 255, n & 255]; rgbCache.set(col, v);
  }
  return v;
}
const LANDMARK_COLOR = '#d9b8ff';
function ovPixel(i) {
  if (plan.landmark[i]) return rgbOf(LANDMARK_COLOR);
  const b = plan.bld[i] ? catalog.bMap.get(plan.bld[i]) : null;
  if (b) return rgbOf(b.isRail ? '#5a3e2b' : b.isRoad ? (b.color || '#8a8a8a') : bColor(b));
  if (plan.pave[i]) return rgbOf('#cdcdc8');
  return rgbOf(catalog.tMap.get(plan.terrain[i])?.color || '#ff00ff');
}
function ovSet(i) {
  if (ov?.plan !== plan) return;
  const [r, g, b] = ovPixel(i), d = ov.img.data, k = i * 4;
  d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 255; ov.dirty = true;
}
function overview() {
  if (ov?.plan !== plan) {
    const c = document.createElement('canvas'); c.width = plan.w; c.height = plan.h;
    ov = { plan, canvas: c, img: c.getContext('2d').createImageData(plan.w, plan.h), dirty: true };
    for (let i = 0, n = plan.w * plan.h; i < n; i++) ovSet(i);
  }
  if (ov.dirty) { ov.canvas.getContext('2d').putImageData(ov.img, 0, 0); ov.dirty = false; }
  return ov.canvas;
}
const invalidateOverview = () => { ov = null; };
// Farm fields come from the analysis, not the plan, so they get their own one-pixel-per-tile layer over the overview,
// rebuilt whenever the analysis changes.
const FIELD_COLOR = [228, 196, 84];
let ovFields = null; // { result, canvas }
function overviewFields() {
  if (ovFields?.result !== result) {
    const c = document.createElement('canvas'); c.width = plan.w; c.height = plan.h;
    const g = c.getContext('2d'), img = g.createImageData(plan.w, plan.h), d = img.data;
    for (const i of result.fieldOwner.keys()) {
      const k = i * 4; d[k] = FIELD_COLOR[0]; d[k + 1] = FIELD_COLOR[1]; d[k + 2] = FIELD_COLOR[2]; d[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    ovFields = { result, canvas: c };
  }
  return ovFields.canvas;
}
function draw() { if (!raf) raf = requestAnimationFrame(drawNow); }
function drawNow() {
  raf = 0;
  const W = canvas.width / dpr, H = canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0f1113'; ctx.fillRect(0, 0, W, H);
  if (!plan) return;
  const s = view.scale, { w, h, terrain, bld, pave } = plan;
  const x0 = Math.max(0, Math.floor(-view.ox / s)), y0 = Math.max(0, Math.floor(-view.oy / s));
  const x1 = Math.min(w - 1, Math.floor((W - view.ox) / s)), y1 = Math.min(h - 1, Math.floor((H - view.oy) / s));
  const px = (x) => view.ox + x * s, py = (y) => view.oy + y * s;

  // map shadow
  ctx.fillStyle = '#000'; ctx.fillRect(view.ox - 2, view.oy - 2, w * s + 4, h * s + 4);

  const far = s < OVERVIEW_BELOW;
  if (far) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(overview(), view.ox, view.oy, w * s, h * s);
    if (settings.showFields && result) ctx.drawImage(overviewFields(), view.ox, view.oy, w * s, h * s);
    ctx.imageSmoothingEnabled = true;
  }
  if (!far) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * w + x, t = catalog.tMap.get(terrain[i]);
    const X = px(x), Y = py(y);
    const col = t?.color || '#ff00ff';
    ctx.fillStyle = col; ctx.fillRect(X, Y, s + 0.5, s + 0.5);
    const tIcon = s >= 8 && settings.useIcons ? (terrain[i] === 'river' && riverSprite(x, y)) || icons.t.get(terrain[i]) : null;
    if (tIcon) drawTile(tIcon, X, Y, s);
    else if (s >= 10 && t) drawTerrainDecor(t, X, Y, s, x, y);
    if (settings.showFields && result?.fieldOwner.has(i)) drawField(i, X, Y, s);
    if (settings.showFish && (plan.tflag[i] & FISH_BITS)) drawFish(plan.tflag[i], X, Y, s);
    if (pave[i]) {
      ctx.fillStyle = 'rgba(205,205,200,.85)'; ctx.fillRect(X + s * .04, Y + s * .04, s * .92, s * .92);
      if (s >= 10) { ctx.strokeStyle = 'rgba(120,120,115,.6)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X + s / 2, Y + s * .04); ctx.lineTo(X + s / 2, Y + s * .96); ctx.moveTo(X + s * .04, Y + s / 2); ctx.lineTo(X + s * .96, Y + s / 2); ctx.stroke(); }
    }
  }
  if (settings.showGrid && s >= 9) {
    ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.lineWidth = 1; ctx.beginPath();
    for (let x = x0; x <= x1 + 1; x++) { const X = Math.round(px(x)) + .5; ctx.moveTo(X, py(y0)); ctx.lineTo(X, py(y1 + 1)); }
    for (let y = y0; y <= y1 + 1; y++) { const Y = Math.round(py(y)) + .5; ctx.moveTo(px(x0), Y); ctx.lineTo(px(x1 + 1), Y); }
    ctx.stroke();
  }
  // buildings
  if (!far) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * w + x;
    if (plan.landmark[i]) drawLandmark(px(x), py(y), s);
    if (settings.showFish && !bld[i] && (plan.tflag[i] & TF.SHIP)) drawBoat(px(x), py(y), s);
    if (!bld[i]) continue;
    const b = catalog.bMap.get(bld[i]);
    drawBuilding(b, i, x, y, px(x), py(y), s, 1);
  }
  // issue markers
  if (result && !far) for (const [i, c] of result.cells) {
    if (!c.issues.length) continue;
    const x = i % w, y = (i / w) | 0; if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const shown = c.issues.filter(q => !settings.hiddenIssues[q.kind]);
    const worst = shown.some(q => q.lvl === 'bad') ? 'bad' : shown.some(q => q.lvl === 'warn') ? 'warn' : null;
    if (!worst) continue;
    const X = px(x), Y = py(y);
    ctx.strokeStyle = worst === 'bad' ? '#ff4b3e' : '#ffb02e'; ctx.lineWidth = Math.max(1.5, s / 12);
    if (worst === 'bad') ctx.strokeRect(X + 1, Y + 1, s - 2, s - 2);
    else { ctx.fillStyle = '#ffb02e'; ctx.beginPath(); ctx.arc(X + s * .82, Y + s * .18, Math.max(2, s * .12), 0, 7); ctx.fill(); }
  }
  drawHighlights(far, x0, y0, x1, y1);
  drawSwap(far, x0, y0, x1, y1);
  drawBlueprint(far, x0, y0, x1, y1);
  drawEvent(far, x0, y0, x1, y1);
  // radius overlays: selected building, and ghost under cursor
  const ghost = ghostInfo();
  if (selCell >= 0 && bld[selCell]) drawRadius(selCell, catalog.bMap.get(bld[selCell]), 'rgba(240,166,48,');
  if (ghost) {
    const gx = ghost.i % w, gy = (ghost.i / w) | 0;
    if (ghost.b) { ctx.globalAlpha = .6; drawBuilding(ghost.b, ghost.i, gx, gy, px(gx), py(gy), s, 1, true); ctx.globalAlpha = 1; drawRadius(ghost.i, ghost.b, 'rgba(120,200,255,'); }
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(px(gx) + 1, py(gy) + 1, s - 2, s - 2);
  }
  if (selCell >= 0) {
    const x = selCell % w, y = (selCell / w) | 0;
    ctx.strokeStyle = '#f0a630'; ctx.lineWidth = 2.5; ctx.strokeRect(px(x) + 1, py(y) + 1, s - 2, s - 2);
  }
  if (rectPreview) {
    const ax = rectPreview.a % w, ay = (rectPreview.a / w) | 0, bx = rectPreview.b % w, by = (rectPreview.b / w) | 0;
    const lx = Math.min(ax, bx), ly = Math.min(ay, by), hx = Math.max(ax, bx), hy = Math.max(ay, by);
    ctx.fillStyle = 'rgba(255,255,255,.15)'; ctx.fillRect(px(lx), py(ly), (hx - lx + 1) * s, (hy - ly + 1) * s);
    ctx.setLineDash([6, 4]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.strokeRect(px(lx), py(ly), (hx - lx + 1) * s, (hy - ly + 1) * s); ctx.setLineDash([]);
    hud(`${hx - lx + 1} × ${hy - ly + 1}  (${(hx - lx + 1) * (hy - ly + 1)} tiles)`);
  }
}

// Landmarks: a lavender plate with a star, so they stand out from buildings.
function drawLandmark(X, Y, s) {
  const m = s * 0.08;
  ctx.fillStyle = '#3b2a55'; roundRect(X + m, Y + m, s - 2 * m, s - 2 * m, Math.max(2, s * 0.18)); ctx.fill();
  ctx.strokeStyle = LANDMARK_COLOR; ctx.lineWidth = Math.max(1, s / 14); ctx.stroke();
  ctx.fillStyle = LANDMARK_COLOR; ctx.font = `${Math.round(s * 0.62)}px system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('\u2605', X + s / 2, Y + s / 2 + s * 0.03);
}
function drawTerrainDecor(t, X, Y, s, x, y) {
  const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
  if (t.forest) {
    ctx.fillStyle = shade(t.color, -0.12);
    for (let k = 0; k < 3; k++) {
      const cx = X + s * (0.25 + 0.25 * k) + ((hash >> k) & 3) - 1.5, cy = Y + s * (k === 1 ? 0.38 : 0.62);
      ctx.beginPath(); ctx.moveTo(cx, cy - s * .2); ctx.lineTo(cx - s * .13, cy + s * .14); ctx.lineTo(cx + s * .13, cy + s * .14); ctx.fill();
    }
  } else if (t.id === 'hill' || t.id === 'mountain') {
    ctx.fillStyle = shade(t.color, t.id === 'mountain' ? -0.15 : -0.08);
    ctx.beginPath(); ctx.moveTo(X + s * .15, Y + s * .8); ctx.lineTo(X + s * .5, Y + s * (t.id === 'mountain' ? .15 : .35)); ctx.lineTo(X + s * .85, Y + s * .8); ctx.fill();
    if (t.id === 'mountain') { ctx.fillStyle = '#e8e8e8'; ctx.beginPath(); ctx.moveTo(X + s * .4, Y + s * .3); ctx.lineTo(X + s * .5, Y + s * .15); ctx.lineTo(X + s * .6, Y + s * .3); ctx.fill(); }
  } else if (t.group === 'resource') {
    ctx.fillStyle = shade(t.color, 0.25);
    ctx.beginPath(); ctx.moveTo(X + s / 2, Y + s * .25); ctx.lineTo(X + s * .75, Y + s / 2); ctx.lineTo(X + s / 2, Y + s * .75); ctx.lineTo(X + s * .25, Y + s / 2); ctx.fill();
  } else if (t.water && s >= 14) {
    ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1; ctx.beginPath();
    const yy = Y + s * (0.35 + ((hash & 7) / 30));
    ctx.moveTo(X + s * .2, yy); ctx.quadraticCurveTo(X + s * .35, yy - s * .08, X + s * .5, yy); ctx.quadraticCurveTo(X + s * .65, yy + s * .08, X + s * .8, yy); ctx.stroke();
  } else if (t.settlement || t.id === 'bunker') {
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    const bw = s * .18;
    ctx.fillRect(X + s * .2, Y + s * .45, bw, s * .35); ctx.fillRect(X + s * .42, Y + s * .25, bw, s * .55); ctx.fillRect(X + s * .64, Y + s * .38, bw, s * .42);
  }
}

function roadLike(b) { return b && (b.isRoad); }
// Like the game, a building that needs a road hooks up to just one adjacent road: here the first of below, left, right, above.
const ROAD_SIDES = [[0, 1], [-1, 0], [1, 0], [0, -1]];
function buildingRoadCell(j) {
  const { w, h, bld } = plan, x = j % w, y = (j / w) | 0;
  for (const [dx, dy] of ROAD_SIDES) {
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && ny >= 0 && nx < w && ny < h && roadLike(catalog.bMap.get(bld[ny * w + nx]))) return ny * w + nx;
  }
  return -1;
}
// Game road sprite for the road at (x, y), or null when no icons are loaded for that road type.
function roadSprite(b, i, x, y) {
  const set = icons.r.get(b.id); if (!set) return null;
  const { w, h, bld, terrain } = plan, st = analysisSettings();
  const conn = (nx, ny) => {
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) return false;
    const j = ny * w + nx, nb = catalog.bMap.get(bld[j]);
    if (roadLike(nb) || catalog.tMap.get(terrain[j])?.settlement) return true;
    return needsRoad(nb, terrain[j], st) && buildingRoadCell(j) === i;
  };
  return set.get(connVariant(conn(x, y - 1), conn(x, y + 1), conn(x - 1, y), conn(x + 1, y))) || set.get('11') || set.get('12') || null;
}
// River tiles turn toward neighbouring river or open water, like the game's RotateRiversAuto.
function riverSprite(x, y, kind = RIVER) {
  const set = icons.r.get(kind); if (!set) return null;
  const { w, h, terrain } = plan;
  const wet = (nx, ny) => nx >= 0 && ny >= 0 && nx < w && ny < h && !!catalog.tMap.get(terrain[ny * w + nx])?.water;
  let up = wet(x, y - 1), down = wet(x, y + 1), left = wet(x - 1, y), right = wet(x + 1, y);
  // Plans are often cut out of a bigger map: a river running into the edge keeps going off-map.
  if (y === 0 && down) up = true; if (y === h - 1 && up) down = true;
  if (x === 0 && right) left = true; if (x === w - 1 && left) right = true;
  return set.get(connVariant(up, down, left, right, true)) || null;
}
// Farm field on tile i: the game's field sprite when icons are loaded (Advanced Farm field for farms whose fields
// make more than 1 food, i.e. the Big Farm), otherwise gold stripes.
function drawField(i, X, Y, s) {
  const set = s >= 8 && settings.useIcons ? icons.r.get(FIELDS) : null;
  if (set) {
    const owner = catalog.bMap.get(plan.bld[result.fieldOwner.get(i)]);
    const sprite = set.get((owner?.fieldFood || 1) > 1 ? '2' : '1') || set.get('1') || set.get('2');
    if (sprite) { drawTile(sprite, X, Y, s); return; }
  }
  ctx.strokeStyle = 'rgba(240,210,90,.75)'; ctx.lineWidth = Math.max(1, s / 14);
  ctx.beginPath();
  for (let k = 1; k <= 3; k++) { ctx.moveTo(X + s * 0.15, Y + (s * k) / 4); ctx.lineTo(X + s * 0.85, Y + (s * k) / 4); }
  ctx.stroke();
}
// Fish schools (from a game map import): the game's fish sprite for the biggest school on the tile, otherwise a
// small fish shape, bigger for bigger schools.
const FISH_BITS = TF.FISH_S | TF.FISH | TF.FISH_B | TF.FISH_H;
const FISH_KINDS = [[TF.FISH_H, 'fish_huge', 0.75], [TF.FISH_B, 'fish_big', 0.6], [TF.FISH, 'fish', 0.48], [TF.FISH_S, 'fish_small', 0.36]];
function drawFish(flags, X, Y, s) {
  const [, key, size] = FISH_KINDS.find(([bit]) => flags & bit);
  const sprite = s >= 8 && settings.useIcons ? icons.r.get(FISH)?.get(key) : null;
  if (sprite) { drawTile(sprite, X, Y, s); return; }
  const cx = X + s / 2, cy = Y + s / 2, l = s * size / 2, hgt = l * 0.45;
  ctx.fillStyle = 'rgba(25,22,60,.75)'; ctx.beginPath();
  ctx.ellipse(cx - l * 0.15, cy, l * 0.75, hgt, 0, 0, 7);
  ctx.moveTo(cx + l * 0.45, cy); ctx.lineTo(cx + l, cy - hgt); ctx.lineTo(cx + l, cy + hgt); ctx.closePath();
  ctx.fill();
}
// A fishing boat a shipyard spawned: the game's boat sprite, otherwise a small hull and cabin.
function drawBoat(X, Y, s) {
  const sprite = s >= 8 && settings.useIcons ? icons.r.get(FISH)?.get('ship') : null;
  if (sprite) { drawTile(sprite, X, Y, s); return; }
  ctx.fillStyle = '#7a4a2a'; ctx.beginPath();
  ctx.moveTo(X + s * .15, Y + s * .55); ctx.lineTo(X + s * .85, Y + s * .55); ctx.lineTo(X + s * .72, Y + s * .75); ctx.lineTo(X + s * .28, Y + s * .75); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#e8e2d4'; ctx.fillRect(X + s * .4, Y + s * .35, s * .22, s * .2);
}
// Tile sprites are drawn tile-wide and bottom-aligned; taller ones (trees on river banks) stick out above the tile.
function drawTile(c, X, Y, s) {
  const th = s * c.height / c.width;
  ctx.drawImage(c, X, Y + s - th, s + 0.5, th + 0.5);
}
// Micro / Citrhodium Cleaners turn the river tile itself into a tree-lined river that follows the river's course.
const RIVER_TREE_BUILDINGS = new Set(['microcleaner', 'citrhodiumcleaner']);
function drawBuilding(b, i, x, y, X, Y, s, alpha, ghost = false) {
  drawBuildingBody(b, i, x, y, X, Y, s, alpha, ghost);
  if (b?.isRoad && !ghost && plan.rail[i]) drawRails(x, y, X, Y, s); // level crossing: rails over the road
}
// Rails join neighbouring rails (rail tiles or other crossings): the game's rail sprite when icons are loaded,
// else a brown track.
function drawRails(x, y, X, Y, s, ghost = false) {
  const { w, h, bld } = plan;
  const conn = (nx, ny) => {
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) return false;
    const j = ny * w + nx;
    return !!catalog.bMap.get(bld[j])?.isRail || !!plan.rail[j];
  };
  const sprite = !ghost && s >= 8 && settings.useIcons ? railSprite(x, y, conn) : null;
  if (sprite) { drawTile(sprite, X, Y, s); return; }
  const rw = s * 0.22, o = (s - rw) / 2;
  ctx.fillStyle = '#5a3e2b';
  ctx.fillRect(X + o, Y + o, rw, rw);
  if (conn(x - 1, y) || ghost) ctx.fillRect(X, Y + o, o + 1, rw);
  if (conn(x + 1, y) || ghost) ctx.fillRect(X + o + rw - 1, Y + o, o + 1, rw);
  if (conn(x, y - 1)) ctx.fillRect(X + o, Y, rw, o + 1);
  if (conn(x, y + 1)) ctx.fillRect(X + o, Y + o + rw - 1, rw, o + 1);
  if (s >= 12) { ctx.strokeStyle = '#c9c9c9'; ctx.lineWidth = 1; ctx.strokeRect(X + o + 1, Y + o + 1, rw - 2, rw - 2); }
}
// Which rail sprite the game draws (AutoRotateRails): across a road the rails run straight over it
// (11_b_road / 12_b), on a river they bridge it, on the sea they use the _b pieces; elsewhere they turn like roads
// and have end pieces, and a lone rail uses piece 4.
function railSprite(x, y, conn) {
  const set = icons.r.get(RAILS); if (!set) return null;
  const i = y * plan.w + x, t = plan.terrain[i];
  const up = conn(x, y - 1), down = conn(x, y + 1), left = conn(x - 1, y), right = conn(x + 1, y);
  const horiz = (left || right) && !(up || down) ? true : (up || down) && !(left || right) ? false : null;
  if (plan.rail[i]) { // level crossing: rails cross the road
    const road = (nx, ny) => nx >= 0 && ny >= 0 && nx < plan.w && ny < plan.h && roadLike(catalog.bMap.get(plan.bld[ny * plan.w + nx]));
    const h = horiz ?? !(road(x - 1, y) || road(x + 1, y));
    return set.get(h ? '11_b_road' : '12_b') || set.get(h ? '11' : '12');
  }
  if (t === 'river') return set.get(horiz === false ? '12_b' : '11_b');
  const v = connVariant(up, down, left, right, true);
  if (catalog.tMap.get(t)?.water) {
    const wv = v === '22' || v === '88' ? '12' : v === '44' || v === '66' || v === '13' ? '11' : v;
    return set.get(wv + '_b') || set.get(wv);
  }
  return set.get(v === '13' ? '4' : v) || set.get('4');
}
function drawBuildingBody(b, i, x, y, X, Y, s, alpha, ghost) {
  if (!b) { ctx.fillStyle = '#f0f'; ctx.fillRect(X + s * .2, Y + s * .2, s * .6, s * .6); return; }
  const col = bColor(b);
  const { w, h, bld, terrain } = plan;
  const rIcon = b.isRoad && s >= 8 && settings.useIcons ? roadSprite(b, i, x, y) : null;
  if (rIcon) { drawTile(rIcon, X, Y, s); return; }
  const treeRiver = RIVER_TREE_BUILDINGS.has(b.id) && s >= 8 && settings.useIcons && plan.terrain[i] === 'river' ? riverSprite(x, y, RIVER_TREES) : null;
  if (treeRiver) {
    drawTile(treeRiver, X, Y, s);
    if (b.id === 'microcleaner') return; // the tree-lined river is the whole picture; Citrhodium adds its cleaner on top
  }
  if (b.isRail) { drawRails(x, y, X, Y, s, ghost); return; }
  if (b.isRoad) {
    const conn = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) return false;
      const j = ny * w + nx;
      return roadLike(catalog.bMap.get(bld[j])) || catalog.tMap.get(terrain[j])?.settlement;
    };
    const rw = s * 0.42, o = (s - rw) / 2;
    ctx.fillStyle = b.color || '#8a8a8a';
    ctx.fillRect(X + o, Y + o, rw, rw);
    if (conn(x - 1, y) || ghost) ctx.fillRect(X, Y + o, o + 1, rw);
    if (conn(x + 1, y) || ghost) ctx.fillRect(X + o + rw - 1, Y + o, o + 1, rw);
    if (conn(x, y - 1)) ctx.fillRect(X + o, Y, rw, o + 1);
    if (conn(x, y + 1)) ctx.fillRect(X + o, Y + o + rw - 1, rw, o + 1);
    return;
  }
  const bIcon = s >= 8 && settings.useIcons ? icons.b.get(b.id) : null;
  if (bIcon) {
    ctx.drawImage(bIcon, X, Y, s, s);
    if (b.premium && s >= 14) { ctx.fillStyle = '#c86fe0'; ctx.beginPath(); ctx.arc(X + s * .85, Y + s * .85, s * .08, 0, 7); ctx.fill(); }
    return;
  }
  if (b.cat === 'Trees') {
    const tc = b.color || (b.id === 'sakura' ? '#e9a1c0' : b.id === 'winterforest' ? '#d8eef2' : b.id === 'palmtree' ? '#5fae3d' : '#1f7a2c');
    ctx.fillStyle = shade(tc, -0.15); ctx.beginPath(); ctx.arc(X + s * .35, Y + s * .6, s * .22, 0, 7); ctx.fill();
    ctx.fillStyle = tc; ctx.beginPath(); ctx.arc(X + s * .62, Y + s * .55, s * .24, 0, 7); ctx.fill();
    ctx.fillStyle = shade(tc, 0.12); ctx.beginPath(); ctx.arc(X + s * .48, Y + s * .35, s * .22, 0, 7); ctx.fill();
    return;
  }
  const m = s * 0.1, r = Math.max(2, s * 0.16);
  ctx.fillStyle = col;
  roundRect(X + m, Y + m, s - 2 * m, s - 2 * m, r); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = Math.max(1, s / 22); ctx.stroke();
  if (b.premium && s >= 14) { ctx.fillStyle = '#c86fe0'; ctx.beginPath(); ctx.arc(X + s * .78, Y + s * .78, s * .09, 0, 7); ctx.fill(); }
  if (settings.showLabels && s >= 15) {
    const t = abbr(b);
    ctx.fillStyle = lum(col) > 0.55 ? '#111' : '#f4f4f4';
    ctx.font = `700 ${Math.max(8, Math.min(s * 0.36, 18 - t.length * 0.5))}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(t, X + s / 2, Y + s / 2 + 0.5);
  }
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawRadius(i, b, rgba) {
  if (!b) return;
  let r = effRadius(b, analysisSettings());
  if (!r && b.rules?.includes('nearWater2')) r = waterRange(b, analysisSettings());
  if (!r && b.rules?.includes('needFoundry3')) r = 3;
  if (!r) return;
  const { w, h } = plan, s = view.scale;
  const x = i % w, y = (i / w) | 0;
  const lx = Math.max(0, x - r), ly = Math.max(0, y - r), hx = Math.min(w - 1, x + r), hy = Math.min(h - 1, y + r);
  const X = view.ox + lx * s, Y = view.oy + ly * s, W = (hx - lx + 1) * s, H = (hy - ly + 1) * s;
  ctx.fillStyle = rgba + '.13)'; ctx.fillRect(X, Y, W, H);
  ctx.strokeStyle = rgba + '.9)'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]); ctx.strokeRect(X + 1, Y + 1, W - 2, H - 2); ctx.setLineDash([]);
}
function ghostInfo() {
  if (hoverCell < 0 || isTouch || tool === 'pan' || tool === 'inspect' || rectPreview || pointers.size || bpCaptures()) return null;
  if (tool === 'build') { const b = catalog.bMap.get(selBuilding); return { i: hoverCell, b: b?.isPavement ? null : b }; }
  return { i: hoverCell, b: null };
}

let hudTimer = 0;
function hud(text) { $('#hud').textContent = text; }
function hoverHud(i) {
  if (i < 0) { hud(''); return; }
  const x = i % plan.w, y = (i / plan.w) | 0;
  const t = catalog.tMap.get(plan.terrain[i]);
  const b = plan.bld[i] ? catalog.bMap.get(plan.bld[i]) : null;
  hud(`(${x}, ${y})  ${t?.name || plan.terrain[i]}${plan.pave[i] ? ' + pavement' : ''}${plan.landmark[i] ? '\nLandmark: ' + landmarkName(plan.landmark[i]) : ''}${b ? '\n' + b.name : ''}${plan.rail[i] ? ' + Rails' : ''}${tileExtras(plan.tflag[i])}${evHoverText(i)}`);
}
// On the Event tab: what an Event Ship on this tile would catch.
function evHoverText(i) {
  if ($('#tab-event').hidden || !evShipKey()) return '';
  const sc = evScores();
  return `\nEvent Ship here: ${fmt(sc.score[i])}${sc.can[i] ? '' : " (can't go here)"}`;
}
function tileExtras(f) {
  const fish = (FISH_KINDS.find(([bit]) => f & bit) || [])[1];
  return (fish ? '\n' + { fish_huge: 'Huge fish school', fish_big: 'Big fish school', fish: 'Fish school', fish_small: 'Small fish school' }[fish] : '')
    + (f & TF.SHIP ? '\nFishing boat' : '') + (f & TF.ROCKS ? '\nWater rocks' : '') + (f & TF.DIRTY ? '\nPolluted' : '');
}
function toast(msg, ms = 2200) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(hudTimer); hudTimer = setTimeout(() => (el.hidden = true), ms);
}

// =====================================================================
// Input
// =====================================================================
const pointers = new Map();
let isTouch = false;
let gesture = null; // {type:'pan'|'paint'|'rect'|'pinch'|'tap', ...}
let spaceDown = false;

function localXY(e) { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

stage.addEventListener('pointerdown', (e) => {
  stage.setPointerCapture(e.pointerId);
  isTouch = e.pointerType === 'touch';
  const [x, y] = localXY(e);
  pointers.set(e.pointerId, { x, y });
  if (pointers.size === 2) {
    // second finger: switch to pinch, undo any stroke in progress
    cancelStroke(); rectPreview = null; bp.drag = null;
    const [a, b] = [...pointers.values()];
    gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    return;
  }
  if (pointers.size > 2) return;
  const i = cellAt(x, y);
  const panBtn = e.button === 1 || e.button === 2 || spaceDown;
  if (!panBtn && bpCaptures() && (e.button === 0 || e.pointerType !== 'mouse')) {
    if (bp.phase === 'select') { if (i < 0) return; gesture = { type: 'bpRect' }; bp.drag = { a: i, b: i }; draw(); return; }
    gesture = { type: 'bpTap', x, y, sx: x, sy: y }; return; // place the layout (a drag pans instead)
  }
  if (tool === 'pan' || panBtn) { gesture = { type: 'pan', x, y, sx: x, sy: y, moved: false, tap: !panBtn }; return; }
  if (tool === 'inspect') { gesture = { type: 'tap', x, y, sx: x, sy: y, moved: false }; return; }
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  if (rectMode) { if (i < 0) return; gesture = { type: 'rect', a: i }; rectPreview = { a: i, b: i }; draw(); return; }
  // paint stroke (on touch, wait briefly so a 2-finger pinch doesn't paint)
  let mode = 1;
  if (tool === 'pave' && i >= 0) mode = plan.pave[i] ? 0 : 1;
  gesture = { type: 'paint', last: i, mode, sx: x, sy: y };
  beginStroke();
  if (i >= 0) { applyTool(i, mode); if (liveAnalysis()) reanalyze(); draw(); }
});

stage.addEventListener('pointermove', (e) => {
  const [x, y] = localXY(e);
  if (!pointers.has(e.pointerId)) {
    if (e.pointerType === 'mouse') { const i = cellAt(x, y); if (i !== hoverCell) { hoverCell = i; hoverHud(i); if (bp.phase === 'place') bpMoveTo(i); draw(); } }
    return;
  }
  pointers.set(e.pointerId, { x, y });
  if (!gesture) return;
  if (gesture.type === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    view.ox += cx - gesture.cx; view.oy += cy - gesture.cy;
    if (gesture.d > 0) zoomAt(cx, cy, d / gesture.d);
    gesture.d = d; gesture.cx = cx; gesture.cy = cy;
    draw(); return;
  }
  if (gesture.type === 'pan') {
    view.ox += x - gesture.x; view.oy += y - gesture.y; gesture.x = x; gesture.y = y;
    if (Math.hypot(x - gesture.sx, y - gesture.sy) > 6) gesture.moved = true;
    draw(); return;
  }
  if (gesture.type === 'tap' || gesture.type === 'bpTap') { if (Math.hypot(x - gesture.sx, y - gesture.sy) > 8) { gesture = { type: 'pan', x, y, sx: x, sy: y, moved: true }; } return; }
  const i = cellAt(x, y);
  if (e.pointerType === 'mouse' && i !== hoverCell) { hoverCell = i; hoverHud(i); }
  if (gesture.type === 'rect') { if (i >= 0) { rectPreview.b = i; draw(); } return; }
  if (gesture.type === 'bpRect') { if (i >= 0) { bp.drag.b = i; draw(); } return; }
  if (gesture.type === 'paint') {
    if (i === gesture.last) return;
    // fill the line between cells so fast drags don't skip
    const pts = lineCells(gesture.last, i, gesture.sx, gesture.sy, x, y);
    for (const c of pts) applyTool(c, gesture.mode);
    gesture.last = i; gesture.sx = x; gesture.sy = y;
    if (liveAnalysis()) reanalyze(); draw();
  }
});

function lineCells(a, b, sx, sy, ex, ey) {
  if (b < 0) return [];
  if (a < 0) return [b];
  const w = plan.w; let x0 = a % w, y0 = (a / w) | 0; const x1 = b % w, y1 = (b / w) | 0;
  const out = []; const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sxn = x0 < x1 ? 1 : -1, syn = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  while (true) {
    out.push(y0 * w + x0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sxn; }
    if (e2 <= dx) { err += dx; y0 += syn; }
  }
  return out;
}

function pointerEnd(e) {
  if (!pointers.has(e.pointerId)) return;
  const [x, y] = localXY(e);
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (gesture.type === 'pinch') { if (pointers.size === 0) { gesture = null; saveView(); } return; }
  if (gesture.type === 'pan') { if (gesture.tap && !gesture.moved && !swapTap(cellAt(x, y))) inspectCell(cellAt(x, y)); gesture = null; saveView(); return; }
  if (gesture.type === 'tap') { if (!swapTap(cellAt(x, y))) inspectCell(cellAt(x, y)); gesture = null; return; }
  if (gesture.type === 'bpTap') { gesture = null; bpPin(cellAt(x, y)); return; }
  if (gesture.type === 'bpRect') { const { a, b } = bp.drag; bp.drag = null; gesture = null; hud(''); bpSetArea(rectFrom(plan.w, a, b)); return; }
  if (gesture.type === 'rect') {
    const { a, b } = rectPreview; rectPreview = null; hud('');
    const w = plan.w, lx = Math.min(a % w, b % w), hx = Math.max(a % w, b % w), ly = Math.min((a / w) | 0, (b / w) | 0), hy = Math.max((a / w) | 0, (b / w) | 0);
    const mode = tool === 'pave' ? (plan.pave[a] ? 0 : 1) : 1;
    beginStroke();
    for (let yy = ly; yy <= hy; yy++) for (let xx = lx; xx <= hx; xx++) applyTool(yy * w + xx, mode);
    endStroke(); gesture = null; return;
  }
  if (gesture.type === 'paint') { endStroke(); gesture = null; }
}
stage.addEventListener('pointerup', pointerEnd);
stage.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); if (gesture?.type === 'paint') cancelStroke(); gesture = null; rectPreview = null; bp.drag = null; draw(); });
stage.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pointers.size) { hoverCell = -1; hoverHud(-1); draw(); } });
stage.addEventListener('contextmenu', (e) => e.preventDefault());
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [x, y] = localXY(e);
  if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(x, y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  else { view.ox -= e.deltaX; }
  draw(); saveView();
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select, dialog')) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (k === ' ') { spaceDown = true; e.preventDefault(); return; }
  if (bp.phase !== 'idle' && k === 'escape') { bpClear(); return; }
  if (k === 'escape' && curTool()) { closeTool(); return; }
  if (k === 'escape' && curView === 'event' && evOn()) { evClear(); return; }
  if (bp.variants.length > 1 && (bp.phase === 'place' || bp.phase === 'placed') && k === 'r') { bpTurn(); return; }
  const map = { h: 'pan', b: 'build', t: 'terrain', p: 'pave', e: 'erase', i: 'inspect' };
  if (map[k]) setTool(map[k]);
  else if (k === 'r') toggleRect();
  else if (k === 'f') fit();
  else if (k === 'escape') { selCell = -1; renderInfo(); draw(); leaveInspect(); }
  else if (k === 'delete' || k === 'backspace') { if (selCell >= 0) { beginStroke(); removeBuilding(selCell); endStroke(); } }
});
window.addEventListener('keyup', (e) => { if (e.key === ' ') spaceDown = false; });

function inspectCell(i) {
  selCell = i;
  if (i >= 0) { showTab('info'); if (isMobile()) openPanel(); }
  renderInfo(); draw();
}

// =====================================================================
// Toolbar + chrome
// =====================================================================
function setTool(t) {
  tool = t;
  $$('#tools button').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  if (t === 'terrain' && settings.palKind !== 'terrain') { settings.palKind = 'terrain'; renderPalette(); }
  if (t === 'build' && settings.palKind !== 'building') { settings.palKind = 'building'; renderPalette(); }
  if (t === 'inspect') { showTab('info'); if (isMobile()) openPanel(); }
  else leaveInspect();
  updateChrome(); draw();
}
function toggleRect() { rectMode = !rectMode; $('#btnRect').classList.toggle('active', rectMode); toast(rectMode ? 'Rectangle mode: drag to fill an area' : 'Brush mode'); }
$$('#tools button').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
$('#btnRect').addEventListener('click', toggleRect);
$('#btnUndo').addEventListener('click', undo);
$('#btnRedo').addEventListener('click', redo);
$('#btnFit').addEventListener('click', fit);
$('#btnCurrent').addEventListener('click', () => {
  const onPalette = !$('#tab-palette').hidden;
  if (isMobile() && !panel.classList.contains('closed') && onPalette) { closePanel(); return; }
  showTab('palette'); openPanel();
});
$('#btnPanel').addEventListener('click', () => panel.classList.contains('closed') ? openPanel() : closePanel());
$('#btnPlans').addEventListener('click', plansDialog);
$('#btnMenu').addEventListener('click', menuDialog);

function updateChrome() {
  $('#planName').textContent = plan.name;
  $('#planSize').textContent = `${plan.w}×${plan.h}`;
  $('#btnUndo').disabled = !undoStack.length;
  $('#btnRedo').disabled = !redoStack.length;
  const sw = $('#curSwatch'), nm = $('#curName');
  const img = settings.useIcons ? (tool === 'terrain' ? iconURL('t', selTerrain) : tool === 'build' ? iconURL('b', selBuilding) : null) : null;
  if (tool === 'terrain') { const t = catalog.tMap.get(selTerrain); sw.style.background = t?.color; sw.textContent = ''; nm.textContent = t?.name || selTerrain; }
  else if (tool === 'build') { const b = catalog.bMap.get(selBuilding); sw.style.background = b ? bColor(b) : '#888'; sw.style.color = b && lum(bColor(b)) > .55 ? '#111' : '#fff'; sw.textContent = b && !img ? abbr(b) : ''; nm.textContent = b?.name || '—'; }
  else if (tool === 'pave') { sw.style.background = '#cdcdc8'; sw.textContent = ''; nm.textContent = 'Pavement'; }
  else if (tool === 'erase') { sw.style.background = '#3a1d1b'; sw.textContent = '⌫'; sw.style.color = '#fff'; nm.textContent = 'Erase'; }
  else { sw.style.background = '#333'; sw.textContent = ''; nm.textContent = tool === 'pan' ? 'Pan (tap = inspect)' : 'Inspect'; }
  sw.style.backgroundImage = img ? `url(${img})` : ''; sw.style.backgroundSize = 'cover';
}

// Panel (sidebar on desktop, bottom sheet on mobile)
const panel = $('#panel');
function openPanel() { panel.classList.remove('closed'); }
function closePanel() { panel.classList.add('closed'); }
// Five fixed tabs. Find / Swap / Layout live under Tools (a launcher list, then the tool with a back
// button), and Inspect is not a tab at all: it opens over whatever tab you were on when you inspect a tile.
const TABS = { palette: 'Palette', stats: 'Totals', issues: 'Issues', tools: 'Tools', event: 'Event' };
// active(): the tool is showing something on the map. clear(): take it all away again.
const PANEL_TOOLS = [
  { id: 'find', icon: '🔎', name: 'Find', desc: 'Locate buildings or tiles on this map',
    active: () => hlActive(), clear: () => { $('#findSearch').value = ''; hlClear(); renderFind(); } },
  { id: 'swap', icon: '⇄', name: 'Swap', desc: 'Plan Tile Swapper moves to gather a tile type into a block',
    active: () => swap.ran, clear: () => { swapClear(); hud(''); } },
  { id: 'layout', icon: '▦', name: 'Layout', desc: 'Select an area and pack a compact layout into it',
    active: () => bp.phase !== 'idle', clear: () => bpClear() },
];
const curTool = () => PANEL_TOOLS.find(t => t.id === curView);
function closeTool() { curTool()?.clear(); showTab('tools'); }
let curView = 'palette', lastTab = 'palette', lastTool = null;
function showTab(name) {
  const isTool = PANEL_TOOLS.some(t => t.id === name);
  const tab = isTool ? 'tools' : name === 'info' ? null : name;
  if (tab) lastTab = tab;
  if (isTool) lastTool = name; else if (name === 'tools') lastTool = null;
  curView = name;
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  for (const n of ['palette', 'stats', 'issues', 'tools', 'event', 'find', 'swap', 'layout', 'info']) $('#tab-' + n).hidden = n !== name;
  const head = $('#panelHead');
  head.hidden = !isTool && name !== 'info';
  $('#panelClose').hidden = !isTool;
  if (!head.hidden) {
    $('#panelBack').textContent = '‹ ' + TABS[lastTab];
    $('#panelTitle').textContent = isTool ? PANEL_TOOLS.find(t => t.id === name).name : 'Inspect';
  }
  if (name === 'tools') renderTools();
  if (name === 'layout') renderLayout();
  if (name === 'issues') renderIssues();
  if (name === 'find') renderFind();
  if (name === 'swap') renderSwapForm();
  if (name === 'event') renderEvent();
  draw(); // the Event tab's heat map shows only while the tab is open
}
function leaveInspect() { if (curView === 'info') showTab(lastTab === 'tools' && lastTool ? lastTool : lastTab); }
function renderTools() {
  $('#tab-tools').innerHTML = PANEL_TOOLS.map(t => `<button type="button" class="tool-card" data-open="${t.id}">
    <span class="ic">${t.icon}</span><span><b>${esc(t.name)}${t.active() ? ' <span class="tc-on">on the map</span>' : ''}</b><span class="muted small">${esc(t.desc)}</span></span><span class="muted">›</span></button>`).join('');
}
$('#tab-tools').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) showTab(b.dataset.open); });
$$('.tab').forEach(t => t.addEventListener('click', () => {
  const n = t.dataset.tab;
  // Tools tab: reopen the last tool; tapping it again while in a tool goes back to the list.
  if (n === 'tools') showTab(PANEL_TOOLS.some(x => x.id === curView) ? 'tools' : lastTool || 'tools');
  else showTab(n);
}));
$('#panelClose').addEventListener('click', closeTool);
$('#panelBack').addEventListener('click', () => {
  if (curView === 'info') { selCell = -1; renderInfo(); draw(); leaveInspect(); }
  else showTab(lastTab);
});
(() => { // drag handle to resize/close sheet
  const hdl = $('#panelHandle'); let sy = null;
  hdl.addEventListener('pointerdown', e => { sy = e.clientY; hdl.setPointerCapture(e.pointerId); });
  hdl.addEventListener('pointerup', e => {
    if (sy === null) return; const dy = e.clientY - sy; sy = null;
    if (dy > 40) { if (panel.classList.contains('tall')) panel.classList.remove('tall'); else closePanel(); }
    else if (dy < -40) panel.classList.add('tall');
    else panel.classList.toggle('tall');
  });
})();

// =====================================================================
// Palette
// =====================================================================
const fmt = (v) => {
  if (typeof v !== 'number') return String(v);
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(0) + 'k';
  return v.toLocaleString();
};
const sign = (v) => (v > 0 ? '+' : '') + fmt(v);
function bSummary(b) {
  const p = [];
  if (b.power) p.push(`⚡${sign(b.power)}`);
  if (b.poll) p.push(`☁${sign(b.poll)}`);
  if (b.income) p.push(Object.entries(b.income).map(([k, v]) => `${sign(v)} ${RES_LABEL[k] || k}`).join(', '));
  if (b.radius) p.push(`r${b.radius}`);
  if (b.tiles?.length && b.tiles.length <= 3) p.push('on ' + b.tiles.map(t => catalog.tMap.get(t)?.name || t).join('/'));
  return p.join(' · ');
}
function chipHTML(b) {
  const c = bColor(b);
  const url = settings.useIcons ? iconURL('b', b.id) : null;
  if (url) return `<span class="chip img"><img src="${url}" alt=""></span>`;
  if (b.isRoad) return `<span class="chip" style="background:#7fae4c"><span class="in" style="inset:10px 0;border-radius:0;background:${b.color || '#8a8a8a'}"></span></span>`;
  return `<span class="chip" style="background:${c};color:${lum(c) > .55 ? '#111' : '#fff'}">${esc(abbr(b))}</span>`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderPalette() {
  $$('#palKind button').forEach(b => b.classList.toggle('active', b.dataset.kind === settings.palKind));
  $('#palLevel').value = settings.level || '';
  $('#palHideLocked').checked = settings.hideLocked;
  const q = $('#palSearch').value.trim().toLowerCase();
  const list = $('#palList');
  const lvlOn = settings.level > 0;
  $('.pal-filters .lvl').style.display = settings.palKind === 'terrain' ? 'none' : '';
  $('.pal-filters .chk').style.display = settings.palKind === 'terrain' ? 'none' : '';
  if (settings.palKind === 'terrain') {
    const groups = { land: 'Land', resource: 'Resource tiles', water: 'Water', special: 'Special', settlement: 'Settlements' };
    let html = '';
    for (const [g, label] of Object.entries(groups)) {
      const ts = catalog.terrain.filter(t => (t.group || 'land') === g && (!q || t.name.toLowerCase().includes(q)));
      if (!ts.length) continue;
      html += `<div class="pal-group"><h4>${label}</h4><div class="pal-items pal-terrain">` +
        ts.map(t => `<button class="pal-item ${t.id === selTerrain ? 'sel' : ''}" data-t="${esc(t.id)}"><span class="chip ${settings.useIcons && iconURL('t', t.id) ? 'img' : ''}" style="background:${t.color}">${settings.useIcons && iconURL('t', t.id) ? `<img src="${iconURL('t', t.id)}" alt="">` : ''}</span><span class="nm">${esc(t.name)}</span></button>`).join('') +
        `</div></div>`;
    }
    list.innerHTML = html || '<p class="muted">No matches.</p>';
    return;
  }
  let html = '';
  for (const cat of catalog.categories) {
    const bs = catalog.buildings.filter(b => (b.cat || 'Custom') === cat &&
      (!q || b.name.toLowerCase().includes(q) || cat.toLowerCase().includes(q)) &&
      !(settings.hideLocked && lvlOn && b.lvl > settings.level));
    if (!bs.length) continue;
    const col = settings.collapsed[cat] && !q;
    html += `<div class="pal-group ${col ? 'collapsed' : ''}" data-cat="${esc(cat)}"><h4><span style="width:8px;height:8px;border-radius:2px;background:${CAT_COLORS[cat] || '#ccc'}"></span>${esc(cat)} <span class="muted">(${bs.length})</span></h4><div class="pal-items">` +
      bs.map(b => `<button class="pal-item ${b.id === selBuilding ? 'sel' : ''} ${lvlOn && b.lvl > settings.level ? 'locked' : ''}" data-b="${esc(b.id)}">
        ${chipHTML(b)}<span><div class="nm">${esc(b.name)}${b.premium ? ' <span style="color:#c86fe0">◆</span>' : ''}${b.custom ? ' <span class="muted">(custom)</span>' : b.edited ? ' <span class="muted">(edited)</span>' : ''}</div><div class="sub">${esc(bSummary(b))}</div></span>
        <span class="lv">${b.lvl ? 'Lv ' + b.lvl : ''}</span></button>`).join('') +
      `</div></div>`;
  }
  list.innerHTML = html || '<p class="muted">No matches.</p>';
}
$('#palList').addEventListener('click', (e) => {
  const h = e.target.closest('h4');
  if (h) { const cat = h.parentElement.dataset.cat; if (cat) { settings.collapsed[cat] = !settings.collapsed[cat]; saveSettings(); h.parentElement.classList.toggle('collapsed'); } return; }
  const it = e.target.closest('.pal-item'); if (!it) return;
  if (it.dataset.t) { selTerrain = it.dataset.t; setTool('terrain'); }
  if (it.dataset.b) {
    selBuilding = it.dataset.b;
    const b = catalog.bMap.get(selBuilding);
    setTool(b?.isPavement ? 'pave' : 'build');
  }
  $$('#palList .pal-item').forEach(x => x.classList.toggle('sel', x === it));
  if (isMobile()) closePanel();
});
$$('#palKind button').forEach(b => b.addEventListener('click', () => { settings.palKind = b.dataset.kind; saveSettings(); renderPalette(); }));
$('#palSearch').addEventListener('input', renderPalette);
$('#palLevel').addEventListener('change', (e) => { settings.level = Math.max(0, parseInt(e.target.value) || 0); saveSettings(); renderPalette(); changed(false); });
$('#palHideLocked').addEventListener('change', (e) => { settings.hideLocked = e.target.checked; saveSettings(); renderPalette(); });

// =====================================================================
// Totals tab
// =====================================================================
// Where the pollution total comes from, the way the game adds it up.
function pollRows(T) {
  const P = T.pollParts; if (!P) return '';
  const rows = [['Buildings, roads & rails', P.buildings], ['Forest tiles', P.forest], ['Deep water tiles (−2 each)', P.deep],
    ['Towns', P.towns], ['Farm fields (Stop Burping, Cows)', P.fields]].filter(([, v]) => v);
  const acc = T.pollAccountParts || [];
  const html = (r) => r.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${sign(v)}</td></tr>`).join('');
  return `<h3>Pollution</h3><table class="kv">${html(rows)}
    ${acc.length ? `<tr><td colspan="2" class="muted small">Your account, not on the map:</td></tr>${html(acc)}` : ''}
    <tr><td><b>Total</b></td><td class="n"><b>${sign(T.poll)}</b></td></tr></table>
    ${acc.length ? '' : '<p class="note">The game also adds account-wide amounts (base +100,005, anti-pollution, cleared barrels…). Load your account values (Menu → My account values) to include them.</p>'}`;
}
// Where gold comes from, the way the game adds it up (js/income.js).
function goldRows(T) {
  const parts = T.incomeParts?.gold || []; if (!parts.length) return '';
  const acc = T.incomeAccount?.gold || [], food = T.incomeAccount?.food || [];
  const html = (r) => r.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${sign(v)}</td></tr>`).join('');
  const mult = T.goldMult && T.goldMult !== 1
    ? `<tr><td>${T.goldMult > 1 ? 'Zero pollution bonus' : 'Pollution / power penalty'} (×${T.goldMult})</td><td class="n">${sign(T.income.gold - T.goldBeforePollution)}</td></tr>` : '';
  return `<h3>Gold</h3><table class="kv">${html(parts)}
    ${acc.length ? `<tr><td colspan="2" class="muted small">Your account, not on the map:</td></tr>${html(acc)}` : ''}
    ${mult}<tr><td><b>Total</b></td><td class="n"><b>${sign(T.income.gold)}</b></td></tr></table>
    ${food.length ? `<p class="small muted">Food also includes, from your account: ${food.map(([k, v]) => `${esc(k)} ${sign(v)}`).join(', ')}.</p>` : ''}`;
}
function powerRows(T) {
  const P = T.powerParts; if (!P) return '';
  const acc = T.powerAccountParts || [];
  const html = (r) => r.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${sign(v)}</td></tr>`).join('');
  return `<h3>Power</h3><table class="kv">${html([['Buildings producing', P.gen], ['Buildings using', -P.use], ['Towns using', -P.towns]].filter(([, v]) => v))}
    ${acc.length ? `<tr><td colspan="2" class="muted small">Your account, not on the map:</td></tr>${html(acc)}` : ''}
    <tr><td><b>Net</b></td><td class="n"><b>${sign(T.powerGen - T.powerUse)}</b></td></tr></table>`;
}
function renderStats() {
  const el = $('#tab-stats'); if (!result) return;
  const T = result.totals;
  const net = T.powerGen - T.powerUse;
  const resRows = RESOURCES.filter(r => T.income[r]).map(r =>
    `<tr><td>${RES_LABEL[r]}</td><td class="n">${sign(T.income[r])}</td><td class="n">${fmt(T.income[r] * 400)}</td></tr>`).join('');
  const costRows = RESOURCES.filter(r => T.cost[r]).map(r => `<tr><td>${RES_LABEL[r]}</td><td class="n">${fmt(T.cost[r])}</td></tr>`).join('');
  const counts = Object.entries(T.counts).sort((a, b) => b[1] - a[1]).map(([id, n]) => {
    const b = catalog.bMap.get(id); return `<tr><td>${esc(b?.name || id)}</td><td class="n">${n}</td></tr>`;
  }).join('');
  const vis = visibleIssues();
  const nBad = vis.filter(q => q.lvl === 'bad').length, nWarn = vis.filter(q => q.lvl === 'warn').length;
  el.innerHTML = `
    <div class="stat-grid">
      <div class="stat"><div class="k">Power (net)</div><div class="v ${net < 0 ? 'bad' : 'good'}">${sign(net)}</div><div class="small muted">+${fmt(T.powerGen)} / −${fmt(T.powerUse)}</div></div>
      <div class="stat"><div class="k">Pollution (net)</div><div class="v ${T.poll > 0 ? 'bad' : 'good'}">${sign(T.poll)}</div><div class="small muted">+${fmt(T.pollAdd)} / −${fmt(T.pollRem)}</div></div>
      <div class="stat"><div class="k">Buildings</div><div class="v">${T.buildings}</div><div class="small muted">${T.paved} paved tiles</div></div>
      <div class="stat"><div class="k">Farm fields</div><div class="v">${T.fields}</div><div class="small"><a href="#" data-go="issues" class="${nBad ? 'bad' : 'muted'}">${nBad} errors · ${nWarn} warnings →</a></div></div>
    </div>
    ${net < 0 ? '<div class="issue">Power deficit — in game, gold income drops until power is back above zero.</div>' : ''}
    <h3>Income</h3>
    ${resRows ? `<table class="kv"><tr><th>Resource</th><th class="n">per 9s</th><th class="n">per hour</th></tr>${resRows}</table>` : '<p class="muted small">No production yet.</p>'}
    ${T.uraniumDrain ? `<p class="small muted">U-Battery drain: −${fmt(T.uraniumDrain)} per 9s</p>` : ''}
    ${goldRows(T)}
    ${powerRows(T)}
    ${pollRows(T)}
    <h3>Build cost (total)</h3>
    ${costRows ? `<table class="kv">${costRows}</table>` : '<p class="muted small">—</p>'}
    <h3>Buildings</h3>
    ${counts ? `<table class="kv">${counts}</table>` : '<p class="muted small">—</p>'}
    <p class="note">Worked out the way the game does it, from the game's base values (or your account values, Menu → My account values). Without account values, only the upgrade toggles in Settings apply. Buildings that need a road only produce when connected. Edit any number in Menu → Catalog editor.</p>`;
}
$('#tab-stats').addEventListener('click', (e) => {
  if (e.target.closest('[data-go="issues"]')) { e.preventDefault(); showTab('issues'); }
});

// =====================================================================
// Issues tab
// =====================================================================
const LVL_RANK = { bad: 0, warn: 1, info: 2 };
const LVL_COLOR = { bad: '#ff3b30', warn: '#ffb02e', info: '#4fb3ff' };
const openKinds = new Map(); // kind -> open? (default: open when short)
const visibleIssues = () => (result?.issues || []).filter(q => !settings.hiddenIssues[q.kind]);
const kindLabel = (k) => ISSUE_KINDS[k] || 'Other';
function issueGroups(list) {
  const g = new Map();
  for (const q of list) { const k = q.kind || 'other'; if (!g.has(k)) g.set(k, []); g.get(k).push(q); }
  const worst = (qs) => Math.min(...qs.map(q => LVL_RANK[q.lvl]));
  return [...g.entries()].sort((a, b) => worst(a[1]) - worst(b[1]) || b[1].length - a[1].length);
}
function renderIssues() {
  if (!result) return;
  const vis = visibleIssues();
  const n = { bad: 0, warn: 0, info: 0 }; for (const q of vis) n[q.lvl]++;
  const badge = $('#issueBadge'); badge.hidden = !(n.bad + n.warn); badge.textContent = n.bad + n.warn; badge.classList.toggle('bad', !!n.bad);
  if ($('#tab-issues').hidden) return;
  const hiddenCounts = new Map();
  for (const q of result.issues) if (settings.hiddenIssues[q.kind]) hiddenCounts.set(q.kind, (hiddenCounts.get(q.kind) || 0) + 1);
  const MAX_ROWS = 300;
  const groups = issueGroups(vis).map(([k, qs]) => {
    const open = openKinds.has(k) ? openKinds.get(k) : qs.length <= 25;
    const lvl = qs.reduce((m, q) => (LVL_RANK[q.lvl] < LVL_RANK[m] ? q.lvl : m), 'info');
    const rows = open ? qs.slice(0, MAX_ROWS).map(q => `<div class="issue ${q.lvl}" data-i="${q.i}">(${q.i % plan.w}, ${(q.i / plan.w) | 0}) ${esc(q.msg)}</div>`).join('')
      + (qs.length > MAX_ROWS ? `<p class="small muted">…and ${qs.length - MAX_ROWS} more (use Highlight to see them all on the map)</p>` : '') : '';
    return `<div class="iss-group ${open ? '' : 'closed'}" data-kind="${esc(k)}">
      <div class="iss-head" data-toggle="${esc(k)}"><span class="dot ${lvl}"></span><span class="nm">${esc(kindLabel(k))}</span><span class="muted small">${qs.length}</span>
        <button type="button" data-hlkind="${esc(k)}" class="${hl.issues && hl.issueKind === k ? 'on' : ''}" title="Highlight only these on the map">◎</button>
        <button type="button" data-hide="${esc(k)}" title="Hide this kind of issue">Hide</button></div>
      <div class="iss-rows">${rows}</div></div>`;
  }).join('');
  const hidden = [...hiddenCounts.entries()].map(([k, c]) => `<button type="button" data-show="${esc(k)}" title="Show again">${esc(kindLabel(k))} (${c}) ✕</button>`).join('');
  $('#tab-issues').innerHTML = `
    <div class="row small" style="margin-bottom:4px"><span class="dot bad"></span>${n.bad} errors <span class="dot warn"></span>${n.warn} warnings <span class="dot info"></span>${n.info} notes</div>
    <button type="button" class="hl-toggle ${hl.issues && !hl.issueKind ? 'on' : ''}" data-hlall>${hl.issues && !hl.issueKind ? '◉ Highlighting issues on the map' : '◎ Highlight all issues on the map'}</button>
    ${groups || '<p class="muted small">No problems found.</p>'}
    ${hidden ? `<h3>Hidden</h3><div class="hidden-kinds">${hidden}</div>` : ''}
    <p class="note">Hide a kind of issue you don't care about (for example buildings above your level that you bought); hidden issues aren't marked on the map either. Tap an issue to jump to it.</p>`;
}
$('#tab-issues').addEventListener('click', (e) => {
  const t = e.target;
  const hide = t.closest('[data-hide]'), show = t.closest('[data-show]'), hk = t.closest('[data-hlkind]');
  if (hide || show) {
    const k = (hide || show).dataset[hide ? 'hide' : 'show'];
    if (hide) settings.hiddenIssues[k] = true; else delete settings.hiddenIssues[k];
    if (hide && hl.issueKind === k) { hl.issues = false; hl.issueKind = null; }
    saveSettings(); hlChanged(); renderStats(); renderIssues(); return;
  }
  if (hk) { const k = hk.dataset.hlkind; const on = !(hl.issues && hl.issueKind === k); hl.issues = on; hl.issueKind = on ? k : null; hlChanged(); return; }
  if (t.closest('[data-hlall]')) { const on = !(hl.issues && !hl.issueKind); hl.issues = on; hl.issueKind = null; hlChanged(); return; }
  const head = t.closest('[data-toggle]');
  if (head) { const k = head.dataset.toggle; const g = head.parentElement; openKinds.set(k, g.classList.contains('closed')); renderIssues(); return; }
  const it = t.closest('.issue[data-i]'); if (!it) return;
  const i = +it.dataset.i; centerOn(i); inspectCell(i);
});

// =====================================================================
// Highlighting: issues and chosen buildings / tiles, drawn over a dimmed map so they show at any zoom
// =====================================================================
const HL_COLORS = ['#ff3bd4', '#00e5ff', '#ffe600', '#7cff4f', '#ff7a1a', '#b48cff', '#ffffff'];
const hl = { issues: false, issueKind: null, items: [] }; // items: { key, label, color }
let hlCache = null; // { cells: [{i, col}], counts: Map(key -> n) }
let hlPos = -1;     // index into hlCache.cells for ◀ ▶
const hlActive = () => hl.issues || hl.items.length > 0;
function hlMatcher(key) {
  const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const { bld, terrain, pave, rail, landmark } = plan;
  if (type === 'b') return id === 'rail' ? (i) => bld[i] === 'rail' || !!rail[i] : (i) => bld[i] === id;
  if (type === 'c') return (i) => !!bld[i] && (catalog.bMap.get(bld[i])?.cat || 'Custom') === id;
  if (type === 't') return (i) => terrain[i] === id;
  if (type === 'lm') return (i) => !!landmark[i];
  if (type === 'pave') return (i) => !!pave[i];
  return () => false;
}
function hlGet() {
  if (hlCache) return hlCache;
  const cells = [], counts = new Map();
  if (hlActive() && plan) {
    const n = plan.w * plan.h, seen = new Uint8Array(n);
    if (hl.issues && result) {
      const worst = new Map();
      for (const q of visibleIssues()) {
        if (hl.issueKind && q.kind !== hl.issueKind) continue;
        const cur = worst.get(q.i); if (!cur || LVL_RANK[q.lvl] < LVL_RANK[cur]) worst.set(q.i, q.lvl);
      }
      for (const [i, lvl] of worst) { cells.push({ i, col: LVL_COLOR[lvl] }); seen[i] = 1; }
      counts.set('issues', worst.size);
    }
    const ms = hl.items.map(it => ({ it, m: hlMatcher(it.key) }));
    for (const { it } of ms) counts.set(it.key, 0);
    if (ms.length) for (let i = 0; i < n; i++) for (const { it, m } of ms) {
      if (!m(i)) continue;
      counts.set(it.key, counts.get(it.key) + 1);
      if (!seen[i]) { seen[i] = 1; cells.push({ i, col: it.color }); }
      break;
    }
    cells.sort((a, b) => a.i - b.i);
  }
  return (hlCache = { cells, counts });
}
function hlChanged() { hlCache = null; hlPos = -1; renderHlBar(); renderIssues(); renderFind(); draw(); }
function hlToggle(key, label) {
  const k = hl.items.findIndex(it => it.key === key);
  if (k >= 0) hl.items.splice(k, 1);
  else {
    const used = new Set(hl.items.map(it => it.color));
    hl.items.push({ key, label, color: HL_COLORS.find(c => !used.has(c)) || HL_COLORS[hl.items.length % HL_COLORS.length] });
  }
  hlChanged();
}
function hlClear() { hl.items = []; hl.issues = false; hl.issueKind = null; hlChanged(); }
function renderHlBar() {
  const bar = $('#hlbar');
  if (!hlActive()) { bar.hidden = true; bar.innerHTML = ''; return; }
  const { cells, counts } = hlGet();
  const its = [];
  if (hl.issues) its.push(`<span class="it"><span class="dot bad"></span>${esc(hl.issueKind ? kindLabel(hl.issueKind) : 'Issues')} ${fmt(counts.get('issues') || 0)}</span>`);
  for (const it of hl.items) its.push(`<span class="it"><span class="dot" style="background:${it.color}"></span>${esc(it.label)} ${fmt(counts.get(it.key) || 0)}</span>`);
  bar.innerHTML = `${its.join('')}${its.length > 1 ? `<span class="tot">${fmt(cells.length)} tile${cells.length === 1 ? '' : 's'}</span>` : ''}
    <button type="button" data-step="-1" title="Previous" ${cells.length ? '' : 'disabled'}>◀</button><button type="button" data-step="1" title="Next" ${cells.length ? '' : 'disabled'}>▶</button>
    <button type="button" data-clear title="Clear highlights">✕</button>`;
  bar.hidden = false;
}
$('#hlbar').addEventListener('click', (e) => {
  if (e.target.closest('[data-clear]')) { hlClear(); return; }
  const st = e.target.closest('[data-step]'); if (!st) return;
  const { cells } = hlGet(); if (!cells.length) return;
  hlPos = (hlPos + +st.dataset.step + cells.length) % cells.length;
  const i = cells[hlPos].i; centerOn(i); selCell = i; renderInfo(); draw();
  hud(`${hlPos + 1} / ${cells.length}`);
});
$('#hlbar').addEventListener('pointerdown', (e) => e.stopPropagation());
function drawHighlights(far, x0, y0, x1, y1) {
  if (!hlActive()) return;
  const { cells } = hlGet();
  const s = view.scale, w = plan.w;
  const px = (x) => view.ox + x * s, py = (y) => view.oy + y * s;
  const vis = [];
  for (const c of cells) { const x = c.i % w, y = (c.i / w) | 0; if (x >= x0 && x <= x1 && y >= y0 && y <= y1) vis.push([x, y, c.col]); }
  // Dim the map, leaving the highlighted tiles clear when they're big enough to see.
  ctx.beginPath(); ctx.rect(view.ox, view.oy, w * s, plan.h * s);
  if (!far) for (const [x, y] of vis) ctx.rect(px(x), py(y), s, s);
  ctx.fillStyle = 'rgba(0,0,0,.62)'; ctx.fill('evenodd');
  if (far) {
    // Zoomed out: a marker at least 8px wide on every highlighted tile.
    const m = Math.max(s, 8), o = (m - s) / 2;
    ctx.fillStyle = '#000'; for (const [x, y] of vis) ctx.fillRect(px(x) - o - 1, py(y) - o - 1, m + 2, m + 2);
    for (const [x, y, col] of vis) { ctx.fillStyle = col; ctx.fillRect(px(x) - o, py(y) - o, m, m); }
  } else {
    ctx.lineWidth = Math.max(2, s / 9);
    for (const [x, y, col] of vis) { ctx.strokeStyle = col; ctx.strokeRect(px(x) + 1, py(y) + 1, s - 2, s - 2); }
  }
}

// =====================================================================
// Find tab: pick buildings, groups or tiles on the map to highlight
// =====================================================================
function renderFind() {
  if ($('#tab-find').hidden || !plan) return;
  const q = $('#findSearch').value.trim().toLowerCase();
  const { bld, terrain, pave, rail, landmark } = plan, n = plan.w * plan.h;
  const bc = new Map(), cc = new Map(), tc = new Map(); let lmN = 0, paveN = 0;
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (let i = 0; i < n; i++) {
    if (bld[i]) { inc(bc, bld[i]); inc(cc, catalog.bMap.get(bld[i])?.cat || 'Custom'); }
    if (rail[i]) inc(bc, 'rail');
    inc(tc, terrain[i]);
    if (landmark[i]) lmN++; if (pave[i]) paveN++;
  }
  const on = new Map(hl.items.map(it => [it.key, it.color]));
  const row = (key, label, count, chip) => {
    if (q && !label.toLowerCase().includes(q)) return '';
    const c = on.get(key);
    return `<button type="button" class="find-item ${c ? 'on' : ''}" data-key="${esc(key)}" data-label="${esc(label)}" ${c ? `style="border-color:${c}"` : ''}>${chip}<span class="nm">${esc(label)}</span><span class="n">${fmt(count)}</span></button>`;
  };
  const sorted = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]);
  const sec = (title, html) => (html ? `<h3>${title}</h3>${html}` : '');
  const bChip = (id) => { const b = catalog.bMap.get(id); return b ? chipHTML(b) : '<span class="chip"></span>'; };
  const html =
    sec('Other', row('lm:', 'Landmarks', lmN, `<span class="chip" style="background:#3b2a55;color:${LANDMARK_COLOR}">★</span>`)
      + (paveN ? row('pave:', 'Pavement', paveN, '<span class="chip" style="background:#cdcdc8"></span>') : ''))
    + sec('Building groups', sorted(cc).map(([cat, k]) => row('c:' + cat, cat + ' (all)', k, `<span class="chip" style="background:${CAT_COLORS[cat] || '#ccc'}"></span>`)).join(''))
    + sec('Buildings', sorted(bc).map(([id, k]) => row('b:' + id, catalog.bMap.get(id)?.name || id, k, bChip(id))).join(''))
    + sec('Terrain', sorted(tc).map(([id, k]) => { const t = catalog.tMap.get(id); return row('t:' + id, t?.name || id, k, `<span class="chip" style="background:${t?.color || '#f0f'}"></span>`); }).join(''));
  $('#findList').innerHTML = (hlActive() ? '<button type="button" data-clear style="width:100%;margin-bottom:6px">✕ Clear highlights</button>' : '')
    + (html || '<p class="muted small">No matches on this map.</p>')
    + '<p class="note">Tap to highlight on the map (tap again to remove). Highlighted tiles get a marker that stays visible zoomed all the way out; ◀ ▶ on the map steps through them.</p>';
}
$('#findSearch').addEventListener('input', renderFind);
$('#findList').addEventListener('click', (e) => {
  if (e.target.closest('[data-clear]')) { hlClear(); return; }
  const it = e.target.closest('.find-item'); if (!it) return;
  hlToggle(it.dataset.key, it.dataset.label);
});
function centerOn(i) {
  const r = stage.getBoundingClientRect();
  const x = i % plan.w, y = (i / plan.w) | 0;
  view.scale = Math.max(view.scale, 22);
  view.ox = r.width / 2 - (x + .5) * view.scale;
  view.oy = (isMobile() ? r.height * 0.22 : r.height / 2) - (y + .5) * view.scale;
  draw();
}
// Zoom so tiles x0..x1 × y0..y1 fill the visible map area.
function fitCells(x0, y0, x1, y1) {
  const r = stage.getBoundingClientRect(), pad = 30;
  const H = Math.max(r.height - (isMobile() && !panel.classList.contains('closed') ? r.height * 0.58 : 0), 120);
  view.scale = Math.max(0.5, Math.min(40, Math.min((r.width - pad * 2) / (x1 - x0 + 1), (H - pad * 2) / (y1 - y0 + 1))));
  view.ox = r.width / 2 - ((x0 + x1 + 1) / 2) * view.scale;
  view.oy = H / 2 - ((y0 + y1 + 1) / 2) * view.scale;
  draw(); saveView();
}

// =====================================================================
// Swap tab: pull one tile type together into a block with Tile Swappers (js/swap.js)
// =====================================================================
const SWAP_AREA_COLORS = ['#ff3bd4', '#00e5ff', '#ffe600', '#7cff4f', '#ff7a1a'];
const SWAP_SRC = '#4fd8ff', SWAP_DST = '#ffa53d', SWAP_CUR = '#fff23a';
const swap = { areas: [], sel: -1, step: -1, ran: false, type: null, range: BASE_SWAP_RANGE };
const swapOn = () => swap.areas.length > 0;
// Tiles a swapper can't move (as source or destination).
const fixedTerrain = (id) => id === 'unknown' || !!catalog.tMap.get(id)?.settlement;
const xy = (i) => `(${i % plan.w}, ${(i / plan.w) | 0})`;

// Swapper range: the one typed in by hand, else your account's (from the account values file), else the base 20.
const accountSwapRange = () => (profileActive() && getProfile()?.swap?.range) || null;
const swapRangeNow = () => settings.swapRangeSet ?? accountSwapRange() ?? BASE_SWAP_RANGE;
function renderSwapRangeNote() {
  const acc = accountSwapRange(), el = $('#swapRangeNote');
  el.hidden = !acc;
  if (!acc) return;
  el.innerHTML = +$('#swapRange').value === acc
    ? `Range ${acc} is from your account values${acc > BASE_SWAP_RANGE ? ` (${BASE_SWAP_RANGE} + ${acc - BASE_SWAP_RANGE} from Distant Swapping)` : ''}.`
    : `Your account's range is ${acc}. <a href="#" data-swap="acct-range">Use it</a>`;
}
function renderSwapForm() {
  if (!plan) return;
  const counts = new Map();
  for (const t of plan.terrain) counts.set(t, (counts.get(t) || 0) + 1);
  const opts = [...counts.entries()].filter(([id]) => !fixedTerrain(id)).sort((a, b) => b[1] - a[1]);
  const cur = counts.has(settings.swapType) ? settings.swapType : opts[0]?.[0];
  $('#swapType').innerHTML = opts.map(([id, n]) => `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(catalog.tMap.get(id)?.name || id)} (${fmt(n)})</option>`).join('');
  $('#swapRange').value = swapRangeNow();
  renderSwapRangeNote();
  $('#swapSkipBld').checked = settings.swapSkipBld;
  renderSwap();
}
function renderSwap() {
  const out = $('#swapOut'); if (!out || !plan) return;
  const tName = catalog.tMap.get(swap.type)?.name || swap.type;
  if (!swapOn()) {
    out.innerHTML = (swap.ran ? `<p class="muted small">No spots with at least two movable ${esc(tName)} tiles in range of each other.</p>` : '')
      + `<p class="note">Finds the densest patches of a tile type and works out how to pull them into one block, as square as possible, with the fewest swappers. A swapper can move a tile anywhere within its range in every direction (a ${2 * swapRangeNow() + 1}×${2 * swapRangeNow() + 1} square around it). Range is 20 plus your Distant Swapping levels.</p>`;
    return;
  }
  const area = (a, k) => `<button type="button" class="swap-area ${k === swap.sel ? 'on' : ''}" data-area="${k}">
      <span class="rk" style="color:${SWAP_AREA_COLORS[k % SWAP_AREA_COLORS.length]}">#${k + 1}</span>
      <span><b>${fmt(a.K)} tiles → ${esc(a.shape)} block</b>
      <div class="small muted">${fmt(a.swappers)} swapper${a.swappers === 1 ? '' : 's'} · ${fmt(a.steps.length)} swaps · ${fmt(a.inPlace)} already in place · around ${xy(a.cy * plan.w + a.cx)}</div></span></button>`;
  if (swap.sel < 0) {
    out.innerHTML = `<h3>${esc(tName)}: best areas</h3>${swap.areas.map(area).join('')}
      <p class="note">Tap an area here or on the map to see its swaps.</p>`;
    return;
  }
  const a = swap.areas[swap.sel], MAX_ROWS = 600;
  const rows = a.steps.slice(0, MAX_ROWS).map((st, k) => `<div class="swap-step ${k === swap.step ? 'cur' : ''}" data-step="${k}">
      <span>${k + 1}.</span><span><span class="s">${xy(st.src)}</span> → <span class="d">${xy(st.dst)}</span></span>
      <span class="muted">${st.cost > 1 ? st.cost + ' swappers' : ''}</span></div>`).join('');
  const far = a.steps.filter(st => st.cost > 1).length;
  out.innerHTML = `${area(a, swap.sel)}
    <div class="row" style="margin:6px 0">
      <button type="button" data-swap="back">← All areas</button>
      <button type="button" data-swap="prev" title="Previous swap">◀</button><button type="button" data-swap="next" title="Next swap">▶</button>
      <button type="button" data-swap="apply" title="Make these swaps in the plan (undo with Ctrl+Z)">Apply to plan</button>
    </div>
    <p class="small"><span style="color:${SWAP_SRC}">●</span> numbered tiles are the ${esc(tName)} tiles to pick up; <span style="color:${SWAP_DST}">■</span> the same number is where it goes.
      ${far ? `${far} swap${far === 1 ? '' : 's'} reach past one swapper's range and cost more than one (several hops, or one swap with Infinite Swapping).` : 'Every swap is within one swapper’s range.'}</p>
    <div class="swap-steps">${rows}${a.steps.length > MAX_ROWS ? `<p class="small muted">…and ${a.steps.length - MAX_ROWS} more (step through them with ▶)</p>` : ''}</div>`;
}
function runSwap() {
  settings.swapType = $('#swapType').value;
  const range = clamp(+$('#swapRange').value || swapRangeNow(), 1, 200);
  settings.swapRangeSet = range === (accountSwapRange() ?? BASE_SWAP_RANGE) ? null : range;
  $('#swapRange').value = range; renderSwapRangeNote();
  settings.swapSkipBld = $('#swapSkipBld').checked;
  saveSettings();
  const want = Math.max(0, parseInt($('#swapWant').value) || 0);
  swap.areas = findSwapAreas(plan, { type: settings.swapType, range, want, skipBuildings: settings.swapSkipBld, isFixed: fixedTerrain, max: 5 });
  swap.sel = -1; swap.step = -1; swap.ran = true; swap.type = settings.swapType; swap.range = range;
  renderSwap();
  if (!swapOn()) { draw(); return; }
  if (tool !== 'pan' && tool !== 'inspect') setTool('pan'); // so tapping an area on the map picks it
  const W = swap.areas.map(a => a.win);
  fitCells(Math.min(...W.map(v => v.x0)), Math.min(...W.map(v => v.y0)), Math.max(...W.map(v => v.x1)), Math.max(...W.map(v => v.y1)));
}
function swapSelect(k) {
  swap.sel = k; swap.step = -1;
  renderSwap();
  if (k >= 0) { const { win } = swap.areas[k]; fitCells(win.x0, win.y0, win.x1, win.y1); } else draw();
}
function swapStep(k) {
  const a = swap.areas[swap.sel]; if (!a || !a.steps.length) return;
  swap.step = (k + a.steps.length) % a.steps.length;
  const { src, dst } = a.steps[swap.step], w = plan.w;
  const sx = src % w, sy = (src / w) | 0, dx = dst % w, dy = (dst / w) | 0;
  fitCells(Math.min(sx, dx) - 3, Math.min(sy, dy) - 3, Math.max(sx, dx) + 3, Math.max(sy, dy) + 3);
  hud(`Swap ${swap.step + 1} / ${a.steps.length}: ${xy(src)} → ${xy(dst)}`);
  renderSwap();
  $('#swapOut .swap-step.cur')?.scrollIntoView({ block: 'nearest' });
}
function swapApply() {
  const a = swap.areas[swap.sel]; if (!a) return;
  if (!confirm(`Make all ${a.steps.length} swaps in this plan? You can undo it with Ctrl+Z.`)) return;
  const layers = ['terrain', 'bld', 'pave', 'rail', 'forest', 'town', 'tflag', 'landmark'];
  beginStroke();
  for (const { src, dst } of a.steps) for (const l of layers) { const v = plan[l][src]; setCell(src, l, plan[l][dst]); setCell(dst, l, v); }
  endStroke();
  toast(`Made ${a.steps.length} swaps (${a.swappers} swappers)`);
  swapClear();
}
function swapClear() {
  swap.areas = []; swap.sel = -1; swap.step = -1; swap.ran = false;
  if (!$('#tab-swap').hidden) renderSwapForm();
  draw();
}
// A tap on the map while areas are shown: pick an area, or a swap of the open area. Returns true if used.
function swapTap(i) {
  if (!swapOn() || i < 0) return false;
  const x = i % plan.w, y = (i / plan.w) | 0;
  const inWin = (a) => x >= a.win.x0 && x <= a.win.x1 && y >= a.win.y0 && y <= a.win.y1;
  if (swap.sel >= 0) {
    const k = swap.areas[swap.sel].steps.findIndex(st => st.src === i || st.dst === i);
    if (k >= 0) { swapStep(k); return true; }
    if (inWin(swap.areas[swap.sel])) return false;
  }
  const k = swap.areas.findIndex(inWin);
  if (k < 0 || k === swap.sel) return false;
  swapSelect(k); return true;
}
$('#swapFind').addEventListener('click', runSwap);
$('#swapType').addEventListener('change', (e) => { settings.swapType = e.target.value; saveSettings(); });
$('#swapRange').addEventListener('input', renderSwapRangeNote);
$('#swapRangeNote').addEventListener('click', (e) => {
  if (!e.target.closest('[data-swap="acct-range"]')) return;
  e.preventDefault(); settings.swapRangeSet = null; saveSettings(); $('#swapRange').value = swapRangeNow(); renderSwapRangeNote();
});
$('#swapOut').addEventListener('click', (e) => {
  const ar = e.target.closest('[data-area]'); if (ar) { swapSelect(+ar.dataset.area === swap.sel ? -1 : +ar.dataset.area); return; }
  const st = e.target.closest('[data-step]'); if (st) { swapStep(+st.dataset.step); return; }
  const act = e.target.closest('[data-swap]')?.dataset.swap;
  if (act === 'back') swapSelect(-1);
  if (act === 'prev') swapStep(swap.step < 0 ? -1 : swap.step - 1);
  if (act === 'next') swapStep(swap.step + 1);
  if (act === 'apply') swapApply();
});
function swapLabel(text, X, Y, col, size) {
  ctx.font = `700 ${size}px system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(0,0,0,.75)'; ctx.fillRect(X, Y, tw + 8, size + 6);
  ctx.fillStyle = col; ctx.fillText(text, X + 4, Y + 3);
}
function drawSwap(far, x0, y0, x1, y1) {
  if (!swapOn()) return;
  const s = view.scale, w = plan.w;
  const px = (x) => view.ox + x * s, py = (y) => view.oy + y * s;
  const box = (r, fn) => fn(px(r.x0), py(r.y0), (r.x1 - r.x0 + 1) * s, (r.y1 - r.y0 + 1) * s);
  // Outline of the block (a rectangle, or one with a partial row or column of extras): every cell edge that
  // doesn't face another block cell.
  const outline = (a) => {
    const inB = (x, y) => a.parts.some((p) => x >= p.x && y >= p.y && x < p.x + p.w && y < p.y + p.h);
    ctx.beginPath();
    for (const p of a.parts) for (let y = p.y; y < p.y + p.h; y++) for (let x = p.x; x < p.x + p.w; x++) {
      const X = px(x), Y = py(y);
      if (!inB(x, y - 1)) { ctx.moveTo(X, Y); ctx.lineTo(X + s, Y); }
      if (!inB(x, y + 1)) { ctx.moveTo(X, Y + s); ctx.lineTo(X + s, Y + s); }
      if (!inB(x - 1, y)) { ctx.moveTo(X, Y); ctx.lineTo(X, Y + s); }
      if (!inB(x + 1, y)) { ctx.moveTo(X + s, Y); ctx.lineTo(X + s, Y + s); }
    }
    ctx.lineCap = 'square'; ctx.stroke(); ctx.lineCap = 'butt';
  };
  ctx.save();
  if (swap.sel < 0) {
    swap.areas.forEach((a, k) => {
      const col = SWAP_AREA_COLORS[k % SWAP_AREA_COLORS.length];
      ctx.fillStyle = col + '1f'; box(a.win, (X, Y, W, H) => ctx.fillRect(X, Y, W, H));
      ctx.setLineDash([8, 5]); ctx.strokeStyle = col; ctx.lineWidth = 2; box(a.win, (X, Y, W, H) => ctx.strokeRect(X, Y, W, H));
      ctx.setLineDash([]); ctx.lineWidth = 3; outline(a);
      swapLabel(`#${k + 1}  ${fmt(a.K)} tiles · ${fmt(a.swappers)} swappers`, px(a.win.x0) + 3, py(a.win.y0) + 3, col, 13);
    });
    ctx.restore(); return;
  }
  const a = swap.areas[swap.sel];
  // Dim everything outside the gather square.
  ctx.beginPath(); ctx.rect(view.ox, view.oy, w * s, plan.h * s); box(a.win, (X, Y, W, H) => ctx.rect(X, Y, W, H));
  ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fill('evenodd');
  ctx.setLineDash([8, 5]); ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1.5; box(a.win, (X, Y, W, H) => ctx.strokeRect(X, Y, W, H));
  ctx.setLineDash([]); ctx.strokeStyle = SWAP_DST; ctx.lineWidth = Math.max(2, s / 8); outline(a);
  const c = (i) => [px(i % w) + s / 2, py((i / w) | 0) + s / 2];
  const vis = (i, j) => {
    const ax = i % w, ay = (i / w) | 0, bx = j % w, by = (j / w) | 0;
    return Math.max(ax, bx) >= x0 && Math.min(ax, bx) <= x1 && Math.max(ay, by) >= y0 && Math.min(ay, by) <= y1;
  };
  // Dashed lines from each tile to its destination.
  ctx.setLineDash([Math.max(3, s * 0.3), Math.max(3, s * 0.2)]);
  ctx.lineWidth = Math.max(1, s / 14); ctx.strokeStyle = 'rgba(255,255,255,.6)';
  ctx.beginPath();
  a.steps.forEach((st, k) => { if (k === swap.step || !vis(st.src, st.dst)) return; const [ax, ay] = c(st.src), [bx, by] = c(st.dst); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); });
  ctx.stroke();
  if (swap.step >= 0) {
    const st = a.steps[swap.step], [ax, ay] = c(st.src), [bx, by] = c(st.dst);
    ctx.strokeStyle = SWAP_CUR; ctx.lineWidth = Math.max(2.5, s / 7);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  }
  ctx.setLineDash([]);
  // Markers: source = cyan circle, destination = orange square, both with the step number once it fits.
  const r = Math.max(far ? 2.5 : 4, s * 0.42), txt = s >= 14;
  a.steps.forEach((st, k) => {
    const cur = k === swap.step;
    for (const [i, col, round] of [[st.src, SWAP_SRC, true], [st.dst, SWAP_DST, false]]) {
      const x = i % w, y = (i / w) | 0; if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      const [X, Y] = c(i);
      ctx.fillStyle = col; ctx.beginPath();
      if (round) ctx.arc(X, Y, r, 0, 7); else roundRect(X - r, Y - r, 2 * r, 2 * r, Math.max(1, r * 0.25));
      ctx.fill();
      ctx.strokeStyle = cur ? SWAP_CUR : 'rgba(0,0,0,.7)'; ctx.lineWidth = cur ? Math.max(2.5, s / 8) : 1; ctx.stroke();
      if (txt) {
        const t = String(k + 1);
        ctx.fillStyle = '#111'; ctx.font = `700 ${Math.round(Math.min(s * 0.42, (s * 0.95) / (t.length * 0.62)))}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t, X, Y + 0.5);
      }
    }
  });
  ctx.restore();
}

// =====================================================================
// Layout tab: select an area, pick up the tiles a recipe uses, and place a compact layout built from them
// (js/blueprint.js does the work, js/recipes.js says what to build). The map shows a ghost of the layout.
// =====================================================================
// phase: idle → select (drag an area) → ready (tiles found) → place (ghost follows the pointer) → placed (pinned)
const bp = { phase: 'idle', rect: null, drag: null, sources: [], skipped: 0, variants: [], vi: 0, at: null, ev: null };
const BP_SRC = '#4fd8ff', BP_SEL = '#ffffff';
const bpCaptures = () => bp.phase === 'select' || bp.phase === 'place' || bp.phase === 'placed';
const bpRecipe = () => RECIPES.find((r) => r.id === settings.bpRecipe) || RECIPES[0];
function bpOpts() {
  const r = bpRecipe(), o = {};
  for (const opt of r.options || []) {
    const ids = opt.choices(catalog).map((c) => c[0]), v = settings.bpOpts[r.id + '.' + opt.key];
    o[opt.key] = ids.includes(v) ? v : ids.includes(opt.default) ? opt.default : ids[0];
  }
  return o;
}
const bpLayout = () => bp.variants[bp.vi] || null;
const bpSrcName = () => { const r = bpRecipe(); return catalog.tMap.get(r.source.terrain)?.name || r.source.label; };
const bpIsSource = (i) => {
  const r = bpRecipe();
  return plan.terrain[i] === r.source.terrain && !plan.landmark[i] && !fixedTerrain(plan.terrain[i]) && !(settings.bpSkipBld && plan.bld[i]);
};
const bpMid = () => { const L = bpLayout(); return bp.at && L ? (bp.at.y + ((L.h - 1) >> 1)) * plan.w + bp.at.x + ((L.w - 1) >> 1) : -1; };
// Find the recipe's tiles in the area and lay out one copy for each.
function bpSetArea(rect) {
  const r = bpRecipe();
  bp.rect = rect;
  bp.sources = tilesInRect(plan, rect, bpIsSource);
  bp.skipped = tilesInRect(plan, rect, (i) => plan.terrain[i] === r.source.terrain).length - bp.sources.length;
  bp.variants = packPattern(r.pattern(bpOpts()), bp.sources.length);
  bp.vi = 0; bp.at = null; bp.ev = null;
  bp.phase = 'ready';
  renderLayout(); draw();
  toast(bp.sources.length ? `${fmt(bp.sources.length)} ${bpSrcName()} tiles found` : `No ${bpSrcName()} tiles in that area`);
  if (bp.sources.length && isMobile()) openPanel();
}
// Top-left of the layout so that its middle sits on cell i.
function bpMoveTo(i) {
  const L = bpLayout(); if (!L || i < 0) return;
  bp.at = { x: (i % plan.w) - ((L.w - 1) >> 1), y: ((i / plan.w) | 0) - ((L.h - 1) >> 1) };
  bpEval();
}
function bpEval() {
  const L = bpLayout(); if (!L || !bp.at) { bp.ev = null; return; }
  bp.ev = evaluate(plan, L, bp.at.x, bp.at.y, {
    sources: bp.sources, range: swapRangeNow(),
    isFixed: (i) => !!plan.landmark[i] || fixedTerrain(plan.terrain[i]),
    canBuild: (id, t) => { const b = catalog.bMap.get(id); return !b?.tiles || b.tiles.includes(t); },
  });
}
function bpPin(i) {
  if (i < 0 || !bpLayout()) return;
  bpMoveTo(i); bp.phase = 'placed';
  renderLayout(); draw();
  if (isMobile()) openPanel();
}
function bpTurn() {
  if (bp.variants.length < 2) return;
  const mid = bpMid();
  bp.vi = (bp.vi + 1) % bp.variants.length;
  if (mid >= 0) bpMoveTo(mid);
  renderLayout(); draw();
}
// The plan changed under an open layout (undo, painting…): look for the tiles again, keep the spot.
function bpRefresh() {
  if (bp.phase === 'idle' || bp.phase === 'select' || !bp.rect) return;
  const n = bp.sources.length;
  bp.sources = tilesInRect(plan, bp.rect, bpIsSource);
  if (bp.sources.length !== n) {
    const mid = bpMid();
    bp.variants = packPattern(bpRecipe().pattern(bpOpts()), bp.sources.length); bp.vi = Math.min(bp.vi, Math.max(0, bp.variants.length - 1));
    if (mid >= 0) bpMoveTo(mid);
  }
  bpEval();
  if (!$('#tab-layout').hidden) renderLayout();
}
function bpClear() {
  Object.assign(bp, { phase: 'idle', rect: null, drag: null, sources: [], skipped: 0, variants: [], vi: 0, at: null, ev: null });
  if (!$('#tab-layout').hidden) renderLayout();
  draw();
}
const bpCounts = (L) => {
  const m = new Map(); for (const c of L.cells) if (c.bld) m.set(c.bld, (m.get(c.bld) || 0) + 1);
  return [...m.entries()];
};
function bpApply() {
  const ev = bp.ev, L = bpLayout(); if (!ev || !L || ev.bad) return;
  const what = bpCounts(L).map(([id, n]) => `${fmt(n)} × ${catalog.bMap.get(id)?.name || id}`).join(', ');
  if (!confirm(`Build ${what}`
    + `${ev.moves.steps.length ? `, after ${fmt(ev.moves.steps.length)} swaps (${fmt(ev.moves.swappers)} swappers)` : ''}`
    + `${ev.replaced ? `, replacing ${fmt(ev.replaced)} building${ev.replaced === 1 ? '' : 's'}` : ''}? You can undo it with Ctrl+Z.`)) return;
  // A swap exchanges the two tiles' ground; buildings stay where they are (the layout's tiles get theirs below).
  const TERRAIN_LAYERS = ['terrain', 'forest', 'town', 'tflag', 'landmark'];
  beginStroke();
  for (const { src, dst } of ev.moves.steps) for (const l of TERRAIN_LAYERS) { const v = plan[l][src]; setCell(src, l, plan[l][dst]); setCell(dst, l, v); }
  for (const c of ev.cells) if (c.cell.bld) { setCell(c.i, 'bld', c.cell.bld); setCell(c.i, 'rail', 0); }
  bp.phase = 'idle'; // so endStroke's refresh doesn't re-plan the layout just built
  endStroke();
  toast(`Built ${what}`);
  bpClear();
}

function renderLayout() {
  const el = $('#tab-layout'); if (!el || !plan) return;
  const r = bpRecipe(), o = bpOpts(), L = bpLayout(), ev = bp.ev, n = bp.sources.length;
  const how = isTouch ? 'Tap' : 'Click';
  const optHTML = (r.options || []).map((opt) => `<label class="f">${esc(opt.label)}<select data-bp-opt="${esc(opt.key)}">`
    + opt.choices(catalog).map(([id, nm]) => `<option value="${esc(id)}" ${id === o[opt.key] ? 'selected' : ''}>${esc(nm)}</option>`).join('')
    + '</select></label>').join('');
  const step = (on, title, body) => `<div class="bp-step ${on ? 'on' : ''}"><h4>${title}</h4>${body}</div>`;
  const area = bp.rect ? `${bp.rect.x1 - bp.rect.x0 + 1} × ${bp.rect.y1 - bp.rect.y0 + 1}` : '';
  const s1 = bp.phase === 'select'
    ? `<p class="small">Drag over the area on the map${isTouch ? ' (two fingers move the map)' : ''}.</p><div class="row"><button type="button" data-bp="cancel">Cancel</button></div>`
    : (bp.rect ? `<p class="small"><b>${fmt(n)}</b> ${esc(bpSrcName())} tile${n === 1 ? '' : 's'} in the ${area} area${bp.skipped ? ` <span class="muted">(${fmt(bp.skipped)} with buildings left out)</span>` : ''}.</p>` : '')
      + `<div class="row"><button type="button" data-bp="select" ${bp.rect ? '' : 'class="btn-primary"'}>${bp.rect ? 'Select another area' : 'Select an area'}</button></div>`;
  let s2 = '';
  if (bp.rect && n && L) {
    const counts = bpCounts(L).map(([id, k]) => `${fmt(k)} × ${esc(catalog.bMap.get(id)?.name || id)}`).join(', ');
    const turn = bp.variants.length > 1 ? `<button type="button" data-bp="turn" title="Another arrangement of the same size (R)">⟳ Turn (${bp.vi + 1}/${bp.variants.length})</button>` : '';
    let body = `<p class="small">Layout: <b>${L.w} × ${L.h}</b> tiles · ${counts}</p>`;
    if (bp.phase === 'ready') body += `<div class="row"><button type="button" class="btn-primary" data-bp="place">Pick a spot</button></div>`;
    else if (bp.phase === 'place') body += `<p class="small">${how} where the middle of the layout should go.</p><div class="row">${turn}<button type="button" data-bp="cancel">Cancel</button></div>`;
    else if (bp.phase === 'placed' && ev) {
      const reasons = (lvl) => [...new Set(ev.cells.filter((c) => c.lvl === lvl).map((c) => c.why))].join('; ');
      const k = ev.moves.steps.length;
      body += `<p class="small">${k ? `${fmt(k)} swap${k === 1 ? '' : 's'} · <b>${fmt(ev.moves.swappers)}</b> swapper${ev.moves.swappers === 1 ? '' : 's'} (range ${swapRangeNow()})` : 'No swaps needed'}`
        + `${ev.inPlace ? ` · ${fmt(ev.inPlace)} already in place` : ''}</p>`
        + (ev.cleared ? `<p class="small muted">${fmt(ev.cleared)} of the swaps clear ground the buildings can’t stand on (Gold Ore, Oil…) by swapping in a nearby tile.</p>` : '')
        + (ev.bad ? `<p class="small bp-bad">${fmt(ev.bad)} tile${ev.bad === 1 ? '' : 's'} can’t be used: ${esc(reasons('bad'))}. Move the layout.</p>` : '')
        + (ev.warn ? `<p class="small bp-warn">${fmt(ev.warn)} building${ev.warn === 1 ? '' : 's'} in the way will be replaced.</p>` : '')
        + `<p class="small muted">${how} the map to move it.</p>`
        + `<div class="row">${turn}<button type="button" data-bp="cancel">Cancel</button></div>`
        + `<div class="row"><button type="button" class="btn-primary" data-bp="apply" ${ev.bad ? 'disabled' : ''}>Apply to plan</button></div>`;
    }
    s2 = step(bp.phase === 'ready' || bp.phase === 'place' || bp.phase === 'placed', '2. Place the layout', body);
  }
  el.innerHTML = `<div class="bp-form">`
    + (RECIPES.length > 1
      ? `<label class="f">Layout<select id="bpRecipe">${RECIPES.map((x) => `<option value="${esc(x.id)}" ${x.id === r.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`
      : `<h3>${esc(r.name)}</h3>`)
    + `<p class="note">${esc(r.about)}</p>${optHTML}`
    + `<label class="chk"><input id="bpSkipBld" type="checkbox" ${settings.bpSkipBld ? 'checked' : ''}> Leave ${esc(bpSrcName())} tiles with buildings alone</label></div>`
    + step(bp.phase === 'idle' || bp.phase === 'select', '1. Find the tiles', s1) + s2;
}
$('#tab-layout').addEventListener('click', (e) => {
  const act = e.target.closest('[data-bp]')?.dataset.bp; if (!act) return;
  if (act === 'select') { bpClear(); bp.phase = 'select'; renderLayout(); toast('Drag over an area of the map'); if (isMobile()) closePanel(); }
  if (act === 'place') { bp.phase = 'place'; bp.at = null; bp.ev = null; renderLayout(); if (isMobile()) closePanel(); }
  if (act === 'turn') bpTurn();
  if (act === 'cancel') bpClear();
  if (act === 'apply') bpApply();
  draw();
});
$('#tab-layout').addEventListener('change', (e) => {
  const r = bpRecipe();
  if (e.target.id === 'bpRecipe') { settings.bpRecipe = e.target.value; saveSettings(); bpClear(); return; }
  if (e.target.id === 'bpSkipBld') settings.bpSkipBld = e.target.checked;
  const key = e.target.dataset.bpOpt; if (key) settings.bpOpts[r.id + '.' + key] = e.target.value;
  saveSettings();
  if (bp.rect) { // same area, new settings: find the tiles and lay them out again, keeping the spot
    const mid = bpMid(), ph = bp.phase;
    bpSetArea(bp.rect);
    if (mid >= 0 && (ph === 'place' || ph === 'placed')) { bp.phase = ph; bpMoveTo(mid); renderLayout(); draw(); }
  } else renderLayout();
});

function drawBlueprint(far, x0, y0, x1, y1) {
  if (bp.phase === 'idle' && !bp.drag) return;
  const s = view.scale, w = plan.w;
  const px = (x) => view.ox + x * s, py = (y) => view.oy + y * s;
  const vis = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  ctx.save();
  // The area being dragged, or the chosen one.
  const r = bp.drag ? rectFrom(w, bp.drag.a, bp.drag.b) : bp.rect;
  const srcs = bp.drag ? tilesInRect(plan, r, bpIsSource) : bp.sources;
  if (r) {
    const X = px(r.x0), Y = py(r.y0), W = (r.x1 - r.x0 + 1) * s, H = (r.y1 - r.y0 + 1) * s;
    if (bp.drag) { ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(X, Y, W, H); hud(`${r.x1 - r.x0 + 1} × ${r.y1 - r.y0 + 1}  ·  ${srcs.length} ${bpSrcName()} tiles`); }
    ctx.setLineDash([6, 4]); ctx.strokeStyle = BP_SEL; ctx.lineWidth = 2; ctx.strokeRect(X, Y, W, H); ctx.setLineDash([]);
  }
  // The tiles picked up: cyan rings (squares when zoomed out).
  ctx.strokeStyle = BP_SRC; ctx.fillStyle = BP_SRC; ctx.lineWidth = Math.max(1.5, s / 10);
  for (const i of srcs) {
    const x = i % w, y = (i / w) | 0; if (!vis(x, y)) continue;
    if (far) { const d = Math.max(6, s * 1.6); ctx.fillRect(px(x) + s / 2 - d / 2, py(y) + s / 2 - d / 2, d, d); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.strokeRect(px(x) + s / 2 - d / 2, py(y) + s / 2 - d / 2, d, d); continue; }
    ctx.beginPath(); ctx.arc(px(x) + s / 2, py(y) + s / 2, s * 0.38, 0, 7); ctx.stroke();
  }
  // The ghost of the layout.
  const ev = bp.ev, L = bpLayout();
  if (ev && L && (bp.phase === 'place' || bp.phase === 'placed')) {
    if (bp.phase === 'placed' && ev.moves.steps.length) { // where each tile comes from
      ctx.setLineDash([Math.max(3, s * 0.3), Math.max(3, s * 0.2)]); ctx.lineWidth = Math.max(1, s / 14); ctx.strokeStyle = 'rgba(255,255,255,.6)';
      ctx.beginPath();
      for (const { src, dst } of ev.moves.steps) { ctx.moveTo(px(src % w) + s / 2, py((src / w) | 0) + s / 2); ctx.lineTo(px(dst % w) + s / 2, py((dst / w) | 0) + s / 2); }
      ctx.stroke(); ctx.setLineDash([]);
    }
    for (const c of ev.cells) {
      const { x, y } = c; if (!vis(x, y)) continue;
      const X = px(x), Y = py(y), b = c.cell.bld && catalog.bMap.get(c.cell.bld);
      if (c.cell.terrain) { ctx.globalAlpha = 0.85; ctx.fillStyle = catalog.tMap.get(c.cell.terrain)?.color || '#c97634'; ctx.fillRect(X, Y, s, s); }
      if (b) {
        ctx.globalAlpha = 0.7;
        if (far) { ctx.fillStyle = bColor(b); ctx.fillRect(X + s * 0.15, Y + s * 0.15, s * 0.7, s * 0.7); }
        else drawBuilding(b, c.i, x, y, X, Y, s, 1, true);
      }
      ctx.globalAlpha = 1;
      if (c.lvl !== 'ok') {
        const col = c.lvl === 'bad' ? '255,45,30' : '255,170,40';
        ctx.fillStyle = `rgba(${col},.3)`; ctx.fillRect(X, Y, s, s);
        if (!far) { ctx.strokeStyle = `rgb(${col})`; ctx.lineWidth = Math.max(1, s / 12); ctx.strokeRect(X + 1, Y + 1, s - 2, s - 2); }
      }
    }
    // Outline: yellow while following the pointer, green once pinned, red when it can't go there.
    const X = px(bp.at.x), Y = py(bp.at.y);
    ctx.setLineDash([8, 5]); ctx.strokeStyle = ev.bad ? '#ff4b3e' : bp.phase === 'placed' ? '#7cff4f' : '#ffe600'; ctx.lineWidth = 2;
    ctx.strokeRect(X, Y, L.w * s, L.h * s); ctx.setLineDash([]);
    swapLabel(`${L.w} × ${L.h}${ev.moves.steps.length ? ` · ${fmt(ev.moves.swappers)} swappers` : ''}${ev.bad ? ` · ${ev.bad} blocked` : ''}`, X, Y - 22, ev.bad ? '#ff6b5e' : '#fff', 13);
  }
  ctx.restore();
}

// =====================================================================
// Event tab: tools for one event, picked in a dropdown that opens on the last event your account values
// say you played. Event Ships (js/eventships.js): where ships catch the most, and which ones to move.
// =====================================================================
// Exact numbers here (catch is small enough to read whole, and you compare it with the game's).
const evN = (v) => Math.round(v).toLocaleString('en-US'), evSign = (v) => (v > 0 ? '+' : '') + evN(v);
const EV_NEW = '#4fd8ff', EV_TO = '#7cff4f', EV_FROM = '#ff5a4f', EV_SEL = '#fff23a';
const ev = { res: null, sc: null, key: null, sel: null, heat: null }; // sel: { kind: 'new'|'step', k }
const lastEvent = () => (profileActive() && getProfile()?.event?.last) || 0;
const evType = () => settings.eventPick ?? lastEvent();
const evShipKey = () => EVENT_SHIP[evType()] || null;
const evAccount = () => (profileActive() && getProfile()?.event?.ships) || null;
const evExisting = (key) => { const out = []; plan.bld.forEach((b, i) => { if (b === key) out.push(i); }); return out; };
const evSlotsNow = (existing) => settings.evSlots ?? evAccount()?.slots ?? Math.max(BASE_SHIP_SLOTS, existing);
const evOn = () => !!ev.res;
function evScores() {
  const key = evShipKey(); if (!key) return null;
  if (!ev.sc || ev.key !== key) {
    ev.sc = shipScores(plan, { radius: SHIP_RADIUS, key, isRoad: (id) => !!catalog.bMap.get(id)?.isRoad });
    ev.key = key; ev.heat = null;
  }
  return ev.sc;
}
// The plan changed: catch values are worked out again when next needed (results stay until cleared).
function evPlanChanged() { ev.sc = null; ev.heat = null; }
// With your account's bonuses (flat + Self-Replicating Fish, then the Eventium Bonus upgrades), as the game shows it.
// Only for the event the account values were read in: event upgrades start over with each event.
const evWithBonus = (c) => { const a = evAccount(); return a && evType() === lastEvent() ? Math.round((c + a.flat) * a.mult) : null; };
function renderEvent() {
  const el = $('#tab-event'); if (!el || !plan) return;
  const last = lastEvent(), cur = evType(), p = getProfile();
  const opts = Object.entries(EVENTS).map(([id, name]) => `<option value="${id}" ${+id === cur ? 'selected' : ''}>${esc(name)}${+id === last ? ' (last played)' : ''}${EVENT_SHIP[id] ? '' : ' (no tools yet)'}</option>`).join('');
  const when = p?.event?.lastTime ? new Date(p.event.lastTime).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  let html = `<div class="swap-form"><label class="f">Event<select id="evPick">${cur ? '' : '<option value="0" selected>Pick an event…</option>'}${opts}</select></label>
    <p class="note">${last ? `Your account values say the last event was <b>${esc(EVENTS[last] || 'event ' + last)}</b>${when ? ` (played ${esc(when)})` : ''}.${cur !== last ? ' <a href="#" data-ev="last">Go back to it</a>' : ''}`
      : 'Load your account values (Menu › My account values) and this opens on the last event you played.'}</p></div>`;
  if (!cur) { el.innerHTML = html; return; }
  if (!EVENT_SHIP[cur]) { el.innerHTML = html + `<p class="muted small">No tools for ${esc(EVENTS[cur])} yet.</p>`; return; }
  el.innerHTML = html + evShipFormHTML() + '<div id="evOut"></div>';
  renderEventResult();
}
function evShipFormHTML() {
  const key = evShipKey(), existing = evExisting(key), sc = evScores(), acc = evAccount();
  const catchNow = existing.reduce((s, i) => s + sc.score[i], 0), slots = evSlotsNow(existing.length);
  const accNote = acc ? (slots === acc.slots
    ? `${acc.slots} slots from your account: ${BASE_SHIP_SLOTS} + ${Math.floor(acc.waterTiles / 5000)} for ${evN(acc.waterTiles)} restored water and river tiles + ${acc.slots - BASE_SHIP_SLOTS - Math.floor(acc.waterTiles / 5000)} from upgrades. The game adds 3 more in the event's last 4 days.`
    : `Your account has ${acc.slots} slots. <a href="#" data-ev="acct-slots">Use it</a>`) : `Load your account values to fill in your slots (${BASE_SHIP_SLOTS} + 1 per 5,000 restored water tiles + upgrades).`;
  return `<div class="swap-form">
    <p class="small">${evN(existing.length)} ${esc(catalog.bMap.get(key)?.name || 'Event Ship')}${existing.length === 1 ? '' : 's'} on this map catch <b>${evN(catchNow)}</b> a tick${evWithBonus(catchNow) != null ? ` (${evN(evWithBonus(catchNow))} with your bonuses)` : ''}.</p>
    <label class="f">Ship slots<input id="evSlots" type="number" min="1" max="999" inputmode="numeric" value="${slots}"></label>
    <p class="note">${accNote}</p>
    <label class="chk"><input id="evMove" type="checkbox" ${settings.evMove ? 'checked' : ''}> Also move ships I already have</label><br>
    <label class="chk"><input id="evHeat" type="checkbox" ${settings.evHeat ? 'checked' : ''}> Show what a ship catches on every tile</label>
    <button id="evFind" type="button" class="btn-primary" style="width:100%;margin-top:8px">Find the best spots</button>
  </div>`;
}
function renderEventResult() {
  const out = $('#evOut'); if (!out) return;
  const r = ev.res;
  if (!r) {
    out.innerHTML = `<p class="note">Each ship catches from the ${2 * SHIP_RADIUS + 1}×${2 * SHIP_RADIUS + 1} square around it: open water 1, small fish school 2, fish school 3,
      big 5, huge 7, and deep water 1 more. Oil, water rocks, polluted tiles and roads catch nothing. A Lighthouse within ${SHIP_RADIUS - 1} tiles adds ${LIGHTHOUSE_BONUS}%.
      Ships can't share tiles, so they need ${2 * SHIP_RADIUS + 1} tiles between them.</p>`;
    return;
  }
  const sc = ev.sc, S = r.ships, newOnes = S.map((s, k) => ({ ...s, k })).filter((s) => s.orig < 0);
  const gain = r.after - r.before, bonus = evWithBonus(r.after), bonus0 = evWithBonus(r.before);
  const selNew = (k) => ev.sel?.kind === 'new' && ev.sel.k === k, selStep = (k) => ev.sel?.kind === 'step' && ev.sel.k === k;
  let html = `<div class="swap-area on" style="grid-template-columns:1fr"><span><b>${evN(r.before)} → ${evN(r.after)} a tick (${evSign(gain)})</b>
    ${bonus != null ? `<div class="small muted">With your bonuses: ${evN(bonus0)} → ${evN(bonus)}</div>` : ''}
    <div class="small muted">${evN(newOnes.length)} new ship${newOnes.length === 1 ? '' : 's'}${r.steps.length ? ` · ${evN(r.steps.reduce((n, s) => n + s.moves.length, 0))} move${r.steps.length === 1 && r.steps[0].moves.length === 1 ? '' : 's'}` : ''}</div></span></div>`;
  if (r.fresh != null && r.fresh > r.after) html += `<p class="note">Starting over with every ship would reach ${evN(r.fresh)}.</p>`;
  if (r.steps.length) {
    // Running total starts with the new ships already out (they go wherever there's room, whatever you move).
    let run = r.after - r.steps.reduce((t, st) => t + st.gain, 0);
    html += `<h3>Moves, best first</h3><p class="note">Pick a ship up into storage and put it down at the new spot. Each move counts on the ones above it, so stop anywhere down the list.
      The running total includes the new ships; it starts at ${evN(run)} with no moves.</p><div class="swap-steps">`
      + r.steps.map((st, k) => { run += st.gain; return `<div class="swap-step ${selStep(k) ? 'cur' : ''}" data-evstep="${k}"><span>${k + 1}.</span><span>${st.moves.map((m) => `<span style="color:${EV_FROM};font-weight:700">${xy(m.from)}</span> → <span style="color:${EV_TO};font-weight:700">${xy(m.to)}</span>`).join('<br>')}</span><span class="muted">${evSign(st.gain)} · ${evN(run)}</span></div>`; }).join('')
      + '</div>';
  }
  if (newOnes.length) {
    html += `<h3>New ships</h3><div class="swap-steps">` + newOnes.sort((a, b) => sc.score[b.cell] - sc.score[a.cell]).map((s, n) =>
      `<div class="swap-step ${selNew(s.k) ? 'cur' : ''}" data-evnew="${s.k}"><span>N${n + 1}</span><span style="color:${EV_NEW};font-weight:700">${xy(s.cell)}</span><span class="muted">${evN(sc.score[s.cell])}</span></div>`).join('') + '</div>';
  }
  html += `<div class="row" style="margin:8px 0"><button type="button" data-ev="apply" title="Put the ships where the result says (undo with Ctrl+Z)">Apply to plan</button><button type="button" data-ev="clear">Clear</button></div>`;
  out.innerHTML = html;
}
function runEvent() {
  const key = evShipKey(); if (!key) return;
  const existing = evExisting(key);
  const slots = clamp(+$('#evSlots').value || evSlotsNow(existing.length), 1, 999);
  settings.evSlots = slots === (evAccount()?.slots ?? Math.max(BASE_SHIP_SLOTS, existing.length)) ? null : slots;
  settings.evMove = $('#evMove').checked; saveSettings();
  ev.res = planShips(plan, evScores(), { radius: SHIP_RADIUS, slots, existing, move: settings.evMove });
  ev.sel = null;
  renderEvent();
  const cells = ev.res.ships.map((s) => s.cell).concat(existing);
  if (!cells.length) { draw(); return; }
  const X = cells.map((i) => i % plan.w), Y = cells.map((i) => (i / plan.w) | 0), R = SHIP_RADIUS;
  fitCells(Math.min(...X) - R, Math.min(...Y) - R, Math.max(...X) + R, Math.max(...Y) + R);
}
function evSelect(sel) {
  ev.sel = sel; renderEventResult();
  const r = ev.res, R = SHIP_RADIUS + 2;
  const cells = sel.kind === 'new' ? [r.ships[sel.k].cell] : r.steps[sel.k].moves.flatMap((m) => [m.from, m.to]);
  const X = cells.map((i) => i % plan.w), Y = cells.map((i) => (i / plan.w) | 0);
  fitCells(Math.min(...X) - R, Math.min(...Y) - R, Math.max(...X) + R, Math.max(...Y) + R);
  $('#evOut .swap-step.cur')?.scrollIntoView({ block: 'nearest' });
}
function evApply() {
  const r = ev.res, key = ev.key; if (!r) return;
  const moved = r.ships.filter((s) => s.orig >= 0 && s.orig !== s.cell), added = r.ships.filter((s) => s.orig < 0);
  if (!confirm(`Put ${added.length} new ship${added.length === 1 ? '' : 's'} on the map${moved.length ? ` and move ${moved.length}` : ''}? You can undo it with Ctrl+Z.`)) return;
  beginStroke();
  for (const s of moved) setCell(s.orig, 'bld', null);
  for (const s of r.ships) setCell(s.cell, 'bld', key);
  endStroke();
  toast(`Ships placed: ${evN(r.after)} a tick`);
  evClear();
}
function evClear() { ev.res = null; ev.sel = null; if (!$('#tab-event').hidden) renderEvent(); draw(); }
$('#tab-event').addEventListener('change', (e) => {
  if (e.target.id === 'evPick') { const v = +e.target.value; settings.eventPick = v === lastEvent() ? null : v; saveSettings(); ev.res = null; ev.sel = null; renderEvent(); draw(); }
  if (e.target.id === 'evHeat') { settings.evHeat = e.target.checked; saveSettings(); draw(); }
  if (e.target.id === 'evMove') { settings.evMove = e.target.checked; saveSettings(); }
});
$('#tab-event').addEventListener('click', (e) => {
  const st = e.target.closest('[data-evstep]'); if (st) { evSelect({ kind: 'step', k: +st.dataset.evstep }); return; }
  const nw = e.target.closest('[data-evnew]'); if (nw) { evSelect({ kind: 'new', k: +nw.dataset.evnew }); return; }
  if (e.target.id === 'evFind') { runEvent(); return; }
  const act = e.target.closest('[data-ev]')?.dataset.ev; if (!act) return;
  e.preventDefault();
  if (act === 'last') { settings.eventPick = null; saveSettings(); ev.res = null; renderEvent(); draw(); }
  if (act === 'acct-slots') { settings.evSlots = null; saveSettings(); renderEvent(); }
  if (act === 'apply') evApply();
  if (act === 'clear') evClear();
});
// Heat map: one pixel per tile, coloured by what a ship there would catch (dark = little, bright = most).
function evHeatCanvas() {
  if (ev.heat) return ev.heat;
  const sc = evScores(); if (!sc) return null;
  const { w, h } = plan, c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), img = g.createImageData(w, h);
  // Colours stretch from the 10th percentile to the best tile, so open sea doesn't wash out the differences.
  const vals = []; for (let i = 0; i < w * h; i++) if (sc.can[i] && sc.score[i]) vals.push(sc.score[i]);
  vals.sort((a, b) => a - b);
  const lo = vals[Math.floor(vals.length * 0.1)] || 0, span = Math.max(1, (vals[vals.length - 1] || 1) - lo);
  for (let i = 0; i < w * h; i++) {
    if (!sc.can[i] || !sc.score[i]) continue;
    const t = Math.max(0, (sc.score[i] - lo) / span), o = i * 4;
    // dark blue -> magenta -> orange -> yellow
    img.data[o] = Math.round(40 + 215 * Math.min(1, t * 1.6)); img.data[o + 1] = Math.round(255 * Math.max(0, t * 1.5 - 0.5)); img.data[o + 2] = Math.round(140 * (1 - t) + 30);
    img.data[o + 3] = Math.round(120 + 110 * t);
  }
  g.putImageData(img, 0, 0);
  return (ev.heat = c);
}
function drawEvent(far, x0, y0, x1, y1) {
  const showHeat = settings.evHeat && !$('#tab-event').hidden && evShipKey();
  if (!showHeat && !evOn()) return;
  const s = view.scale, w = plan.w;
  const px = (x) => view.ox + x * s, py = (y) => view.oy + y * s;
  ctx.save();
  if (showHeat) {
    const c = evHeatCanvas();
    if (c) { ctx.imageSmoothingEnabled = false; ctx.drawImage(c, view.ox, view.oy, w * s, plan.h * s); ctx.imageSmoothingEnabled = true; }
  }
  if (!evOn()) { ctx.restore(); return; }
  const r = ev.res, R = SHIP_RADIUS;
  const sq = (i, col, dash, lw) => {
    const x = i % w, y = (i / w) | 0;
    if (x + R < x0 || x - R > x1 || y + R < y0 || y - R > y1) return;
    ctx.setLineDash(dash); ctx.strokeStyle = col; ctx.lineWidth = lw;
    ctx.strokeRect(px(x - R) + 1, py(y - R) + 1, (2 * R + 1) * s - 2, (2 * R + 1) * s - 2);
  };
  const mark = (i, col, round, label, hot) => {
    const x = i % w, y = (i / w) | 0; if (x < x0 || x > x1 || y < y0 || y > y1) return;
    const X = px(x) + s / 2, Y = py(y) + s / 2, rr = Math.max(far ? 3 : 4, s * 0.45);
    ctx.fillStyle = col; ctx.beginPath();
    if (round) ctx.arc(X, Y, rr, 0, 7); else roundRect(X - rr, Y - rr, 2 * rr, 2 * rr, Math.max(1, rr * 0.25));
    ctx.fill(); ctx.strokeStyle = hot ? EV_SEL : 'rgba(0,0,0,.7)'; ctx.lineWidth = hot ? Math.max(2.5, s / 8) : 1; ctx.stroke();
    if (label && s >= 14) {
      ctx.fillStyle = '#111'; ctx.font = `700 ${Math.round(Math.min(s * 0.42, (s * 0.95) / (label.length * 0.62)))}px system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, X, Y + 0.5);
    }
  };
  // Ranges: ships that stay (white), new ships (cyan), moved ships' new spots (green).
  const lw = Math.max(1.5, s / 10);
  for (const sh of r.ships) sq(sh.cell, sh.orig < 0 ? EV_NEW : sh.orig !== sh.cell ? EV_TO : 'rgba(255,255,255,.75)', sh.orig === sh.cell ? [6, 4] : [], lw);
  // Moves: a line from the old spot (red) to the new (green), numbered as in the list.
  const stepOf = new Map(); r.steps.forEach((st, k) => st.moves.forEach((m) => stepOf.set(m.ship, k)));
  ctx.setLineDash([Math.max(3, s * 0.3), Math.max(3, s * 0.2)]); ctx.lineWidth = Math.max(1, s / 12);
  r.ships.forEach((sh) => {
    if (sh.orig < 0 || sh.orig === sh.cell) return;
    const hot = ev.sel?.kind === 'step' && stepOf.get(r.ships.indexOf(sh)) === ev.sel.k;
    ctx.strokeStyle = hot ? EV_SEL : 'rgba(255,255,255,.7)'; ctx.lineWidth = hot ? Math.max(2.5, s / 7) : Math.max(1, s / 12);
    ctx.beginPath(); ctx.moveTo(px(sh.orig % w) + s / 2, py((sh.orig / w) | 0) + s / 2); ctx.lineTo(px(sh.cell % w) + s / 2, py((sh.cell / w) | 0) + s / 2); ctx.stroke();
  });
  ctx.setLineDash([]);
  const newRank = new Map(r.ships.map((sh, k) => ({ sh, k })).filter((o) => o.sh.orig < 0).sort((a, b) => ev.sc.score[b.sh.cell] - ev.sc.score[a.sh.cell]).map((o, n) => [o.k, n]));
  r.ships.forEach((sh, k) => {
    if (sh.orig < 0) { mark(sh.cell, EV_NEW, false, 'N' + (newRank.get(k) + 1), ev.sel?.kind === 'new' && ev.sel.k === k); return; }
    if (sh.orig === sh.cell) return;
    const n = stepOf.get(k), hot = ev.sel?.kind === 'step' && ev.sel.k === n, label = n != null ? String(n + 1) : '';
    mark(sh.orig, EV_FROM, true, label, hot); mark(sh.cell, EV_TO, false, label, hot);
  });
  ctx.restore();
}

// =====================================================================
// Inspect tab
// =====================================================================
// Where a building's numbers come from: mined game data, with wiki values only as a fallback.
function dataSourceHTML(b) {
  if (b.custom) return 'Custom entry';
  const parts = [];
  if (b.source === 'game') parts.push(`Game ${esc(GAME_SOURCE.app_version)} (base values)`);
  else if (b.source === 'wiki') parts.push('Wiki only');
  if (b.profileFields?.length) parts.push(`<span style="color:#7fc8ff">your account: ${esc(b.profileFields.join(', '))}</span>`);
  if (b.fallback?.length) parts.push(`<span style="color:#ff9f43">wiki fallback: ${esc(b.fallback.join(', '))}</span>`);
  if (b.edited) parts.push('edited by you');
  return parts.join('<br>') || '—';
}

function renderInfo() {
  const el = $('#tab-info');
  if (selCell < 0 || !plan || selCell >= plan.w * plan.h) { el.innerHTML = '<p class="muted">Use the 🔍 Inspect tool (or tap with ✋ Pan) to see details for a tile.</p>'; return; }
  const i = selCell, x = i % plan.w, y = (i / plan.w) | 0;
  const t = catalog.tMap.get(plan.terrain[i]);
  const b = plan.bld[i] ? catalog.bMap.get(plan.bld[i]) : null;
  const c = result?.cells.get(i);
  let html = `<h3 style="margin-top:0">Tile (${x}, ${y})</h3>
    <div class="row" style="margin-bottom:8px"><span class="chip" style="background:${t?.color}"></span><b>${esc(t?.name || plan.terrain[i])}</b>${plan.pave[i] ? '<span class="muted">+ pavement</span>' : ''}</div>`;
  if (plan.landmark[i]) html += `<div class="row" style="margin-bottom:8px"><span class="chip" style="background:#3b2a55;color:${LANDMARK_COLOR}">★</span><b>Landmark: ${esc(landmarkName(plan.landmark[i]))}</b></div>
    <p class="small muted">A story tile you discovered. Nothing can be built on it${plan.landmark[i] === 3 ? '; it works as a shipyard with a road' : ''}.</p>`;
  if (result?.fieldOwner.has(i)) { const o = result.fieldOwner.get(i); html += `<p class="small muted">Farm field of the farm at (${o % plan.w}, ${(o / plan.w) | 0})</p>`; }
  if (b) {
    const eff = c || {};
    html += `<h3>${esc(b.name)}${plan.rail[i] ? ' + Rails' : ''} ${b.premium ? '<span style="color:#c86fe0">◆ premium</span>' : ''}</h3>
    <table class="kv">
      ${b.lvl ? `<tr><td>Unlocks</td><td class="n">Lv ${b.lvl}</td></tr>` : ''}
      ${b.cost ? `<tr><td>Cost</td><td class="n">${Object.entries(b.cost).map(([k, v]) => `${fmt(v)} ${RES_LABEL[k] || k}`).join(', ')}</td></tr>` : ''}
      <tr><td>Power</td><td class="n">${sign(eff.power ?? b.power ?? 0)}</td></tr>
      <tr><td>Pollution</td><td class="n">${sign(eff.poll ?? b.poll ?? 0)}</td></tr>
      ${eff.uranium ? `<tr><td>U-Battery use</td><td class="n">${sign(eff.uranium)}</td></tr>` : ''}
      ${Object.keys(eff.income || {}).length ? `<tr><td>Income / 9s</td><td class="n">${Object.entries(eff.income).map(([k, v]) => `${sign(v)} ${RES_LABEL[k] || k}`).join(', ')}</td></tr>` : ''}
      ${b.radius ? `<tr><td>Radius</td><td class="n">${effRadius(b, analysisSettings())}</td></tr>` : ''}
      ${b.tiles?.length ? `<tr><td>Placeable on</td><td class="n">${b.tiles.map(id => esc(catalog.tMap.get(id)?.name || id)).join(', ')}</td></tr>` : ''}
      ${b.storage ? `<tr><td>Storage</td><td class="n">${Object.entries(b.storage).map(([k, v]) => `${fmt(v)} ${RES_LABEL[k] || k}`).join(', ')}</td></tr>` : ''}
      <tr><td>Data</td><td class="n small">${dataSourceHTML(b)}</td></tr>
    </table>
    ${b.desc ? `<p class="small">${esc(b.desc)}</p>` : ''}`;
    for (const n of eff.notes || []) html += `<div class="issue info">${esc(n)}</div>`;
  }
  for (const q of c?.issues || []) html += `<div class="issue ${q.lvl}">${esc(q.msg)}</div>`;
  html += `<div class="row" style="margin-top:10px">
    ${b ? `<button data-act="pick">Use this building</button><button data-act="remove" class="btn-danger">Remove</button><button data-act="edit">Edit in catalog</button>` : ''}
    <button data-act="pickT">Use this terrain</button>
  </div>
  <div class="row" style="margin-top:6px">
    ${b ? `<button data-act="hlB">◎ Highlight all ${esc(b.name)}</button>` : ''}
    <button data-act="hlT">◎ Highlight all ${esc(t?.name || plan.terrain[i])}</button>
  </div>`;
  el.innerHTML = html;
}
$('#tab-info').addEventListener('click', (e) => {
  const a = e.target.closest('button[data-act]')?.dataset.act; if (!a) return;
  const i = selCell, b = plan.bld[i];
  if (a === 'pick') { selBuilding = b; setTool('build'); renderPalette(); toast('Selected ' + catalog.bMap.get(b)?.name); }
  if (a === 'pickT') { selTerrain = plan.terrain[i]; setTool('terrain'); renderPalette(); toast('Selected ' + catalog.tMap.get(selTerrain)?.name); }
  if (a === 'remove') { beginStroke(); removeBuilding(i); endStroke(); }
  if (a === 'edit') editBuildingDialog(catalog.bMap.get(b));
  if (a === 'hlB' && b) { const key = 'b:' + b; if (!hl.items.some(it => it.key === key)) hlToggle(key, catalog.bMap.get(b)?.name || b); }
  if (a === 'hlT') { const key = 't:' + plan.terrain[i]; if (!hl.items.some(it => it.key === key)) hlToggle(key, catalog.tMap.get(plan.terrain[i])?.name || plan.terrain[i]); }
});

// =====================================================================
// Dialogs
// =====================================================================
function modal(title, bodyHTML, buttons = [{ label: 'Close', value: null }], onMount) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.innerHTML = `<form method="dialog" class="dlg"><header><h2>${esc(title)}</h2><button value="__x" class="icon" aria-label="Close" formnovalidate>✕</button></header>
      <div class="body">${bodyHTML}</div>
      <footer>${buttons.map((b, k) => `<button value="${k}" class="${b.cls || ''}" ${b.novalidate ? 'formnovalidate' : ''}>${esc(b.label)}</button>`).join('')}</footer></form>`;
    document.body.appendChild(d);
    const form = d.querySelector('form');
    let val = null;
    form.addEventListener('submit', (e) => {
      const k = e.submitter?.value;
      if (k === '__x' || k === undefined) { val = null; return; }
      const btn = buttons[+k];
      if (btn.check && !btn.check(form)) { e.preventDefault(); return; }
      val = btn.value === undefined ? k : btn.value;
      if (btn.collect) val = btn.collect(form);
    });
    d.addEventListener('close', () => { d.remove(); resolve(val); });
    onMount?.(d, form, () => d.close());
    d.showModal();
  });
}

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });

async function menuDialog() {
  const items = [
    ['new', '➕  New plan…'], ['plans', '📂  My plans…'], ['resize', '⇲  Resize grid…'],
    ['settings', '⚙  Settings & upgrades…'], ['catalog', '🧱  Catalog editor (buildings & terrain)…'], ['icons', '🎨  Game icons…'], ['gamemap', '🗺  Import game map…'], ['profile', '👤  My account values…'],
    ['share', '🔗  Copy share code'], ['paste', '📋  Load from share code…'],
    ['export', '⬇  Export plan file'], ['exportAll', '⬇  Export all plans (backup)'], ['import', '⬆  Import plan file…'],
    ...(deferredInstall ? [['install', '📱  Install as app']] : []),
    ['help', '❓  Help'],
  ];
  const v = await modal('Menu', `<div class="menu-list">${items.map(([k, l]) => `<button value="${k}" type="button" data-k="${k}">${l}</button>`).join('')}</div>`, [{ label: 'Close' }], (d, f, close) => {
    d.querySelectorAll('[data-k]').forEach(b => b.addEventListener('click', () => { d.dataset.choice = b.dataset.k; close(); }));
    d.addEventListener('close', () => setTimeout(() => runMenu(d.dataset.choice)), { once: true });
  });
}
function runMenu(k) {
  ({
    new: newPlanDialog, plans: plansDialog, resize: resizeDialog, settings: settingsDialog, catalog: catalogDialog,
    share: copyShareCode, paste: pasteShareDialog, export: () => exportFile(false), exportAll: () => exportFile(true),
    import: () => $('#fileImport').click(), help: helpDialog, icons: iconsDialog, gamemap: () => $('#mapImport').click(), profile: profileDialog,
    install: async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; },
  })[k]?.();
}

function terrainOptions(sel) { return catalog.terrain.map(t => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join(''); }

async function newPlanDialog() {
  const v = await modal('New plan', `
    <label class="f">Name<input name="name" required value="Plan ${Object.keys(plans).length + 1}"></label>
    <div class="two"><label class="f">Width (tiles)<input name="w" type="number" min="3" max="${MAX_SIDE}" value="25" required></label>
    <label class="f">Height (tiles)<input name="h" type="number" min="3" max="${MAX_SIDE}" value="25" required></label></div>
    <label class="f">Fill with<select name="fill">${terrainOptions('grass')}</select></label>
    <label class="chk" style="font-size:13px"><input type="checkbox" name="main" checked> Put a Main Settlement in the centre</label>
    <p class="note">Tip: copy the area around your settlement from the game — paint the terrain first, then plan buildings on top.</p>`,
    [{ label: 'Cancel', value: null, novalidate: true }, { label: 'Create', cls: 'btn-primary', collect: (f) => Object.fromEntries(new FormData(f)) }]);
  if (!v) return;
  const w = clamp(+v.w, 3, MAX_SIDE), h = clamp(+v.h, 3, MAX_SIDE);
  persistPlan(true);
  plan = makePlan(v.name || 'Plan', w, h, v.fill, !!v.main);
  switchedPlan(true);
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v | 0 || a));

function switchedPlan(doFit = false) {
  undoStack = []; redoStack = []; selCell = -1; swapClear(); bpClear(); ev.res = null; ev.sel = null; evPlanChanged();
  if (plan.view && !doFit) Object.assign(view, plan.view);
  hlCache = null; reanalyze(); persistPlan(true); updateChrome(); renderStats(); renderInfo(); renderIssues(); renderFind(); renderHlBar();
  if (doFit || !plan.view) fit(); else draw();
}

async function plansDialog() {
  persistPlan(true);
  const rows = () => Object.values(plans).sort((a, b) => b.updated - a.updated).map(p => `
    <div class="plan-row ${p.id === plan.id ? 'cur' : ''}">
      <div><b>${esc(p.name)}</b><div class="meta">${p.w}×${p.h} · ${p.b.length} buildings · ${new Date(p.updated).toLocaleString()}</div></div>
      <div class="row">
        <button type="button" data-a="open" data-id="${p.id}">Open</button>
        <button type="button" data-a="ren" data-id="${p.id}" title="Rename">✎</button>
        <button type="button" data-a="dup" data-id="${p.id}" title="Duplicate">⧉</button>
        <button type="button" data-a="del" data-id="${p.id}" class="btn-danger" title="Delete">🗑</button>
      </div></div>`).join('');
  await modal('My plans', `<div id="planRows">${rows()}</div>`, [{ label: 'New plan…', value: 'new' }, { label: 'Close' }], (d, f, close) => {
    d.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-a]'); if (!btn) return;
      const id = btn.dataset.id, a = btn.dataset.a;
      if (a === 'open') { persistPlan(true); plan = decodePlan(plans[id]); switchedPlan(); close(); }
      if (a === 'ren') { const n = prompt('Plan name', plans[id].name); if (n) { plans[id].name = n; if (id === plan.id) plan.name = n; storePlans(plans[id]); updateChrome(); d.querySelector('#planRows').innerHTML = rows(); } }
      if (a === 'dup') { const c = { ...JSON.parse(JSON.stringify(plans[id])), id: uid(), name: plans[id].name + ' (copy)', updated: Date.now() }; storePlans(c); d.querySelector('#planRows').innerHTML = rows(); }
      if (a === 'del') {
        if (!confirm(`Delete "${plans[id].name}"? This can't be undone.`)) return;
        deletePlan(id).catch((e) => { console.error(e); toast('Could not delete the saved plan'); });
        if (id === plan.id) {
          const rest = Object.values(plans).sort((a, b) => b.updated - a.updated);
          plan = rest.length ? decodePlan(rest[0]) : makePlan('My base', 25, 25); switchedPlan();
        }
        d.querySelector('#planRows').innerHTML = rows();
      }
    });
  }).then(v => { if (v === 'new') newPlanDialog(); });
}

async function resizeDialog() {
  const v = await modal('Resize grid', `
    <div class="two"><label class="f">Width<input name="w" type="number" min="3" max="${MAX_SIDE}" value="${plan.w}" required></label>
    <label class="f">Height<input name="h" type="number" min="3" max="${MAX_SIDE}" value="${plan.h}" required></label></div>
    <label class="f">Keep existing content anchored at<select name="anchor">
      <option value="c">Centre</option><option value="tl">Top-left</option><option value="tr">Top-right</option><option value="bl">Bottom-left</option><option value="br">Bottom-right</option></select></label>
    <label class="f">Fill new tiles with<select name="fill">${terrainOptions('grass')}</select></label>
    <p class="note">Shrinking removes anything outside the new size.</p>`,
    [{ label: 'Cancel', value: null, novalidate: true }, { label: 'Resize', cls: 'btn-primary', collect: (f) => Object.fromEntries(new FormData(f)) }]);
  if (!v) return;
  const nw = clamp(+v.w, 3, MAX_SIDE), nh = clamp(+v.h, 3, MAX_SIDE);
  const dx = v.anchor === 'c' ? Math.floor((nw - plan.w) / 2) : v.anchor.includes('r') ? nw - plan.w : 0;
  const dy = v.anchor === 'c' ? Math.floor((nh - plan.h) / 2) : v.anchor.includes('b') ? nh - plan.h : 0;
  const np = makePlan(plan.name, nw, nh, v.fill, false); np.id = plan.id;
  for (let y = 0; y < plan.h; y++) for (let x = 0; x < plan.w; x++) {
    const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= nw || Y >= nh) continue;
    const s = y * plan.w + x, t = Y * nw + X;
    np.terrain[t] = plan.terrain[s]; np.bld[t] = plan.bld[s]; np.pave[t] = plan.pave[s]; np.rail[t] = plan.rail[s];
    np.forest[t] = plan.forest[s]; np.town[t] = plan.town[s]; np.tflag[t] = plan.tflag[s]; np.landmark[t] = plan.landmark[s];
  }
  plan = np; switchedPlan(true);
}

async function settingsDialog() {
  const u = settings.upgrades;
  const v = await modal('Settings & upgrades', `
    <label class="f">Your Main Settlement level (0 = ignore)<input name="level" type="number" min="0" max="999" value="${settings.level || 0}"></label>
    <h3>Upgrades that change layout math</h3>
    ${profileActive() ? '<p class="note">Your account values are on: these come from your game (Menu → My account values), so the boxes below are ignored.</p>' : ''}
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="bigFarms" ${u.bigFarms ? 'checked' : ''}> Big Farms — farm radius +1</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="farmImplements" ${u.farmImplements ? 'checked' : ''}> Farming Implements — ×2 food per field</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="advSaw" ${u.advSaw ? 'checked' : ''}> Advanced Saw — lumber mill radius +1</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="roadless" ${u.roadless ? 'checked' : ''}> Surrounded by Nature — farms & mills don't need roads</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="farmWatering" ${u.farmWatering ? 'checked' : ''}> Better Farm Watering — Big Farms up to 6 tiles from water</label>
    <h3>Display & checks</h3>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="checkRoads" ${settings.checkRoads ? 'checked' : ''}> Warn when buildings aren't road-connected to a settlement</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="showFields" ${settings.showFields ? 'checked' : ''}> Show farm fields</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="showFish" ${settings.showFish ? 'checked' : ''}> Show fish and fishing boats</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="showGrid" ${settings.showGrid ? 'checked' : ''}> Grid lines</label><br>
    <label class="chk" style="font-size:14px;margin-bottom:6px"><input type="checkbox" name="showLabels" ${settings.showLabels ? 'checked' : ''}> Building labels</label>`,
    [{ label: 'Cancel', value: null, novalidate: true }, { label: 'Save', cls: 'btn-primary', collect: (f) => { const fd = new FormData(f); return { level: +fd.get('level') || 0, on: (n) => fd.get(n) === 'on' }; } }]);
  if (!v) return;
  settings.level = v.level;
  for (const k of ['bigFarms', 'farmImplements', 'advSaw', 'roadless', 'farmWatering']) settings.upgrades[k] = v.on(k);
  for (const k of ['checkRoads', 'showFields', 'showFish', 'showGrid', 'showLabels']) settings[k] = v.on(k);
  saveSettings(); renderPalette(); changed(false);
}

// ----- catalog editor
async function catalogDialog() {
  const listHTML = (q = '') => catalog.buildings.filter(b => !q || b.name.toLowerCase().includes(q)).map(b =>
    `<button type="button" data-id="${esc(b.id)}">${chipHTML(b)}<span>${esc(b.name)} <span class="muted small">${esc(b.cat)}</span></span><span class="small muted">${b.custom ? 'custom' : b.edited ? 'edited' : ''}</span></button>`).join('');
  const terrHTML = () => catalog.terrain.filter(t => t.custom).map(t => `<button type="button" data-tid="${esc(t.id)}"><span class="chip" style="background:${t.color}"></span><span>${esc(t.name)}</span><span class="small muted">custom terrain</span></button>`).join('');
  const v = await modal('Catalog editor', `
    <p class="note" style="margin-top:0">Fix numbers the wiki is missing, or add buildings/tiles. Edits are saved on this device and travel inside exported plan files and share codes.</p>
    <div class="row" style="margin-bottom:8px"><input id="catQ" type="search" placeholder="Search buildings…" style="flex:1"></div>
    <div class="cat-list" id="catList">${listHTML()}</div>
    <h3>Custom terrain</h3><div class="cat-list" id="terrList">${terrHTML() || '<span class="muted small">None yet.</span>'}</div>`,
    [{ label: '+ Building', value: 'newB' }, { label: '+ Terrain', value: 'newT' }, { label: 'Reset all edits', value: 'reset', cls: 'btn-danger' }, { label: 'Close' }],
    (d, f, close) => {
      d.querySelector('#catQ').addEventListener('input', (e) => { d.querySelector('#catList').innerHTML = listHTML(e.target.value.toLowerCase()); });
      d.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-id]'); if (b) { d.dataset.edit = b.dataset.id; close(); }
        const t = e.target.closest('button[data-tid]'); if (t) { d.dataset.editT = t.dataset.tid; close(); }
      });
      d.addEventListener('close', () => {
        if (d.dataset.edit) setTimeout(() => editBuildingDialog(catalog.bMap.get(d.dataset.edit), true));
        if (d.dataset.editT) setTimeout(() => editTerrainDialog(catalog.tMap.get(d.dataset.editT)));
      }, { once: true });
    });
  if (v === 'newB') editBuildingDialog(null, true);
  if (v === 'newT') editTerrainDialog(null);
  if (v === 'reset' && confirm('Remove all your catalog edits and custom entries?')) { resetCatalog(); afterCatalogChange(); }
}
const kvToText = (o) => Object.entries(o || {}).map(([k, v]) => `${k}:${v}`).join(', ');
function textToKv(s) {
  const o = {};
  for (const part of String(s || '').split(/[,;\n]/)) {
    const m = part.trim().match(/^([a-z_]+)\s*[:=]\s*(-?[\d.]+)\s*([kmb])?$/i);
    if (m) o[m[1].toLowerCase()] = Math.round(+m[2] * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[3] || '').toLowerCase()] || 1));
  }
  return o;
}
function afterCatalogChange() { invalidateOverview(); reanalyze(); evPlanChanged(); renderPalette(); renderStats(); renderInfo(); renderIssues(); renderFind(); renderHlBar(); updateChrome(); if (!$('#tab-swap').hidden) renderSwapForm(); if (!$('#tab-event').hidden) renderEvent(); draw(); }

async function editBuildingDialog(b, backToCatalog = false) {
  const isNew = !b;
  b = b || { id: 'custom_' + uid(), name: 'New building', cat: 'Custom', tiles: ['grass', 'barren', 'desert', 'rubble', 'groundoil', 'copperfield'] };
  const tiles = new Set(b.tiles || []);
  const kinds = [['', 'none'], ['farm', 'Farm fields'], ['lumber', 'Needs forest'], ['foundry', 'Foundry (iron mines)'], ['reveal', 'Reveal / scout'], ['collect', 'Collect / boost'], ['tanker', 'Tanker (oil rigs)']];
  const v = await modal(isNew ? 'New building' : 'Edit ' + b.name, `
    <div class="two"><label class="f">Name<input name="name" required value="${esc(b.name)}"></label>
    <label class="f">Label on map (≤3 chars)<input name="abbr" maxlength="4" value="${esc(abbr(b))}"></label></div>
    <div class="two"><label class="f">Category<input name="cat" list="catOpts" value="${esc(b.cat || 'Custom')}"><datalist id="catOpts">${catalog.categories.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
    <label class="f">Colour<input name="color" type="color" value="${bColor(b)}"></label></div>
    <div class="three"><label class="f">Unlock level<input name="lvl" type="number" min="0" value="${b.lvl || ''}"></label>
    <label class="f">Power (+ make / − use)<input name="power" type="number" value="${b.power || 0}"></label>
    <label class="f">Pollution (+/−)<input name="poll" type="number" value="${b.poll || 0}"></label></div>
    <label class="f">Income per 9s (e.g. <code>gold:100, chips:5</code>)<input name="income" value="${esc(kvToText(b.income))}"></label>
    <label class="f">Cost (e.g. <code>gold:3.5m, steel:20k</code>)<input name="cost" value="${esc(kvToText(b.cost))}"></label>
    <div class="three"><label class="f">Radius<input name="radius" type="number" min="0" max="30" value="${b.radius || 0}"></label>
    <label class="f">Radius effect<select name="radiusKind">${kinds.map(([k, l]) => `<option value="${k}" ${k === (b.radiusKind || '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="f">U-Battery / 9s<input name="uranium" type="number" value="${b.uranium || 0}"></label></div>
    <label class="chk" style="font-size:14px"><input type="checkbox" name="road" ${b.road !== false ? 'checked' : ''}> Needs road connection</label>
    <label class="chk" style="font-size:14px;margin-left:12px"><input type="checkbox" name="premium" ${b.premium ? 'checked' : ''}> Premium</label>
    <h3>Placeable on</h3>
    <div class="tile-checks">${catalog.terrain.map(t => `<label><input type="checkbox" name="tile" value="${esc(t.id)}" ${tiles.has(t.id) ? 'checked' : ''}><span class="chip" style="width:14px;height:14px;background:${t.color}"></span>${esc(t.name)}</label>`).join('')}</div>
    <label class="f" style="margin-top:10px">Notes<textarea name="desc" rows="2">${esc(b.desc || '')}</textarea></label>`,
    [
      ...(!isNew && isDefaultBuilding(b.id) && b.edited ? [{ label: 'Reset to wiki', value: 'reset', novalidate: true }] : []),
      ...(!isNew && b.custom ? [{ label: 'Delete', value: 'delete', cls: 'btn-danger', novalidate: true }] : []),
      { label: 'Cancel', value: null, novalidate: true },
      { label: 'Save', cls: 'btn-primary', collect: (f) => { const fd = new FormData(f); return { save: true, fd, tiles: fd.getAll('tile') }; } },
    ]);
  if (v === 'reset') { resetBuilding(b.id); afterCatalogChange(); }
  else if (v === 'delete') { if (confirm('Delete this custom building? Tiles using it will show as unknown.')) { deleteCustomBuilding(b.id); afterCatalogChange(); } }
  else if (v?.save) {
    const fd = v.fd, num = (k) => +fd.get(k) || 0;
    const nb = { ...b, name: fd.get('name'), abbr: fd.get('abbr'), cat: fd.get('cat') || 'Custom', color: fd.get('color'),
      lvl: num('lvl') || undefined, power: num('power') || undefined, poll: num('poll') || undefined, uranium: num('uranium') || undefined,
      income: textToKv(fd.get('income')), cost: textToKv(fd.get('cost')), radius: num('radius') || undefined,
      radiusKind: fd.get('radiusKind') || undefined, road: fd.get('road') === 'on' ? undefined : false,
      premium: fd.get('premium') === 'on' || undefined, tiles: v.tiles, desc: fd.get('desc') || undefined };
    if (nb.radiusKind === 'foundry') nb.foundry = true;
    if (!isNew && !b.color && nb.color === bColor(b)) delete nb.color;
    for (const k of Object.keys(nb)) if (nb[k] === undefined) delete nb[k];
    if (!Object.keys(nb.income).length) delete nb.income;
    if (!Object.keys(nb.cost).length) delete nb.cost;
    delete nb.edited; delete nb.custom;
    saveBuilding(nb); afterCatalogChange();
    if (isNew) { selBuilding = nb.id; setTool('build'); }
    toast('Saved ' + nb.name);
  }
  if (backToCatalog && v !== null) setTimeout(catalogDialog);
}
async function editTerrainDialog(t) {
  const isNew = !t;
  t = t || { id: 'custom_t_' + uid(), name: 'New tile', color: '#88aa66', group: 'land' };
  const v = await modal(isNew ? 'New terrain' : 'Edit ' + t.name, `
    <div class="two"><label class="f">Name<input name="name" required value="${esc(t.name)}"></label>
    <label class="f">Colour<input name="color" type="color" value="${t.color}"></label></div>
    <label class="f">Group<select name="group">${['land', 'resource', 'water', 'special', 'settlement'].map(g => `<option ${g === t.group ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    <label class="chk" style="font-size:14px"><input type="checkbox" name="forest" ${t.forest ? 'checked' : ''}> Counts as forest (lumber)</label>
    <label class="chk" style="font-size:14px;margin-left:10px"><input type="checkbox" name="water" ${t.water ? 'checked' : ''}> Counts as water</label>
    <p class="note">New tiles aren't automatically buildable — tick them under "Placeable on" for each building.</p>`,
    [...(!isNew ? [{ label: 'Delete', value: 'delete', cls: 'btn-danger', novalidate: true }] : []), { label: 'Cancel', value: null, novalidate: true },
      { label: 'Save', cls: 'btn-primary', collect: (f) => Object.fromEntries(new FormData(f)) }]);
  if (v === 'delete') { deleteCustomTerrain(t.id); afterCatalogChange(); return; }
  if (!v) return;
  saveTerrain({ id: t.id, name: v.name, color: v.color, group: v.group, forest: v.forest === 'on' || undefined, water: v.water === 'on' || undefined, settlement: v.group === 'settlement' || undefined });
  afterCatalogChange();
}

// ----- game icons (optional, user-supplied; see js/icons.js)
async function iconsDialog() {
  const n = icons.b.size + icons.t.size;
  const status = !icons.source ? 'No icon pack loaded: buildings and terrain are drawn as coloured tiles.'
    : `${icons.b.size} building and ${icons.t.size} terrain icons loaded from ${icons.source === 'folder' ? 'the local <code>icons/game/</code> folder' : 'an imported icon pack (stored in this browser)'}.`;
  const v = await modal('Game icons', `
    <p class="small">${status}</p>
    <label class="chk" style="font-size:14px"><input type="checkbox" name="use" ${settings.useIcons ? 'checked' : ''}> Show game icons</label>
    <p class="note">The planner doesn't include any game art. To see icons, build them from your own copy of the game
      (<code>node tools/game-export/export.mjs icons</code>, see tools/game-export/README.md), then on this device use <b>Export icon pack</b> and,
      on your phone, <b>Import icon pack</b>. Packs are for your own use only; please don't share them.</p>`,
    [
      { label: 'Import icon pack…', value: 'import', novalidate: true },
      ...(n ? [{ label: 'Export icon pack', value: 'export', novalidate: true }] : []),
      ...(icons.source === 'imported' ? [{ label: 'Remove imported pack', value: 'remove', cls: 'btn-danger', novalidate: true }] : []),
      { label: 'Done', cls: 'btn-primary', value: 'done' },
    ], (d, f) => f.use.addEventListener('change', () => { settings.useIcons = f.use.checked; saveSettings(); renderPalette(); updateChrome(); draw(); }));
  if (v === 'import') $('#iconImport').click();
  if (v === 'export') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(exportPack())], { type: 'application/json' }));
    a.download = 'post-apo-icon-pack.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  if (v === 'remove') { await removeImportedPack(); renderPalette(); updateChrome(); draw(); toast('Imported icon pack removed'); }
}
{
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json'; inp.id = 'iconImport'; inp.hidden = true;
  document.body.appendChild(inp);
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; inp.value = ''; if (!f) return;
    try { await importPack(JSON.parse(await f.text())); renderPalette(); updateChrome(); draw(); toast(`Icon pack imported (${icons.b.size + icons.t.size} icons)`); }
    catch (err) { alert('Icon import failed: ' + err.message); }
  });
}

// ----- account values (profile built from your own game by tools/game-export/build/build_profile.mjs)
async function profileDialog() {
  const p = getProfile();
  const status = !p ? 'Not loaded. Totals use base values (no upgrades) plus the upgrade boxes in Settings.'
    : `Loaded: values for ${Object.keys(p.buildings).length} buildings with your upgrades applied (game ${esc(p.app_version || '?')}, read ${esc(p.extracted || '?')}, town level ${esc(p.level ?? '?')}).`;
  const v = await modal('My account values', `
    <p class="small">${status}</p>
    ${p ? `<label class="chk" style="font-size:14px"><input type="checkbox" name="on" ${profileActive() ? 'checked' : ''}> Use my account values</label>` : ''}
    <p class="note">Base game values assume no upgrades. Load the <code>profile.json</code> made from your own game
      (<code>node tools/game-export/export.mjs account</code>, see tools/game-export/README.md) so production, power, pollution, costs, ranges and
      storage match what you have. It's stored only in this browser. The Inspect panel marks values that come from it.</p>`,
    [{ label: 'Load profile…', value: 'load', novalidate: true },
      ...(p ? [{ label: 'Remove', value: 'remove', cls: 'btn-danger', novalidate: true }] : []),
      { label: 'Done', cls: 'btn-primary', value: 'done' }],
    (d, f) => f.on?.addEventListener('change', () => { setProfileEnabled(f.on.checked); afterCatalogChange(); }));
  if (v === 'load') $('#profileImport').click();
  if (v === 'remove') { clearProfile(); afterCatalogChange(); toast('Account values removed'); }
}
{
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json'; inp.id = 'profileImport'; inp.hidden = true;
  document.body.appendChild(inp);
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; inp.value = ''; if (!f) return;
    try {
      const p = JSON.parse(await f.text()); setProfile(p);
      settings.eventPick = null; saveSettings(); // the Event tab follows the newly loaded last event
      if (p.level && !settings.level) { settings.level = p.level; saveSettings(); }
      afterCatalogChange();
      toast(`Account values loaded for ${Object.keys(p.buildings).length} buildings`);
    } catch (err) { alert('Could not load account values: ' + err.message); }
  });
}

// ----- game map import (a map exported from the running game, see tools/game-export/README.md)
async function gameMapDialog(grid, fileName) {
  const B = gridBounds(grid);
  const fits = B.w <= MAX_SIDE && B.h <= MAX_SIDE;
  // Pre-filled with the whole map; a map larger than the plan limit starts centred on the main settlement.
  const W = Math.min(MAX_SIDE, B.w), H = Math.min(MAX_SIDE, B.h);
  const CX = fits ? B.x0 + Math.floor(B.w / 2) : 0, CY = fits ? B.y0 + Math.floor(B.h / 2) : 0;
  const v = await modal('Import game map', `
    <p class="small">${fmt(B.tiles)} explored tiles, ${fmt(B.buildings)} buildings. Map spans x ${B.x0}…${B.x1}, y ${B.y0}…${B.y1}
      (${fmt(B.w)} × ${fmt(B.h)} tiles); your main settlement is at (0, 0).</p>
    <p class="note">${fits ? 'Filled in with the whole map. Change the centre or size to bring in only an area.'
      : `Plans are at most ${MAX_SIDE} × ${MAX_SIDE} tiles, so pick the area to bring in.`} Unexplored tiles become "Unexplored".</p>
    <label class="chk" style="font-size:13px;margin-bottom:8px"><input type="checkbox" name="replace"> Replace the open plan, <b>${esc(plan.name)}</b>, instead of making a new one</label>
    <p class="note" data-replace-note hidden>Everything in ${esc(plan.name)} is overwritten by the imported map${plan.src ? ' (the area it was last imported from is filled in)' : ''}.</p>
    <label class="f">Plan name<input name="name" required value="${esc(fileName.replace(/\.json$/i, '') || 'Game map')}"></label>
    <div class="two"><label class="f">Centre x<input name="cx" type="number" value="${CX}" required></label>
    <label class="f">Centre y<input name="cy" type="number" value="${CY}" required></label></div>
    <div class="two"><label class="f">Width (tiles)<input name="w" type="number" min="3" max="${MAX_SIDE}" value="${W}" required></label>
    <label class="f">Height (tiles)<input name="h" type="number" min="3" max="${MAX_SIDE}" value="${H}" required></label></div>`,
    [{ label: 'Cancel', value: null, novalidate: true }, { label: 'Create plan', cls: 'btn-primary', collect: (f) => Object.fromEntries(new FormData(f)) }],
    (d, form) => {
      // Ticking "replace" swaps the name (and, if this plan came from an import, the area) to the open plan's,
      // and unticking puts back what was there; the submit button follows.
      const chk = form.elements.replace, btn = form.querySelector('footer .btn-primary'), note = form.querySelector('[data-replace-note]');
      const keys = ['name', 'cx', 'cy', 'w', 'h'];
      const fresh = Object.fromEntries(keys.map(k => [k, form.elements[k].value]));
      const mine = { name: plan.name, ...(plan.src || {}) };
      chk.addEventListener('change', () => {
        const src = chk.checked ? { ...fresh, ...mine } : fresh;
        for (const k of keys) form.elements[k].value = src[k];
        btn.textContent = chk.checked ? 'Replace plan' : 'Create plan';
        note.hidden = !chk.checked;
      });
    });
  if (!v) return;
  const region = { cx: +v.cx | 0, cy: +v.cy | 0, w: clamp(+v.w, 3, MAX_SIDE), h: clamp(+v.h, 3, MAX_SIDE) };
  const r = gridToPlan(grid, region, catalog.buildings);
  const replace = v.replace === 'on';
  persistPlan(true);
  const sameSize = replace && plan.w === r.w && plan.h === r.h;
  plan = { id: replace ? plan.id : uid(), name: v.name || 'Game map', w: r.w, h: r.h, terrain: r.terrain, bld: r.bld, pave: r.pave, rail: r.rail, forest: r.forest, town: r.town, tflag: r.tflag, landmark: r.landmark,
    src: region, ...(sameSize && plan.view ? { view: plan.view } : {}) };
  switchedPlan(!sameSize); // a same-size replace keeps where you were looking
  const odd = Object.entries(r.report.unmatched);
  toast(`${replace ? 'Replaced the plan: imported' : 'Imported'} ${fmt(r.report.buildings)} buildings, ${fmt(r.report.roads)} roads and ${r.report.landmarks} landmarks` + (odd.length ? ` (${odd.length} unknown building type(s) skipped)` : ''), 5000);
  if (odd.length) console.warn('Map import: building types with no catalog entry', r.report.unmatched);
}
{
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json'; inp.id = 'mapImport'; inp.hidden = true;
  document.body.appendChild(inp);
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; inp.value = ''; if (!f) return;
    let grid;
    try { grid = readGrid(JSON.parse(await f.text())); } catch (err) { alert('Map import failed: ' + err.message); return; }
    gameMapDialog(grid, f.name);
  });
}

// ----- import / export / share
function bundle(all) {
  persistPlan(true);
  return { app: 'post-apo-planner', v: 1, plans: all ? Object.values(plans) : [plans[plan.id]], catalog: exportCatalog() };
}
function exportFile(all) {
  const data = JSON.stringify(bundle(all));
  if (all) localStorage.setItem('pat.lastBackup', Date.now());
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  a.download = (all ? 'post-apo-plans-backup' : plan.name.replace(/[^\w-]+/g, '_')) + '.json';
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function importBundle(data) {
  if (!data || data.app !== 'post-apo-planner' || !Array.isArray(data.plans)) throw new Error('Not a planner file');
  if (data.catalog) importCatalog(data.catalog, true);
  const added = [];
  for (const p of data.plans) {
    const e = { ...p };
    if (plans[e.id]) { e.id = uid(); e.name += ' (imported)'; }
    e.updated = Date.now(); plans[e.id] = e; added.push(e);
  }
  storePlans(...added);
  const last = added.at(-1);
  if (last) { plan = decodePlan(last); afterCatalogChange(); switchedPlan(); }
  toast(`Imported ${data.plans.length} plan(s)`);
}
$('#fileImport').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { importBundle(JSON.parse(await f.text())); } catch (err) { alert('Import failed: ' + err.message); }
});

async function gz(str) {
  const s = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = new Uint8Array(await new Response(s).arrayBuffer());
  let bin = ''; for (const c of buf) bin += String.fromCharCode(c);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function ungz(code) {
  const b64 = code.trim().replace(/^PAT1:/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64); const buf = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  const s = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).text();
}
async function copyShareCode() {
  const b = bundle(false);
  const code = 'PAT1:' + await gz(JSON.stringify(b));
  try { await navigator.clipboard.writeText(code); toast(`Share code copied (${code.length} chars) — paste it on your other device`); }
  catch { await modal('Share code', `<p class="small muted">Copy this text and paste it into “Load from share code” on another device.</p><textarea class="code" readonly onclick="this.select()">${esc(code)}</textarea>`); }
}
async function pasteShareDialog() {
  const v = await modal('Load from share code', `<textarea class="code" name="code" placeholder="PAT1:…" required></textarea>`,
    [{ label: 'Cancel', value: null, novalidate: true }, { label: 'Load', cls: 'btn-primary', collect: (f) => new FormData(f).get('code') }]);
  if (!v) return;
  try { importBundle(JSON.parse(await ungz(v))); } catch (err) { alert('That code could not be read: ' + err.message); }
}

function helpDialog() {
  modal('How to use', `
    <p><b>Plan before you build.</b> Paint the terrain around your settlement the way it is in the game, then try building layouts on top. Nothing here costs resources.</p>
    <h3>Tools</h3>
    <ul class="small">
      <li><b>✋ Pan</b> — drag to move; tap a tile to inspect it. Pinch (or mouse wheel) to zoom anywhere.</li>
      <li><b>🏗 Build</b> — place the selected building; drag to place several (great for roads and trees).</li>
      <li><b>🟩 Terrain</b> — paint tiles (Plain, Forest, Hills, Water, Gold Vein…).</li>
      <li><b>▦ Pave</b> — lay / remove Pavement under buildings (pavement bonuses are included in totals).</li>
      <li><b>⌫ Erase</b> — removes buildings and pavement. <b>🔍 Inspect</b> — tile details, radius and problems.</li>
      <li><b>▭ Rect</b> — drag a rectangle to fill an area with the current tool.</li>
    </ul>
    <h3>What gets checked</h3>
    <ul class="small">
      <li>Red outline = can't be built there (wrong tile, coal plant too far from water, iron mine without a foundry in 3 tiles…).</li>
      <li>Orange dot = warning (no road connection, farms overlapping, conveyor without a stone mine…).</li>
      <li>Gold stripes = farm fields. Farms claim free tiles around them; overlapping farms share tiles.</li>
      <li><b>Issues</b> tab lists every problem by kind: hide kinds you don't care about, or ◎ highlight them on the map.</li>
      <li><b>Find</b> tab highlights any building, building group, tile type or landmark on the map, with a count; ◀ ▶ steps through them.</li>
    </ul>
    <h3>Desktop shortcuts</h3>
    <p class="small">H pan · B build · T terrain · P pave · E erase · I inspect · R rect · F fit · Ctrl+Z / Ctrl+Y · Space+drag or right-drag to pan · Delete removes inspected building.</p>
    <h3>Phone ↔ desktop</h3>
    <p class="small">Plans save automatically on each device. To move one across, use <b>Copy share code</b> and paste it on the other device, or export/import a file.</p>
    <p class="note">Data: read from Post Apo Tycoon ${esc(GAME_SOURCE.app_version)} (base values), community wiki as fallback. Unofficial fan tool.</p>`);
}

// =====================================================================
// Boot
// =====================================================================
loadInitial();
reanalyze();
setTool('build');
renderPalette(); renderStats(); renderInfo(); renderIssues(); updateChrome();
if (isMobile()) closePanel();
if (plan.view) Object.assign(view, plan.view); else needFit = true;
new ResizeObserver(resizeCanvas).observe(stage);
resizeCanvas();
loadIcons().then((src) => { if (src) { renderPalette(); updateChrome(); draw(); } });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Ask the browser not to auto-clear our saved plans when the device is low on space.
navigator.storage?.persist?.().catch(() => {});
// Write any pending change straight away when the tab is hidden or closed (saves are otherwise delayed a little).
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saveTimer) persistPlan(true); });

// Gentle backup reminder: plans live only on this device, so nudge for a backup file
// every couple of weeks once there's real work saved (at most once a week).
(() => {
  const DAY = 864e5, now = Date.now();
  const built = Object.values(plans).reduce((n, p) => n + (p.b?.length || 0), 0);
  const last = +localStorage.getItem('pat.lastBackup') || 0;
  const nag = +localStorage.getItem('pat.lastNag') || 0;
  if (built >= 15 && now - last > 14 * DAY && now - nag > 7 * DAY) {
    localStorage.setItem('pat.lastNag', now);
    setTimeout(() => toast('Plans are saved only on this device — back them up: Menu → Export all plans', 6000), 1500);
  }
})();
