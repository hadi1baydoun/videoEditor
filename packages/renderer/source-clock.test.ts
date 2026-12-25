import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {Store} from '../core/store.js';
import {tools,run,importSource,hashFile} from '../core/media.js';
import {getRenderPlaybackMaps} from '../core/playback.js';
import {serveRenderAssets} from '../core/render-server.js';
import {compileTimeline,outputFrameToSources} from '../timeline/compile.js';
import {sourceTimeAtFrame} from '../timeline/source-clock.js';
import {sourceTimeAt,clipViewport} from './visual-state.js';
import {lookupProxyFrame} from '../ingest/lookup.js';
import {renderTimeline} from './render.js';
import type {TimelinePlan} from '../timeline/schemas.js';

test('source/output clocks share nearest native microseconds, rational rates and half-open clamping',()=>{
 const id=randomUUID(),plan:TimelinePlan={schemaVersion:'1.0',projectId:randomUUID(),evidenceClass:'TEST_FIXTURE',title:'TEST clock',segments:[{assetId:id,inUs:0,outUs:1_000_000,rate:1}],highlights:[],width:1280,height:720,fps:30},source={id,sha256:'a'.repeat(64),width:160,height:90,durationUs:1_000_000},compiled=compileTimeline(plan,[source]),clip=compiled.map[0];
 for(let frame=0;frame<30;frame++){assert.equal(sourceTimeAt(clip,frame,30),Math.round(frame*1e6/30));assert.equal(outputFrameToSources(compiled.map,frame)[0].sourceTimeUs,sourceTimeAtFrame(clip,frame,30));}
 assert.equal(sourceTimeAtFrame(clip,29,30),966_667);assert.equal(sourceTimeAtFrame({...clip,outUs:966_667},29,30),966_666);
 assert.equal(sourceTimeAtFrame({...clip,rate:1.25,exactRate:{num:'5',den:'4'}},1,30),41_667);
 assert.equal(sourceTimeAtFrame({...clip,kind:'HOLD',inUs:966_667,outUs:966_667},29,30),966_667);
 assert.throws(()=>outputFrameToSources(compiled.map,30),/outside/);
});

test('TEST_FIXTURE: native numbered frame29 remains frame29 through original map and rendered pixels',{timeout:120_000},async t=>{
 const root=resolve('evidence/local',`source-clock-${Date.now()}`),store=new Store(root),started=Date.now(),native=await tools('fixture');
 try{
  const project=store.createProject({title:'TEST_FIXTURE frame clock',goal:'Exact native numbered-frame rendering, no owner media.'},'TEST_FIXTURE'),input=join(root,'staging','TEST_FRAME29.mp4');
  const filter="drawbox=x=0:y=0:w=iw:h=ih:color=lime:t=fill:enable='eq(n,29)',drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='TEST_FIXTURE %{n}':fontsize=18:fontcolor=white:x=6:y=6";
  await run(native.ffmpeg,['-v','error','-f','lavfi','-i','color=c=red:s=320x180:r=30','-vf',filter,'-frames:v','32','-an','-c:v','libx264','-crf','17','-threads','1','-pix_fmt','yuv420p','-n',input]);
  const source=await importSource(store,project.id,input,'TEST_FIXTURE frame29.mp4'),plan:TimelinePlan={schemaVersion:'1.0',projectId:project.id,evidenceClass:'TEST_FIXTURE',title:'Native frame clock proof',segments:[{assetId:source.id,inUs:0,outUs:source.durationUs,rate:1}],highlights:[],width:1280,height:720,fps:30},compiled=compileTimeline(plan,[source]),playback=await getRenderPlaybackMaps(store,project.id,compiled),map=playback.playbackMaps[source.id];
  for(let frame=0;frame<32;frame++){const timestamp=sourceTimeAtFrame(compiled.map[0],frame,30),selected=lookupProxyFrame(map,timestamp);assert.equal(selected.sourceFrame,frame,`Exact native frame ${frame}`);}
  assert.equal(lookupProxyFrame(map,966_666).sourceFrame,28,'The old floor value reproduces the defect.');assert.equal(lookupProxyFrame(map,966_667).sourceFrame,29);
  const server=await serveRenderAssets(store,[source.id],playback.aliases),output=join(root,'TEST_CLOCK_RENDER.mp4');try{await renderTimeline({plan,sourceMetadata:[source],playbackMaps:playback.playbackMaps,managedRoot:root,assetUrls:server.urls,assetSizes:{[source.id]:source},outputPath:output});}finally{await server.close();}
  const colors:Record<string,number[]>={};
  for(const frame of [28,29,30]){const rgb=join(root,`frame-${frame}.rgb`),png=join(root,`frame-${frame}.png`);await run(native.ffmpeg,['-v','error','-i',output,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-n',rgb]);await run(native.ffmpeg,['-v','error','-i',output,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1','-update','1','-n',png]);const pixels=await readFile(rgb),box=clipViewport(source.id,source,frame,1280,720,[]).box,offset=(Math.floor(box.y+box.height*.7)*1280+Math.floor(box.x+box.width*.5))*3,color=[...pixels.subarray(offset,offset+3)];colors[String(frame)]=color;assert.ok(frame===29?color[1]>200&&color[0]<40:color[0]>200&&color[1]<40,`Frame ${frame}: ${color}`);}
  assert.equal(await hashFile(input),source.sha256);const report={evidenceClass:'TEST_FIXTURE',command:'node --import tsx --test packages/renderer/source-clock.test.ts',node:process.version,ffmpeg:native.version,completedAt:new Date().toISOString(),elapsedMs:Date.now()-started,sourceHash:source.sha256,outputHash:await hashFile(output),outputPath:output,oldFloorFrame:28,correctFrame:29,correctTimeUs:966_667,colors,ownerAcceptance:false};await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));t.diagnostic(JSON.stringify({root,elapsedMs:report.elapsedMs}));
 }finally{store.close();}
});
