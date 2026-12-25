import {MissingScene} from '../scenes/scene.js';
import React from 'react';
import {AbsoluteFill, useCurrentFrame} from 'remotion';
import {FactoryComposition} from '../renderer/composition.js';
import {SourceLayer} from '../renderer/layers.js';
import {isClipVisible, sourceTimeAt} from '../renderer/visual-state.js';
import type {CompiledEffect} from '../timeline/types.js';
import type {DeliveryCompositionProps} from './contracts.js';
import {focusAt, layoutBoxes} from './visual.js';

const Panel: React.FC<{box: {x: number; y: number; width: number; height: number}; children: React.ReactNode}> = ({box, children}) => {
  const scale = Math.min(box.width / 1280, box.height / 720);
  return <div style={{position: 'absolute', left: box.x + (box.width - 1280 * scale) / 2, top: box.y + (box.height - 720 * scale) / 2, width: 1280 * scale, height: 720 * scale, overflow: 'hidden'}}><div style={{position: 'absolute', width: 1280, height: 720, transformOrigin: 'top left', transform: `scale(${scale})`}}>{children}</div></div>;
};
export const DeliveryComposition: React.FC<DeliveryCompositionProps> = props => {
  const frame = useCurrentFrame(), {delivery, plan} = props;
  const created=(props.clips??[]).find(c=>isClipVisible(c,frame)&&props.generatedScenes?.[c.assetId]),scene=created?props.generatedScenes?.[created.assetId]:undefined;
  if(created&&scene?.graphic)return <MissingScene scene={scene.plan} brand={scene.brand} logoUrl={scene.brand?.logoAssetId?props.assetUrls[scene.brand.logoAssetId]:undefined} width={delivery.width} height={delivery.height} frames={created.outputEndFrame-created.outputStartFrame}/>;
  const boxes = layoutBoxes(delivery, created?{mode:'FIT_CONTEXT'}:delivery.layout);
  return <AbsoluteFill style={{width: delivery.width, height: delivery.height, background: props.brand?.background ?? '#101b29', overflow: 'hidden'}}>
    <Panel box={boxes.context}><FactoryComposition {...props} /></Panel>
    {boxes.detail && <Panel box={boxes.detail}><AbsoluteFill style={{width: 1280, height: 720, background: props.brand?.background ?? '#101b29'}}>
      {(props.clips ?? []).filter(clip => isClipVisible(clip, frame)).map(clip => {
        const rect = focusAt(delivery.layout, clip.assetId, sourceTimeAt(clip, frame, plan.fps));
        const effects = (props.effects ?? []).filter(effect => !['visual.fit', 'visual.reframe', 'visual.zoom', 'visual.pan', 'motion.keyframes', 'layout.panel', 'layout.inset'].includes(effect.operation.op));
        if (rect) effects.push({operation: {id: 'delivery-focus', op: 'visual.reframe', version: 1, dependsOn: [], params: {assetId: clip.assetId, startUs: 0, endUs: Math.round(props.durationInFrames / plan.fps * 1e6), rect}}, startFrame: 0, endFrame: props.durationInFrames} satisfies CompiledEffect);
        const detailClip = rect && clip.splitPanel ? {...clip, splitPanel: {...clip.splitPanel, rect}} : clip;
        return <SourceLayer key={clip.clipId} clip={detailClip} frame={frame} plan={plan} src={props.assetUrls[clip.assetId]} size={props.assetSizes[clip.assetId]} effects={effects} transitions={props.transitions ?? []} policies={props.privacyPolicies ?? []} playbackMap={props.playbackMaps?.[clip.assetId]} brand={props.brand} />;
      })}
    </AbsoluteFill></Panel>}
  </AbsoluteFill>;
};
