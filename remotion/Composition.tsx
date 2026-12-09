import React, {useMemo} from 'react';
import {AbsoluteFill, Img, OffthreadVideo, Audio, Sequence, interpolate, spring, useCurrentFrame, useVideoConfig, Easing, random} from 'remotion';
import type {Asset, CaptionStyle, ColorGrade, Effect, Overlay, Project, Word} from '../shared/types';
import {capTlToSrc, layoutSegments, mergeGrade, placedCaptions, placedZooms, segLocalToSrc, speedOf, type PlacedCaption, type PlacedSegment} from '../shared/timeline';
import {GLASS_BLUR, leakGradientCss, leakIntensity, scanlinesCss} from '../shared/looks';
import {fontStack, loadFonts} from './fonts';
import {LutVideo} from './lut';
import {Shape, Counter, Subscribe, ProgressBar, LottieOverlay, Kinetic, StatCard, CommentBubble, PostCard, IconRow, Network, Growth} from './graphics';

loadFonts();

export interface StudioProps {
  project: Project;
  mediaBase: string; // e.g. "/media" in the editor, "<server URL>/media" when rendering
  /** 'overlays' renders only graphics on a transparent background (used by the fast ffmpeg export) */
  layer?: 'all' | 'overlays';
  [key: string]: unknown;
}

const src = (base: string, a: Asset) => `${base}/${a.id}`;
export const originOf = (mediaBase: string) => mediaBase.replace(/\/(media|preview)\/?$/, '');
const clamp01 = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;

