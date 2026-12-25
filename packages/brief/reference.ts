import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { AppError } from '../core/contracts.js';
import { publicGet, type PublicResponse } from '../music/network.js';

export function referenceHostname(value: string) {
  const hostname = value.toLowerCase();
  if (hostname !== value.trim().toLowerCase() || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname) || isIP(hostname) || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(hostname)) throw new AppError('REFERENCE_HOST_DENIED', 'Choose an exact public domain name. Local hosts, IP addresses and wildcard domains are not permitted.');
  return hostname;
}
export function referenceUrl(value: string) {
  let url: URL; try { url = new URL(value); } catch { throw new AppError('REFERENCE_URL_DENIED', 'Enter a public HTTPS reference URL.'); }
  referenceHostname(url.hostname);
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || url.hash || [...url.searchParams.keys()].some(key => /token|secret|auth|password|credential|signature|session|api.?key|^key$/i.test(key))) throw new AppError('REFERENCE_URL_DENIED', 'Use public HTTPS without credentials, fragments, signed access or authentication parameters.');
  return url;
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function entities(value: string) { return value.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[a-f\d]{1,6});/gi, entity => { const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' }; if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]; const num = entity.startsWith('&#x') ? parseInt(entity.slice(3,-1),16) : Number(entity.slice(2,-1)); return Number.isInteger(num) && num > 0 && num <= 0x10ffff && !(num >= 0xd800 && num <= 0xdfff) ? String.fromCodePoint(num) : ''; }); }
function clean(value: string) { return entities(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim(); }
function htmlText(raw: string) {
  const lower=raw.toLowerCase(), parts:string[]=[];let position=0,title='',publishedAt:string|null=null,tags=0;
  // Advance monotonically; avoid regex stripping that can backtrack across malformed pages.
  while(position<raw.length){const open=raw.indexOf('<',position);if(open<0){parts.push(raw.slice(position));break;}parts.push(raw.slice(position,open));
    if(raw.startsWith('<!--',open)){const close=raw.indexOf('-->',open+4);if(close<0)break;position=close+3;continue;}
    const close=raw.indexOf('>',open+1);if(close<0)break;if(close-open>8192||++tags>20000)throw new AppError('REFERENCE_PARSE_LIMIT','This public page exceeds the bounded text parser. No page code was executed.');
    const tag=raw.slice(open+1,close),name=tag.match(/^\s*(\/?)([a-z][a-z0-9:-]{0,63})\b/i),kind=name?.[2].toLowerCase();position=close+1;
    if(kind==='meta'){const attrs:Record<string,string>={};for(const match of tag.slice(0,4000).matchAll(/([a-z:-]{1,64})\s*=\s*["']([^"']{0,2048})["']/gi))attrs[match[1].toLowerCase()]=entities(match[2]);if((attrs.property??attrs.name)==='article:published_time'&&/^\d{4}-\d{2}-\d{2}T/.test(attrs.content??'')&&Number.isFinite(Date.parse(attrs.content)))publishedAt=new Date(attrs.content).toISOString();}
    if(kind&&!name?.[1]&&['script','style','template','noscript','svg','iframe','title'].includes(kind)){const end=lower.indexOf(`</${kind}`,position);if(kind==='title')title=clean(raw.slice(position,end<0?position:Math.min(end,position+1000)).replace(/<[^>]{0,1000}>/g,' ')).slice(0,300);if(end<0)break;const endTag=raw.indexOf('>',end);if(endTag<0)break;position=endTag+1;}
    parts.push(' ');
  }
  return {title,publishedAt,text:parts.join(' ')};
}
/** Text only: no scripts, embeds, cookies, images, media download or follow-up URL requests. */
export function extractReference(response: PublicResponse) {
  if (response.status !== 200 || !['text/html', 'text/plain', 'application/xhtml+xml'].includes(response.contentType) || response.body.length > 512 * 1024) throw new AppError('REFERENCE_CONTENT_DENIED', 'Reference retrieval accepts at most 512 KiB of public HTML or plain text. Media and other files are not imported.');
  let raw: string; try { raw = new TextDecoder('utf-8', { fatal: true }).decode(response.body); } catch { throw new AppError('REFERENCE_ENCODING_UNSUPPORTED', 'This reference is not readable UTF-8 text. Keep its source URL in local notes if needed.'); }
  let title = '', publishedAt: string | null = null, text = raw;
  if (response.contentType !== 'text/plain') ({title,publishedAt,text}=htmlText(raw));
  const excerpt = clean(text).slice(0,4000);
  if (!excerpt) throw new AppError('REFERENCE_TEXT_UNAVAILABLE', 'No usable public text was found. This page may need login or client-side rendering; no workaround was attempted.');
  return { title, excerpt, publishedAt, bodyHash: digest(response.body), textHash: digest(excerpt), contentType: response.contentType, fetchedBytes: response.body.length };
}
export async function fetchPublicReference(value: string, approvedHostname: string) {
  const url = referenceUrl(value);
  if (url.hostname !== approvedHostname) throw new AppError('REFERENCE_HOST_REVIEW_REQUIRED', 'Review and allow this exact reference domain before fetching it.', 409);
  try { return extractReference(await publicGet(url.href, [approvedHostname], 512 * 1024)); }
  catch (error) { if (error instanceof AppError && error.code.startsWith('MUSIC_')) throw new AppError('REFERENCE_FETCH_BLOCKED', 'The public reference could not be retrieved safely. Public DNS, HTTPS, size and redirect restrictions remain enforced; no retry or login was attempted.', 502); throw error; }
}
