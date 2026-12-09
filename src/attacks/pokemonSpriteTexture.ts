import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage } from '../services/assetPreloader';
import { isSoftwareWebGl } from '../utils/webglCapabilities';

const DEFAULT_PREVIEW_POKEMON_ID = 6;
const STAGE_CANVAS_SIZE = 512;
const PROBE_SIZE = 96;

/**
 * Emergency offline/CORS-tainted fallback IDs used ONLY when browser canvas pixel
 * extraction (`getImageData`) is blocked. Live image scanning does NOT use ID overrides.
 */
export const KNOWN_RIGHT_FACING_POKEMON_IDS = new Set<number>([
  9,     // Blastoise
  18,    // Pidgeot
  471,   // Glaceon
  10034, // Mega Charizard X
  10196, // Gigantamax Charizard
  10197, // Gigantamax Blastoise
]);

export const KNOWN_LEFT_FACING_POKEMON_IDS = new Set<number>([
  6,     // Charizard
  25,    // Pikachu
  87,    // Dewgong
  130,   // Gyarados
  144,   // Articuno
  145,   // Zapdos
  146,   // Moltres
  149,   // Dragonite
  184,   // Azumarill
  249,   // Lugia
  250,   // Ho-Oh
  384,   // Rayquaza
  430,   // Honchkrow
  448,   // Lucario
  658,   // Greninja
  873,   // Frosmoth
  10035, // Mega Charizard Y
  10036, // Mega Blastoise
]);

export interface PokemonSpriteMetrics {
  img: HTMLImageElement;
  pokemonId?: number;
  sourceFacesRight: boolean;
  naturalW: number;
  naturalH: number;
  visWidthFrac: number;
  visHeightFrac: number;
  visCenterXFrac: number;
  visCenterYFrac: number;
  /** Signed normalized X offset of mouth/front from visible center (negative = left-facing, positive = right-facing) */
  mouthOffsetXNorm: number;
  /** Normalized Y offset of mouth/front from visible center (negative = upper, positive = lower) */
  mouthOffsetYNorm: number;
  /** Alias for side/hand/front throw offset in 2D overlays (matches mouth/front facing sign) */
  handOffsetXNorm: number;
  handOffsetYNorm: number;
  /** Exact Three.js [-0.5..+0.5] plane offset of mouth when drawn inside 512x512 stage texture (Y-UP, unflipped) */
  stageMouthOffsetX: number;
  stageMouthOffsetY: number;
  /** Forward-cleared Three.js [-0.5..+0.5] plane offset in front of mouth for orb/projectile spawning (Y-UP, unflipped) */
  stageFrontOffsetX: number;
  stageFrontOffsetY: number;
}

export interface RgbaBufferInput {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  naturalW?: number;
  naturalH?: number;
  pokemonId?: number;
}

export interface RawPokemonAnalysis {
  sourceFacesRight: boolean;
  naturalW: number;
  naturalH: number;
  visWidthFrac: number;
  visHeightFrac: number;
  visCenterXFrac: number;
  visCenterYFrac: number;
  mouthOffsetXNorm: number;
  mouthOffsetYNorm: number;
  handOffsetXNorm: number;
  handOffsetYNorm: number;
  stageMouthOffsetX: number;
  stageMouthOffsetY: number;
  stageFrontOffsetX: number;
  stageFrontOffsetY: number;
}

const pokemonTexCache = new Map<number, THREE.CanvasTexture>();
const pokemonMetricsCache = new Map<number, PokemonSpriteMetrics>();
const imageMetricsCache = new WeakMap<HTMLImageElement, Map<number, PokemonSpriteMetrics>>();
const pokemonLoadPromises = new Map<number, Promise<void>>();
const pokemonListeners = new Map<number, Set<() => void>>();

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * 2D Canvas flip scale (+1 = unflipped, -1 = mirrored).
 */
export function computePokemonFlipX(facingRight: boolean, sourceFacesRight = false): 1 | -1 {
  return facingRight === sourceFacesRight ? 1 : -1;
}

/**
 * WebGL/Shader flip flag (true when uFlipX shader should invert X).
 */
export function computePokemonTextureFlipBool(
  facingRight: boolean,
  sourceFacesRight = false
): boolean {
  return facingRight !== sourceFacesRight;
}

