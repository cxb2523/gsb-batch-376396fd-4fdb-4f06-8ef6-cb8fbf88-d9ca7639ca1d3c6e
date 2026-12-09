// Motion-graphics overlays: annotation shapes for the board, counters, progress bar,
// subscribe button, Lottie (After Effects / Bodymovin) animations and kinetic typography.
import React, {useEffect, useState} from 'react';
import {GLASS_BLUR, HIGHLIGHT_ALPHA} from '../shared/looks';
import {AbsoluteFill, Easing, continueRender, delayRender, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {Lottie, type LottieAnimationData} from '@remotion/lottie';
import {Briefcase, User, Users, BookOpen, Heart, Star, Rocket, Mic, Camera, Globe, TrendingUp, Sparkles, Target, Lightbulb, Play, MessageCircle, Send, Home, GraduationCap, Building2, Wrench} from 'lucide-react';
import type {Asset, Brand, Overlay} from '../shared/types';
import {fontStack} from './fonts';

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;

function useT() {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  return {frame, fps, t: frame / fps, width, height, u: Math.min(width, height) / 1080};
}
const fadeOut = (t: number, dur: number) => interpolate(t, [dur - 0.25, dur], [1, 0], clamp);

/** Hand-drawn style annotations that draw themselves on: arrow, circle, underline, box, highlighter, tick, cross. */
export const Shape: React.FC<{o: Overlay}> = ({o}) => {
  const {t, width, height, u} = useT();
  const dur = o.end - o.start;
  const draw = interpolate(t, [0, 0.6], [0, 1], {...clamp, easing: Easing.out(Easing.cubic)});
  const W = (o.w ?? 0.25) * width;
  const H = (o.h ?? 0.12) * height;
  const sw = (o.stroke ?? 8) * u;
  const color = o.color ?? '#ff3b3b';
  const kind = o.shape ?? 'circle';
  const dash = (len: number) => ({strokeDasharray: len, strokeDashoffset: len * (1 - draw)});
  let el: React.ReactNode = null;
  if (kind === 'circle') {
    const len = Math.PI * (W + H);
    el = <ellipse cx={W / 2} cy={H / 2} rx={W / 2 - sw} ry={H / 2 - sw} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" transform={`rotate(-8 ${W / 2} ${H / 2})`} style={dash(len)} />;
  } else if (kind === 'box') {
    const len = 2 * (W + H);
    el = <rect x={sw} y={sw} width={W - 2 * sw} height={H - 2 * sw} rx={sw * 2} fill="none" stroke={color} strokeWidth={sw} style={dash(len)} />;
  } else if (kind === 'underline') {
    const len = W * 1.1;
    el = <path d={`M ${sw} ${H * 0.6} Q ${W * 0.5} ${H * 0.2} ${W - sw} ${H * 0.55}`} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" style={dash(len)} />;
  } else if (kind === 'highlight') {
    el = <rect x={0} y={H * 0.15} width={W * draw} height={H * 0.7} rx={H * 0.1} fill={o.color ?? '#ffe94d'} opacity={HIGHLIGHT_ALPHA} style={{mixBlendMode: 'multiply'}} />;
  } else if (kind === 'arrow') {
    const len = W + H;
    const head = Math.min(W, H) * 0.35 + sw * 2;
    el = (
      <g fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round">
        <path d={`M ${sw} ${H - sw} Q ${W * 0.2} ${H * 0.2} ${W - sw} ${sw}`} style={dash(len)} />
        {draw > 0.85 && <path d={`M ${W - sw - head} ${sw + head * 0.15} L ${W - sw} ${sw} L ${W - sw - head * 0.3} ${sw + head}`} />}
      </g>
    );
  } else if (kind === 'check') {
    const len = W + H;
    el = <path d={`M ${W * 0.1} ${H * 0.55} L ${W * 0.4} ${H * 0.85} L ${W * 0.9} ${H * 0.15}`} fill="none" stroke={o.color ?? '#22c55e'} strokeWidth={sw * 1.4} strokeLinecap="round" strokeLinejoin="round" style={dash(len)} />;
  } else if (kind === 'cross') {
    const len = W + H;
    el = (
      <g stroke={o.color ?? '#ef4444'} strokeWidth={sw * 1.4} strokeLinecap="round">
        <path d={`M ${W * 0.15} ${H * 0.15} L ${W * 0.85} ${H * 0.85}`} style={dash(len)} />
        <path d={`M ${W * 0.85} ${H * 0.15} L ${W * 0.15} ${H * 0.85}`} style={dash(len)} />
      </g>
    );
  }
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <svg width={W} height={H} style={{position: 'absolute', left: (o.x ?? 0.5) * width - W / 2, top: (o.y ?? 0.5) * height - H / 2, overflow: 'visible', transform: `rotate(${o.rotation ?? 0}deg)`, filter: 'drop-shadow(0 2px 6px rgba(0,0,0,.35))'}}>
        {el}
      </svg>
    </AbsoluteFill>
  );
};

