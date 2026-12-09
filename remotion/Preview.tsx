// Frame-exact preview with the OPTIONAL Remotion player. The editor loads this only when Remotion is installed
// (npm run remotion:install); otherwise it uses its built-in preview (web/NativePreview.tsx).
import React, {useEffect, useMemo, useRef} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import type {Project} from '../shared/types';
import {durationInFrames} from '../shared/timeline';
import {StudioComposition} from './Composition';

export interface PreviewProps {
  project: Project;
  register: (p: {seekTo(f: number): void; play(): void; pause(): void; isPlaying(): boolean} | null) => void;
  onTime: (t: number) => void;
  onPlaying: (playing: boolean) => void;
}

export default function RemotionPreview({project, register, onTime, onPlaying}: PreviewProps) {
  const ref = useRef<PlayerRef>(null);
  const inputProps = useMemo(() => ({project, mediaBase: '/preview'}), [project]);
  useEffect(() => {
    const p = ref.current;
    register(p);
    if (!p) return;
    const onFrame = (e: {detail: {frame: number}}) => onTime(e.detail.frame / project.fps);
    const onPlay = () => onPlaying(true);
    const onPause = () => onPlaying(false);
    p.addEventListener('frameupdate', onFrame);
    p.addEventListener('play', onPlay);
    p.addEventListener('pause', onPause);
    return () => {
      p.removeEventListener('frameupdate', onFrame);
      p.removeEventListener('play', onPlay);
      p.removeEventListener('pause', onPause);
      register(null);
    };
  }, [project.fps, register, onTime, onPlaying]);
  return (
    <Player
      ref={ref}
      component={StudioComposition}
      inputProps={inputProps}
      durationInFrames={durationInFrames(project)}
      compositionWidth={project.width}
      compositionHeight={project.height}
      fps={project.fps}
      style={{width: '100%', height: '100%'}}
      acknowledgeRemotionLicense
      clickToPlay={false}
      spaceKeyToPlayOrPause={false}
      numberOfSharedAudioTags={8}
    />
  );
}