/**
 * Computes world-space cast origin on the facing front/mouth of a Three.js AttackPokemonSprite
 * (whose quad is centered at (pokeX, pokeY) with size `spriteSize` and optional `forwardClearance` along castDir).
 */
export function computeThreeCastOrigin(
  pokeX: number,
  pokeY: number,
  spriteSize: number,
  facingRight: boolean,
  metrics?: Pick<
    PokemonSpriteMetrics,
    'sourceFacesRight' | 'stageMouthOffsetX' | 'stageMouthOffsetY' | 'stageFrontOffsetX' | 'stageFrontOffsetY'
  > | null,
  castDirX = 0,
  castDirY = 0,
  useForwardFront = true
): { x: number; y: number } {
  const sourceFacesRight = metrics?.sourceFacesRight ?? false;
  const flipTex = computePokemonTextureFlipBool(facingRight, sourceFacesRight);
  const rawX = useForwardFront
    ? (metrics?.stageFrontOffsetX ?? -0.28)
    : (metrics?.stageMouthOffsetX ?? -0.2);
  const rawY = useForwardFront
    ? (metrics?.stageFrontOffsetY ?? 0.08)
    : (metrics?.stageMouthOffsetY ?? 0.08);
  const localX = (flipTex ? -rawX : rawX) * spriteSize;
  const localY = rawY * spriteSize;
  return {
    x: pokeX + localX + castDirX * spriteSize * 0.05,
    y: pokeY + localY + castDirY * spriteSize * 0.03,
  };
}

function computeStageOffsets(
  naturalW: number,
  naturalH: number,
  visCenterXFrac: number,
  visCenterYFrac: number,
  visWidthFrac: number,
  visHeightFrac: number,
  mouthOffsetXNorm: number,
  mouthOffsetYNorm: number,
  sourceFacesRight: boolean
): {
  stageMouthOffsetX: number;
  stageMouthOffsetY: number;
  stageFrontOffsetX: number;
  stageFrontOffsetY: number;
} {
  const pad = STAGE_CANVAS_SIZE * 0.08;
  const avail = STAGE_CANVAS_SIZE - pad * 2;
  const scale = Math.min(avail / naturalW, avail / naturalH);
  const drawW = naturalW * scale;
  const drawH = naturalH * scale;
  const dx = (STAGE_CANVAS_SIZE - drawW) * 0.5;
  const dy = (STAGE_CANVAS_SIZE - drawH) * 0.5;

  const uMouth =
    (dx + (visCenterXFrac + mouthOffsetXNorm * visWidthFrac) * drawW) / STAGE_CANVAS_SIZE;
  const vMouthTopDown =
    (dy + (visCenterYFrac + mouthOffsetYNorm * visHeightFrac) * drawH) / STAGE_CANVAS_SIZE;

  const stageMouthOffsetX = clamp(uMouth - 0.5, -0.45, 0.45);
  const stageMouthOffsetY = clamp(0.5 - vMouthTopDown, -0.35, 0.35);

  const sign = sourceFacesRight ? 1 : -1;
  const stageFrontOffsetX = clamp(
    stageMouthOffsetX + sign * 0.09,
    sourceFacesRight ? 0.12 : -0.46,
    sourceFacesRight ? 0.46 : -0.12
  );
  const stageFrontOffsetY = clamp(stageMouthOffsetY - 0.015, -0.32, 0.32);

  return {
    stageMouthOffsetX,
    stageMouthOffsetY,
    stageFrontOffsetX,
    stageFrontOffsetY,
  };
}

interface HorizontalSeg {
  x0: number;
  x1: number;
  mid: number;
  width: number;
}

