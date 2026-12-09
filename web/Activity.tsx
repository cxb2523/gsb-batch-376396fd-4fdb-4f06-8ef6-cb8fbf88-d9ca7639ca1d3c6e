import React, {useEffect, useRef} from 'react';
import {agentColor, fmt} from '../shared/timeline';
import {useStore} from './store';
import {seek} from './player';
import {ChangeRow} from './ReviewNotes';

/** "Swarm activity": a live feed of every edit, coloured per agent. */
export function Activity() {
  const activity = useStore((s) => s.activity);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({top: ref.current.scrollHeight});
  }, [activity.length]);
  const recent = activity.filter((a) => a.kind !== 'look' && Date.now() - a.ts < 10000).length;
  return (
    <div className="activity">
      <div className="pool-head">
        <span>SWARM ACTIVITY</span>
        <span className="ops">{(recent / 10).toFixed(1)} ops/s</span>
      </div>
      <SwarmBars />
      <div className="feed" ref={ref}>
        {activity.length === 0 && <p className="muted small">Edits by you and by Claude's agents appear here.</p>}
        {activity.map((a) => (
          <div key={a.id} className={`act ${a.kind === 'look' ? 'note-only' : ''}`} onClick={() => a.at && seek(a.at.time)}>
            <span className="muted">{new Date(a.ts).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false})}</span>
            <span className="who" style={{color: agentColor(a.agent)}}>{a.agent}</span>
            <span className="what">{a.text}</span>
            {a.at && <span className="muted">{fmt(a.at.time)}</span>}
            {a.details?.length ? <div className="details">{a.details.slice(0, 6).map((c, i) => <ChangeRow key={i} c={c} />)}</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Per-agent edit counts as coloured bars (who has done how much). */
function SwarmBars() {
  const activity = useStore((s) => s.activity);
  const counts = new Map<string, number>();
  for (const a of activity) if (a.kind !== 'look') counts.set(a.agent, (counts.get(a.agent) ?? 0) + 1);
  const rows = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8);
  if (!rows.length) return null;
  const max = Math.max(...rows.map((r) => r[1]));
  return (
    <div className="swarm-bars">
      {rows.map(([agent, n]) => (
        <div key={agent} className="sb">
          <span style={{color: agentColor(agent)}}>{agent}</span>
          <div className="track"><div style={{width: `${(n / max) * 100}%`, background: agentColor(agent)}} /></div>
          <b>{n}</b>
        </div>
      ))}
    </div>
  );
}
