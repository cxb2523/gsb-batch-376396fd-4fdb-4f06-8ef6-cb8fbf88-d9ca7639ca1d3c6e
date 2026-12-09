// Bottom status bar (pro UI, 2026-11-14): connection, live agents, edit count, ops/s, format, machine load.
import React, {useEffect, useState} from 'react';
import {Activity as Pulse, Bot, Cpu, MemoryStick, Wifi, WifiOff, Film, History} from 'lucide-react';
import {useStore} from './store';

export function StatusBar() {
  const connected = useStore((s) => s.connected);
  const project = useStore((s) => s.project)!;
  const activity = useStore((s) => s.activity);
  const cursors = useStore((s) => s.cursors);
  const [sys, setSys] = useState<{cpu: number; ramUsedGB: number; ramTotalGB: number} | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      fetch('/api/sys').then((r) => r.json()).then(setSys).catch(() => setSys(null));
    };
    tick();
    const id = setInterval(tick, 3000);
    return () => clearInterval(id);
  }, []);
  const live = Object.values(cursors).filter((c) => now - c.ts < 60000).length;
  const recent = activity.filter((a) => now - a.ts < 10000).length;
  return (
    <div className="statusbar">
      <span className={connected ? 'ok' : 'bad'}>{connected ? <Wifi size={12} /> : <WifiOff size={12} />} {connected ? 'connected' : 'offline'}</span>
      <span><Bot size={12} /> {live} agents</span>
      <span><History size={12} /> {activity.length} edits</span>
      <span><Pulse size={12} /> {(recent / 10).toFixed(1)} ops/s</span>
      <span><Film size={12} /> {project.width}×{project.height} · {project.fps}fps</span>
      <span className="grow" />
      {sys ? (
        <>
          <span><Cpu size={12} /> CPU {sys.cpu}%</span>
          <span><MemoryStick size={12} /> RAM {sys.ramUsedGB} / {sys.ramTotalGB} GB</span>
        </>
      ) : null}
      <span className="muted">preview 1/2 res · autosaved</span>
    </div>
  );
}
