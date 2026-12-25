import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {bundle} from '@remotion/bundler';
import {renderMedia,selectComposition,makeCancelSignal} from '@remotion/renderer';
import {managedBundleDirectory,findBrowser} from '../renderer/render.js';
import {hashJson, type Store} from '../core/store.js';
import {serveRenderAssets} from '../core/render-server.js';
import {contained} from '../core/media.js';
import type {SceneProps} from './scene.js';

export async function renderScene(store:Store,props:SceneProps,output:string,ids:{logo?:string;image?:string;video?:string},signal?:AbortSignal){
 const directory=resolve('packages/scenes'),identity=hashJson(await Promise.all(['index.tsx','scene.tsx','contracts.ts'].map(n=>readFile(join(directory,n),'utf8')))),out=await managedBundleDirectory(store.root,'missing-scenes',identity,`process-${process.pid}`);
 const serveUrl=await bundle({entryPoint:join(directory,'index.tsx'),publicDir:null,outDir:out,webpackOverride:c=>({...c,resolve:{...c.resolve,extensionAlias:{...c.resolve?.extensionAlias,'.js':['.js','.ts','.tsx']}}})});
 const html=join(serveUrl,'index.html'),content=await readFile(html,'utf8');
 await writeFile(html,content.replace(/<head(?:\s[^>]*)?>/i,h=>`${h}<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: http://127.0.0.1:*; media-src http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:*; font-src 'none'; object-src 'none'; base-uri 'none'">`));
 const assets=await serveRenderAssets(store,Object.values(ids).filter((id):id is string=>!!id));
 const inputProps={...props,logoUrl:ids.logo?assets.urls[ids.logo]:undefined,imageUrl:ids.image?assets.urls[ids.image]:undefined,videoUrl:ids.video?assets.urls[ids.video]:undefined};
 const browserExecutable=await findBrowser(),{cancel,cancelSignal}=makeCancelSignal(),abort=()=>cancel();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)cancel();
 try{const composition=await selectComposition({serveUrl,id:'MissingScene',inputProps,browserExecutable});await contained(store.root,out);await renderMedia({serveUrl,composition,inputProps,browserExecutable,codec:'h264',pixelFormat:'yuv420p',outputLocation:output,concurrency:1,cancelSignal,timeoutInMilliseconds:120_000,overwrite:false,licenseKey:null,isProduction:false});}
 finally{signal?.removeEventListener('abort',abort);await assets.close();}
}
