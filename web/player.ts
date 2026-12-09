import {get, set} from './store';

/** What the transport needs from a preview: the built-in one (NativePreview) or the optional Remotion player. */
export interface PreviewPlayer {
  seekTo(frame: number): void;
  play(): void;
  pause(): void;
  isPlaying(): boolean;
}

let ref: PreviewPlayer | null = null;
export const setPlayer = (r: PreviewPlayer | null) => (ref = r);
export const player = () => ref;

export function seek(t: number) {
  const p = get().project;
  if (!p) return;
  const time = Math.max(0, t);
  set({time});
  ref?.seekTo(Math.round(time * p.fps));
}
export function togglePlay() {
  if (!ref) return;
  if (ref.isPlaying()) ref.pause();
  else ref.play();
}
export function step(frames: number) {
  const p = get().project;
  if (p) seek(get().time + frames / p.fps);
}
