import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Store } from './store.js';
import { contained,hashFile } from './media.js';
import { AppError } from './contracts.js';
// A per-render capability exposes only this exact plan's immutable assets.
export async function serveRenderAssets(store:Store,assetIds:string[],aliases:Record<string,string>={}){
 const token=randomBytes(32).toString('hex');const assets=new Map<string,ReturnType<Store['asset']>>();
 for(const id of new Set(assetIds)){const asset=store.asset(aliases[id]??id);await contained(join(store.root,'assets'),asset.path);if(await hashFile(asset.path)!==asset.sha256)throw new AppError('SOURCE_CHANGED','Render asset failed its integrity check.');assets.set(id,asset);}
 const server=createServer((req,res)=>{const url=new URL(req.url??'/', 'http://127.0.0.1');const id=url.pathname.slice(1);const a=assets.get(id);if(!['GET','HEAD'].includes(req.method??'')||url.searchParams.get('token')!==token||!a){res.writeHead(403);res.end();return;}res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Content-Type',a.mime==='application/octet-stream'?'video/mp4':a.mime);res.setHeader('Accept-Ranges','bytes');res.setHeader('X-Content-Type-Options','nosniff');let start=0,end=a.size-1;const range=req.headers.range;if(range){const match=/^bytes=(\d+)-(\d*)$/.exec(range);if(!match){res.writeHead(416);res.end();return;}start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),end):end;if(start>end||start>=a.size){res.writeHead(416);res.end();return;}res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${a.size}`);}res.setHeader('Content-Length',end-start+1);if(req.method==='HEAD'){res.end();return;}const stream=createReadStream(a.path,{start,end});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);});
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=(server.address() as {port:number}).port;
 return {urls:Object.fromEntries([...assets.keys()].map(id=>[id,`http://127.0.0.1:${port}/${id}?token=${token}`])),close:()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();})};
}