function computeChamferDistanceTransform(
  data: Uint8ClampedArray | Uint8Array,
  gridW: number,
  gridH: number,
  alphaThresh = 32
): Float32Array {
  const INF = 999;
  const dist = new Float32Array(gridW * gridH);
  for (let i = 0; i < gridW * gridH; i++) {
    dist[i] = data[i * 4 + 3] <= alphaThresh ? 0 : INF;
  }
  for (let y = 0; y < gridH; y++) {
    const rowOff = y * gridW;
    for (let x = 0; x < gridW; x++) {
      const idx = rowOff + x;
      let d = dist[idx];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dist[idx - 1] + 1);
      if (y > 0) d = Math.min(d, dist[idx - gridW] + 1);
      if (x > 0 && y > 0) d = Math.min(d, dist[idx - gridW - 1] + 1.414);
      if (x < gridW - 1 && y > 0) d = Math.min(d, dist[idx - gridW + 1] + 1.414);
      dist[idx] = d;
    }
  }
  for (let y = gridH - 1; y >= 0; y--) {
    const rowOff = y * gridW;
    for (let x = gridW - 1; x >= 0; x--) {
      const idx = rowOff + x;
      let d = dist[idx];
      if (d === 0) continue;
      if (x < gridW - 1) d = Math.min(d, dist[idx + 1] + 1);
      if (y < gridH - 1) d = Math.min(d, dist[idx + gridW] + 1);
      if (x < gridW - 1 && y < gridH - 1) d = Math.min(d, dist[idx + gridW + 1] + 1.414);
      if (x > 0 && y < gridH - 1) d = Math.min(d, dist[idx + gridW - 1] + 1.414);
      dist[idx] = d;
    }
  }
  return dist;
}

/**
 * Pure RGBA pixel-buffer analyzer using a generalized 4-stage vision pipeline:
 * 1. Chamfer Distance Transform -> heavy torso/shell core vs thin wings/tails/horns
 * 2. Distance-Filtered Upper Head/Neck Column -> strips thin wings to find head center
 * 3. Peak-Anchored Interior Eye/Facial Contrast + Core Luminance & Detail Asymmetry ->
 *    detects native facing direction purely from image pixels (works for Blastoise, Mega forms,
 *    winged dragons, quadrupeds, bipeds, etc. with zero hardcoded ID overrides)
 * 4. Head-Aligned Front Contour Scan -> locks mouth/front emission coordinates onto the face/jaw
 */
