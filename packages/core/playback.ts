import {NORMALIZATION_PROFILE} from '../ingest/model.js';
import {join} from 'node:path';
import {Store} from './store.js';
import {AppError} from './contracts.js';
import {contained,hashFile} from './media.js';
import {loadPlaybackMap} from '../ingest/playback.js';
import {slicePlaybackMap,type PlaybackMap} from '../ingest/lookup.js';
import type {CompiledTimeline} from '../timeline/types.js';
export async function getRenderPlaybackMaps(store:Store,projectId:string,compiled:CompiledTimeline){const maps:Record<string,PlaybackMap>={},aliases:Record<string,string>={},variants:Record<string,SourceVariant>={};for(const id of new Set(compiled.map.map(clip=>clip.assetId))){const source=store.sources(projectId).find(s=>s.id===id);if(!source)throw new AppError('MISSING_SOURCE','A render source is unavailable.');if(source.normalization?.manifest.profile!==NORMALIZATION_PROFILE||!source.playbackId){if(store.project(projectId).evidenceClass==='TEST_FIXTURE')continue;throw new AppError('SOURCE_NORMALIZATION_REQUIRED','Prepare the mapped playback proxy before rendering this recording.',409);}const {manifest,mappingId,manifestId}=source.normalization,mapping=store.asset(mappingId),proxy=store.asset(source.playbackId),saved=store.asset(manifestId);if(manifest.source.id!==id||manifest.source.sha256!==source.sha256||manifest.mapping.sha256!==mapping.sha256||manifest.proxy.sha256!==proxy.sha256)throw new AppError('SOURCE_MAPPING_MISMATCH','The stored source mapping does not match these immutable assets.');for(const asset of [proxy,saved])if(await hashFile(await contained(join(store.root,'assets'),asset.path))!==asset.sha256)throw new AppError('SOURCE_MAPPING_MISMATCH','A mapped playback artifact changed.');const map=await loadPlaybackMap(store.root,mapping.path,mapping.sha256,manifest);maps[id]=slicePlaybackMap(map,compiled.map.filter(clip=>clip.assetId===id).map(clip=>({startUs:clip.inUs,endUs:clip.kind==='HOLD'?Math.min(source.durationUs,clip.inUs+1):clip.outUs})));aliases[id]=proxy.id;
 // Enhancement never alters sources: it is applied only to a finished export the owner chooses (2026-10-01). Earlier
 // enhanced source derivatives are not used by any edit; `variants` stays empty for the manifest's record.
 }return {playbackMaps:maps,aliases,variants};}
export interface SourceVariant {assetId:string;sha256:string;width:number;height:number;params:unknown}
