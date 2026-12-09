// The documentation stays true to the code: the generated tool reference is current, links resolve, the commands
// and numbers it quotes exist, and no repository URL is invented.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from '../server/config.mjs';
import {render} from '../scripts/gen-mcp-docs';

const DOCS = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'examples/first-edit/README.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
/** The one GitHub repository this project may name. Anything else in the docs is an invented URL. */
const REPO = 'sabbirhasan2304-sys/ai-video-editor';

/** GitHub's heading anchors: lower case, punctuation other than - and _ removed, spaces to hyphens. */
const slug = (h: string) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchors = (md: string) => new Set(md.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));

test('docs/mcp-tools.md is generated from the current MCP server', {timeout: 60_000}, async () => {
  assert.equal(read('docs/mcp-tools.md'), await render(), 'run: npx tsx scripts/gen-mcp-docs.ts');
});

test('relative links in the documentation point at files and headings that exist', () => {
  const broken: string[] = [];
  for (const doc of DOCS) {
    const md = read(doc).replace(/```[\s\S]*?```/g, '');
    for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:)/.test(target)) continue;
      const [file, hash] = target.split('#');
      const abs = file ? path.resolve(path.dirname(path.join(ROOT, doc)), file) : path.join(ROOT, doc);
      if (!fs.existsSync(abs)) {
        broken.push(`${doc}: ${target} (no such file)`);
        continue;
      }
      if (hash && abs.endsWith('.md') && !anchors(fs.readFileSync(abs, 'utf8')).has(hash)) broken.push(`${doc}: ${target} (no such heading)`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every `npm run` command the documentation mentions exists', () => {
  const scripts = Object.keys(JSON.parse(read('package.json')).scripts);
  const missing = new Set<string>();
  for (const doc of DOCS) for (const m of read(doc).matchAll(/npm run ([\w:-]+)/g)) if (!scripts.includes(m[1])) missing.add(`${doc}: npm run ${m[1]}`);
  assert.deepEqual([...missing], []);
});

test('no invented repository URL: our own repository is only ever the real one', () => {
  const allowed = new Set([REPO, 'Brooooooklyn/canvas', 'mozilla/diversity']);
  const found: string[] = [];
  for (const doc of [...DOCS, '.github/pull_request_template.md', '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml', 'package.json']) {
    for (const m of read(doc).matchAll(/github\.com\/([\w.-]+\/[\w.-]+)/g)) if (!allowed.has(m[1].replace(/\.git$/, ''))) found.push(`${doc}: ${m[1]}`);
  }
  assert.deepEqual(found, []);
  assert.ok(read('README.md').includes(`git clone https://github.com/${REPO}.git`), 'the README must clone the real repository');
});

test('numbers the README quotes match the code (MCP tools, edit operations)', () => {
  const tools = (read('mcp/index.ts').match(/server\.registerTool\(/g) ?? []).length;
  const opUnion = /export type Op =([\s\S]*?);\n/.exec(read('shared/ops.ts'))![1];
  const ops = (opUnion.match(/type: '/g) ?? []).length;
  const readme = read('README.md');
  assert.match(readme, new RegExp(`${tools} MCP\\s+tools`));
  assert.match(readme, new RegExp(`edit\` tool with ${ops} operations`));
  assert.match(read('docs/architecture.md'), new RegExp(`${tools} tools`));
});

test('the README pictures exist and come from the example', () => {
  const readme = read('README.md');
  for (const f of ['docs/media/demo.gif', 'docs/media/example-frames.jpg', 'docs/media/editor.png']) {
    assert.ok(readme.includes(`](${f})`), `${f} is shown in the README`);
    assert.ok(fs.statSync(path.join(ROOT, f)).size > 10_000, `${f} exists`);
  }
  assert.ok(fs.statSync(path.join(ROOT, 'docs/media/demo.gif')).size < 4_000_000, 'demo GIF stays small');
});
