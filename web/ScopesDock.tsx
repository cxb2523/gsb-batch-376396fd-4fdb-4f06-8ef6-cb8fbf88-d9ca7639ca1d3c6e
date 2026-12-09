// Always-visible scopes + loudness dock beside the program monitor (pro UI phase 2, 2026-11-14).
import React, {useEffect, useState} from 'react';
import {Activity as WaveIcon, Crosshair, Volume2} from 'lucide-react';
import {api, useStore} from './store';

export function ScopesDock() {
  const project = useStore((s) => s.project)!;
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const [url, setUrl] = useState<{w: string; v: string} | null>(null);
  const [loud, setLoud] = useState<{voice: {asset: string; lufs: number | null}[]; music: {asset: string; lufs: number | null; volume: number; lane?: string}[]} | null>(null);
  // scopes refresh when the playhead rests (same server scopes as the Colour panel)
  useEffect(() => {
    if (playing || !project.segments.length) return;
    const h = setTimeout(() => {
      const q = `time=${time.toFixed(2)}&project=${project.id}&v=${project.updatedAt}`;
      setUrl({w: `/api/scope?kind=waveform&${q}`, v: `/api/scope?kind=vectorscope&${q}`});
    }, 600);
    return () => clearTimeout(h);
  }, [time, playing, project.id, project.updatedAt, project.segments.length]);
  useEffect(() => {
    api('GET', `/api/loudness?project=${project.id}`).then(setLoud).catch(() => undefined);
  }, [project.id, project.audio.length, project.assets.length]);
  const voice = loud?.voice?.[0]?.lufs ?? null;
  const music = loud?.music?.filter((m) => m.lane !== 'sfx').map((m) => (m.lufs === null ? null : m.lufs + 20 * Math.log10(Math.max(0.01, m.volume))))[0] ?? null;
  return (
    <div className="dock">
      <div className="pool-head"><span><WaveIcon size={11} /> Waveform · luma</span></div>
      <div className="scope-box">{url ? <img src={url.w} alt="waveform" /> : <span className="muted small">pause to read</span>}</div>
      <div className="pool-head"><span><Crosshair size={11} /> Vectorscope</span></div>
      <div className="scope-box round">{url ? <img src={url.v} alt="vectorscope" /> : <span className="muted small">pause to read</span>}</div>
      <div className="pool-head"><span><Volume2 size={11} /> Loudness</span></div>
      <div className="loud">
        <Bar label="VOICE" lufs={voice} color="var(--c-voice)" />
        <Bar label="MUSIC" lufs={music} color="var(--c-music)" />
        <div className="integrated">
          <span>TARGET</span>
          <b>-14.0 LUFS</b>
        </div>
      </div>
    </div>
  );
}

function Bar({label, lufs, color}: {label: string; lufs: number | null; color: string}) {
  const pct = lufs === null ? 0 : Math.max(0, Math.min(1, (lufs + 40) / 34));
  return (
    <div className="lbar">
      <span>{label}</span>
      <div className="track"><div style={{width: `${pct * 100}%`, background: color, boxShadow: `0 0 10px ${color}`}} /></div>
      <b>{lufs === null ? '—' : lufs.toFixed(1)}</b>
    </div>
  );
}