export function analyzePokemonRgbaBuffer(input: RgbaBufferInput): RawPokemonAnalysis {
  const { data, width: gridW, height: gridH } = input;
  const naturalW = Math.max(1, input.naturalW || gridW || 475);
  const naturalH = Math.max(1, input.naturalH || gridH || 475);

  let visWidthFrac = 0.78;
  let visHeightFrac = 0.78;
  let visCenterXFrac = 0.5;
  let visCenterYFrac = 0.5;

  let minX = gridW;
  let maxX = -1;
  let minY = gridH;
  let maxY = -1;

  for (let y = 0; y < gridH; y++) {
    for (let x = 0; x < gridW; x++) {
      if (data[(y * gridW + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  let finalFacesRight = false;
  let rawMouthNormX = -0.26;
  let rawMouthNormY = -0.14;

  if (maxX > minX && maxY > minY) {
    const boxW = Math.max(1, maxX - minX + 1);
    const boxH = Math.max(1, maxY - minY + 1);
    const centerX = (minX + maxX + 1) * 0.5;
    const centerY = (minY + maxY + 1) * 0.5;

    visWidthFrac = clamp(boxW / gridW, 0.28, 1.0);
    visHeightFrac = clamp(boxH / gridH, 0.28, 1.0);
    visCenterXFrac = centerX / gridW;
    visCenterYFrac = centerY / gridH;

    // Stage 1: Distance transform + heavy torso/body core (dist >= 0.42 * maxDist)
    const dist = computeChamferDistanceTransform(data, gridW, gridH, 32);
    let maxDist = 0;
    for (let y = minY; y <= maxY; y++) {
      const rowOff = y * gridW;
      for (let x = minX; x <= maxX; x++) {
        const d = dist[rowOff + x];
        if (d > maxDist) maxDist = d;
      }
    }

    let coreWeightSum = 0;
    let coreWeightedX = 0;
    const coreThresh = maxDist * 0.42;
    for (let y = minY; y <= maxY; y++) {
      const rowOff = y * gridW;
      for (let x = minX; x <= maxX; x++) {
        const d = dist[rowOff + x];
        if (d >= coreThresh) {
          const w = d * d;
          coreWeightSum += w;
          coreWeightedX += x * w;
        }
      }
    }
    const coreCx = coreWeightSum > 0 ? coreWeightedX / coreWeightSum : centerX;

    // Stage 2: Distance-filtered upper head/neck column (0.05..0.44 of boxH)
    const thickThresh = Math.max(2.2, maxDist * 0.22);
    const supThresh = Math.max(1.6, maxDist * 0.16);
    const headY0 = Math.max(minY, Math.floor(minY + boxH * 0.05));
    const headY1 = Math.min(maxY, Math.ceil(minY + boxH * 0.44));

    let headStructWeightSum = 0;
    let headStructSumX = 0;
    let headStructSumY = 0;

    for (let y = headY0; y <= headY1; y++) {
      const rowOff = y * gridW;
      const segs: HorizontalSeg[] = [];
      let inSeg = false;
      let s0 = minX;
      for (let x = minX; x <= maxX; x++) {
        const ok = dist[rowOff + x] >= thickThresh;
        if (ok && !inSeg) {
          inSeg = true;
          s0 = x;
        } else if (!ok && inSeg) {
          inSeg = false;
          const x1 = x - 1;
          segs.push({ x0: s0, x1, mid: (s0 + x1) * 0.5, width: x1 - s0 + 1 });
        }
      }
      if (inSeg) {
        segs.push({ x0: s0, x1: maxX, mid: (s0 + maxX) * 0.5, width: maxX - s0 + 1 });
      }
      if (segs.length === 0) continue;

      let chosen: (HorizontalSeg & { support: number }) | null = null;
      let bestScore = -Infinity;

      for (const rawSeg of segs) {
        let seg = rawSeg;
        if (seg.width > boxW * 0.5) {
          const cx0 = Math.max(seg.x0, Math.floor(coreCx - boxW * 0.25));
          const cx1 = Math.min(seg.x1, Math.ceil(coreCx + boxW * 0.25));
          if (cx1 > cx0) {
            seg = { x0: cx0, x1: cx1, mid: (cx0 + cx1) * 0.5, width: cx1 - cx0 + 1 };
          }
        }
        const distFromCore = Math.abs(seg.mid - coreCx) / boxW;
        let supHits = 0;
        let supTot = 0;
        const c0 = Math.max(minX, Math.round(seg.x0 + seg.width * 0.2));
        const cm = Math.round(seg.mid);
        const c1 = Math.min(maxX, Math.round(seg.x1 - seg.width * 0.2));
        const supEnd = Math.min(maxY, y + Math.max(5, Math.floor(boxH * 0.28)));
        for (let yy = y + 2; yy <= supEnd; yy += 2) {
          const rOff = yy * gridW;
          for (const cx of [c0, cm, c1]) {
            supTot++;
            if (dist[rOff + cx] >= supThresh) supHits++;
          }
        }
        const support = supTot > 0 ? supHits / supTot : 0;
        const score =
          support * 1.6 +
          Math.max(0, 1 - distFromCore * 1.8) * 1.1 +
          (seg.width <= boxW * 0.42 ? 0.3 : 0);
        if (score > bestScore) {
          bestScore = score;
          chosen = { ...seg, support };
        }
      }

      if (chosen && chosen.width >= 3) {
        const yf = (y - minY) / boxH;
        const w = (yf <= 0.36 ? 1.3 : 0.7) * (0.4 + chosen.support);
        headStructWeightSum += w;
        headStructSumX += chosen.mid * w;
        headStructSumY += y * w;
      }
    }

    const headStructCx =
      headStructWeightSum > 0 ? headStructSumX / headStructWeightSum : coreCx;
    const headStructCy =
      headStructWeightSum > 0 ? headStructSumY / headStructWeightSum : minY + boxH * 0.26;

    // Stage 3: Core corridor luminance & edge-detail asymmetry + peak-anchored interior eye contrast
    let leftLumSum = 0;
    let rightLumSum = 0;
    let leftLumCount = 0;
    let rightLumCount = 0;
    let leftGradSum = 0;
    let rightGradSum = 0;

    const eyeSal = new Float32Array(gridW * gridH);
    const bodyDetailMinDist = Math.max(2.2, maxDist * 0.2);
    const eyeSupportMinDist = Math.max(1.8, maxDist * 0.16);
    const offsets = [-3, -2, 0, 2, 3];

    for (let y = minY + 1; y < maxY; y++) {
      const yf = (y - minY) / boxH;
      const rowOff = y * gridW;
      for (let x = minX + 1; x < maxX; x++) {
        const idx = rowOff + x;
        const d = dist[idx];
        if (d <= 0) continue;
        const pi = idx * 4;
        const lum = (data[pi] + data[pi + 1] + data[pi + 2]) / 3;

        if (
          yf >= 0.14 &&
          yf <= 0.72 &&
          d >= bodyDetailMinDist &&
          Math.abs(x - coreCx) <= boxW * 0.4
        ) {
          const ir = (rowOff + x + 1) * 4;
          const il = (rowOff + x - 1) * 4;
          const idn = ((y + 1) * gridW + x) * 4;
          const iup = ((y - 1) * gridW + x) * 4;
          const grad =
            (Math.abs(data[ir] - data[il]) +
              Math.abs(data[ir + 1] - data[il + 1]) +
              Math.abs(data[ir + 2] - data[il + 2]) +
              Math.abs(data[idn] - data[iup]) +
              Math.abs(data[idn + 1] - data[iup + 1]) +
              Math.abs(data[idn + 2] - data[iup + 2])) /
            6;
          if (x < coreCx - 1) {
            leftLumSum += lum;
            leftLumCount++;
            leftGradSum += grad;
          } else if (x > coreCx + 1) {
            rightLumSum += lum;
            rightLumCount++;
            rightGradSum += grad;
          }
        }

        if (yf >= 0.07 && yf <= 0.44 && d >= 2.1 && lum < 92) {
          if (Math.min(Math.abs(x - coreCx), Math.abs(x - headStructCx)) > boxW * 0.41) {
            continue;
          }
          let supHit = false;
          const supMaxY = Math.min(maxY, y + Math.floor(boxH * 0.3));
          for (let yy = y + 4; yy <= supMaxY; yy += 3) {
            if (dist[yy * gridW + x] >= eyeSupportMinDist) {
              supHit = true;
              break;
            }
          }
          if (!supHit) continue;

          let maxNb = 0;
          let sumNb = 0;
          let cnt = 0;
          for (const dy of offsets) {
            const ny = y + dy;
            if (ny < 0 || ny >= gridH) continue;
            const nRow = ny * gridW;
            for (const dx of offsets) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              if (nx < 0 || nx >= gridW) continue;
              const ni = (nRow + nx) * 4;
              if (data[ni + 3] > 80) {
                const nl = (data[ni] + data[ni + 1] + data[ni + 2]) / 3;
                if (nl > maxNb) maxNb = nl;
                sumNb += nl;
                cnt++;
              }
            }
          }
          if (cnt >= 10 && maxNb >= 120 && maxNb - lum >= 45) {
            const pop = sumNb / cnt - lum;
            if (pop >= 24) {
              const prox = Math.abs(x - headStructCx) <= boxW * 0.22 ? 1.0 : 0.5;
              eyeSal[idx] = pop * Math.min(1.3, d / 3.5) * prox;
            }
          }
        }
      }
    }

    const winRx = Math.max(3, Math.round(boxW * 0.11));
    const winRy = Math.max(3, Math.round(boxH * 0.09));
    const eyeSearchYEnd = Math.min(maxY, Math.floor(minY + boxH * 0.45));
    let bestEyeWeight = 0;
    let eyeCx = headStructCx;
    let eyeCy = headStructCy;

    for (let y = minY + 1; y <= eyeSearchYEnd; y++) {
      const rowOff = y * gridW;
      for (let x = minX + 1; x < maxX; x++) {
        if (eyeSal[rowOff + x] <= 0) continue;
        let s = 0;
        let wx = 0;
        let wy = 0;
        const y0 = Math.max(minY, y - winRy);
        const y1 = Math.min(maxY, y + winRy);
        const x0 = Math.max(minX, x - winRx);
        const x1 = Math.min(maxX, x + winRx);
        for (let yy = y0; yy <= y1; yy++) {
          const rOff = yy * gridW;
          for (let xx = x0; xx <= x1; xx++) {
            const v = eyeSal[rOff + xx];
            if (v > 0) {
              s += v;
              wx += xx * v;
              wy += yy * v;
            }
          }
        }
        if (s > bestEyeWeight) {
          bestEyeWeight = s;
          eyeCx = wx / s;
          eyeCy = wy / s;
        }
      }
    }

    const coreLumBias =
      (rightLumSum / Math.max(1, rightLumCount) - leftLumSum / Math.max(1, leftLumCount)) / 255;
    const gradBias =
      (rightGradSum / Math.max(1, rightLumCount) - leftGradSum / Math.max(1, leftLumCount)) / 45;
    const headVsCore = (headStructCx - coreCx) / boxW;
    const eyeConf = bestEyeWeight >= 250 ? Math.min(1, bestEyeWeight / 1100) : 0;
    const eyeRawVsCore = (eyeCx - coreCx) / boxW;
    const eyeVsCore = eyeRawVsCore * eyeConf;
    const eyeVsBox = ((eyeCx - centerX) / boxW) * eyeConf;
    const coreVsBox = (coreCx - centerX) / boxW;

    const orientationScore =
      coreLumBias * 1.1 +
      gradBias * 0.45 +
      eyeVsCore * 1.05 +
      eyeVsBox * 0.3 +
      headVsCore * 0.9 +
      coreVsBox * 0.35;

    finalFacesRight =
      orientationScore > 0.19 ||
      (headVsCore > 0.11 && gradBias > 0.08 && eyeRawVsCore > 0.06);

    // Stage 4: Lock mouth / front emission coordinate directly onto detected head's leading edge
    const targetHeadY = bestEyeWeight >= 600 ? eyeCy : headStructCy;
    const headBandY0 = Math.max(minY, Math.round(targetHeadY - boxH * 0.09));
    const headBandY1 = Math.min(maxY, Math.round(targetHeadY + boxH * 0.1));
    const headColCx =
      bestEyeWeight >= 600 ? eyeCx * 0.6 + headStructCx * 0.4 : headStructCx;

    const searchX0 = Math.max(minX, Math.floor(headColCx - boxW * 0.24));
    const searchX1 = Math.min(maxX, Math.ceil(headColCx + boxW * 0.24));
    let edgeSum = 0;
    let edgeCnt = 0;
    let extremeEdge = headColCx;

    for (let y = headBandY0; y <= headBandY1; y++) {
      const rowOff = y * gridW;
      let rowL = -1;
      let rowR = -1;
      for (let x = searchX0; x <= searchX1; x++) {
        if (data[(rowOff + x) * 4 + 3] > 48) {
          if (rowL === -1) rowL = x;
          rowR = x;
        }
      }
      if (rowL !== -1) {
        const edgeX = finalFacesRight ? rowR : rowL;
        edgeSum += edgeX;
        edgeCnt++;
        if ((finalFacesRight && edgeX > extremeEdge) || (!finalFacesRight && edgeX < extremeEdge)) {
          extremeEdge = edgeX;
        }
      }
    }

    const frontEdgeX =
      edgeCnt > 0
        ? (edgeSum / edgeCnt) * 0.6 + extremeEdge * 0.4
        : headColCx + (finalFacesRight ? 0.14 : -0.14) * boxW;

    const signedNormX = (frontEdgeX - centerX) / boxW;
    rawMouthNormX = finalFacesRight
      ? clamp(Math.max(0.08, signedNormX), 0.08, 0.44)
      : clamp(Math.min(-0.08, signedNormX), -0.44, -0.08);
    rawMouthNormY = clamp((targetHeadY + boxH * 0.03 - centerY) / boxH, -0.32, 0.06);
  }

  const handOffsetXNorm = finalFacesRight
    ? clamp(Math.max(0.18, rawMouthNormX + 0.04), 0.18, 0.44)
    : clamp(Math.min(-0.18, rawMouthNormX - 0.04), -0.44, -0.18);
  const handOffsetYNorm = clamp(rawMouthNormY + 0.08, -0.22, 0.14);

  const stageOffsets = computeStageOffsets(
    naturalW,
    naturalH,
    visCenterXFrac,
    visCenterYFrac,
    visWidthFrac,
    visHeightFrac,
    rawMouthNormX,
    rawMouthNormY,
    finalFacesRight
  );

  return {
    sourceFacesRight: finalFacesRight,
    naturalW,
    naturalH,
    visWidthFrac,
    visHeightFrac,
    visCenterXFrac,
    visCenterYFrac,
    mouthOffsetXNorm: rawMouthNormX,
    mouthOffsetYNorm: rawMouthNormY,
    handOffsetXNorm,
    handOffsetYNorm,
    ...stageOffsets,
  };
}

/**
 * Shared cached analyzer for any Pokémon HTMLImageElement across all 2D canvas & WebGL attacks.
 */
export function analyzePokemonArtwork(
  img: HTMLImageElement,
  pokemonId?: number
): PokemonSpriteMetrics {
  const effectiveLookupKey = pokemonId && pokemonId > 0 ? Math.floor(pokemonId) : 0;
  let perImg = imageMetricsCache.get(img);
  if (perImg?.has(effectiveLookupKey)) {
    return perImg.get(effectiveLookupKey)!;
  }

  const naturalW = Math.max(1, img.naturalWidth || 475);
  const naturalH = Math.max(1, img.naturalHeight || 475);

  let analysis: RawPokemonAnalysis | null = null;
  try {
    if (typeof document !== 'undefined') {
      const probe = document.createElement('canvas');
      probe.width = PROBE_SIZE;
      probe.height = PROBE_SIZE;
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      if (pctx) {
        pctx.drawImage(img, 0, 0, PROBE_SIZE, PROBE_SIZE);
        const { data } = pctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE);
        analysis = analyzePokemonRgbaBuffer({
          data,
          width: PROBE_SIZE,
          height: PROBE_SIZE,
          naturalW,
          naturalH,
          pokemonId: effectiveLookupKey > 0 ? effectiveLookupKey : undefined,
        });
      }
    }
  } catch {
    // Fallback below if cross-origin canvas pixel read is blocked
  }

  if (!analysis) {
    const fallbackRight =
      effectiveLookupKey > 0 && KNOWN_RIGHT_FACING_POKEMON_IDS.has(effectiveLookupKey);
    const mouthX = fallbackRight ? 0.28 : -0.28;
    const mouthY = -0.14;
    const stageOffsets = computeStageOffsets(
      naturalW,
      naturalH,
      0.5,
      0.5,
      0.78,
      0.78,
      mouthX,
      mouthY,
      fallbackRight
    );
    analysis = {
      sourceFacesRight: fallbackRight,
      naturalW,
      naturalH,
      visWidthFrac: 0.78,
      visHeightFrac: 0.78,
      visCenterXFrac: 0.5,
      visCenterYFrac: 0.5,
      mouthOffsetXNorm: mouthX,
      mouthOffsetYNorm: mouthY,
      handOffsetXNorm: fallbackRight ? 0.32 : -0.32,
      handOffsetYNorm: -0.06,
      ...stageOffsets,
    };
  }

  const metrics: PokemonSpriteMetrics = {
    img,
    pokemonId: effectiveLookupKey > 0 ? effectiveLookupKey : undefined,
    ...analysis,
  };

  if (!perImg) {
    perImg = new Map();
    imageMetricsCache.set(img, perImg);
  }
  perImg.set(effectiveLookupKey, metrics);
  if (effectiveLookupKey > 0 && !pokemonMetricsCache.has(effectiveLookupKey)) {
    pokemonMetricsCache.set(effectiveLookupKey, metrics);
  }
  return metrics;
}

export function getCachedPokemonMetrics(pokemonId?: number): PokemonSpriteMetrics | null {
  const effectiveId = resolveEffectivePokemonId(pokemonId);
  return pokemonMetricsCache.get(effectiveId) ?? null;
}

function buildPokemonStageTexture(img: HTMLImageElement, effectiveId: number): THREE.CanvasTexture {
  const size = STAGE_CANVAS_SIZE;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const natW = Math.max(1, img.naturalWidth || size);
    const natH = Math.max(1, img.naturalHeight || size);
    const pad = size * 0.08;
    const avail = size - pad * 2;
    const scale = Math.min(avail / natW, avail / natH);
    const drawW = natW * scale;
    const drawH = natH * scale;
    const dx = (size - drawW) * 0.5;
    const dy = (size - drawH) * 0.5;

    ctx.drawImage(img, dx, dy, drawW, drawH);
  }
  // Analyze and store metrics for this Pokemon ID immediately alongside stage texture creation
  const metrics = analyzePokemonArtwork(img, effectiveId);
  pokemonMetricsCache.set(effectiveId, metrics);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = isSoftwareWebGl() ? 1 : 4;
  tex.needsUpdate = true;
  return tex;
}

function buildFallbackPokemonTexture(): THREE.CanvasTexture {
  const size = STAGE_CANVAS_SIZE;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const cx = size * 0.5;
    const cy = size * 0.5;

    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(cx, cy, 128, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.moveTo(cx - 82, cy - 28);
    ctx.lineTo(cx - 22, cy - 6);
    ctx.lineTo(cx - 68, cy + 10);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(cx + 82, cy - 28);
    ctx.lineTo(cx + 22, cy - 6);
    ctx.lineTo(cx + 68, cy + 10);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function resolveEffectivePokemonId(pokemonId?: number): number {
  const n = Math.floor(Number(pokemonId || 0));
  return n > 0 ? n : DEFAULT_PREVIEW_POKEMON_ID;
}

function notifyPokemonListeners(id: number): void {
  const set = pokemonListeners.get(id);
  if (!set) return;
  set.forEach((fn) => fn());
}

export function preloadPokemonTexture(pokemonId?: number): Promise<void> {
  const effectiveId = resolveEffectivePokemonId(pokemonId);
  if (pokemonTexCache.has(effectiveId) || typeof Image === 'undefined') {
    return Promise.resolve();
  }
  const existing = pokemonLoadPromises.get(effectiveId);
  if (existing) return existing;

  const url = getPokemonArtworkUrl(effectiveId);
  const cachedImg = getCachedPreloadedImage(url);
  if (cachedImg) {
    try {
      pokemonTexCache.set(effectiveId, buildPokemonStageTexture(cachedImg, effectiveId));
    } catch {
      pokemonTexCache.set(effectiveId, buildFallbackPokemonTexture());
    }
    notifyPokemonListeners(effectiveId);
    return Promise.resolve();
  }

  const p = new Promise<void>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    let settled = false;
    const safetyTimer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => {
            if (settled) return;
            settled = true;
            pokemonLoadPromises.delete(effectiveId);
            resolve();
          }, 3500)
        : null;

    const clearTimer = () => {
      if (safetyTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(safetyTimer);
      }
    };

    const finalize = (useFallback = false) => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (!pokemonTexCache.has(effectiveId)) {
        try {
          const tex = useFallback
            ? buildFallbackPokemonTexture()
            : buildPokemonStageTexture(img, effectiveId);
          pokemonTexCache.set(effectiveId, tex);
        } catch {
          pokemonTexCache.set(effectiveId, buildFallbackPokemonTexture());
        }
        notifyPokemonListeners(effectiveId);
      }
      resolve();
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(() => finalize(false), () => finalize(false));
      } else {
        finalize(false);
      }
    };
    img.onerror = () => {
      pokemonLoadPromises.delete(effectiveId);
      finalize(true);
    };

    img.src = getPokemonArtworkUrl(effectiveId);
  });

  pokemonLoadPromises.set(effectiveId, p);
  return p;
}

