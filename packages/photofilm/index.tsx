import {Composition, registerRoot} from 'remotion';
import {PhotoFilm} from './film.js';
import {ReviewSheet, type ReviewSheetProps} from './review.js';
import type {FilmProps} from './types.js';
import {Mockup, type MockupProps} from './mockup.js';
import {layoutMock} from './mockup-layout.js';

const defaults = {purpose: 'TRAILER', width: 1920, height: 1080, fps: 30, frames: 90, photos: [], items: [], hits: [], style: {grade: 'NEON_DARK', accent: '#36e0ff', transition: 'FLASH', letterbox: true, titleFont: 'BOLD', streaks: 'HIGH', particles: 'LOW', camera: 'BOLD'}, music: null} as unknown as FilmProps;
const mock = {screen: {screen: 'DASHBOARD', device: 'LAPTOP', title: 'Overview', nav: [], cards: []}, theme: {mode: 'LIGHT', primary: '#2f7bff', secondary: '#22c55e', name: 'Brand', font: 'Inter, sans-serif', radius: 16}, variant: 0} as unknown as MockupProps;
const sheet = {title: '', frames: [], strips: [], audio: null, width: 1600, height: 1200} as unknown as ReviewSheetProps;
registerRoot(() => <>
  <Composition id="PhotoFilm" component={PhotoFilm} width={1920} height={1080} fps={30} durationInFrames={90} defaultProps={defaults}
    calculateMetadata={({props}) => ({width: props.width, height: props.height, fps: props.fps, durationInFrames: props.frames})}/>
  <Composition id="ReviewSheet" component={ReviewSheet} width={1600} height={1200} fps={30} durationInFrames={1} defaultProps={sheet}
    calculateMetadata={({props}) => ({width: props.width, height: props.height})}/>
  {/* One engine-drawn product screen (rendered as a still at 2-3×). */}
  <Composition id="Mockup" component={Mockup} width={1600} height={1000} fps={30} durationInFrames={1} defaultProps={mock}
    calculateMetadata={({props}) => {const l = layoutMock(props.screen, props.variant); return {width: l.W, height: l.H};}}/>
</>);
