import React from 'react';
// MudCanvasOverlay uses the shared pokemonSpriteTexture facing and mouth-origin analysis.
import { MudCanvasOverlay, prewarmMudSplatAssets, type MudCanvasOverlayProps } from './MudAttack';

export type SandAttackCanvasOverlayProps = MudCanvasOverlayProps;
export const prewarmSandAttackAssets = (_pokemonId?: number) => prewarmMudSplatAssets();
export const SandAttackCanvasOverlay: React.FC<SandAttackCanvasOverlayProps> = (props) => (
  <MudCanvasOverlay {...props} />
);
export default SandAttackCanvasOverlay;
