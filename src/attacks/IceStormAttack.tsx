import React from 'react';
import {
  ConicalStormBase,
  type ConicalStormTheme,
  type StormOverlayProps,
  prewarmConicalStormAssets,
} from './ConicalStormBase';

/** Blizzard Vortex (#30 Ice) — Arctic Cyan, Glacier-Indigo & Snow Conical Funnel */
export const ARTICUNO_ID = 144;

const ICE_STORM_THEME: ConicalStormTheme = {
  cacheKey: 'ICE_STORM',
  defaultPokemonId: ARTICUNO_ID,
  fallbackPokemonId: 471, // Glaceon
  mistPalettes: [
    { hi: 'rgba(98, 152, 214, 0.54)', mid: 'rgba(42, 78, 138, 0.46)', edge: 'rgba(24, 46, 94, 0.0)' },
    { hi: 'rgba(168, 232, 255, 0.60)', mid: 'rgba(96, 186, 236, 0.38)', edge: 'rgba(58, 136, 198, 0.0)' },
    { hi: 'rgba(246, 254, 255, 0.72)', mid: 'rgba(196, 244, 255, 0.34)', edge: 'rgba(148, 222, 252, 0.0)' },
  ],
  bodyStops: ['rgba(232, 252, 255, ', 'rgba(128, 212, 250, ', 'rgba(54, 104, 168, ', 'rgba(190, 238, 255, '],
  bodyAlphas: [0.30, 0.42, 0.44, 0.24],
  frontBrightRibbon: 'rgba(244, 254, 255, ',
  frontSoftRibbon: 'rgba(132, 226, 255, ',
  backRibbon: 'rgba(84, 158, 218, ',
  additiveFront: false,
  haloStops: ['rgba(242, 254, 255, ', 'rgba(154, 232, 255, ', 'rgba(92, 182, 238, 0)'],
  collarStops: ['rgba(240, 253, 255, ', 'rgba(134, 218, 252, ', 'rgba(72, 152, 214, 0)'],
  shearRing: 'rgba(218, 248, 255, ',
  debrisShape: 'crystal',
  debrisCount: 34,
  debrisColors: [
    'rgba(246, 254, 255, 0.96)',
    'rgba(168, 236, 255, 0.92)',
    'rgba(114, 206, 252, 0.88)',
    'rgba(216, 246, 255, 0.94)',
  ],
  spinBoost: 1.06,
};

export type IceStormCanvasOverlayProps = StormOverlayProps;

export function prewarmIceStormAssets(pokemonId?: number): Promise<void> {
  return prewarmConicalStormAssets(ICE_STORM_THEME, pokemonId);
}

export const IceStormCanvasOverlay: React.FC<IceStormCanvasOverlayProps> = (props) => (
  <ConicalStormBase {...props} theme={ICE_STORM_THEME} />
);

export default IceStormCanvasOverlay;
