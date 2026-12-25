/**
 * Visible calibration marker shared by the browser recorder and the media detector.
 *
 * The recorder paints a full-viewport black overlay with four magenta corner squares and a
 * 2 x 20 grid of black/white cells. Everything is laid out in viewport fractions, so the
 * detector needs no prior knowledge of the viewport or the OBS crop/scale: the magenta corner
 * extents ARE the viewport rectangle inside the video frame.
 *
 * 40 payload bits: 16-bit marker code, 3-bit position, 13-bit elapsed milliseconds since the
 * marker's first painted frame (updated on every animation frame), CRC-8 over the first 32 bits.
 * The elapsed field lets every recorded video frame of the marker become one timing sample.
 *
 * `markerBits` below is duplicated verbatim inside apps/recorder-extension/recorder.js (Chrome
 * serializes that function, so it cannot import). tests/capture-sync.test.ts checks parity.
 */
export const MARKER_POSITIONS=['start','end','pause','resume','manual'] as const;
export type MarkerPosition=typeof MARKER_POSITIONS[number];
export const MARKER_LAYOUT=Object.freeze({cols:20,rows:2,left:0.2,cellWidth:0.03,top:0.42,cellHeight:0.08,cornerCss:40,maxElapsedMs:8191,visibleMs:1500});

export function markerBits(code:number,position:number,elapsedMs:number):number[]{
 const bits:number[]=[];const push=(value:number,width:number)=>{for(let i=width-1;i>=0;i--)bits.push((value>>>i)&1);};
 push(code&0xffff,16);push(position&7,3);push(Math.max(0,Math.min(8191,Math.round(elapsedMs))),13);
 let crc=0;for(let i=0;i<32;i++){const bit=bits[i]^((crc>>>7)&1);crc=(crc<<1)&0xff;if(bit)crc^=0x07;}push(crc,8);return bits;
}

export type MarkerFrameReading={code:number;position:MarkerPosition;elapsedMs:number;rect:{x:number;y:number;width:number;height:number};residualPixels:number};

const magenta=(buf:Uint8Array,i:number)=>buf[i]>150&&buf[i+2]>150&&buf[i+1]<110;
const luma=(buf:Uint8Array,i:number)=>0.299*buf[i]+0.587*buf[i+1]+0.114*buf[i+2];

/** Decode one RGB24 frame. Returns null unless all four corners and the CRC agree. */
export function decodeMarkerFrame(rgb:Uint8Array,width:number,height:number):MarkerFrameReading|null{
 if(rgb.length<width*height*3||width<64||height<48)return null;
 // Coarse gate: a real marker has four corner squares of at least ~1% of the frame.
 let hits=0;for(let y=0;y<height;y+=4)for(let x=0;x<width;x+=4)if(magenta(rgb,(y*width+x)*3))hits++;
 if(hits<8)return null;
 let minX=width,minY=height,maxX=-1,maxY=-1;
 for(let y=0;y<height;y++){const row=y*width*3;for(let x=0;x<width;x++)if(magenta(rgb,row+x*3)){if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}}
 const w=maxX-minX+1,h=maxY-minY+1;if(w<48||h<32)return null;
 // Corner squares: measure each square's own outer edges; disagreement means crop/skew/foreign magenta.
 const probe=Math.max(3,Math.round(Math.min(w,h)*0.012));
 const edges:number[]=[];
 const corner=(cx:number,cy:number,dx:number,dy:number)=>{
  let solid=0;for(let j=0;j<probe;j++)for(let i=0;i<probe;i++)if(magenta(rgb,((cy+dy*j)*width+(cx+dx*i))*3))solid++;
  if(solid<probe*probe*0.8)return false;
  let ex=cx;while(ex-dx>=0&&ex-dx<width&&magenta(rgb,((cy+dy*Math.floor(probe/2))*width+(ex-dx))*3))ex-=dx;
  let ey=cy;while(ey-dy>=0&&ey-dy<height&&magenta(rgb,((ey-dy)*width+(cx+dx*Math.floor(probe/2)))*3))ey-=dy;
  edges.push(ex,ey);return true;
 };
 if(!corner(minX+1,minY+1,1,1)||!corner(maxX-1,minY+1,-1,1)||!corner(minX+1,maxY-1,1,-1)||!corner(maxX-1,maxY-1,-1,-1))return null;
 const [tlx,tly,trx,try_,blx,bly,brx,bry]=edges;
 const residualPixels=Math.max(Math.abs(tlx-blx),Math.abs(trx-brx),Math.abs(tly-try_),Math.abs(bly-bry));
 const L=MARKER_LAYOUT,bits:number[]=[];
 for(let r=0;r<L.rows;r++)for(let c=0;c<L.cols;c++){
  const x0=minX+w*(L.left+c*L.cellWidth),y0=minY+h*(L.top+r*L.cellHeight),cw=w*L.cellWidth,ch=h*L.cellHeight;
  let sum=0,n=0;for(let y=Math.round(y0+ch*0.3);y<Math.round(y0+ch*0.7);y++)for(let x=Math.round(x0+cw*0.3);x<Math.round(x0+cw*0.7);x++){sum+=luma(rgb,(y*width+x)*3);n++;}
  if(!n)return null;const mean=sum/n;if(mean>80&&mean<170)return null;bits.push(mean>=170?1:0);
 }
 const read=(from:number,count:number)=>bits.slice(from,from+count).reduce((v,b)=>v*2+b,0);
 const code=read(0,16),position=read(16,3),elapsedMs=read(19,13);
 if(position>=MARKER_POSITIONS.length)return null;
 const expected=markerBits(code,position,elapsedMs);if(expected.some((b,i)=>b!==bits[i]))return null;
 return {code,position:MARKER_POSITIONS[position],elapsedMs,rect:{x:minX,y:minY,width:w,height:h},residualPixels};
}

/** Test/fixture renderer: paints the exact recorder layout into an RGB24 frame region. */
export function paintMarkerFrame(rgb:Uint8Array,width:number,rect:{x:number;y:number;width:number;height:number},code:number,position:MarkerPosition,elapsedMs:number,cornerPx:number){
 const set=(x:number,y:number,r:number,g:number,b:number)=>{const i=(y*width+x)*3;rgb[i]=r;rgb[i+1]=g;rgb[i+2]=b;};
 for(let y=rect.y;y<rect.y+rect.height;y++)for(let x=rect.x;x<rect.x+rect.width;x++)set(x,y,0,0,0);
 for(const [cx,cy] of [[rect.x,rect.y],[rect.x+rect.width-cornerPx,rect.y],[rect.x,rect.y+rect.height-cornerPx],[rect.x+rect.width-cornerPx,rect.y+rect.height-cornerPx]])for(let y=cy;y<cy+cornerPx;y++)for(let x=cx;x<cx+cornerPx;x++)set(x,y,255,0,255);
 const L=MARKER_LAYOUT,bits=markerBits(code,MARKER_POSITIONS.indexOf(position),elapsedMs);
 bits.forEach((bit,index)=>{if(!bit)return;const r=Math.floor(index/L.cols),c=index%L.cols;const x0=Math.round(rect.x+rect.width*(L.left+c*L.cellWidth)),x1=Math.round(rect.x+rect.width*(L.left+(c+1)*L.cellWidth)),y0=Math.round(rect.y+rect.height*(L.top+r*L.cellHeight)),y1=Math.round(rect.y+rect.height*(L.top+(r+1)*L.cellHeight));for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)set(x,y,255,255,255);});
}
