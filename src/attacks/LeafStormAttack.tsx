import React from 'react';
import {
  ConicalStormBase,
  type ConicalStormTheme,
  type StormOverlayProps,
  prewarmConicalStormAssets,
} from './ConicalStormBase';

/** Leaf Storm (#31 Grass) — Forest-Emerald & Sunlit Lime Conical Razor-Leaf Vortex */
export const SCEPTILE_ID = 254;

const LEAF_STORM_THEME: ConicalStormTheme = {
  cacheKey: 'LEAF_STORM',
  defaultPokemonId: SCEPTILE_ID,
  fallbackPokemonId: 497, // Serperior
  mistPalettes: [
    { hi: 'rgba(56, 146, 86, 0.54)', mid: 'rgba(22, 78, 46, 0.46)', edge: 'rgba(12, 46, 28, 0.0)' },
    { hi: 'rgba(122, 216, 128, 0.58)', mid: 'rgba(58, 168, 88, 0.36)', edge: 'rgba(34, 118, 62, 0.0)' },
    { hi: 'rgba(224, 255, 198, 0.66)', mid: 'rgba(158, 238, 134, 0.30)', edge: 'rgba(104, 208, 108, 0.0)' },
  ],
  bodyStops: ['rgba(212, 252, 192, ', 'rgba(92, 198, 108, ', 'rgba(30, 96, 56, ', 'rgba(148, 228, 132, '],
  bodyAlphas: [0.26, 0.42, 0.44, 0.22],
  frontBrightRibbon: 'rgba(228, 255, 202, ',
  frontSoftRibbon: 'rgba(116, 228, 124, ',
  backRibbon: 'rgba(58, 152, 84, ',
  additiveFront: false,
  haloStops: ['rgba(232, 255, 208, ', 'rgba(136, 232, 136, ', 'rgba(64, 176, 92, 0)'],
  collarStops: ['rgba(220, 252, 194, ', 'rgba(98, 204, 108, ', 'rgba(42, 136, 68, 0)'],
  shearRing: 'rgba(202, 250, 174, ',
  debrisShape: 'dense_leaf',
  debrisCount: 44,
  debrisColors: [
    'rgba(46, 178, 78, 0.95)',
    'rgba(106, 222, 88, 0.94)',
    'rgba(182, 246, 112, 0.94)',
    'rgba(28, 126, 60, 0.92)',
    'rgba(226, 236, 112, 0.90)',
  ],
  spinBoost: 1.08,
};

export type LeafStormCanvasOverlayProps = StormOverlayProps;

export function prewarmLeafStormAssets(pokemonId?: number): Promise<void> {
  return prewarmConicalStormAssets(LEAF_STORM_THEME, pokemonId);
}

export const LeafStormCanvasOverlay: React.FC<LeafStormCanvasOverlayProps> = (props) => (
  <ConicalStormBase {...props} theme={LEAF_STORM_THEME} />
);

export default LeafStormCanvasOverlay;
