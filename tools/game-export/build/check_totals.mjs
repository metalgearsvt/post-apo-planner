// Compares the planner's totals on your whole imported map with what the game showed at the same moment.
// Reads tools/game-export/output/account/grid.json, profile.json and player.json (export them together; see FINDINGS.md).
// usage: node tools/game-export/build/check_totals.mjs [accountDir=tools/game-export/output/account]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const acc = process.argv[2] || 'tools/game-export/output/account';
const J = (f) => JSON.parse(fs.readFileSync(path.join(acc, f), 'utf8'));
const profile = J('profile.json'), player = J('player.json').player;

// The planner modules read localStorage for the catalog and the profile.
const ls = { 'pat.profile.v1': JSON.stringify({ ...profile, enabled: true }) };
globalThis.localStorage = { getItem: (k) => ls[k] ?? null, setItem: (k, v) => { ls[k] = v; }, removeItem: (k) => { delete ls[k]; } };
const mod = (f) => import(pathToFileURL(path.resolve('js', f)).href);
const { catalog } = await mod('catalog.js');
const { analyze } = await mod('analyze.js');
const { readGrid, gridBounds, gridToPlan } = await mod('gamemap.js');

const grid = readGrid(J('grid.json'));
const b = gridBounds(grid);
const plan = gridToPlan(grid, { cx: b.x0 + Math.floor(b.w / 2), cy: b.y0 + Math.floor(b.h / 2), w: b.w, h: b.h }, catalog.buildings);
const up = { ...profile.upgrades }; for (const k of profile.baked || []) up[k] = false;
const { totals: T } = analyze(plan, { checkRoads: true, level: profile.level, upgrades: up,
  pollution: profile.pollution, power: profile.power, rates: profile.rates });

const rows = [
  ['Power net', T.powerGen - T.powerUse, player.electricity],
  ['Pollution', T.poll, player.real_polution],
  ['Gold (with pollution bonus)', T.income.gold, player.income_with_polution],
  ['Food', T.income.food, player.foodIncome], ['Lumber', T.income.lumber, player.lumberIncome],
  ['Stone', T.income.stone, player.rocksIncome], ['Steel', T.income.steel, player.steelIncome],
  ['Chips', T.income.chips, player.chipsIncome], ['Oil', T.income.oil, player.oilIncome],
  ['Uranium', T.income.uranium, player.ub_income],
];
const f = (v) => Math.round(v || 0).toLocaleString('en-US');
console.log('Number'.padEnd(30), 'Planner'.padStart(14), 'Game'.padStart(14), '  Gap');
for (const [k, p, g] of rows) {
  const gap = !g ? '' : Math.round(p) === Math.round(g) ? 'exact' : `${(((p || 0) - g) / Math.abs(g) * 100).toFixed(2)}%`;
  console.log(k.padEnd(30), f(p).padStart(14), f(g).padStart(14), ' ', gap);
}
