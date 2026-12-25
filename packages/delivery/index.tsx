import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {DeliveryComposition} from './composition.js';
import type {DeliveryCompositionProps} from './contracts.js';
const defaults: DeliveryCompositionProps = {plan: {schemaVersion: '1.0', evidenceClass: 'TEST_FIXTURE', projectId: '00000000-0000-4000-8000-000000000000', title: '', segments: [], highlights: [], width: 1280, height: 720, fps: 30}, durationInFrames: 1, map: [], assetUrls: {}, assetSizes: {}, delivery: {width: 1080, height: 1920, safeArea: {left: 0.04, right: 0.04, top: 0.1, bottom: 0.15}, layout: {mode: 'FIT_CONTEXT'}}};
registerRoot(() => <Composition id="DeliveryPreview" component={DeliveryComposition} width={1080} height={1920} fps={30} durationInFrames={1} defaultProps={defaults} calculateMetadata={({props}) => ({width: props.delivery.width, height: props.delivery.height, fps: 30, durationInFrames: props.durationInFrames})} />);
