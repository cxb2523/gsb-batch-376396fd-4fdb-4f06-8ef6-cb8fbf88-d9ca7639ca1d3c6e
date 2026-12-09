import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {StudioComposition, type StudioProps} from './Composition';
import {durationInFrames, emptyProject} from '../shared/timeline';

// Entry point used by @remotion/bundler for server-side rendering.
const Root: React.FC = () =>
  React.createElement(Composition<any, StudioProps>, {
    id: 'Studio',
    component: StudioComposition,
    defaultProps: {project: emptyProject('default', 'Untitled'), mediaBase: '/media'}, // always replaced by the server's inputProps
    calculateMetadata: ({props}: {props: StudioProps}) => ({
      width: props.project.width,
      height: props.project.height,
      fps: props.project.fps,
      durationInFrames: durationInFrames(props.project),
    }),
    width: 1920,
    height: 1080,
    fps: 25,
    durationInFrames: 1,
  });

registerRoot(Root);
