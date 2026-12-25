import { CaptureOriginSchema, SafeLabelSchema } from './contracts.js';

const routeWords=new Set(['home','dashboard','projects','project','settings','help','about','results','result','reports','report','editor','builder','backtest','backtests','strategies','strategy','new','edit','view','overview','search','login','logout','account','profile','docs']);
/** Unknown path segments are redacted too: removing only query/fragment leaks IDs. */
export function sanitizeLocation(value:string):{origin:string;pathname:string}|null{
 try{const url=new URL(value);if(url.username||url.password||!CaptureOriginSchema.safeParse(url.origin).success)return null;const segments=url.pathname.split('/').filter(Boolean).slice(0,12).map(segment=>routeWords.has(segment)?segment:'~');return {origin:url.origin,pathname:'/'+segments.join('/')};}catch{return null;}
}
export function sanitizeLabel(value:unknown):string{
 if(typeof value!=='string')return 'unknown';const candidate=value.trim().toLowerCase();return SafeLabelSchema.safeParse(candidate).success?candidate:'unknown';
}
export function loopbackBase(value:string):string{
 const url=new URL(value);if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Use http://127.0.0.1:<port> only.');return url.origin;
}
