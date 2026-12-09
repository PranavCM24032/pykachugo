import { getBadgeUrl, getPokemonArtworkUrl } from './gameBackend';
import type { GameConfig, PuzzleSummary } from '../types/game';

const IMMEDIATE_BOOT_IMAGES = [
  '/assets/img/csi.jpg',
  '/assets/img/auron.png',
  '/assets/img/logo1.png',
  '/assets/img/pykachu.png',
  '/assets/img/go.png',
  '/assets/img/oak.png',
  '/assets/img/pikachu.png',
];

const CORE_LOCAL_IMAGES = [
  '/assets/img/ash-3.png',
  '/assets/img/brock.png',
  '/assets/img/jenny.png',
  '/assets/img/pokeball.svg',
  '/assets/img/poketropy.png',
  '/assets/img/teamrocket.png',
  '/assets/img/python.png',
  '/assets/img/cpp.svg',
  '/assets/img/grass.png',
  '/assets/img/fire.png',
  '/assets/img/water.png',
  '/assets/img/ground.png',
  '/assets/img/ghost.png',
  '/assets/img/fairy.png',
];

const PINNED_LOCAL_IMAGES = new Set<string>([...IMMEDIATE_BOOT_IMAGES, ...CORE_LOCAL_IMAGES]);
const MAX_DECODED_REMOTE_IMAGES = 12;

const preloadedImageUrls = new Set<string>();
const preloadedReadyUrls = new Set<string>();
const decodedImageCache = new Map<string, HTMLImageElement>();
const preloadedImagePromises = new Map<string, Promise<HTMLImageElement | null>>();
const preloadedModules = new Map<string, Promise<unknown>>();
let audioWarmed = false;

function setBoundedDecodedImage(url: string, img: HTMLImageElement): void {
  if (decodedImageCache.has(url)) {
    decodedImageCache.delete(url);
  }
  decodedImageCache.set(url, img);

  if (PINNED_LOCAL_IMAGES.has(url)) return;

  let remoteCount = 0;
  for (const key of decodedImageCache.keys()) {
    if (!PINNED_LOCAL_IMAGES.has(key)) remoteCount += 1;
  }
  if (remoteCount <= MAX_DECODED_REMOTE_IMAGES) return;

  for (const key of decodedImageCache.keys()) {
    if (remoteCount <= MAX_DECODED_REMOTE_IMAGES) break;
    if (PINNED_LOCAL_IMAGES.has(key) || key === url) continue;
    decodedImageCache.delete(key);
    preloadedImagePromises.delete(key);
    remoteCount -= 1;
  }
}

export function preloadModuleOnce<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const existing = preloadedModules.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const p = loader().catch((err) => {
    preloadedModules.delete(key);
    throw err;
  });
  preloadedModules.set(key, p);
  return p;
}

function normalizeAssetUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|data:|\/)/i.test(s)) return s;
  return `/${s}`;
}

function isRemoteUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function shouldRespectSaveData(): boolean {
  try {
    const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
    return Boolean(nav.connection?.saveData);
  } catch {
    return false;
  }
}

export function getCachedPreloadedImage(rawUrl: string): HTMLImageElement | null {
  const url = normalizeAssetUrl(rawUrl);
  if (!url) return null;
  const img = decodedImageCache.get(url);
  if (img && img.complete && img.naturalWidth > 0) {
    // True LRU promotion on cache hit
    decodedImageCache.delete(url);
    decodedImageCache.set(url, img);
    return img;
  }
  return null;
}

function loadAndDecodeImage(url: string): Promise<HTMLImageElement | null> {
  const existing = preloadedImagePromises.get(url);
  if (existing) return existing;

  const ImageCtor =
    typeof Image === 'function'
      ? Image
      : typeof window !== 'undefined' && typeof window.Image === 'function'
        ? window.Image
        : null;
  if (!ImageCtor) return Promise.resolve(null);

  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new ImageCtor();
    img.decoding = 'async';
    if (isRemoteUrl(url)) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      if (ok && img.naturalWidth > 0) {
        preloadedReadyUrls.add(url);
        setBoundedDecodedImage(url, img);
        resolve(img);
      } else {
        preloadedImageUrls.delete(url);
        preloadedReadyUrls.delete(url);
        preloadedImagePromises.delete(url);
        resolve(null);
      }
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(() => finish(true), () => finish(true));
      } else {
        finish(true);
      }
    };
    img.onerror = () => finish(false);
    img.src = url;
  });

  preloadedImagePromises.set(url, p);
  return p;
}

/**
 * Downloads and decodes an image once (deduplicated & retained in memory so attacks never
 * stutter on first-frame raster decode). Resolves to null cleanly on timeout or offline miss.
 */