export const ProgressBar: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {t, u} = useT();
  const dur = o.end - o.start;
  const top = (o.y ?? 1) < 0.5;
  return (
    <AbsoluteFill>
      <div style={{position: 'absolute', left: 0, right: 0, [top ? 'top' : 'bottom']: 0, height: (o.size ?? 10) * u, background: 'rgba(255,255,255,.18)'}}>
        <div style={{height: '100%', width: `${Math.min(1, t / dur) * 100}%`, background: o.color ?? brand.secondary}} />
      </div>
    </AbsoluteFill>
  );
};

const toBn = (s: string) => s.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]);

export const Counter: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {t, u} = useT();
  const dur = o.end - o.start;
  const v = interpolate(t, [0, Math.min(1.6, dur * 0.7)], [o.from ?? 0, o.to ?? 100], {...clamp, easing: Easing.out(Easing.cubic)});
  const isInt = Number.isInteger(o.to ?? 100) && Number.isInteger(o.from ?? 0);
  let num = isInt ? Math.round(v).toLocaleString('en-US') : v.toFixed(1);
  if (/[ঀ-৿]/.test((o.prefix ?? '') + (o.suffix ?? '') + (o.text ?? ''))) num = toBn(num);
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.4) * 100}%`, transform: 'translate(-50%,-50%)', textAlign: 'center', fontFamily: fontStack(o.font ?? brand.font), color: o.color ?? brand.text, textShadow: '0 6px 24px rgba(0,0,0,.6)'}}>
        <div style={{fontSize: (o.size ?? 140) * u, fontWeight: 900, lineHeight: 1}}>
          {o.prefix}
          {num}
          {o.suffix}
        </div>
        {o.text && <div style={{fontSize: (o.size ?? 140) * u * 0.32, fontWeight: 700, color: brand.secondary, marginTop: 10 * u}}>{o.text}</div>}
      </div>
    </AbsoluteFill>
  );
};

/** Animated subscribe button: pops in, a cursor clicks it, it turns grey. */
export const Subscribe: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const pop = spring({frame, fps, config: {damping: 12}});
  const clickAt = Math.min(1.2, dur * 0.5);
  const clicked = t > clickAt;
  const press = clicked && t < clickAt + 0.15 ? 0.92 : 1;
  const cursorK = interpolate(t, [0.4, clickAt], [0, 1], {...clamp, easing: Easing.inOut(Easing.cubic)});
  const label = clicked ? (o.subtitle ?? 'সাবস্ক্রাইবড ✓') : (o.text ?? 'সাবস্ক্রাইব করুন');
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.82) * 100}%`, transform: `translate(-50%,-50%) scale(${pop * press})`}}>
        <div style={{background: clicked ? '#3a3a3a' : (o.color ?? '#e62117'), color: '#fff', fontFamily: fontStack(brand.font), fontWeight: 800, fontSize: (o.size ?? 44) * u, padding: `${16 * u}px ${40 * u}px`, borderRadius: 999, boxShadow: '0 10px 30px rgba(0,0,0,.45)', whiteSpace: 'nowrap'}}>
          {clicked ? '' : '▶ '}
          {label}
        </div>
        <svg width={44 * u} height={50 * u} viewBox="0 0 18 20" style={{position: 'absolute', left: `${40 + (1 - cursorK) * 60}%`, top: `${55 + (1 - cursorK) * 120}%`, opacity: t > 0.3 && t < clickAt + 0.8 ? 1 : 0}}>
          <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill="#fff" stroke="#000" strokeWidth="1.2" />
        </svg>
      </div>
    </AbsoluteFill>
  );
};

