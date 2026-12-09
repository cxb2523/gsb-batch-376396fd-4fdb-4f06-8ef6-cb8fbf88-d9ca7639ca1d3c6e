#!/usr/bin/env node
// Scan every file git would publish for things that must never be published:
// absolute machine paths, e-mail addresses, credential-looking strings, and (optionally) your own private terms.
//
//   node scripts/privacy-scan.mjs                 generic checks
//   PRIVATE_TERMS_FILE=path node scripts/...      also look for each line of that file (case-insensitive);
//                                                 default: .cache/private-terms.txt if it exists (git-ignored)
// Exit code 1 when something is found.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';

/** @type {{name: string, re: RegExp}[]} */
export const GENERIC = [
  {name: 'macOS volume/user path', re: /\/(?:Volumes|Users)\/[A-Za-z0-9]/},
  {name: 'Linux home path', re: /\/home\/[a-z][a-z0-9_-]{1,30}\//},
  {name: 'Windows user path', re: /[A-Za-z]:\\\\?Users\\\\?[A-Za-z]/},
  {name: 'e-mail address', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.(?:com|net|org|io|dev|co|me|edu|bd)\b/},
  {name: 'API key / token', re: /\b(?:sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[bpas]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})/},
  {name: 'private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/},
];

/** Files git would publish: tracked + untracked-but-not-ignored. */
export function publishableFiles(root = ROOT) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {cwd: root, encoding: 'utf8'});
  return out.split('\0').filter((f) => f && fs.existsSync(path.join(root, f)));
}

/** @param {string} [file] */
export function privateTerms(file = process.env.PRIVATE_TERMS_FILE || path.join(ROOT, '.cache', 'private-terms.txt')) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

/**
 * @param {{root?: string, terms?: string[], skip?: (f: string) => boolean}} [opts]
 * @returns {{file: string, line: number, what: string}[]}
 */
export function scan(opts = {}) {
  const root = opts.root ?? ROOT;
  // whole-word, case-insensitive (so a term like "data" would not match "metadata"); word boundaries only apply to ASCII ends
  const termRe = (/** @type {string} */ t) => {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`${/^\w/.test(t) ? '\\b' : ''}${esc}${/\w$/.test(t) ? '\\b' : ''}`, 'i');
  };
  const terms = (opts.terms ?? privateTerms()).map((t, i) => ({name: `private term #${i + 1}`, re: termRe(t)}));
  const rules = [...GENERIC, ...terms];
  /** @type {{file: string, line: number, what: string}[]} */
  const hits = [];
  for (const f of publishableFiles(root)) {
    if (opts.skip?.(f)) continue;
    const buf = fs.readFileSync(path.join(root, f));
    if (buf.includes(0)) continue; // binary
    const lines = buf.toString('utf8').split('\n');
    lines.forEach((l, i) => {
      // The copyright holder's own name is deliberately public; everywhere else it is still a finding.
      if (f === 'LICENSE' && /^Copyright \(c\) /.test(l)) return;
      for (const r of rules) if (r.re.test(l)) hits.push({file: f, line: i + 1, what: r.name});
    });
  }
  return hits;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('privacy-scan.mjs')) {
  const terms = privateTerms();
  // package-lock.json only holds registry URLs and hashes; its integrity strings can look like tokens
  const hits = scan({terms, skip: (f) => f === 'package-lock.json'});
  console.log(`Scanned ${publishableFiles().length} publishable files (${GENERIC.length} generic rules, ${terms.length} private terms).`);
  for (const h of hits) console.log(`  ${h.file}:${h.line}  ${h.what}`);
  console.log(hits.length ? `${hits.length} finding(s).` : 'Nothing found.');
  process.exit(hits.length ? 1 : 0);
}
