import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GENERIC, privateTerms, scan} from '../scripts/privacy-scan.mjs';

test('the scan rules catch what they should', () => {
  const hit = (s: string) => GENERIC.some((r) => r.re.test(s));
  // samples are assembled at run time so this file does not trip the scan itself
  const slash = '/', at = '@', bs = '\\';
  assert.ok(hit(`"${slash}Volumes${slash}Some Drive${slash}x"`));
  assert.ok(hit(`${slash}Users${slash}someone${slash}projects`));
  assert.ok(hit(`C:${bs}Users${bs}someone${bs}x`));
  assert.ok(hit(`mail me: someone${at}example.com`));
  assert.ok(hit(`key = ${'sk-'}${'x'.repeat(24)}`));
  assert.ok(!hit('http://127.0.0.1:4000/media'));
  assert.ok(!hit('./studio-data/projects'));
});

test('no machine paths, e-mail addresses, credentials or private terms in any publishable file', () => {
  // package-lock.json holds only registry URLs and integrity hashes
  const hits = scan({terms: privateTerms(), skip: (f) => f === 'package-lock.json'});
  assert.deepEqual(hits, []);
});