/** Lottie JSON animation (exported from After Effects with Bodymovin, or from LottieFiles). */
export const LottieOverlay: React.FC<{o: Overlay; asset?: Asset; mediaBase: string}> = ({o, asset, mediaBase}) => {
  const {width} = useVideoConfig();
  const [data, setData] = useState<LottieAnimationData | null>(null);
  const [handle] = useState(() => delayRender('Loading Lottie'));
  useEffect(() => {
    if (!asset) {
      continueRender(handle);
      return;
    }
    fetch(`${mediaBase}/${asset.id}`)
      .then((r) => r.json())
      .then(setData)
      .catch((e) => console.warn('lottie', e))
      .finally(() => continueRender(handle));
  }, [asset, mediaBase, handle]);
  if (!data) return null;
  const w = (o.w ?? 0.4) * width;
  return (
    <AbsoluteFill>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.5) * 100}%`, width: w, transform: `translate(-50%,-50%) rotate(${o.rotation ?? 0}deg)`}}>
        <Lottie animationData={data} loop style={{width: '100%'}} />
      </div>
    </AbsoluteFill>
  );
};

/**
 * Kinetic typography: lines stack up word by word with springy pops and alternating
 * sizes/colours ("SCREEN / recordings / appear"). Wrap a word in *stars* to accent it.
 * Use "\n" to force line breaks, otherwise ~2 words per line.
 */
export const Kinetic: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const raw = o.text ?? '';
  const lines = raw.includes('\n')
    ? raw.split('\n').map((l) => l.split(/\s+/).filter(Boolean))
    : raw
        .split(/\s+/)
        .filter(Boolean)
        .reduce<string[][]>((acc, w, i) => (i % 2 === 0 ? [...acc, [w]] : (acc[acc.length - 1].push(w), acc)), []);
  const step = 0.16;
  let idx = 0;
  const size = (o.size ?? 110) * u;
  const bn = /[\u0980-\u09FF]/.test(raw); // Bangla needs room for matras / juktakkhor between lines
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.45) * 100}%`, transform: `translate(-50%,-50%) rotate(${o.rotation ?? -3}deg)`, fontFamily: fontStack(o.font ?? 'Anton'), textAlign: 'center', lineHeight: bn ? 1.32 : 0.95}}>
        {lines.map((ln, li) => (
          <div key={li} style={{fontSize: size * (li % 2 === 0 ? 1 : bn ? 0.74 : 0.62), whiteSpace: 'nowrap'}}>
            {ln.map((w) => {
              const i = idx++;
              const accent = /^\*.*\*$/.test(w);
              const s = spring({frame: frame - Math.round(i * step * fps), fps, config: {damping: 10, stiffness: 180}});
              return (
                <span key={i} style={{display: 'inline-block', margin: `0 ${0.12 * size}px`, transform: `translateY(${(1 - s) * 60 * u}px) scale(${0.4 + 0.6 * s})`, opacity: Math.min(1, s * 1.5), color: accent ? brand.secondary : li % 2 === 1 ? (o.color ?? '#d8ff3a') : brand.text, textTransform: li % 2 === 0 ? 'uppercase' : 'none', textShadow: '0 8px 30px rgba(0,0,0,.55)', WebkitTextStroke: `${5 * u}px #000`, paintOrder: 'stroke fill', fontWeight: 800}}>
                  {accent ? w.slice(1, -1) : w}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};


/** Glass stat card: big number counting up + label (pro UI quick GFX, 2026-11-14). size = scale in % (100 = default). */
export const StatCard: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const pop = spring({frame, fps, config: {damping: 14, stiffness: 160}});
  const v = interpolate(t, [0.15, Math.min(1.4, dur * 0.6)], [o.from ?? 0, o.to ?? 100], {...clamp, easing: Easing.out(Easing.cubic)});
  const isInt = Number.isInteger(o.to ?? 100) && Number.isInteger(o.from ?? 0);
  let num = isInt ? Math.round(v).toLocaleString('en-US') : v.toFixed(1);
  if (/[ঀ-৿]/.test((o.prefix ?? '') + (o.suffix ?? '') + (o.text ?? ''))) num = toBn(num);
  const accent = o.color ?? brand.secondary;
  const s = ((o.size ?? 100) / 100) * u;
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div
        style={{
          position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.63) * 100}%`,
          transform: `translate(-50%,-50%) rotate(${o.rotation ?? 0}deg) translateY(${(1 - pop) * 50 * u}px) scale(${0.85 + 0.15 * pop})`, opacity: Math.min(1, pop * 1.4),
          background: 'linear-gradient(160deg, rgba(255,255,255,.18), rgba(255,255,255,.05))', border: `${2 * u}px solid rgba(255,255,255,.22)`,
          borderRadius: 40 * s, padding: `${34 * s}px ${60 * s}px`, backdropFilter: `blur(${GLASS_BLUR * u}px)`, boxShadow: '0 30px 80px rgba(0,0,0,.45)',
          textAlign: 'center', minWidth: 440 * s, fontFamily: fontStack(o.font ?? brand.font),
        }}
      >
        <div style={{fontSize: 156 * s, fontWeight: 900, lineHeight: 1.1, color: accent, textShadow: `0 0 44px ${accent}66`, whiteSpace: 'nowrap'}}>
          {o.prefix}
          {num}
          {o.suffix}
        </div>
        {o.text && <div style={{fontSize: 46 * s, fontWeight: 800, color: brand.text, marginTop: 14 * s}}>{o.text}</div>}
        {o.subtitle && <div style={{fontSize: 30 * s, color: 'rgba(255,255,255,.72)', marginTop: 6 * s}}>{o.subtitle}</div>}
      </div>
    </AbsoluteFill>
  );
};

/** Social comment bubble: avatar + @name + the comment typing in word by word + a heart pop. */
export const CommentBubble: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const pop = spring({frame, fps, config: {damping: 12, stiffness: 170}});
  const s = ((o.size ?? 100) / 100) * u;
  const words = (o.text ?? 'এই ভিডিওটা দারুণ! 🔥').split(/\s+/).filter(Boolean);
  const shown = Math.floor(interpolate(t, [0.3, 0.3 + words.length * 0.12], [0, words.length], clamp));
  const doneAt = 0.3 + words.length * 0.12 + 0.15;
  const heart = spring({frame: frame - Math.round(doneAt * fps), fps, config: {damping: 8, stiffness: 220}});
  const name = o.subtitle ?? '@viewer';
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div
        style={{
          position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.62) * 100}%`,
          transform: `translate(-50%,-50%) rotate(${o.rotation ?? -2}deg) scale(${0.6 + 0.4 * pop})`, opacity: Math.min(1, pop * 1.5),
          display: 'flex', gap: 22 * s, alignItems: 'flex-start', background: '#fff', color: '#111', borderRadius: 34 * s,
          padding: `${26 * s}px ${34 * s}px`, boxShadow: '0 24px 70px rgba(0,0,0,.45)', maxWidth: 820 * s, fontFamily: fontStack(o.font ?? brand.font),
        }}
      >
        <div style={{flex: 'none', width: 78 * s, height: 78 * s, borderRadius: '50%', background: `linear-gradient(135deg, ${brand.primary}, ${brand.secondary})`, display: 'grid', placeItems: 'center', color: '#fff', fontWeight: 900, fontSize: 38 * s}}>
          {name.replace('@', '').slice(0, 1).toUpperCase()}
        </div>
        <div style={{minWidth: 0}}>
          <div style={{fontSize: 30 * s, fontWeight: 800, color: '#555'}}>{name}</div>
          <div style={{fontSize: 44 * s, fontWeight: 700, lineHeight: 1.25, marginTop: 4 * s}}>{words.slice(0, Math.max(1, shown)).join(' ')}</div>
        </div>
        <div style={{flex: 'none', alignSelf: 'flex-end', fontSize: 44 * s, color: '#ff2d55', transform: `scale(${heart})`}}>♥</div>
      </div>
    </AbsoluteFill>
  );
};

/* ===================== premium motion graphics (2026-11-14): post, icons, network, growth ===================== */
const ICONS: Record<string, React.FC<{size?: number; color?: string; strokeWidth?: number}>> = {
  briefcase: Briefcase, user: User, book: BookOpen, users: Users, heart: Heart, star: Star, rocket: Rocket, mic: Mic,
  camera: Camera, globe: Globe, trending: TrendingUp, sparkles: Sparkles, target: Target, lightbulb: Lightbulb, play: Play,
  home: Home, graduation: GraduationCap, building: Building2, tools: Wrench,
};

/** Social post mockup (own design): avatar + handle, media panel, like counter that climbs, heart pops. */
export const PostCard: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const s = ((o.size ?? 100) / 100) * u;
  const pop = spring({frame, fps, config: {damping: 13, stiffness: 150}});
  const likes = Math.round(interpolate(t, [0.3, Math.min(dur - 0.3, 2.2)], [o.from ?? 120, o.to ?? 12400], {...clamp, easing: Easing.out(Easing.cubic)}));
  const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 1 : 2).replace(/\.0+$/, '')}K` : String(n));
  const beat = 1 + 0.18 * Math.max(0, Math.sin(t * 9)) * interpolate(t, [0.3, 2.2], [1, 0], clamp);
  const acc = o.color ?? brand.secondary;
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.58) * 100}%`, width: 600 * s,
        transform: `translate(-50%,-50%) rotate(${(o.rotation ?? -3) * pop}deg) translateY(${(1 - pop) * 90 * u}px) scale(${0.8 + 0.2 * pop})`, opacity: Math.min(1, pop * 1.5),
        background: '#fff', borderRadius: 34 * s, overflow: 'hidden', boxShadow: '0 40px 90px rgba(0,0,0,.45)', fontFamily: fontStack(o.font ?? 'Inter'), color: '#111'}}>
        <div style={{display: 'flex', alignItems: 'center', gap: 16 * s, padding: `${20 * s}px ${24 * s}px`}}>
          <div style={{width: 62 * s, height: 62 * s, borderRadius: '50%', background: `conic-gradient(${acc}, ${brand.primary}, ${acc})`, padding: 4 * s}}>
            <div style={{width: '100%', height: '100%', borderRadius: '50%', background: '#f1f1f1', display: 'grid', placeItems: 'center'}}><User size={30 * s} color="#555" /></div>
          </div>
          <div style={{fontWeight: 800, fontSize: 28 * s}}>{o.subtitle ?? '@yourstory'}</div>
        </div>
        <div style={{height: 330 * s, background: `linear-gradient(135deg, ${acc}, ${brand.primary})`, display: 'grid', placeItems: 'center', position: 'relative'}}>
          <div style={{color: '#fff', fontWeight: 900, fontSize: 64 * s, textAlign: 'center', lineHeight: 1.05, padding: `0 ${30 * s}px`, textShadow: '0 6px 24px rgba(0,0,0,.25)'}}>{o.text ?? 'YOUR PLATFORM'}</div>
          <div style={{position: 'absolute', right: 24 * s, bottom: 20 * s, transform: `scale(${beat})`}}><Heart size={70 * s} color="#fff" fill="#ff2d55" /></div>
        </div>
        <div style={{display: 'flex', alignItems: 'center', gap: 22 * s, padding: `${18 * s}px ${24 * s}px`}}>
          <Heart size={36 * s} color="#ff2d55" fill="#ff2d55" style={{transform: `scale(${beat})`}} />
          <MessageCircle size={36 * s} color="#111" />
          <Send size={34 * s} color="#111" />
          <div style={{marginLeft: 'auto', fontWeight: 900, fontSize: 32 * s, fontVariantNumeric: 'tabular-nums'}}>{fmtK(likes)} likes</div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

