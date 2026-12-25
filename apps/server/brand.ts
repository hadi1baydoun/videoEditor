import type {FastifyInstance} from 'fastify';
import {randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {open,rm} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {join} from 'node:path';
import {Store} from '../../packages/core/store.js';
import {AppError} from '../../packages/core/contracts.js';
import {currentBrand,saveBrand} from '../../packages/core/brand.js';
import {contained,tools,run,commitFile} from '../../packages/core/media.js';
export function registerBrand(app:FastifyInstance,store:Store,changed:()=>void){
 app.get('/api/brand',async()=>currentBrand(store));app.post('/api/brand',async req=>{const value=saveBrand(store,req.body);changed();return value;});
 // A real place to upload the logo — PNG, JPEG or WebP up to 20 MB, any size. The stored copy is a
 // PNG of at most 2048 px on its long side (transparency kept), so every film gets a sharp, light logo.
 app.post('/api/brand/logo',async req=>{const upload=await req.file({limits:{fileSize:20*1024*1024,files:1,fields:0,parts:1}});if(!upload)throw new AppError('LOGO_REQUIRED','Choose a PNG, JPG or WebP logo.');const staging=await contained(store.root,join(store.root,'staging')),file=join(staging,`${randomUUID()}.logo`),out=`${file}.png`;try{await pipeline(upload.file,createWriteStream(file,{flags:'wx'}));if(upload.file.truncated)throw new AppError('LOGO_TOO_LARGE','Logos can be up to 20 MB.',413);const handle=await open(file,'r');let kind='';try{const header=Buffer.alloc(12);await handle.read(header,0,12,0);kind=header.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':header[0]===255&&header[1]===216&&header[2]===255?'jpeg':header.subarray(0,4).toString('ascii')==='RIFF'&&header.subarray(8,12).toString('ascii')==='WEBP'?'webp':'';}finally{await handle.close();}if(!kind)throw new AppError('INVALID_LOGO','Use a PNG, JPG or WebP logo.');const native=await tools(),probe=await run(native.ffprobe,['-v','error','-protocol_whitelist','file,pipe','-show_streams','-of','json',file]),streams=JSON.parse(probe.stdout).streams;if(!Array.isArray(streams)||streams.length<1||!(streams[0].width>0)||!(streams[0].height>0))throw new AppError('INVALID_LOGO','This file could not be read as an image.');const w0=streams[0].width,h0=streams[0].height,k=Math.min(1,2048/Math.max(w0,h0)),w=Math.max(1,Math.round(w0*k)),h=Math.max(1,Math.round(h0*k));await run(native.ffmpeg,['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe','-i',file,'-frames:v','1','-vf',`scale=${w}:${h}:flags=lanczos,format=rgba`,'-y',out]);const asset=await commitFile(store,out,'image/png',{kind:'OWNER_BRAND_LOGO',width:w,height:h});return {assetId:asset.id,sha256:asset.sha256,mime:'image/png',width:w,height:h};}finally{await rm(file,{force:true});await rm(out,{force:true}).catch(()=>{});}});
}