export const StudioComposition: React.FC<StudioProps> = ({project, mediaBase, layer = 'all'}) => {
  const all = layer !== 'overlays';
  const {fps} = useVideoConfig();
  const segments = useMemo(() => layoutSegments(project), [project]);
  const zooms = useMemo(() => placedZooms(project), [project]);
  const captions = useMemo(() => placedCaptions(project), [project]);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);
  const frame = useCurrentFrame();
  const t = frame / fps;

  // ---- zoom: scale around a point, eased in and out
  let scale = 1;
  let origin = '50% 50%';
  for (const z of zooms) {
    if (t < z.start || t > z.end) continue;
    const ramp = Math.min(z.ease, (z.end - z.start) / 2);
    const k = ramp <= 0 ? 1 : Math.min(interpolate(t, [z.start, z.start + ramp], [0, 1], {...clamp01, easing: Easing.inOut(Easing.cubic)}), interpolate(t, [z.end - ramp, z.end], [1, 0], {...clamp01, easing: Easing.inOut(Easing.cubic)}));
    scale = 1 + (z.scale - 1) * k;
    origin = `${z.x * 100}% ${z.y * 100}%`;
    break;
  }

  const overlays = (types: Overlay['type'][]) => project.overlays.filter((o) => types.includes(o.type));

  return (
    <AbsoluteFill style={{background: all ? '#000' : 'transparent', overflow: 'hidden'}}>
      <svg width="0" height="0" style={{position: 'absolute'}}>
        <defs>
          <GradeFilter id="grade-project" g={project.color} />
          {segments.filter((s) => s.color).map((s) => (
            <GradeFilter key={s.id} id={`grade-${s.id}`} g={mergeGrade(project.color, s.color)} />
          ))}
          {segments.flatMap((s) => (s.effects ?? []).filter((e) => e.type === 'chromatic' || e.type === 'glow' || e.type === 'vhs').map((e) => <FxFilter key={e.id} id={`fx-${e.id}`} e={e} />))}
        </defs>
      </svg>

      <AbsoluteFill style={{transform: `scale(${scale})`, transformOrigin: origin}}>
        {all && segments.map((s, i) => {
          const a = assets.get(s.assetId);
          if (!a) return null;
          const from = Math.round(s.start * fps);
          // handles: keep showing this clip under the next clip's transition
          const next = segments[i + 1];
          const tail = next && next.transition.type !== 'none' && next.transition.type !== 'dip' ? next.transition.duration : 0;
          const dur = Math.max(1, Math.round((s.end + tail) * fps) - from);
          return (
            <Sequence key={s.id} from={from} durationInFrames={dur} layout="none">
              <SegmentView seg={s} asset={a} mediaBase={mediaBase} project={project} isFirst={i === 0} />
            </Sequence>
          );
        })}
      </AbsoluteFill>

      {overlays(['broll', 'image']).map((o) => (
        <OverlaySeq key={o.id} o={o} fps={fps}>
          <MediaOverlay o={o} asset={o.assetId ? assets.get(o.assetId) : undefined} mediaBase={mediaBase} />
        </OverlaySeq>
      ))}

      {all && project.color.vignette > 0 && <AbsoluteFill style={{background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(0,0,0,${project.color.vignette}) 100%)`}} />}

      {overlays(all ? ['shape', 'progress', 'counter', 'lottie', 'subscribe'] : ['shape', 'counter', 'lottie', 'subscribe']).map((o) => (
        <OverlaySeq key={o.id} o={o} fps={fps}>
          {o.type === 'shape' ? <Shape o={o} /> : o.type === 'progress' ? <ProgressBar o={o} brand={project.brand} /> : o.type === 'counter' ? <Counter o={o} brand={project.brand} /> : o.type === 'subscribe' ? <Subscribe o={o} brand={project.brand} /> : <LottieOverlay o={o} asset={o.assetId ? assets.get(o.assetId) : undefined} mediaBase={mediaBase} />}
        </OverlaySeq>
      ))}

      {overlays(['title', 'lowerThird', 'text', 'kinetic', 'stat', 'comment', 'post', 'icons', 'network', 'growth']).map((o) => (
        <OverlaySeq key={o.id} o={o} fps={fps}>
          {o.type === 'kinetic' ? <Kinetic o={o} brand={project.brand} /> : o.type === 'stat' ? <StatCard o={o} brand={project.brand} /> : o.type === 'comment' ? <CommentBubble o={o} brand={project.brand} /> : o.type === 'post' ? <PostCard o={o} brand={project.brand} /> : o.type === 'icons' ? <IconRow o={o} brand={project.brand} /> : o.type === 'network' ? <Network o={o} brand={project.brand} /> : o.type === 'growth' ? <Growth o={o} brand={project.brand} /> : <GraphicOverlay o={o} project={project} />}
        </OverlaySeq>
      ))}

      {all && project.captionStyle.enabled && <Captions captions={captions} style={project.captionStyle} t={t} fps={fps} />}

      {all && project.brand.logoAssetId && project.brand.logoCorner !== 'none' && assets.get(project.brand.logoAssetId) && <Logo asset={assets.get(project.brand.logoAssetId)!} corner={project.brand.logoCorner} mediaBase={mediaBase} />}

      {all && project.audio.map((c) => {
        const a = assets.get(c.assetId);
        if (!a) return null;
        const from = Math.round(c.start * fps);
        const len = c.out - c.in;
        return (
          <Sequence key={c.id} from={from} durationInFrames={Math.max(1, Math.round(len * fps))} layout="none">
            <Audio
              src={src(mediaBase, a)}
              trimBefore={Math.round(c.in * fps)}
              volume={(f) => {
                const lt = f / fps;
                let v = c.volume;
                if (c.fadeIn > 0) v *= Math.min(1, lt / c.fadeIn);
                if (c.fadeOut > 0) v *= Math.min(1, (len - lt) / c.fadeOut);
                if (c.duck) {
                  const tl = c.start + lt;
                  if (segments.some((s) => tl >= s.start && tl < s.end && assets.get(s.assetId)?.hasAudio && s.volume > 0)) v *= 0.25;
                }
                return Math.max(0, v);
              }}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ main track
const SegmentView: React.FC<{seg: PlacedSegment; asset: Asset; mediaBase: string; project: Project; isFirst: boolean}> = ({seg, asset, mediaBase, project, isFirst}) => {
  const frame = useCurrentFrame();
  const {fps, width} = useVideoConfig();
  const lt = frame / fps;
  const segDur = seg.end - seg.start;
  const speed = speedOf(seg);
  const tr = seg.transition;
  const k = tr.type === 'none' || tr.duration <= 0 ? 1 : interpolate(lt, [0, tr.duration], [0, 1], {...clamp01, easing: Easing.out(Easing.cubic)});
  const kLin = tr.type === 'none' || tr.duration <= 0 ? 1 : interpolate(lt, [0, tr.duration], [0, 1], clamp01);

  // ---- transition in
  const wrap: React.CSSProperties = {};
  let content = 1;
  let blackUnder = 0;
  let flash = 0;
  let leak = 0;
  if (k < 1) {
    switch (tr.type) {
      case 'fade':
        wrap.opacity = kLin;
        break;
      case 'dip':
        blackUnder = 1;
        content = Math.max(0, kLin * 2 - 1);
        break;
      case 'slide':
        wrap.transform = `translateX(${(1 - k) * 100}%)`;
        break;
      case 'wipe':
        wrap.clipPath = `inset(0 ${(1 - kLin) * 100}% 0 0)`;
        break;
      case 'zoom':
        wrap.transform = `scale(${1.5 - 0.5 * k})`;
        wrap.opacity = kLin;
        break;
      case 'whip':
        wrap.transform = `translateX(${(1 - k) * -100}%)`;
        wrap.filter = `blur(${(1 - k) * 40 * (width / 1920)}px)`;
        break;
      case 'flash':
        flash = 1 - kLin;
        break;
      case 'leak':
        wrap.opacity = kLin;
        leak = leakIntensity(kLin);
        break;
    }
    if (isFirst && (tr.type === 'slide' || tr.type === 'whip' || tr.type === 'wipe')) blackUnder = 1;
  }

  // ---- effects
  const fx = seg.effects ?? [];
  const css: string[] = [`url(#${seg.color ? `grade-${seg.id}` : 'grade-project'})`];
  let transform = '';
  let grain = 0;
  let letterbox = 0;
  let scanlines = 0;
  for (const e of fx) {
    const a = e.amount;
    if (e.type === 'blur') css.push(`blur(${a * 30 * (width / 1920)}px)`);
    if (e.type === 'bw') css.push(`grayscale(${a})`);
    if (e.type === 'sepia') css.push(`sepia(${a})`);
    if (e.type === 'chromatic' || e.type === 'glow' || e.type === 'vhs') css.push(`url(#fx-${e.id})`);
    if (e.type === 'grain') grain = Math.max(grain, a);
    if (e.type === 'vhs') {
      grain = Math.max(grain, a * 0.6);
      scanlines = a;
    }
    if (e.type === 'letterbox') letterbox = a;
    if (e.type === 'kenburns') transform += ` scale(${1 + 0.18 * a * (lt / Math.max(0.1, segDur))})`;
    if (e.type === 'punch') transform += ` scale(${1 + 0.25 * a})`;
    if (e.type === 'mirror') transform += ' scaleX(-1)';
    if (e.type === 'shake') {
      const amp = a * 14 * (width / 1920);
      transform += ` translate(${(random(`x${seg.id}${frame}`) - 0.5) * amp}px, ${(random(`y${seg.id}${frame}`) - 0.5) * amp}px) rotate(${(random(`r${seg.id}${frame}`) - 0.5) * a * 0.8}deg)`;
    }
  }
  const style: React.CSSProperties = {width: '100%', height: '100%', objectFit: 'cover', objectPosition: `${seg.focusX * 100}% ${seg.focusY * 100}%`};
  const lut = seg.lut ?? project.lut;
  const clean = asset.cleanAudio;
  const trimBefore = Math.round(seg.in * fps);

  return (
    <AbsoluteFill>
      {blackUnder > 0 && <AbsoluteFill style={{background: '#000'}} />}
      <AbsoluteFill style={wrap}>
        <AbsoluteFill style={{opacity: content, filter: css.join(' '), transform: transform || undefined}}>
          {asset.kind === 'image' ? (
            <Img src={src(mediaBase, asset)} style={style} />
          ) : seg.ramp?.length ? (
            <RampedVideo seg={seg} url={src(mediaBase, asset)} cleanUrl={clean ? `${src(mediaBase, asset)}/clean` : undefined} hasAudio={asset.hasAudio} style={style} lutUrl={lut && lut.intensity > 0 ? `${originOf(mediaBase)}/luts/${lut.id}.cube` : undefined} lutIntensity={lut?.intensity ?? 0} />
          ) : lut && lut.intensity > 0 ? (
            <LutVideo src={src(mediaBase, asset)} lutUrl={`${originOf(mediaBase)}/luts/${lut.id}.cube`} intensity={lut.intensity} trimBefore={trimBefore} playbackRate={speed} volume={clean ? 0 : seg.volume} muted={!!clean || !asset.hasAudio || seg.volume === 0} fit={style} />
          ) : (
            <OffthreadVideo src={src(mediaBase, asset)} trimBefore={trimBefore} playbackRate={speed} volume={seg.volume} style={style} muted={!!clean || !asset.hasAudio || seg.volume === 0} />
          )}
        </AbsoluteFill>
        {grain > 0 && <Grain amount={grain} seed={frame} />}
        {scanlines > 0 && <AbsoluteFill style={{background: scanlinesCss(scanlines)}} />}
        {letterbox > 0 && (
          <AbsoluteFill>
            <div style={{position: 'absolute', left: 0, right: 0, top: 0, height: `${letterbox * 12}%`, background: '#000'}} />
            <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: `${letterbox * 12}%`, background: '#000'}} />
          </AbsoluteFill>
        )}
      </AbsoluteFill>
      {flash > 0 && <AbsoluteFill style={{background: '#fff', opacity: flash}} />}
      {leak > 0 && <AbsoluteFill style={{background: leakGradientCss(), mixBlendMode: 'screen', opacity: leak}} />}
      {clean && asset.kind !== 'image' && !seg.ramp?.length && <Audio src={`${src(mediaBase, asset)}/clean`} trimBefore={trimBefore} playbackRate={speed} volume={seg.volume} />}
    </AbsoluteFill>
  );
};

/**
 * Speed ramp: the clip is played in short slices (3 frames), each at the average speed of the ramp
 * curve inside that slice, so every frame shows exactly the right source moment. Sound plays only
 * where the speed is close to normal (ramped audio sounds broken); put music/SFX under ramps.
 */
const RampedVideo: React.FC<{seg: PlacedSegment; url: string; cleanUrl?: string; hasAudio: boolean; style: React.CSSProperties; lutUrl?: string; lutIntensity: number}> = ({seg, url, cleanUrl, hasAudio, style, lutUrl, lutIntensity}) => {
  const {fps} = useVideoConfig();
  const CH = 3;
  const len = seg.end - seg.start;
  const lastSpeed = seg.ramp![seg.ramp!.length - 1].speed;
  const srcAt = (l: number) => (l <= len ? segLocalToSrc(seg, l) : seg.out + (l - len) * lastSpeed);
  const frames = Math.ceil((len + 1) * fps); // +1s of handles for transitions into the next clip
  const chunks: {f0: number; s0: number; rate: number}[] = [];
  for (let f0 = 0; f0 < frames; f0 += CH) {
    const s0 = srcAt(f0 / fps);
    const s1 = srcAt((f0 + CH) / fps);
    chunks.push({f0, s0, rate: Math.max(0.0625, (s1 - s0) / (CH / fps))});
  }
  return (
    <>
      {chunks.map((c) => {
        const audible = hasAudio && seg.volume > 0 && Math.abs(c.rate - 1) < 0.12;
        return (
          <Sequence key={c.f0} from={c.f0} durationInFrames={CH} layout="none">
            {lutUrl ? (
              <LutVideo src={url} lutUrl={lutUrl} intensity={lutIntensity} trimBefore={Math.round(c.s0 * fps)} playbackRate={c.rate} volume={cleanUrl ? 0 : seg.volume} muted={!!cleanUrl || !audible} fit={style} />
            ) : (
              <OffthreadVideo src={url} trimBefore={Math.round(c.s0 * fps)} playbackRate={c.rate} volume={seg.volume} style={style} muted={!!cleanUrl || !audible} />
            )}
            {cleanUrl && audible && <Audio src={cleanUrl} trimBefore={Math.round(c.s0 * fps)} playbackRate={c.rate} volume={seg.volume} />}
          </Sequence>
        );
      })}
    </>
  );
};

const Grain: React.FC<{amount: number; seed: number}> = ({amount, seed}) => (
  <AbsoluteFill style={{mixBlendMode: 'overlay', opacity: 0.35 + 0.5 * amount}}>
    <svg width="100%" height="100%">
      <filter id={`grain-${seed}`}>
        <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed={seed % 997} stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter={`url(#grain-${seed})`} />
    </svg>
  </AbsoluteFill>
);

/** Lift / gamma / gain + exposure, contrast, saturation, temperature, tint – as an SVG filter. */
const GradeFilter: React.FC<{id: string; g: ColorGrade}> = ({id, g}) => {
  const ex = Math.pow(2, g.exposure);
  const c = g.contrast;
  const temp = g.temperature * 0.12;
  const tint = g.tint * 0.08;
  const ch = (k: 'r' | 'g' | 'b') => ({amplitude: g.gain[k], exponent: 1 / Math.max(0.1, g.gamma[k]), offset: g.lift[k]});
  return (
    <filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
      <feComponentTransfer>
        <feFuncR type="linear" slope={ex * c} intercept={0.5 - 0.5 * c} />
        <feFuncG type="linear" slope={ex * c} intercept={0.5 - 0.5 * c} />
        <feFuncB type="linear" slope={ex * c} intercept={0.5 - 0.5 * c} />
      </feComponentTransfer>
      <feColorMatrix type="saturate" values={String(g.saturation)} />
      <feColorMatrix type="matrix" values={`${1 + temp + tint / 2} 0 0 0 0  0 ${1 - tint} 0 0 0  0 0 ${1 - temp + tint / 2} 0 0  0 0 0 1 0`} />
      <feComponentTransfer>
        <feFuncR type="gamma" {...ch('r')} />
        <feFuncG type="gamma" {...ch('g')} />
        <feFuncB type="gamma" {...ch('b')} />
      </feComponentTransfer>
    </filter>
  );
};

/** Chromatic aberration (RGB split), glow (bloom) and VHS as SVG filters. */
const FxFilter: React.FC<{id: string; e: Effect}> = ({id, e}) => {
  if (e.type === 'glow') {
    return (
      <filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
        <feGaussianBlur in="SourceGraphic" stdDeviation={6 + 18 * e.amount} result="b" />
        <feComponentTransfer in="b" result="bb">
          <feFuncR type="linear" slope={0.6 + e.amount} />
          <feFuncG type="linear" slope={0.6 + e.amount} />
          <feFuncB type="linear" slope={0.6 + e.amount} />
        </feComponentTransfer>
        <feBlend in="SourceGraphic" in2="bb" mode="screen" />
      </filter>
    );
  }
  const d = (e.type === 'vhs' ? 4 : 2) + 10 * e.amount;
  return (
    <filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
      <feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r" />
      <feOffset in="r" dx={d} dy="0" result="r2" />
      <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g" />
      <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b" />
      <feOffset in="b" dx={-d} dy="0" result="b2" />
      <feBlend in="r2" in2="g" mode="screen" result="rg" />
      <feBlend in="rg" in2="b2" mode="screen" />
    </filter>
  );
};

// ------------------------------------------------------------------ overlays
const OverlaySeq: React.FC<{o: Overlay; fps: number; children: React.ReactNode}> = ({o, fps, children}) => {
  const from = Math.round(o.start * fps);
  const dur = Math.max(1, Math.round(o.end * fps) - from);
  return (
    <Sequence from={from} durationInFrames={dur} layout="none">
      {children}
    </Sequence>
  );
};

export function useEnterExit(anim: Overlay['animation'] | undefined, durSec: number) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const t = frame / fps;
  const outK = interpolate(t, [durSec - 0.3, durSec], [1, 0], clamp01);
  const inSpring = spring({frame, fps, config: {damping: 14, stiffness: 160}});
  if (anim === 'none' || anim === 'typewriter' || anim === 'words' || anim === 'draw') return {opacity: anim === 'none' ? 1 : outK, transform: 'none', t};
  if (anim === 'pop') return {opacity: Math.min(1, inSpring * 2) * outK, transform: `scale(${0.6 + 0.4 * inSpring})`, t};
  if (anim === 'slide') return {opacity: outK, transform: `translateX(${(1 - inSpring) * -120}%)`, t};
  return {opacity: interpolate(t, [0, 0.3], [0, 1], clamp01) * outK, transform: 'none', t};
}