export function usePokemonAttackTexture(pokemonId?: number): THREE.Texture | null {
  const effectiveId = resolveEffectivePokemonId(pokemonId);
  const [tex, setTex] = useState<THREE.Texture | null>(
    () => pokemonTexCache.get(effectiveId) ?? null
  );

  useEffect(() => {
    const cached = pokemonTexCache.get(effectiveId);
    if (cached) {
      setTex(cached);
      return;
    }
    setTex(null);
    let listeners = pokemonListeners.get(effectiveId);
    if (!listeners) {
      listeners = new Set();
      pokemonListeners.set(effectiveId, listeners);
    }
    const onReady = () => {
      setTex(pokemonTexCache.get(effectiveId) ?? null);
    };
    listeners.add(onReady);
    void preloadPokemonTexture(effectiveId);

    return () => {
      listeners?.delete(onReady);
    };
  }, [effectiveId]);

  return tex;
}

export function usePokemonAttackMetrics(pokemonId?: number): PokemonSpriteMetrics | null {
  const effectiveId = resolveEffectivePokemonId(pokemonId);
  const [metrics, setMetrics] = useState<PokemonSpriteMetrics | null>(
    () => pokemonMetricsCache.get(effectiveId) ?? null
  );

  useEffect(() => {
    const cached = pokemonMetricsCache.get(effectiveId);
    if (cached) {
      setMetrics(cached);
      return;
    }
    const url = getPokemonArtworkUrl(effectiveId);
    const cachedImg = getCachedPreloadedImage(url);
    if (cachedImg) {
      const m = analyzePokemonArtwork(cachedImg, effectiveId);
      pokemonMetricsCache.set(effectiveId, m);
      setMetrics(m);
      return;
    }
    setMetrics(null);
    let listeners = pokemonListeners.get(effectiveId);
    if (!listeners) {
      listeners = new Set();
      pokemonListeners.set(effectiveId, listeners);
    }
    const onReady = () => {
      setMetrics(pokemonMetricsCache.get(effectiveId) ?? null);
    };
    listeners.add(onReady);
    void preloadPokemonTexture(effectiveId);

    return () => {
      listeners?.delete(onReady);
    };
  }, [effectiveId]);

  return metrics;
}

