// Automatic quality check: finds the things that make an edit look or sound unprofessional.
import type {Project} from '../shared/types';
import {layoutSegments, placedCaptions, placedZooms, projectDuration, sourceToTimeline, fmt} from '../shared/timeline';
import * as media from './media';
import {needsFraming, reframes} from './reframe';

export interface QaIssue {
  severity: 'error' | 'warn' | 'info';
  time: number; // timeline seconds
  lane: string;
  kind: string;
  message: string;
  fix?: unknown; // a suggested op the agent/UI can apply
}

export async function runQa(p: Project, opts: {audio?: boolean} = {}): Promise<{issues: QaIssue[]; summary: string}> {
  const issues: QaIssue[] = [];
  const segs = layoutSegments(p);
  const caps = placedCaptions(p);
  const W = p.width;
  const H = p.height;

  // ---- cuts inside words (needs word timings) and flash cuts
  const wordsByAsset = new Map<string, {t0: number; t1: number; w: string}[]>();
  for (const c of p.captions) if (c.words?.length) wordsByAsset.set(c.assetId, [...(wordsByAsset.get(c.assetId) ?? []), ...c.words]);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const len = s.end - s.start;
    if (len < 0.4) issues.push({severity: 'warn', time: s.start, lane: 'main', kind: 'flash-cut', message: `very short clip (${len.toFixed(2)}s) – looks like a glitch`, fix: {type: 'delete_segment', id: s.id}});
    const words = wordsByAsset.get(s.assetId) ?? [];
    const next = segs[i + 1];
    const isCut = next && (next.assetId !== s.assetId || Math.abs(next.in - s.out) > 0.02);
    if (!isCut) continue;
    const m = 0.04;
    const outWord = words.find((w) => s.out > w.t0 + m && s.out < w.t1 - m);
    if (outWord) issues.push({severity: 'error', time: s.end, lane: 'main', kind: 'mid-word-cut', message: `cut inside the word “${outWord.w}” (clip ends mid-word)`, fix: {type: 'update_segment', id: s.id, patch: {out: outWord.t0}}});
    const inWord = (wordsByAsset.get(next.assetId) ?? []).find((w) => next.in > w.t0 + m && next.in < w.t1 - m);
    if (inWord) issues.push({severity: 'error', time: next.start, lane: 'main', kind: 'mid-word-cut', message: `next clip starts inside the word “${inWord.w}”`, fix: {type: 'update_segment', id: next.id, patch: {in: inWord.t1}}});
  }

  // ---- framing: a clip cropped to a different shape, still anchored at the centre
  // This is the one that makes an edit worthless without saying anything: cropping 16:9 to 9:16 keeps a third of
  // the width, and centred that is usually the wall behind the speaker. The export succeeds, and the reel is of a
  // curtain. Nothing else in the timeline looks at the picture, so nothing else can catch it.
  for (const s of segs) {
    const a = p.assets.find((x) => x.id === s.assetId);
    if (!a || a.kind !== 'video' || !reframes(p, a) || !needsFraming(s)) continue;
    const kept = Math.round((Math.min(p.width / p.height, (a.width ?? 16) / (a.height ?? 9)) / Math.max(p.width / p.height, (a.width ?? 16) / (a.height ?? 9))) * 100);
    issues.push({
      severity: 'warn',
      time: s.start,
      lane: 'main',
      kind: 'unframed-crop',
      message: `${a.name} is ${a.width}x${a.height} in a ${p.width}x${p.height} frame: about ${100 - kept}% of the picture is cropped away and nothing has been framed, so the subject may be outside the shot. Run auto_reframe, or set focusX/focusY yourself.`,
      fix: {type: 'auto_reframe', segmentId: s.id},
    });
  }

  // ---- captions: reading speed, length, gaps, overlap with lower thirds
  for (const c of caps) {
    const d = c.end - c.start;
    const chars = c.text.replace(/\s+/g, '').length;
    if (d < 0.6) issues.push({severity: 'warn', time: c.start, lane: 'caption', kind: 'caption-short', message: `caption on screen only ${d.toFixed(2)}s: “${c.text.slice(0, 30)}”`});
    else if (chars / d > 22) issues.push({severity: 'warn', time: c.start, lane: 'caption', kind: 'caption-fast', message: `caption too fast to read (${(chars / d).toFixed(0)} chars/s): “${c.text.slice(0, 30)}”`});
    const maxChars = W > H ? 48 : 28;
    if (c.text.length > maxChars) issues.push({severity: 'info', time: c.start, lane: 'caption', kind: 'caption-long', message: `long caption line (${c.text.length} chars) – may wrap to 3 lines`});
    if (/\s{2,}|^\s|\s$/.test(c.text) || /[a-z]{2,}[অ-হ]|[অ-হ][a-z]{2,}/i.test(c.text)) issues.push({severity: 'info', time: c.start, lane: 'caption', kind: 'caption-typo', message: `check spacing/typing: “${c.text.slice(0, 40)}”`});
  }
  if (p.captionStyle.enabled && caps.length) {
    const lowerY = p.captionStyle.y;
    for (const o of p.overlays.filter((x) => x.type === 'lowerThird' && W > H)) {
      if (lowerY > 0.78 && caps.some((c) => c.start < o.end && c.end > o.start)) issues.push({severity: 'warn', time: o.start, lane: 'overlay', kind: 'overlap', message: 'lower third and captions are on screen together near the bottom – move captions up or shift the lower third'});
    }
  }

  // ---- graphics on top of each other
  const textual = p.overlays.filter((o) => ['text', 'kinetic', 'counter', 'shape', 'subscribe', 'image', 'stat', 'comment', 'post', 'icons', 'growth'].includes(o.type));
  for (let i = 0; i < textual.length; i++)
    for (let j = i + 1; j < textual.length; j++) {
      const a = textual[i];
      const b = textual[j];
      if (a.start < b.end && b.start < a.end && Math.abs((a.x ?? 0.5) - (b.x ?? 0.5)) < 0.15 && Math.abs((a.y ?? 0.5) - (b.y ?? 0.5)) < 0.1)
        issues.push({severity: 'warn', time: Math.max(a.start, b.start), lane: 'overlay', kind: 'overlap', message: `${a.type} and ${b.type} overlap on screen`});
    }
  for (const o of p.overlays) {
    if (o.end - o.start < 0.8 && o.type !== 'shape') issues.push({severity: 'info', time: o.start, lane: 'overlay', kind: 'graphic-short', message: `${o.type} visible for only ${(o.end - o.start).toFixed(1)}s`});
    if (o.end > projectDuration(p) + 0.05 && o.type !== 'progress') issues.push({severity: 'info', time: o.start, lane: 'overlay', kind: 'past-end', message: `${o.type} runs past the end of the video`});
  }

  // ---- zooms: too short, too strong for the source resolution
  for (const z of placedZooms(p)) {
    const a = p.assets.find((x) => x.id === z.assetId);
    if (z.end - z.start < 1.5) issues.push({severity: 'warn', time: z.start, lane: 'zoom', kind: 'zoom-short', message: `zoom lasts only ${(z.end - z.start).toFixed(1)}s – feels jumpy`});
    if (a && a.height && (a.height / z.scale) < H * 0.8) issues.push({severity: 'warn', time: z.start, lane: 'zoom', kind: 'zoom-soft', message: `${z.scale.toFixed(1)}× zoom on ${a.height}p footage will look soft in ${H}p output (max ≈ ${(a.height / (H * 0.8)).toFixed(1)}×)`, fix: {type: 'update_zoom', id: z.id, patch: {scale: +Math.max(1, a.height / (H * 0.8)).toFixed(2)}}});
  }

  // ---- audio: leftover long pauses, levels
  if (opts.audio !== false) {
    const checked = new Set<string>();
    for (const s of segs) {
      const a = p.assets.find((x) => x.id === s.assetId);
      if (!a?.hasAudio || checked.has(a.id)) continue;
      checked.add(a.id);
      const sil = await media.detectSilences(a.cleanAudio ?? a.path, -38, 1.5);
      for (const r of sil) for (const t of sourceToTimeline(p, a.id, r.start, r.end)) if (t.end - t.start >= 1.5) issues.push({severity: 'info', time: t.start, lane: 'main', kind: 'pause', message: `${(t.end - t.start).toFixed(1)}s pause still in the edit (${fmt(t.start)})`, fix: {type: 'ripple_delete', start: +(t.start + 0.25).toFixed(2), end: +(t.end - 0.25).toFixed(2), reason: 'long pause'}});
      if (a.lufs === undefined) a.lufs = (await media.loudness(a.cleanAudio ?? a.path)) ?? undefined;
      if (a.lufs !== undefined && (a.lufs < -24 || a.lufs > -10)) issues.push({severity: 'warn', time: 0, lane: 'mix', kind: 'voice-level', message: `voice level ${a.lufs.toFixed(1)} LUFS – run Enhance voice (target −16)`});
      if (!a.cleanAudio) issues.push({severity: 'info', time: 0, lane: 'mix', kind: 'voice-raw', message: `voice not enhanced yet (${a.name})`});
    }
    const voice = p.assets.find((x) => x.id === segs[0]?.assetId)?.lufs;
    for (const c of p.audio.filter((x) => (x.lane ?? 'music') === 'music')) {
      const a = p.assets.find((x) => x.id === c.assetId);
      if (!a) continue;
      if (a.lufs === undefined) a.lufs = (await media.loudness(a.path)) ?? undefined;
      const eff = a.lufs === undefined ? undefined : a.lufs + 20 * Math.log10(Math.max(0.01, c.volume)) - (c.duck ? 6 : 0);
      if (eff !== undefined && voice !== undefined && eff > voice - 12) issues.push({severity: 'warn', time: c.start, lane: 'audio', kind: 'music-loud', message: `music only ${(voice - eff).toFixed(0)} dB under the voice – lower it (aim 15–20 dB)`, fix: {type: 'update_audio', id: c.id, patch: {volume: +(c.volume * Math.pow(10, (eff - (voice - 18)) / -20)).toFixed(2)}}});
    }
  }

  // ---- structure
  if (!segs.length) issues.push({severity: 'error', time: 0, lane: 'main', kind: 'empty', message: 'timeline is empty'});
  if (segs.length && segs[0].transition.type === 'none' && p.overlays.every((o) => o.start > 0.5)) issues.push({severity: 'info', time: 0, lane: 'main', kind: 'hard-start', message: 'video starts with a hard cut – consider a short fade-in or an intro title'});

  issues.sort((a, b) => a.time - b.time);
  const e = issues.filter((i) => i.severity === 'error').length;
  const w = issues.filter((i) => i.severity === 'warn').length;
  const summary = e === 0 && w === 0 ? `PASS – ${issues.length} notes` : `NEEDS FIX – ${e} errors, ${w} warnings, ${issues.length - e - w} notes`;
  return {issues, summary};
}
