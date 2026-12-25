import React from 'react';
import {Composition,registerRoot} from 'remotion';
import {MissingScene,type SceneProps} from './scene.js';
const defaults={width:1920,height:1080,frames:150,scene:{id:'empty',title:'',points:[],template:'EXPLANATION'}} as unknown as SceneProps;
registerRoot(()=> <Composition id="MissingScene" component={MissingScene} width={1920} height={1080} fps={30} durationInFrames={150} defaultProps={defaults} calculateMetadata={({props})=>({width:props.width,height:props.height,durationInFrames:props.frames})}/>);