export function preloadSingleImageAsync(
  rawUrl: string,
  timeoutMs = 2400
): Promise<HTMLImageElement | null> {
  const url = normalizeAssetUrl(rawUrl);
  if (!url) return Promise.resolve(null);

  const cached = getCachedPreloadedImage(url);
  if (cached) return Promise.resolve(cached);

  preloadedImageUrls.add(url);

  const startLoad = (): Promise<HTMLImageElement | null> => {
    if (isRemoteUrl(url) && typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (typeof caches !== 'undefined') {
        return caches
          .match(url)
          .then((hit) => {
            if (hit) return loadAndDecodeImage(url);
            preloadedImageUrls.delete(url);
            return null;
          })
          .catch(() => {
            preloadedImageUrls.delete(url);
            return null;
          });
      }
      preloadedImageUrls.delete(url);
      return Promise.resolve(null);
    }
    return loadAndDecodeImage(url);
  };

  const loadPromise = startLoad();
  if (timeoutMs <= 0 || typeof window === 'undefined') {
    return loadPromise;
  }

  return new Promise<HTMLImageElement | null>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    loadPromise.then(
      (img) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(img);
      },
      () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

export function preloadSingleImage(rawUrl: string): void {
  const url = normalizeAssetUrl(rawUrl);
  if (!url || preloadedImageUrls.has(url)) return;
  void preloadSingleImageAsync(url, 0);
}

function warmCelebrationAudioAsset(): void {
  if (audioWarmed || typeof window === 'undefined' || typeof fetch !== 'function') return;
  audioWarmed = true;
  void Promise.all([
    fetch('/assets/sound.mp3', { cache: 'force-cache' }),
    fetch('/assets/minicelebration.mp3', { cache: 'force-cache' }),
  ]).catch(() => {
    audioWarmed = false;
  });
}

/**
 * Warms immediate boot art, local UI assets, and puzzle artwork/badges during idle time
 * so the Pokédex reveal & animations remain instant and intact offline.
 */
export function preloadGameAssets(puzzles: PuzzleSummary[], config: GameConfig | null): void {
  if (typeof window === 'undefined') return;

  IMMEDIATE_BOOT_IMAGES.forEach(preloadSingleImage);

  const localDeferred = new Set<string>(CORE_LOCAL_IMAGES);
  const remoteDeferred = new Set<string>();

  const pushAsset = (raw?: string) => {
    const normalized = normalizeAssetUrl(raw || '');
    if (!normalized) return;
    if (isRemoteUrl(normalized)) remoteDeferred.add(normalized);
    else localDeferred.add(normalized);
  };

  if (config) {
    config.languages?.forEach((lang) => pushAsset(lang.icon));
    config.missionTypes?.forEach((m) => pushAsset(m.icon));
    config.missionGroups?.forEach((g) => {
      g.missions?.forEach((m) => pushAsset(m.icon));
    });
  }

  // Remote PokeAPI sprites/badges are loaded strictly on demand for active + next 1-3 puzzles
  // via preloadPuzzleFocusAssets() to keep mobile RAM low across 300+ devices during peak load.
  void puzzles;
  void shouldRespectSaveData;

  const localQueue = Array.from(localDeferred);
  const remoteQueue = Array.from(remoteDeferred);
  if (localQueue.length === 0 && remoteQueue.length === 0) {
    warmCelebrationAudioAsset();
    return;
  }

  const effType = (() => {
    try {
      const nav = navigator as Navigator & { connection?: { effectiveType?: string } };
      return String(nav.connection?.effectiveType || '').toLowerCase();
    } catch {
      return '';
    }
  })();
  const isSlowNet = effType === 'slow-2g' || effType === '2g';

  const schedule = (cb: () => void, timeoutMs: number) => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(cb, { timeout: timeoutMs });
    } else {
      window.setTimeout(cb, Math.min(180, timeoutMs));
    }
  };

  const runQueue = (items: string[], batchSize: number, timeoutMs: number, onDone?: () => void) => {
    if (items.length === 0) {
      onDone?.();
      return;
    }
    let index = 0;
    const loadNextBatch = () => {
      const slice = items.slice(index, index + batchSize);
      slice.forEach(preloadSingleImage);
      index += batchSize;
      if (index < items.length) {
        schedule(loadNextBatch, timeoutMs);
      } else {
        onDone?.();
      }
    };
    schedule(loadNextBatch, timeoutMs);
  };

  // Warm celebration audio immediately alongside local UI icons, then preload puzzle artwork quickly
  warmCelebrationAudioAsset();
  runQueue(localQueue, 12, 220, () => {
    if (remoteQueue.length > 0) {
      window.setTimeout(() => {
        runQueue(remoteQueue, isSlowNet ? 3 : 6, isSlowNet ? 900 : 320);
      }, isSlowNet ? 1200 : 350);
    }
  });
}

/**
 * On-demand artwork warm-up for ONLY the active puzzle + immediate next 1-3 puzzles.
 */
export function preloadPuzzleFocusAssets(
  current: Pick<PuzzleSummary, 'pokemonId' | 'badgeId'> | null,
  nextTargets: Array<Pick<PuzzleSummary, 'pokemonId' | 'badgeId'>>
): void {
  if (typeof window === 'undefined') return;
  if (current?.pokemonId) preloadSingleImage(getPokemonArtworkUrl(current.pokemonId));
  if (current?.badgeId) preloadSingleImage(getBadgeUrl(current.badgeId));
  nextTargets.slice(0, 3).forEach((n) => {
    if (n.pokemonId) preloadSingleImage(getPokemonArtworkUrl(n.pokemonId));
    if (n.badgeId) preloadSingleImage(getBadgeUrl(n.badgeId));
  });
}