/** Text that types itself in, or appears word by word. */
export function revealText(text: string, anim: Overlay['animation'], t: number): string {
  if (anim === 'typewriter') return [...text].slice(0, Math.floor(t / 0.045)).join('');
  if (anim === 'words') return text.split(/(\s+)/).slice(0, Math.floor(t / 0.18) * 2 + 1).join('');
  return text;
}

const MediaOverlay: React.FC<{o: Overlay; asset?: Asset; mediaBase: string}> = ({o, asset, mediaBase}) => {
  const {fps, width, height} = useVideoConfig();
  const u = Math.min(width, height) / 1080;
  const fx = useEnterExit(o.animation ?? 'fade', o.end - o.start);
  if (!asset) return null;
  const media = (style: React.CSSProperties) =>
    asset.kind === 'image' ? <Img src={src(mediaBase, asset)} style={style} /> : <OffthreadVideo src={src(mediaBase, asset)} trimBefore={Math.round((o.in ?? 0) * fps)} muted={o.muted ?? true} style={style} />;
  if (o.type === 'broll') {
    return <AbsoluteFill style={{opacity: fx.opacity, filter: 'url(#grade-project)'}}>{media({width: '100%', height: '100%', objectFit: 'cover'})}</AbsoluteFill>;
  }
  const w = (o.w ?? 0.3) * 100;
  return (
    <AbsoluteFill>
      <div style={{position: 'absolute', left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.5) * 100}%`, width: `${w}%`, transform: `translate(-50%, -50%) rotate(${o.rotation ?? 0}deg) ${fx.transform === 'none' ? '' : fx.transform}`, opacity: fx.opacity}}>
        {media({width: '100%', height: o.h ? `${(o.h / (o.w ?? 0.3)) * (height / width) * 100}%` : 'auto', objectFit: 'cover', display: 'block', borderRadius: (o.radius ?? 16) * u, border: o.border ? `${o.border * u}px solid ${o.borderColor ?? '#fff'}` : undefined, boxShadow: o.shadow === false ? undefined : '0 18px 50px rgba(0,0,0,.55)'})}
      </div>
    </AbsoluteFill>
  );
};

const GraphicOverlay: React.FC<{o: Overlay; project: Project}> = ({o, project}) => {
  const {height, width} = useVideoConfig();
  const u = Math.min(width, height) / 1080;
  const portrait = height > width;
  const b = project.brand;
  const font = fontStack(o.font ?? b.font);
  const fx = useEnterExit(o.animation ?? (o.type === 'lowerThird' ? 'slide' : 'pop'), o.end - o.start);
  const text = revealText(o.text ?? '', o.animation, fx.t);
  if (o.type === 'title') {
    return (
      <AbsoluteFill style={{background: `linear-gradient(135deg, ${b.primary}, #0b1020)`, alignItems: 'center', justifyContent: 'center', opacity: fx.opacity}}>
        <div style={{transform: fx.transform, textAlign: 'center', fontFamily: font, color: b.text, padding: 60 * u}}>
          <div style={{fontSize: (o.size ?? 96) * u, fontWeight: 700, lineHeight: 1.2}}>{text}</div>
          {o.subtitle && <div style={{fontSize: 44 * u, marginTop: 24 * u, color: b.secondary, fontWeight: 600}}>{o.subtitle}</div>}
        </div>
      </AbsoluteFill>
    );
  }
  if (o.type === 'lowerThird') {
    return (
      <AbsoluteFill>
        <div style={{position: 'absolute', left: 70 * u, ...(portrait ? {top: height * 0.1} : {bottom: 150 * u}), transform: fx.transform, opacity: fx.opacity, fontFamily: font}}>
          <div style={{background: b.primary, color: b.text, fontSize: (o.size ?? 46) * u, fontWeight: 700, padding: `${12 * u}px ${28 * u}px`, borderLeft: `${10 * u}px solid ${b.secondary}`}}>{text}</div>
          {o.subtitle && <div style={{background: 'rgba(0,0,0,.75)', color: '#fff', fontSize: 30 * u, padding: `${8 * u}px ${28 * u}px`, display: 'inline-block'}}>{o.subtitle}</div>}
        </div>
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill>
      <div
        style={{
          position: 'absolute',
          left: `${(o.x ?? 0.5) * 100}%`,
          top: `${(o.y ?? 0.2) * 100}%`,
          // 'none' inside a transform list makes the whole value invalid (the box would lose its centring)
          transform: `translate(-50%, -50%) rotate(${o.rotation ?? 0}deg) ${fx.transform === 'none' ? '' : fx.transform}`,
          opacity: fx.opacity,
          fontFamily: font,
          fontWeight: 800,
          fontSize: (o.size ?? 72) * u,
          color: o.color ?? b.text,
          textAlign: 'center',
          textShadow: '0 4px 18px rgba(0,0,0,.6)',
          whiteSpace: 'pre-wrap',
          width: 'max-content',
          maxWidth: width * 0.9,
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};

// ------------------------------------------------------------------ captions
/** Words with timings; when Whisper gave none, spread the words evenly over the line. */
function wordsOf(c: PlacedCaption): Word[] {
  if (c.words && c.words.length) return c.words;
  const parts = c.text.split(/\s+/).filter(Boolean);
  const d = (c.srcEnd - c.srcStart) / Math.max(1, parts.length);
  return parts.map((w, i) => ({w, t0: c.srcStart + i * d, t1: c.srcStart + (i + 1) * d}));
}

const Captions: React.FC<{captions: PlacedCaption[]; style: CaptionStyle; t: number; fps: number}> = ({captions, style, t, fps}) => {
  const {height, width} = useVideoConfig();
  const u = Math.min(width, height) / 1080;
  const c = captions.find((x) => t >= x.start && t < x.end);
  if (!c) return null;
  const preset = style.preset ?? 'classic';
  const lt = t - c.start;
  const srcT = capTlToSrc(c, t);
  const words = wordsOf(c);
  const cur = words.findIndex((w) => srcT >= w.t0 && srcT < w.t1);
  const k = style.animation === 'pop' ? spring({frame: Math.round(lt * fps), fps, config: {damping: 12, stiffness: 200}}) : 1;
  const opacity = style.animation === 'fade' ? Math.min(1, lt / 0.15) : 1;
  const size = style.size * u;
  const font = fontStack(style.font);
  const base: React.CSSProperties = {
    fontFamily: font,
    fontSize: size,
    fontWeight: style.weight ?? 800,
    color: style.color,
    lineHeight: 1.3,
    textTransform: style.uppercase ? 'uppercase' : 'none',
    WebkitTextStroke: style.stroke ? `${style.stroke * u}px #000` : undefined,
    paintOrder: 'stroke fill',
    textShadow: style.background ? undefined : '0 3px 12px rgba(0,0,0,.7)',
  };
  const box = (children: React.ReactNode, extra: React.CSSProperties = {}) => (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <div style={{position: 'absolute', left: 0, right: 0, top: `${style.y * 100}%`, display: 'flex', justifyContent: 'center', transform: `translateY(-50%) scale(${0.85 + 0.15 * k})`, opacity}}>
        <div style={{maxWidth: `${style.maxWidth * 100}%`, textAlign: 'center', ...base, ...extra}}>{children}</div>
      </div>
    </AbsoluteFill>
  );
  const wordPop = (i: number) => {
    const w = words[i];
    const f = Math.max(0, Math.round((srcT - w.t0) * fps));
    return spring({frame: f, fps, config: {damping: 11, stiffness: 220}});
  };

  switch (preset) {
    case 'karaoke':
      // spoken words fill with the highlight colour, the current word pops
      return box(
        words.map((w, i) => (
          <span key={i} style={{color: srcT >= w.t0 ? style.highlight : style.color, display: 'inline-block', transform: i === cur ? 'scale(1.08)' : undefined, marginRight: '0.25em'}}>
            {w.w}
          </span>
        )),
        {background: style.background || undefined, padding: style.background ? `${8 * u}px ${22 * u}px` : 0, borderRadius: 10 * u},
      );
    case 'lime':
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', marginRight: '0.25em', backgroundImage: i === cur ? `linear-gradient(180deg, #f6ff7a, ${style.highlight})` : 'linear-gradient(180deg, #ffffff, #d8ff3a)', WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent', WebkitTextStroke: 0, filter: 'drop-shadow(0 4px 10px rgba(0,0,0,.6))', transform: i === cur ? `scale(${1 + 0.1 * wordPop(i)})` : undefined}}>
            {w.w}
          </span>
        )),
        {fontWeight: 900, textShadow: 'none', WebkitTextStroke: undefined},
      );
    case 'stagger': {
      // only words already spoken, stacked two per line, each popping in
      const shown = words.filter((w) => srcT >= w.t0);
      const lines: Word[][] = [];
      shown.forEach((w, i) => (i % 2 === 0 ? lines.push([w]) : lines[lines.length - 1].push(w)));
      return box(
        lines.map((ln, li) => (
          <div key={li} style={{fontSize: size * (li % 2 === 0 ? 1.15 : 0.9), color: li % 2 === 0 ? style.color : style.highlight}}>
            {ln.map((w) => {
              const i = words.indexOf(w);
              const s = wordPop(i);
              return (
                <span key={i} style={{display: 'inline-block', marginRight: '0.3em', transform: `translateY(${(1 - s) * 30 * u}px) scale(${0.7 + 0.3 * s})`, opacity: Math.min(1, s * 2)}}>
                  {w.w}
                </span>
              );
            })}
          </div>
        )),
        {fontWeight: 900, lineHeight: 1.05},
      );
    }
    case 'kinetic': {
      if (cur < 0) return null;
      const s = wordPop(cur);
      return box(<span style={{display: 'inline-block', transform: `scale(${0.5 + 0.5 * s})`, color: cur % 3 === 1 ? style.highlight : style.color}}>{words[cur].w}</span>, {fontSize: size * 1.8, fontWeight: 900});
    }
    case 'minimal':
      return box(c.text, {fontSize: size * 0.75, fontWeight: 500, textShadow: '0 2px 8px rgba(0,0,0,.8)', WebkitTextStroke: undefined});
    case 'box':
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', margin: `0 ${0.08 * size}px`, padding: `0 ${0.18 * size}px`, borderRadius: 0.18 * size, background: i === cur ? style.highlight : 'transparent', color: i === cur ? '#000' : style.color, textShadow: i === cur ? 'none' : base.textShadow}}>
            {w.w}
          </span>
        )),
      );
    case 'outline':
      return box(
        words.map((w, i) => (
          <span key={i} style={{color: i === cur ? style.highlight : style.color, marginRight: '0.25em'}}>
            {w.w}
          </span>
        )),
        {WebkitTextStroke: `${Math.max(6, style.stroke) * u}px #000`, textTransform: 'uppercase', fontWeight: 900},
      );
    case 'neon':
      return box(
        words.map((w, i) => (
          <span key={i} style={{marginRight: '0.25em', color: i === cur ? '#fff' : style.color, textShadow: `0 0 ${8 * u}px ${style.highlight}, 0 0 ${22 * u}px ${style.highlight}, 0 0 ${44 * u}px ${style.highlight}`}}>
            {w.w}
          </span>
        )),
        {WebkitTextStroke: undefined},
      );
    // ---- presets added 2026-11-21 (word-level only: per-letter effects would break Bangla conjuncts)
    case 'lectureBar':
      // full-width calm bar for board classes; the spoken word gets a thin highlight underline
      return (
        <AbsoluteFill style={{pointerEvents: 'none'}}>
          <div style={{position: 'absolute', left: 0, right: 0, top: `${style.y * 100}%`, transform: 'translateY(-50%)', display: 'flex', justifyContent: 'center', background: style.background || 'rgba(8,10,14,0.72)', padding: `${10 * u}px ${40 * u}px`, opacity}}>
            <div style={{maxWidth: `${style.maxWidth * 100}%`, textAlign: 'center', ...base, fontSize: size * 0.85, fontWeight: style.weight ?? 600, textShadow: 'none', WebkitTextStroke: undefined}}>
              {words.map((w, i) => (
                <span key={i} style={{marginRight: '0.25em', borderBottom: i === cur ? `${4 * u}px solid ${style.highlight}` : `${4 * u}px solid transparent`}}>
                  {w.w}
                </span>
              ))}
            </div>
          </div>
        </AbsoluteFill>
      );
    case 'underline':
      // a highlight bar sweeps under each word while it is spoken
      return box(
        words.map((w, i) => {
          const p = i < cur ? 1 : i === cur ? Math.min(1, Math.max(0, (srcT - w.t0) / Math.max(0.05, w.t1 - w.t0))) : 0;
          return (
            <span key={i} style={{position: 'relative', display: 'inline-block', marginRight: '0.28em'}}>
              {w.w}
              <span style={{position: 'absolute', left: 0, bottom: -0.04 * size, height: 0.12 * size, width: `${p * 100}%`, background: style.highlight, borderRadius: 0.06 * size}} />
            </span>
          );
        }),
      );
    case 'gradient':
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', marginRight: '0.25em', backgroundImage: i === cur ? 'linear-gradient(180deg,#ffffff,#ffe6fb)' : `linear-gradient(135deg, ${style.highlight}, #ff4fd8)`, WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent', WebkitTextStroke: 0, filter: i === cur ? `drop-shadow(0 0 ${14 * u}px #ff4fd8)` : 'drop-shadow(0 4px 10px rgba(0,0,0,.6))', transform: i === cur ? `scale(${1 + 0.08 * wordPop(i)})` : undefined}}>
            {w.w}
          </span>
        )),
        {fontWeight: 900, textShadow: 'none', WebkitTextStroke: undefined},
      );
    case 'shadow3d': {
      const depth = Array.from({length: 6}, (_, d) => `${(d + 1) * 1.5 * u}px ${(d + 1) * 1.5 * u}px 0 ${style.highlight}`).join(', ');
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', marginRight: '0.28em', textShadow: `${depth}, 0 ${14 * u}px ${20 * u}px rgba(0,0,0,.55)`, transform: i === cur ? `translateY(${-6 * u * wordPop(i)}px)` : undefined}}>
            {w.w}
          </span>
        )),
        {fontWeight: 900, WebkitTextStroke: undefined},
      );
    }
    case 'reveal':
      // words fade up as they are spoken; unspoken words keep their space so nothing jumps
      return box(
        words.map((w, i) => {
          const s = srcT >= w.t0 ? wordPop(i) : 0;
          return (
            <span key={i} style={{display: 'inline-block', marginRight: '0.25em', opacity: Math.min(1, s * 1.6), transform: `translateY(${(1 - s) * 18 * u}px)`, color: i === cur ? style.highlight : style.color}}>
              {w.w}
            </span>
          );
        }),
      );
    case 'bounce':
      return box(
        words.map((w, i) => {
          const s = i === cur ? wordPop(i) : 0;
          return (
            <span key={i} style={{display: 'inline-block', marginLeft: `${0.3 * s}em`, marginRight: `${0.25 + 0.3 * s}em`, color: i === cur ? style.highlight : style.color, transform: i === cur ? `translateY(${-14 * u * Math.sin(Math.min(1, s) * Math.PI)}px) scale(${1 + 0.22 * s})` : undefined}}>
              {w.w}
            </span>
          );
        }),
        {fontWeight: 900},
      );
    case 'duo':
      // alternating colours, slight tilt per word: loud YouTube-style captions
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', marginLeft: i === cur ? '0.12em' : 0, marginRight: i === cur ? '0.34em' : '0.22em', color: i % 2 ? style.highlight : style.color, transform: `rotate(${(((i * 37) % 7) - 3) * 0.8}deg) scale(${i === cur ? 1 + 0.15 * wordPop(i) : 1})`}}>
            {w.w}
          </span>
        )),
        {fontWeight: 900, WebkitTextStroke: `${Math.max(5, style.stroke) * u}px #000`, lineHeight: 1.12},
      );
    case 'glass':
      return box(
        words.map((w, i) => (
          <span key={i} style={{marginRight: '0.25em', color: i === cur ? style.highlight : style.color}}>
            {w.w}
          </span>
        )),
        {background: 'rgba(255,255,255,0.14)', backdropFilter: `blur(${GLASS_BLUR * u}px)`, WebkitBackdropFilter: `blur(${GLASS_BLUR * u}px)`, border: `${2 * u}px solid rgba(255,255,255,0.35)`, borderRadius: 22 * u, padding: `${12 * u}px ${28 * u}px`, textShadow: '0 2px 8px rgba(0,0,0,.35)', WebkitTextStroke: undefined, fontWeight: style.weight ?? 700},
      );
    case 'tag':
      // sticker tags: every word on a dark chip, the spoken one on a tilted highlight chip
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', margin: `${0.06 * size}px ${0.07 * size}px`, padding: `${0.02 * size}px ${0.22 * size}px`, borderRadius: 0.16 * size, background: i === cur ? style.highlight : 'rgba(10,10,14,0.82)', color: i === cur ? '#0b0b0b' : style.color, transform: i === cur ? `rotate(-3deg) scale(${1 + 0.12 * wordPop(i)})` : undefined, boxShadow: i === cur ? `0 ${8 * u}px ${20 * u}px rgba(0,0,0,.45)` : undefined, textShadow: 'none'}}>
            {w.w}
          </span>
        )),
        {WebkitTextStroke: undefined, lineHeight: 1.25, fontWeight: 900},
      );
    case 'focus':
      // only the spoken word is sharp and bright; the rest of the line sits back
      return box(
        words.map((w, i) => (
          <span key={i} style={{display: 'inline-block', marginRight: '0.25em', opacity: i === cur ? 1 : 0.42, filter: i === cur ? 'none' : `blur(${1.2 * u}px)`, transform: i === cur ? `scale(${1 + 0.1 * wordPop(i)})` : undefined, color: i === cur ? style.highlight : style.color}}>
            {w.w}
          </span>
        )),
      );
    default:
      return box(
        words.map((w, i) => (
          <span key={i} style={{color: i === cur ? style.highlight : undefined}}>
            {w.w}{' '}
          </span>
        )),
        {background: style.background || undefined, padding: style.background ? `${8 * u}px ${22 * u}px` : 0, borderRadius: 10 * u},
      );
  }
};

const Logo: React.FC<{asset: Asset; corner: string; mediaBase: string}> = ({asset, corner, mediaBase}) => {
  const {height, width} = useVideoConfig();
  const u = Math.min(width, height) / 1080;
  const m = 40 * u;
  const pos: React.CSSProperties = {position: 'absolute', height: 90 * u, opacity: 0.9};
  if (corner.includes('t')) pos.top = m;
  else pos.bottom = m;
  if (corner.includes('l')) pos.left = m;
  else pos.right = m;
  return <Img src={src(mediaBase, asset)} style={pos} />;
};