/** Glowing icon badges that pop one by one, synced with words (items[].at seconds). */
export const IconRow: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const s = ((o.size ?? 100) / 100) * u;
  const items = o.items?.length ? o.items : [{label: 'one'}, {label: 'two'}, {label: 'three'}];
  const acc = o.color ?? brand.secondary;
  const active = items.reduce((a, it, i) => (t >= (it.at ?? i * 0.8) ? i : a), -1);
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.6) * 100}%`, transform: 'translate(-50%,-50%)', display: 'flex', gap: 34 * s, alignItems: 'flex-start'}}>
        {items.map((it, i) => {
          const at = it.at ?? i * 0.8;
          const p = spring({frame: frame - Math.round(at * fps), fps, config: {damping: 11, stiffness: 190}});
          const Ic = ICONS[it.icon ?? 'sparkles'] ?? Sparkles;
          const on = i === active;
          return (
            <div key={i} style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 * s, opacity: Math.min(1, p * 1.6), transform: `translateY(${(1 - p) * 60 * u}px) scale(${(0.5 + 0.5 * p) * (on ? 1.08 : 0.94)})`}}>
              <div style={{width: 150 * s, height: 150 * s, borderRadius: '50%', display: 'grid', placeItems: 'center',
                background: 'radial-gradient(circle at 35% 30%, rgba(255,255,255,.22), rgba(20,20,24,.78) 70%)', border: `${3 * s}px solid ${on ? acc : 'rgba(255,255,255,.35)'}`,
                boxShadow: on ? `0 0 ${40 * s}px ${acc}, inset 0 0 ${24 * s}px ${acc}55` : '0 12px 30px rgba(0,0,0,.4)', backdropFilter: 'blur(10px)'}}>
                <Ic size={70 * s} color={on ? acc : '#fff'} strokeWidth={1.8} />
              </div>
              <div style={{fontFamily: fontStack(o.font ?? 'Anton'), fontSize: 46 * s, color: on ? acc : '#fff', textTransform: 'uppercase', letterSpacing: 1, textShadow: '0 6px 20px rgba(0,0,0,.6)'}}>{it.label}</div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

/** Community "orbit" scene: the speaker stays visible inside a glowing ring (x,y = ring centre, put it on the face),
    the rest of the frame darkens, person nodes fly out on orbits with connection lines, title below. */
export const Network: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, width, height, u} = useT();
  const dur = o.end - o.start;
  const acc = o.color ?? brand.secondary;
  const inA = interpolate(t, [0, 0.3], [0, 1], clamp);
  const cx = width * (o.x ?? 0.5), cy = height * (o.y ?? 0.32);
  const ring = Math.min(width, height) * 0.2 * ((o.size ?? 100) / 100) * spring({frame, fps, config: {damping: 15, stiffness: 120}});
  const n = 7;
  const R = Math.min(width, height) * 0.4;
  const rot = t * 0.35;
  const nodes = Array.from({length: n}, (_, i) => {
    const p = spring({frame: frame - 5 - i * 3, fps, config: {damping: 14, stiffness: 120}});
    const a = (i / n) * Math.PI * 2 + rot;
    const rr = (ring + (R - ring) * (i % 2 ? 0.7 : 1)) * p;
    return {x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, p};
  });
  const title = spring({frame: frame - 10, fps, config: {damping: 12}});
  return (
    <AbsoluteFill style={{opacity: inA * fadeOut(t, dur)}}>
      <AbsoluteFill style={{background: `radial-gradient(circle at ${cx}px ${cy}px, rgba(0,0,0,0) ${ring}px, rgba(10,7,4,.78) ${ring + 2}px, rgba(6,4,2,.94) ${ring + R}px)`}} />
      <svg width={width} height={height} style={{position: 'absolute', inset: 0}}>
        {[1.35, 1.75, 2.1].map((k, i) => (
          <circle key={i} cx={cx} cy={cy} r={ring * k} fill="none" stroke={acc} strokeOpacity={0.3 - i * 0.07} strokeWidth={2 * u} strokeDasharray={`${6 * u} ${10 * u}`} />
        ))}
        {nodes.map((nd, i) => {
          const a = Math.atan2(nd.y - cy, nd.x - cx);
          return <line key={i} x1={cx + Math.cos(a) * ring} y1={cy + Math.sin(a) * ring} x2={nd.x} y2={nd.y} stroke={acc} strokeWidth={3 * u} strokeOpacity={0.75 * nd.p} />;
        })}
        <circle cx={cx} cy={cy} r={ring} fill="none" stroke={acc} strokeWidth={6 * u} style={{filter: `drop-shadow(0 0 ${14 * u}px ${acc})`}} />
      </svg>
      {nodes.map((nd, i) => (
        <div key={i} style={{position: 'absolute', left: nd.x, top: nd.y, transform: `translate(-50%,-50%) scale(${nd.p})`, width: 84 * u, height: 84 * u, borderRadius: '50%',
          background: 'radial-gradient(circle at 35% 30%, #fff, #e9e1d8)', border: `${4 * u}px solid ${acc}`, boxShadow: `0 0 ${24 * u}px ${acc}`, display: 'grid', placeItems: 'center'}}>
          <User size={42 * u} color="#3a2a1a" />
        </div>
      ))}
      <div style={{position: 'absolute', left: 0, right: 0, top: height * (o.y !== undefined ? Math.min(0.66, o.y + 0.36) : 0.66), textAlign: 'center', transform: `translateY(${(1 - title) * 40 * u}px)`, opacity: title}}>
        {o.subtitle ? <div style={{fontFamily: fontStack('Inter'), fontStyle: 'italic', fontWeight: 600, color: '#fff', fontSize: 44 * u}}>{o.subtitle}</div> : null}
        <div style={{display: 'inline-flex', alignItems: 'center', gap: 18 * u, fontFamily: fontStack(o.font ?? 'Anton'), color: acc, fontSize: 112 * u, letterSpacing: 2, textShadow: `0 0 ${30 * u}px ${acc}88`}}>
          <Users size={92 * u} color={acc} strokeWidth={2.2} /> {(o.text ?? 'COMMUNITY').toUpperCase()}
        </div>
      </div>
    </AbsoluteFill>
  );
};

/** Growth chart on a glass panel: area + line draw upward, arrow head, label. */
export const Growth: React.FC<{o: Overlay; brand: Brand}> = ({o, brand}) => {
  const {frame, fps, t, u} = useT();
  const dur = o.end - o.start;
  const s = ((o.size ?? 100) / 100) * u;
  const acc = o.color ?? brand.secondary;
  const pop = spring({frame, fps, config: {damping: 14}});
  const k = interpolate(t, [0.2, Math.min(1.6, dur * 0.7)], [0, 1], {...clamp, easing: Easing.inOut(Easing.cubic)});
  const W = 560, H = 300;
  const pts = [[0, 270], [80, 240], [150, 255], [230, 190], [300, 205], [380, 130], [450, 140], [540, 40]] as const;
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
  const len = 900;
  const tip = pts[pts.length - 1];
  return (
    <AbsoluteFill style={{opacity: fadeOut(t, dur)}}>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.6) * 100}%`, transform: `translate(-50%,-50%) scale(${0.85 + 0.15 * pop})`, opacity: Math.min(1, pop * 1.5),
        width: (W + 60) * s, padding: 30 * s, borderRadius: 34 * s, background: 'linear-gradient(160deg, rgba(20,16,12,.72), rgba(20,16,12,.5))', border: `${2 * u}px solid rgba(255,255,255,.18)`, backdropFilter: `blur(${GLASS_BLUR * u}px)`, boxShadow: '0 30px 80px rgba(0,0,0,.45)'}}>
        <div style={{display: 'flex', alignItems: 'center', gap: 12 * s, fontFamily: fontStack(o.font ?? 'Anton'), color: '#fff', fontSize: 50 * s, letterSpacing: 1, marginBottom: 12 * s, textTransform: 'uppercase'}}>
          <TrendingUp size={52 * s} color={acc} /> {o.text ?? 'Opportunities'}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} width={W * s} height={H * s}>
          <defs>
            <linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={acc} stopOpacity="0.55" /><stop offset="100%" stopColor={acc} stopOpacity="0" /></linearGradient>
            <clipPath id="gClip"><rect x="0" y="0" width={W * k} height={H} /></clipPath>
          </defs>
          {[60, 140, 220].map((y) => <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="#fff" strokeOpacity="0.08" />)}
          <path d={`${d} L${W},${H} L0,${H} Z`} fill="url(#gArea)" clipPath="url(#gClip)" />
          <path d={d} fill="none" stroke={acc} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={len} strokeDashoffset={len * (1 - k)} style={{filter: `drop-shadow(0 0 10px ${acc})`}} />
          <circle cx={tip[0]} cy={tip[1]} r={16 * k} fill="#fff" stroke={acc} strokeWidth="6" />
        </svg>
      </div>
    </AbsoluteFill>
  );
};
