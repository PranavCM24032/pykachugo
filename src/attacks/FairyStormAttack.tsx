import React from 'react';
import {
  ConicalStormBase,
  type ConicalStormTheme,
  type StormOverlayProps,
  prewarmConicalStormAssets,
} from './ConicalStormBase';

/** Fairy Wind Storm (#28 Fairy) — Rose-Magenta & Pearl-Lavender Conical Vortex */
export const SYLVEON_ID = 700;

const FAIRY_STORM_THEME: ConicalStormTheme = {
  cacheKey: 'FAIRY_STORM',
  defaultPokemonId: SYLVEON_ID,
  fallbackPokemonId: 282, // Gardevoir
  mistPalettes: [
    { hi: 'rgba(216, 118, 194, 0.50)', mid: 'rgba(148, 62, 152, 0.44)', edge: 'rgba(98, 34, 116, 0.0)' },
    { hi: 'rgba(255, 188, 234, 0.58)', mid: 'rgba(232, 132, 214, 0.36)', edge: 'rgba(188, 98, 204, 0.0)' },
    { hi: 'rgba(255, 244, 252, 0.68)', mid: 'rgba(248, 204, 255, 0.32)', edge: 'rgba(224, 176, 255, 0.0)' },
  ],
  bodyStops: ['rgba(255, 222, 246, ', 'rgba(242, 148, 218, ', 'rgba(158, 72, 166, ', 'rgba(236, 186, 255, '],
  bodyAlphas: [0.28, 0.40, 0.40, 0.24],
  frontBrightRibbon: 'rgba(255, 242, 252, ',
  frontSoftRibbon: 'rgba(255, 166, 230, ',
  backRibbon: 'rgba(198, 112, 206, ',
  additiveFront: true,
  haloStops: ['rgba(255, 240, 252, ', 'rgba(255, 174, 234, ', 'rgba(220, 132, 244, 0)'],
  collarStops: ['rgba(255, 230, 248, ', 'rgba(240, 146, 222, ', 'rgba(190, 96, 208, 0)'],
  shearRing: 'rgba(255, 220, 248, ',
  debrisShape: 'sparkle',
  debrisCount: 34,
  debrisColors: [
    'rgba(255, 248, 255, 0.96)',
    'rgba(255, 182, 232, 0.92)',
    'rgba(222, 186, 255, 0.90)',
    'rgba(255, 234, 172, 0.92)',
  ],
  spinBoost: 0.95,
};

export type FairyStormCanvasOverlayProps = StormOverlayProps;

export function prewarmFairyStormAssets(pokemonId?: number): Promise<void> {
  return prewarmConicalStormAssets(FAIRY_STORM_THEME, pokemonId);
}

export const FairyStormCanvasOverlay: React.FC<FairyStormCanvasOverlayProps> = (props) => (
  <ConicalStormBase {...props} theme={FAIRY_STORM_THEME} />
);

export default FairyStormCanvasOverlay;
