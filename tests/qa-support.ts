import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Store} from '../packages/core/store.js';
import {QaService} from '../packages/qa/service.js';
import {rubricKeys,type QaReview} from '../packages/qa/contracts.js';

/** Native checks plus explicitly synthetic review-protocol actor. Never owner or provider proof. */
export async function runFixtureQa(store:Store,projectId:string,versionId:string){
  assert.equal(store.project(projectId).evidenceClass,'TEST_FIXTURE');const qa=new QaService(store),version=store.version(projectId,versionId),queued=qa.queue(projectId,{versionId,planHash:version.hash});
  const job=store.updateJob(queued.job.id,{status:'RUNNING',attempts:queued.job.attempts+1});const report=await qa.execute(job);store.updateJob(job.id,{status:'SUCCEEDED',stage:'Complete',error:null});
  const rubric=Object.fromEntries(rubricKeys.map(key=>[key,'ACCEPTABLE'])) as QaReview['rubric'];if(report.checks.find(check=>check.id==='audio-presence')?.status==='NOT_APPLICABLE'){rubric.voicePronunciation='NOT_APPLICABLE';rubric.audioBalance='NOT_APPLICABLE';}rubric.shortFormCoherence='NOT_APPLICABLE';
  const review=await qa.recordReview(projectId,{requestId:randomUUID(),reportId:report.id,reportHash:report.reportHash,previewHash:report.previewHash,expectedLatestReviewId:null,watchedFullPreview:true,rubric,observations:[{timeUs:0,category:'READABILITY',verdict:'ACCEPTABLE',note:'TEST_FIXTURE review protocol actor only. This record tests exact hash binding and is not real owner acceptance or provider visual QA.',evidenceIds:report.images.slice(0,2).map(image=>image.id)}],findingDecisions:report.checks.filter(check=>check.status==='WARNING').map(check=>({findingId:check.id,decision:'EXPECTED',reason:'TEST_FIXTURE intentionally exercises the review decision contract. No owner or native vision inspection is claimed.'})),action:'RECORD_EXACT_PREVIEW_REVIEW'});
  return{qa,report,review,job};
}
