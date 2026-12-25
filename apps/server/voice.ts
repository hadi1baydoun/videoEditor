import type {FastifyInstance} from 'fastify';
import {Store,now} from '../../packages/core/store.js';
import {ElevenLabsPreflight,loadVoiceKey,type VoiceObservation} from '../../packages/voice/preflight.js';
import {AppError} from '../../packages/core/contracts.js';

export function registerVoice(app:FastifyInstance,store:Store) {
  store.db.transaction(()=>{
    store.db.exec('CREATE TABLE IF NOT EXISTS service_settings(key TEXT PRIMARY KEY,json TEXT NOT NULL)');
    store.db.prepare('INSERT OR IGNORE INTO schema_migrations VALUES(5,?)').run(now());
  })();
  const read=()=>{const row=store.db.prepare("SELECT json FROM service_settings WHERE key='voice.preflight'").get();return row?JSON.parse(String(row.json)) as VoiceObservation:null;};
  app.get('/api/voice/status',async()=>read()??{profile:'development',productionActive:false,generationEnabled:false,status:'NOT_CHECKED',allowance:null});
  let flight:Promise<VoiceObservation>|null=null;
  app.post('/api/voice/preflight',async()=>{
    if(flight)return flight;
    flight=(async()=>{
      const key=await loadVoiceKey(process.cwd());if(!key)throw new AppError('VOICE_NOT_CONFIGURED','Add ELEVENLABS_API_KEY to the owner-managed local .env file. No key is sent to the browser.',409);
      const result=await new ElevenLabsPreflight(key).inspect();
      store.db.transaction(()=>{
        store.db.prepare("INSERT INTO service_settings VALUES('voice.preflight',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(result));
        if(result.developmentVoice)store.db.prepare("INSERT INTO service_settings VALUES('voice.development.voiceId',?) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify(result.developmentVoice.voiceId));
        store.audit('VOICE_READ_ONLY_PREFLIGHT',{observedAt:result.observedAt,status:result.status,generationEnabled:false});
      })();return result;
    })().finally(()=>{flight=null;});return flight;
  });
  return {read};
}
