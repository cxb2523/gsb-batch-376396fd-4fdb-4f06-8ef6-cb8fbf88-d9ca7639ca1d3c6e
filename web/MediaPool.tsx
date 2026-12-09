import React, {useState} from 'react';
import {fmt, projectDuration} from '../shared/timeline';
import {api, op, lottieMissing, set, toast, useStore} from './store';

export function MediaPool() {
  const project = useStore((s) => s.project)!;
  const time = useStore((s) => s.time);
  const sel = useStore((s) => s.selection);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const importPath = async () => {
    if (!path.trim()) return;
    setBusy(true);
    try {
      await api('POST', '/api/import', {paths: path.split('\n').map((s) => s.trim()).filter(Boolean), project: project.id, agent: 'you', addToTimeline: project.segments.length === 0});
      setPath('');
    } finally {
      setBusy(false);
    }
  };
  const upload = async (files: FileList) => {
    setBusy(true);
    try {
      for (const f of Array.from(files)) {
        await fetch(`/api/upload?name=${encodeURIComponent(f.name)}&project=${project.id}`, {method: 'POST', body: f});
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`pool ${over ? 'over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer.files.length && !e.dataTransfer.types.includes('application/x-studio-asset')) upload(e.dataTransfer.files);
      }}
    >
      <div className="pool-head">
        <span>MEDIA POOL</span>
        <span className="muted">{project.assets.length} items</span>
      </div>
      <div className="import">
        <input placeholder="/path/to/video.mp4" value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && importPath()} />
        <button disabled={busy} onClick={importPath}>{busy ? '…' : 'Import'}</button>
      </div>
      <div className="assets">
        {project.assets.length === 0 && <p className="muted small">Paste a file path above or drop files here.</p>}
        {project.assets.map((a) => (
          <div key={a.id} className={`asset ${sel?.kind === 'asset' && sel.id === a.id ? 'sel' : ''}`} draggable onDragStart={(e) => {
            e.dataTransfer.setData('application/x-studio-asset', a.id);
            e.dataTransfer.effectAllowed = 'copy';
          }} onClick={() => set({selection: {kind: 'asset', id: a.id}})} title={a.path}>
            <div className="asset-thumb">
              {a.thumbs?.[0] ? <img src={a.thumbs[Math.floor(a.thumbs.length / 2)]} /> : <span>{a.kind === 'audio' ? (a.library === 'sfx' ? '💥' : '♪') : a.kind === 'lottie' ? '✨' : '?'}</span>}
              {a.duration > 0 && <span className="dur">{fmt(a.duration).slice(0, 5)}</span>}
            </div>
            <div className="asset-name">{a.name}</div>
            <div className="asset-actions">
              {(a.kind === 'video' || a.kind === 'image') && <button title="Append to main track" onClick={(e) => { e.stopPropagation(); op({type: 'insert_segment', assetId: a.id, in: 0, out: a.kind === 'image' ? 5 : a.duration}); }}>＋</button>}
              {(a.kind === 'video' || a.kind === 'image') && <button title="B-roll at playhead" onClick={(e) => { e.stopPropagation(); op({type: 'add_overlay', overlay: {type: a.kind === 'image' ? 'image' : 'broll', assetId: a.id, start: time, end: time + Math.min(4, a.duration || 4), in: 0, x: 0.5, y: 0.5, w: 0.4, animation: 'fade', muted: true}}); }}>B</button>}
              {a.kind === 'lottie' && <button title="Add animation at playhead" onClick={(e) => { e.stopPropagation(); const missing = lottieMissing(); if (missing) return toast(missing); op({type: 'add_overlay', overlay: {type: 'lottie', assetId: a.id, start: time, end: time + Math.max(1, a.duration), x: 0.5, y: 0.5, w: 0.35}}); }}>✨</button>}
              {(a.kind === 'audio' || a.hasAudio) && <button title="Add as music under the timeline" onClick={(e) => { e.stopPropagation(); op({type: 'add_audio', clip: {assetId: a.id, start: 0, in: 0, out: Math.min(a.duration, Math.max(1, projectDuration(project))), volume: 0.5, fadeIn: 1, fadeOut: 2, duck: true}}); }}>♪</button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
