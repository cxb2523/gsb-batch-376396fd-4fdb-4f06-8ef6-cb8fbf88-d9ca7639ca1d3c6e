#!/usr/bin/env node
// Licence tables for THIRD-PARTY.md, generated from the lock files so they cannot drift from what npm installs.
//
//   npm run licenses            rewrite the generated tables in THIRD-PARTY.md
//   npm run licenses -- --check exit 1 when the tables are out of date, or when the default install contains a
//                               package whose licence has not been reviewed (see PERMISSIVE / NOTED below)
//
// Only the lock files are read (no network). The `license` field in a lock file is copied by npm from each package's
// own package.json.
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';

/** Licences that allow use, change and redistribution, including commercially, with at most an attribution notice. */
export const PERMISSIVE = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'OFL-1.1', 'MIT AND OFL-1.1', 'BlueOak-1.0.0', 'Unlicense']);

/** Reviewed licences that are neither copyleft nor commercial but carry a condition worth knowing. */
/** @type {Record<string, string>} */
export const NOTED = {
  'CC-BY-4.0': 'attribution licence for data; used only by build tools (browser-support tables), nothing of it ships in Studio or in its output',
};

/**
 * @typedef {{name: string, version: string, license: string, use: string}} Row
 */

/**
 * @param {string} lockFile
 * @returns {Row[]}
 */
export function readLock(lockFile) {
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  /** @type {Map<string, Row>} */
  const rows = new Map();
  for (const [key, v] of Object.entries(lock.packages ?? {})) {
    if (!key) continue;
    const name = key.replace(/^.*node_modules\//, '');
    const dev = Boolean(v.dev || v.devOptional);
    const use = dev ? 'build / test tool' : v.optional ? 'runtime (platform binary, only the one for your system is installed)' : 'runtime';
    const license = typeof v.license === 'string' ? v.license : 'none declared';
    rows.set(`${name}@${v.version}`, {name, version: v.version, license, use});
  }
  return [...rows.values()].sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name)));
}

/** @param {string} l */
const flag = (l) => (PERMISSIVE.has(l) ? '' : NOTED[l] ? ' (see note)' : ' **FLAG**');

/** @param {Row[]} rows */
function summary(rows) {
  /** @type {Record<string, number>} */
  const by = {};
  for (const r of rows) by[r.license] = (by[r.license] ?? 0) + 1;
  const runtime = rows.filter((r) => !r.use.startsWith('build')).length;
  return (
    `${rows.length} packages (${runtime} runtime, ${rows.length - runtime} build / test tools). By licence: ` +
    Object.entries(by)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([l, n]) => `${l} ${n}`)
      .join(', ') +
    '.'
  );
}

/** @param {Row[]} rows */
function table(rows) {
  return ['| Package | Version | Licence | Used as |', '|---|---|---|---|', ...rows.map((r) => `| \`${r.name}\` | ${r.version} | ${r.license}${flag(r.license)} | ${r.use} |`)].join('\n');
}

/** @returns {Record<string, string>} generated block name -> content */
export function blocks(root = ROOT) {
  const core = readLock(path.join(root, 'package-lock.json'));
  const rem = readLock(path.join(root, 'remotion', 'package-lock.json'));
  return {
    'core-deps': `${summary(core)}\n\n${table(core)}`,
    'remotion-deps': `${summary(rem)}\n\n${table(rem)}`,
  };
}

/** @param {string} text @param {Record<string, string>} gen */
export function fill(text, gen) {
  let out = text;
  for (const [name, body] of Object.entries(gen)) {
    const re = new RegExp(`(<!-- BEGIN generated: ${name} [^>]*-->\\r?\\n)[\\s\\S]*?(<!-- END generated: ${name} -->)`);
    if (!re.test(out)) throw new Error(`THIRD-PARTY.md has no generated block "${name}"`);
    out = out.replace(re, (_m, a, b) => `${a}${body}\n${b}`);
  }
  return out;
}

/** Packages in the default install whose licence is neither in PERMISSIVE nor in NOTED. */
export function unreviewed(root = ROOT) {
  return readLock(path.join(root, 'package-lock.json')).filter((r) => !PERMISSIVE.has(r.license) && !NOTED[r.license]);
}

/** @returns {string[]} problems (empty = all good) */
export function check(root = ROOT) {
  const problems = [];
  const file = path.join(root, 'THIRD-PARTY.md');
  const text = fs.readFileSync(file, 'utf8');
  if (fill(text, blocks(root)) !== text) problems.push('THIRD-PARTY.md: the generated dependency tables are out of date - run `npm run licenses`');
  for (const r of unreviewed(root)) problems.push(`${r.name}@${r.version}: licence "${r.license}" has not been reviewed - check it, then add it to PERMISSIVE or NOTED in scripts/licenses.mjs and to THIRD-PARTY.md`);
  return problems;
}

if (path.basename(process.argv[1] ?? '') === 'licenses.mjs') {
  const file = path.join(ROOT, 'THIRD-PARTY.md');
  if (process.argv.includes('--check')) {
    const problems = check();
    for (const p of problems) console.error(`[FAIL] ${p}`);
    if (!problems.length) console.log('licences: THIRD-PARTY.md is up to date and every package in the default install has a reviewed licence');
    process.exit(problems.length ? 1 : 0);
  }
  fs.writeFileSync(file, fill(fs.readFileSync(file, 'utf8'), blocks()));
  console.log('THIRD-PARTY.md: generated tables rewritten');
}
