import React from 'react';
// ScratchCanvasOverlay uses the shared pokemonSpriteTexture facing and mouth-origin analysis.
import { ScratchCanvasOverlay, type ScratchCanvasOverlayProps } from './ScratchAttack';
import { preloadModuleOnce } from '../services/assetPreloader';

export type PoisonJabCanvasOverlayProps = ScratchCanvasOverlayProps;
export function prewarmPoisonJabAssets(_pokemonId?: number): Promise<void> {
  return preloadModuleOnce('fx:poisonJabAssets', async () => undefined);
}
export const PoisonJabCanvasOverlay: React.FC<PoisonJabCanvasOverlayProps> = (props) => (
  <ScratchCanvasOverlay {...props} />
);
export default PoisonJabCanvasOverlay;
