import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {SyntheticScene, type SceneProps} from './scene.js';
const props: SceneProps = {scene: 'home', width: 1280, height: 720};
registerRoot(() => <Composition id="SyntheticSourceScene" component={SyntheticScene} width={1280} height={720} durationInFrames={1} fps={30} defaultProps={props} calculateMetadata={({props}) => ({width: props.width, height: props.height})}/>);
