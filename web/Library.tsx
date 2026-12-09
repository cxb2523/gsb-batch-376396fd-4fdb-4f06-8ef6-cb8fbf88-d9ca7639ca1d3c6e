import React, {useEffect, useState} from 'react';
import type {EffectType, TransitionType} from '../shared/types';
import {fmt} from '../shared/timeline';
import {api, op, useStore} from './store';
import {EFFECT_LABEL, TRANSITIONS, Num} from './Inspector';

/** Effects / transitions / LUTs / sound library. Click to apply to the selected clip, or drag onto the timeline. */
export function LibraryPanel() {
  const lib = useStore((s) => s.library);
  const project = useStore((s) => s.project)!;
  const sel = useStore((s) => s.selection);
  const time = useStore((s) => s.time);
  const segId = sel?.kind === 'segment' ? sel.id : undefined;
  const [loud, setLoud] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [strength, setStrength] = useState(0.5);
  useEffect(() => {
    api('GET', `/api/loudness?project=${project.id}`).then(setLoud).catch(() => undefined);
  }, [project.id, project.audio.length, project.assets.length]);
  if (!lib) return <p className="muted">Loading library…</p>;
  const drag = (type: string, value: string) => (e: React.DragEvent) => {
    e.dataTransfer.setData(type, value);
    e.dataTransfer.effectAllowed = 'copy';
  };
  const enhanced = project.assets.some((a) => a.cleanAudio);

  return (
    <div className="stack" data-target="library">
      <p className="muted small">{segId ? 'Click to apply to the selected clip.' : 'Select a clip first, or drag items onto a clip in the timeline.'}</p>

      <h4>Effects</h4>
      <div className="lib-grid">
        {lib.effects.map((e) => (
          <button key={e} draggable onDragStart={drag('application/x-studio-effect', e)} disabled={!segId} onClick={() => segId && op({type: 'add_effect', segmentId: segId, effect: e as EffectType, amount: 0.5})}>
            {EFFECT_LABEL[e as EffectType] ?? e}
          </button>
        ))}
      </div>

      <h4>Transitions</h4>
      <div className="lib-grid">
        {TRANSITIONS.filter((t) => t !== 'none').map((t) => (
          <button key={t} draggable onDragStart={drag('application/x-studio-transition', t)} disabled={!segId} onClick={() => segId && op({type: 'update_segment', id: segId, patch: {transition: {type: t as TransitionType, duration: t === 'flash' ? 0.3 : 0.5}}})}>
            {t}
          </button>
        ))}
        <button onClick={() => op(...project.segments.slice(1).map((s) => ({type: 'update_segment' as const, id: s.id, patch: {transition: {type: 'fade' as TransitionType, duration: 0.3}}})))}>fade all cuts</button>
      </div>

      <h4>LUTs</h4>
      <div className="lut-list">
        {lib.luts.map((l) => (
          <div key={l.id} className={`lut ${project.lut?.id === l.id ? 'on' : ''}`} title={l.description}>
            <span className="grow">{l.name}</span>
            <button onClick={() => op({type: 'set_lut', lut: {id: l.id, intensity: l.id === 'slog3-rec709' ? 1 : 0.85}})}>Project</button>
            <button disabled={!segId} onClick={() => segId && op({type: 'set_lut', lut: {id: l.id, intensity: 0.85}, segmentId: segId})}>
              Clip
            </button>
          </div>
        ))}
        {project.lut && <button onClick={() => op({type: 'set_lut', lut: null})}>Remove project LUT</button>}
      </div>

      <div data-target="voice" className="stack">
      <h4>Voice</h4>
      <Num label="Strength" value={strength} min={0} max={1} onChange={setStrength} />
      <div className="row">
        <button
          disabled={!!busy}
          onClick={async () => {
            setBusy('enhance');
            try {
              await api('POST', '/api/audio/enhance', {project: project.id, agent: 'you', strength});
              setLoud(await api('GET', `/api/loudness?project=${project.id}`));
            } finally {
              setBusy('');
            }
          }}
        >
          {busy === 'enhance' ? 'Cleaning…' : '🎙 Enhance voice'}
        </button>
        {enhanced && <button onClick={() => api('POST', '/api/audio/enhance', {project: project.id, agent: 'you', off: true})}>Original audio</button>}
      </div>
      <p className="muted small">Denoise · de-ess · compressor · presence EQ · level to −16 LUFS.</p>
      {loud && (
        <div className="meters">
          {loud.voice.map((v: any) => (
            <Meter key={v.asset} label={`🎙 ${v.asset}${v.enhanced ? ' (enhanced)' : ''}`} lufs={v.lufs} />
          ))}
          {loud.music.map((m: any, i: number) => (
            <Meter key={i} label={`${m.lane === 'sfx' ? '💥' : '♪'} ${m.asset} ×${m.volume}`} lufs={m.lufs === null ? null : m.lufs + 20 * Math.log10(Math.max(0.01, m.volume))} />
          ))}
          <p className="muted small">Export target −14 LUFS. Keep music 15–20 dB below the voice.</p>
        </div>
      )}

      </div>
      <h4>Sound effects</h4>
      <div className="sfx-list">
        {lib.sfx
          .filter((s) => s.category === 'sfx')
          .map((s) => (
            <SoundRow key={s.id} id={s.id} name={s.name} onAdd={() => api('POST', '/api/sfx/add', {project: project.id, id: s.id, start: time, agent: 'you'})} addLabel={`+ @ ${fmt(time).slice(0, 5)}`} />
          ))}
      </div>
      <h4>Music</h4>
      <div className="sfx-list">
        {lib.sfx
          .filter((s) => s.category === 'music')
          .map((s) => (
            <SoundRow key={s.id} id={s.id} name={s.name} onAdd={() => api('POST', '/api/sfx/add', {project: project.id, id: s.id, start: 0, agent: 'you'})} addLabel="+ under video" />
          ))}
      </div>
      <p className="muted small">Your own music, sound effects and Lottie (.json from After Effects / LottieFiles) can be imported in the media pool.</p>
    </div>
  );
}

function SoundRow({id, name, onAdd, addLabel}: {id: string; name: string; onAdd: () => void; addLabel: string}) {
  return (
    <div className="row sfx">
      <button title="Preview" onClick={() => new Audio(`/library/sfx/${id}.wav`).play()}>
        ▶
      </button>
      <span className="grow">{name}</span>
      <button onClick={onAdd}>{addLabel}</button>
    </div>
  );
}

function Meter({label, lufs}: {label: string; lufs: number | null}) {
  const pct = lufs === null ? 0 : Math.max(0, Math.min(1, (lufs + 40) / 34)); // -40 … -6 LUFS
  const color = lufs === null ? '#555' : lufs > -10 ? '#ef4444' : lufs > -20 ? '#22c55e' : '#eab308';
  return (
    <div className="meter">
      <div className="meter-label">
        <span>{label}</span>
        <span>{lufs === null ? '—' : `${lufs.toFixed(1)} LUFS`}</span>
      </div>
      <div className="meter-bar">
        <div style={{width: `${pct * 100}%`, background: color}} />
      </div>
    </div>
  );
}
