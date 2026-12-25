import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {FactoryAudio, FactoryComposition} from './composition.js';
import type {CompositionProps} from './types.js';

const defaultProps: CompositionProps = {
  plan: {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: '00000000-0000-4000-8000-000000000000', title: 'Composition requires a validated plan', segments: [], highlights: [], width: 1280, height: 720, fps: 30},
  map: [], durationInFrames: 1, assetUrls: {}, assetSizes: {},
};

const Root: React.FC = () => <><Composition
  id="FactoryDraft"
  component={FactoryComposition}
  width={1280}
  height={720}
  fps={30}
  durationInFrames={1}
  defaultProps={defaultProps}
  calculateMetadata={({props}) => ({width: props.plan.width, height: props.plan.height, fps: props.plan.fps, durationInFrames: props.durationInFrames})}
/>
<Composition id="FactoryAudio" component={FactoryAudio} width={1280} height={720} fps={30} durationInFrames={1} defaultProps={defaultProps}
  calculateMetadata={({props}) => ({width: props.plan.width, height: props.plan.height, fps: props.plan.fps, durationInFrames: props.durationInFrames})} />
</>;

registerRoot(Root);
