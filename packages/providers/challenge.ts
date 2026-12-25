import {randomInt} from 'node:crypto';
import {deflateSync} from 'node:zlib';

/** Live vision proof material. Values are random per run and never appear in filenames, prompts or events. */
const GLYPHS:Record<string,string[]>={
 A:['01110','10001','10001','11111','10001','10001','10001'],C:['01110','10001','10000','10000','10000','10001','01110'],
 E:['11111','10000','10000','11110','10000','10000','11111'],F:['11111','10000','10000','11110','10000','10000','10000'],
 H:['10001','10001','10001','11111','10001','10001','10001'],K:['10001','10010','10100','11000','10100','10010','10001'],
 L:['10000','10000','10000','10000','10000','10000','11111'],P:['11110','10001','10001','11110','10000','10000','10000'],
 R:['11110','10001','10001','11110','10100','10010','10001'],T:['11111','00100','00100','00100','00100','00100','00100'],
 U:['10001','10001','10001','10001','10001','10001','01110'],X:['10001','10001','01010','00100','01010','10001','10001'],
 2:['01110','10001','00001','00010','00100','01000','11111'],3:['11110','00001','00001','01110','00001','00001','11110'],
 4:['00010','00110','01010','10010','11111','00010','00010'],5:['11111','10000','11110','00001','00001','10001','01110'],
 6:['00110','01000','10000','11110','10001','10001','01110'],7:['11111','00001','00010','00100','01000','01000','01000'],
 8:['01110','10001','10001','01110','10001','10001','01110'],9:['01110','10001','10001','01111','00001','00010','01100'],
};
export const CHALLENGE_ALPHABET=Object.keys(GLYPHS).join('');
export const QUADRANTS=['TOP_LEFT','TOP_RIGHT','BOTTOM_LEFT','BOTTOM_RIGHT'] as const;
export type Quadrant=typeof QUADRANTS[number];
export interface ChallengeFrame {code:string;quadrant:Quadrant;png:Buffer}
const WIDTH=960,HEIGHT=540,SCALE=10;

function crcTable(){const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;}
const CRC=crcTable();
function crc32(buf:Buffer){let c=0xffffffff;for(const b of buf)c=CRC[(c^b)&0xff]^(c>>>8);return (c^0xffffffff)>>>0;}
function chunk(type:string,data:Buffer){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type,'ascii'),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(body));return Buffer.concat([len,body,crc]);}
/** Grayscale 8-bit PNG. */
export function encodeGrayPng(pixels:Uint8Array,width:number,height:number):Buffer{
 const raw=Buffer.alloc((width+1)*height);for(let y=0;y<height;y++){raw[y*(width+1)]=0;Buffer.from(pixels.buffer,pixels.byteOffset+y*width,width).copy(raw,y*(width+1)+1);}
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=0;ihdr[10]=0;ihdr[11]=0;ihdr[12]=0;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
export function randomCode(length=5){let s='';for(let i=0;i<length;i++)s+=CHALLENGE_ALPHABET[randomInt(CHALLENGE_ALPHABET.length)];return s;}
export function renderChallenge(code:string,quadrant:Quadrant):Buffer{
 const pixels=new Uint8Array(WIDTH*HEIGHT).fill(255),charW=6*SCALE,textW=code.length*charW-SCALE,textH=7*SCALE;
 const x0=(quadrant.endsWith('LEFT')?WIDTH/4:3*WIDTH/4)-textW/2,y0=(quadrant.startsWith('TOP')?HEIGHT/4:3*HEIGHT/4)-textH/2;
 // Quadrant guides make location unambiguous without naming it.
 for(let x=0;x<WIDTH;x++)pixels[(HEIGHT/2)*WIDTH+x]=200;for(let y=0;y<HEIGHT;y++)pixels[y*WIDTH+WIDTH/2]=200;
 [...code].forEach((ch,i)=>{const g=GLYPHS[ch];if(!g)throw new Error('Unsupported challenge glyph');g.forEach((row,gy)=>[...row].forEach((bit,gx)=>{if(bit!=='1')return;for(let dy=0;dy<SCALE;dy++)for(let dx=0;dx<SCALE;dx++)pixels[(Math.round(y0)+gy*SCALE+dy)*WIDTH+Math.round(x0)+i*charW+gx*SCALE+dx]=0;}));});
 return encodeGrayPng(pixels,WIDTH,HEIGHT);
}
/** Three-frame before/after sequence: frames 1→2 keep the code and move it; frame 3 changes the code. */
export function createChallengeSequence():ChallengeFrame[]{
 const first=randomCode();let second=randomCode();while(second===first)second=randomCode();
 const q1=QUADRANTS[randomInt(4)];let q2=QUADRANTS[randomInt(4)];while(q2===q1)q2=QUADRANTS[randomInt(4)];const q3=QUADRANTS[randomInt(4)];
 return [{code:first,quadrant:q1},{code:first,quadrant:q2},{code:second,quadrant:q3}].map(f=>({...f,png:renderChallenge(f.code,f.quadrant)}));
}
export interface ChallengeAnswer {frames:{index:number;code:string;quadrant:string}[];codeChangedAtFrame:number}
export function gradeChallenge(expected:ChallengeFrame[],answer:ChallengeAnswer){
 const frames=expected.map((f,i)=>{const a=answer.frames.find(x=>x.index===i+1);return {index:i+1,codeCorrect:a?.code.toUpperCase().replace(/\s/g,'')===f.code,quadrantCorrect:a?.quadrant===f.quadrant};});
 const changeCorrect=answer.codeChangedAtFrame===3;
 return {passed:frames.every(f=>f.codeCorrect&&f.quadrantCorrect)&&changeCorrect,frames,changeCorrect};
}
