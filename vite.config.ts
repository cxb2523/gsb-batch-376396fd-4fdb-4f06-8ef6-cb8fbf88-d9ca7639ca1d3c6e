import fs from 'node:fs';
import path from 'node:path';
import {defineConfig, type Plugin} from 'vite';
import react from '@vitejs/plugin-react';
import {config, ROOT} from './server/config.mjs';
import {remotionStatus} from './server/optional.mjs';

// The frame-exact Remotion preview is included only when the optional Remotion renderer is installed
// (npm run remotion:install). Without it the module is a stub and the editor uses its built-in preview,
// so a build never needs Remotion. scripts/start.mjs rebuilds when Remotion is installed or removed.
const withRemotion = remotionStatus({root: ROOT}).installed;
const STUB = '\0remotion-preview-stub';
function remotionPreview(): Plugin {
  return {
    name: 'studio-remotion-preview',
    resolveId(id) {
      if (id !== 'virtual:remotion-preview') return null;
      return withRemotion ? path.join(ROOT, 'remotion', 'Preview.tsx') : STUB;
    },
    load(id) {
      return id === STUB ? 'export default null;' : null;
    },
    // lets `npm start` see whether this build contains the Remotion preview
    generateBundle() {
      this.emitFile({type: 'asset', fileName: 'build-info.json', source: JSON.stringify({remotionPreview: withRemotion})});
    },
  };
}

// Every npm package whose code or files (fonts) end up in the built editor gets its licence text written to
// dist/THIRD-PARTY-LICENSES.txt, so a copy of dist/ carries the notices that MIT, ISC, Apache-2.0 and the SIL OFL ask for.
function licenceNotices(): Plugin {
  /** package name and folder of a module id inside node_modules (the innermost node_modules wins) */
  const pkgOf = (raw: string) => {
    const id = raw.replace(/\\/g, '/').replace(/^\0/, '').split('?')[0];
    const at = id.lastIndexOf('/node_modules/');
    if (at < 0) return null;
    const m = /^((?:@[^/]+\/)?[^/]+)\//.exec(id.slice(at + '/node_modules/'.length));
    return m ? {name: m[1], dir: id.slice(0, at + '/node_modules/'.length + m[1].length)} : null;
  };
  return {
    name: 'studio-licence-notices',
    apply: 'build',
    generateBundle() {
      const dirs = new Map<string, string>();
      for (const id of this.getModuleIds()) {
        const p = pkgOf(id);
        if (p && !dirs.has(p.name) && fs.existsSync(path.join(p.dir, 'package.json'))) dirs.set(p.name, p.dir);
      }
      const parts = [...dirs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, dir]) => {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        const lic = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
        const text = lic ? fs.readFileSync(path.join(dir, lic), 'utf8').trim() : `(no licence file in the package; package.json says: ${pkg.license ?? 'nothing'})`;
        return `${'='.repeat(78)}\n${name} ${pkg.version} - ${pkg.license ?? 'licence not declared'}\n${'='.repeat(78)}\n${text}\n`;
      });
      const head = 'Third-party software and fonts included in this build of the Studio editor.\nStudio itself is MIT-licensed (see LICENSE); the full audit is in THIRD-PARTY.md.\n\n';
      this.emitFile({type: 'asset', fileName: 'THIRD-PARTY-LICENSES.txt', source: head + parts.join('\n')});
    },
  };
}

// dev server (npm run dev) proxies API, media and WebSocket calls to the Studio server
const target = config.internalUrl;
export default defineConfig({
  root: 'web',
  plugins: [remotionPreview(), licenceNotices(), react()],
  define: {__REMOTION_PREVIEW__: JSON.stringify(withRemotion)},
  // one copy of React for the editor and the optional Remotion packages in remotion/node_modules
  resolve: {dedupe: ['react', 'react-dom']},
  build: {outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 4000},
  server: {
    port: config.webPort,
    // same interface as the Studio server: private to this computer unless STUDIO_HOST says otherwise
    host: config.host,
    fs: {allow: [ROOT, ...(fs.existsSync(path.join(ROOT, 'remotion', 'node_modules')) ? [path.join(ROOT, 'remotion', 'node_modules')] : [])]},
    proxy: {
      '/api': target,
      '/media': target,
      '/preview': target,
      '/thumbs': target,
      '/output': target,
      '/luts': target,
      '/library': target,
      '/ws': {target: target.replace('http', 'ws'), ws: true},
    },
  },
});
