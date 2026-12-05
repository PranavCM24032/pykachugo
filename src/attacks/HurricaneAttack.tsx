import React from 'react';
import {
  ConicalStormBase,
  type ConicalStormTheme,
  type StormOverlayProps,
  prewarmConicalStormAssets,
} from './ConicalStormBase';

/** Hurricane (#15 Flying) — Natural Conical Storm Funnel Vortex */
export const PIDGEOT_ID = 18;

const HURRICANE_THEME: ConicalStormTheme = {
  cacheKey: 'HURRICANE',
  defaultPokemonId: PIDGEOT_ID,
  fallbackPokemonId: 149, // Dragonite
  mistPalettes: [
    { hi: 'rgba(118, 146, 174, 0.52)', mid: 'rgba(64, 88, 114, 0.46)', edge: 'rgba(38, 56, 78, 0.0)' },
    { hi: 'rgba(196, 220, 240, 0.56)', mid: 'rgba(130, 166, 198, 0.36)', edge: 'rgba(92, 132, 168, 0.0)' },
    { hi: 'rgba(244, 251, 255, 0.62)', mid: 'rgba(202, 232, 248, 0.28)', edge: 'rgba(170, 218, 244, 0.0)' },
  ],
  bodyStops: ['rgba(218, 238, 252, ', 'rgba(154, 188, 218, ', 'rgba(74, 102, 130, ', 'rgba(182, 212, 236, '],
  bodyAlphas: [0.26, 0.40, 0.42, 0.20],
  frontBrightRibbon: 'rgba(238, 250, 255, ',
  frontSoftRibbon: 'rgba(176, 218, 242, ',
  backRibbon: 'rgba(128, 168, 200, ',
  additiveFront: false,
  haloStops: ['rgba(232, 248, 255, ', 'rgba(176, 222, 248, ', 'rgba(130, 188, 230, 0)'],
  collarStops: ['rgba(232, 246, 255, ', 'rgba(154, 194, 224, ', 'rgba(110, 150, 185, 0)'],
  shearRing: 'rgba(230, 246, 255, ',
  debrisShape: 'leaf',
  debrisCount: 24,
  debrisColors: [
    'rgba(195, 225, 240, 0.85)',
    'rgba(130, 178, 165, 0.78)',
    'rgba(224, 242, 255, 0.90)',
    'rgba(105, 132, 158, 0.75)',
  ],
  spinBoost: 1.0,
};

export type HurricaneCanvasOverlayProps = StormOverlayProps;

export function prewarmHurricaneAssets(pokemonId?: number): Promise<void> {
  return prewarmConicalStormAssets(HURRICANE_THEME, pokemonId);
}

export const HurricaneCanvasOverlay: React.FC<HurricaneCanvasOverlayProps> = (props) => (
  <ConicalStormBase {...props} theme={HURRICANE_THEME} />
);

export default HurricaneCanvasOverlay;
