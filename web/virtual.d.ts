// Build-time switches from vite.config.ts.

/** true when the editor was built while the optional Remotion renderer was installed */
declare const __REMOTION_PREVIEW__: boolean;

/** remotion/Preview.tsx when Remotion is installed; a stub otherwise (see vite.config.ts) */
declare module 'virtual:remotion-preview' {
  import type React from 'react';
  const RemotionPreview: React.ComponentType<{
    project: object;
    register: (p: {seekTo(f: number): void; play(): void; pause(): void; isPlaying(): boolean} | null) => void;
    onTime: (t: number) => void;
    onPlaying: (playing: boolean) => void;
  }>;
  export default RemotionPreview;
}
