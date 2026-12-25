import React from 'react';
import {AbsoluteFill,Img,OffthreadVideo,useCurrentFrame,useVideoConfig,interpolate} from 'remotion';
import type {SceneInsert} from './contracts.js';
import type {RenderBrand} from '../renderer/types.js';
export interface SceneProps extends Record<string,unknown>{scene:SceneInsert;brand?:RenderBrand;badge?:boolean;logoUrl?:string;imageUrl?:string;videoUrl?:string;fontFamily?:string;width:number;height:number;frames:number}
/** Exact copy, logos and numbers are local renderer layers, never generated pixels. */
export const MissingScene:React.FC<SceneProps>=p=>{
 const f=useCurrentFrame(),w=p.width,h=p.height,portrait=h>w,scale=portrait?w/1080:Math.min(w/1920,h/1080),b=p.brand,accent=b?.accent??'#ffcf72',ink=b?.text??'#ffffff';
 const opacity=interpolate(f,[0,12],[0,1],{extrapolateRight:'clamp'}),size=(n:number)=>n*scale;
 return <AbsoluteFill style={{background:b?.background??'#101923',color:ink,fontFamily:p.fontFamily??b?.fontFamily??'Arial, sans-serif',overflow:'hidden'}}>
  {p.videoUrl&&<OffthreadVideo src={p.videoUrl} muted style={{width:'100%',height:'100%',objectFit:'contain'}}/>}
  {p.imageUrl&&<Img src={p.imageUrl} style={{position:'absolute',inset:'8%',width:'84%',height:'84%',objectFit:'contain'}}/>}
  {!p.imageUrl&&!p.videoUrl&&<AbsoluteFill style={{padding:`${size(portrait?200:100)}px ${size(portrait?70:140)}px`,boxSizing:'border-box',opacity,transform:`translateY(${size((1-opacity)*8)}px)`}}>
   <div style={{width:size(72),height:size(5),background:accent,marginBottom:size(38)}}/>
   <div style={{fontSize:size(66),fontWeight:700,lineHeight:1.12,maxWidth:'94%',overflowWrap:'anywhere'}}>{p.scene.title}</div>
   <div style={{display:'flex',flexDirection:portrait||p.scene.template==='EXPLANATION'?'column':'row',gap:size(28),marginTop:size(58)}}>{p.scene.points.map((point,i)=><div key={i} style={{flex:1,borderTop:p.scene.template==='EXPLANATION'?undefined:`${size(3)}px solid ${accent}`,borderLeft:p.scene.template==='EXPLANATION'?`${size(3)}px solid ${accent}`:undefined,padding:size(24),background:b?.primary??'#294761',borderRadius:size(10),fontSize:size(36),lineHeight:1.35,minWidth:0,overflowWrap:'anywhere'}}>{p.scene.template==='PROCESS'&&<div style={{fontSize:size(22),color:accent,marginBottom:size(14)}}>{String(i+1).padStart(2,'0')} →</div>}{point}</div>)}</div>
  </AbsoluteFill>}
  {(p.imageUrl||p.videoUrl)&&<div style={{position:'absolute',left:'7%',right:'7%',bottom:'7%',padding:size(20),fontSize:size(32),lineHeight:1.25,background:b?.background??'#101923',borderLeft:`${size(4)}px solid ${accent}`}}>{p.scene.title}{p.videoUrl&&<span style={{fontSize:size(20),marginLeft:size(22)}}>Illustrative AI footage</span>}</div>}
  {p.scene.narration&&<div style={{position:'absolute',left:'7%',right:'7%',bottom:'2%',padding:size(14),fontSize:size(26),lineHeight:1.22,textAlign:'center',background:b?.background??'#101923'}}>{p.scene.narration}</div>}
  {/* A made scene becomes footage of final exports, so it never carries the corner badge. */}
  {b&&p.badge===true&&<div style={{position:'absolute',right:'7%',top:'5%',display:'flex',alignItems:'center',gap:size(16),fontSize:size(24)}}>{p.logoUrl&&<Img src={p.logoUrl} style={{width:size(64),height:size(64),objectFit:'contain'}}/>}{b.wordmark}</div>}
 </AbsoluteFill>;
};
