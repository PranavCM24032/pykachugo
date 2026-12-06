import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { getPokemonArtworkUrl } from '../services/gameBackend';
import { getCachedPreloadedImage } from '../services/assetPreloader';
import { isSoftwareWebGl } from '../utils/webglCapabilities';

const DEFAULT_PREVIEW_POKEMON_ID = 6;

const pokemonTexCache = new Map<number, THREE.CanvasTexture>();
const pokemonLoadPromises = new Map<number, Promise<void>>();
const pokemonListeners = new Map<number, Set<() => void>>();

function buildPokemonStageTexture(img: HTMLImageElement): THREE.CanvasTexture {
  const size = 512;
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
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = isSoftwareWebGl() ? 1 : 4;
  tex.needsUpdate = true;
  return tex;
}

function buildFallbackPokemonTexture(): THREE.CanvasTexture {
  const size = 512;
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
      pokemonTexCache.set(effectiveId, buildPokemonStageTexture(cachedImg));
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
          const tex = useFallback ? buildFallbackPokemonTexture() : buildPokemonStageTexture(img);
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
