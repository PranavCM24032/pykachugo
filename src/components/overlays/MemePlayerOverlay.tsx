import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppIcon } from '../ui/AppIcon';
import { playSound } from '../../services/audio';
import type { MemeEntry } from '../../types/game';

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  mute?: () => void;
  unMute: () => void;
  setVolume: (vol: number) => void;
  seekTo: (seconds: number) => void;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: string | HTMLElement,
        opts: Record<string, unknown>
      ) => YTPlayerInstance;
      PlayerState: {
        ENDED: number;
        PLAYING?: number;
        PAUSED?: number;
        BUFFERING?: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function ensureYTApiLoaded(): Promise<void> {
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise<void>((resolve, reject) => {
    if (window.YT && window.YT.Player) {
      resolve();
      return;
    }
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cb();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('YouTube player timeout'))), 10000);
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === 'function') prevReady();
      if (window.YT && window.YT.Player) finish(resolve);
    };
    const existing = document.getElementById('yt-iframe-api-script') as HTMLScriptElement | null;
    if (!existing) {
      const tag = document.createElement('script');
      tag.id = 'yt-iframe-api-script';
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onload = () => {
        if (window.YT && window.YT.Player) finish(resolve);
      };
      tag.onerror = () => finish(() => reject(new Error('Unable to load YouTube player')));
      document.head.appendChild(tag);
    }
  }).catch((err) => {
    ytApiPromise = null;
    throw err;
  });
  return ytApiPromise;
}

function extractVideoId(url: string): string {
  const text = String(url || '').trim();
  if (!text) return '';
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  try {
    const parsed = new URL(text);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtu.be')) {
      return parsed.pathname.slice(1).split(/[/?#]/)[0] || '';
    }
    if (host.includes('youtube.com') || host.includes('m.youtube.com')) {
      const v = parsed.searchParams.get('v');
      if (v) return v;
      const m = parsed.pathname.match(/(?:\/embed\/|\/shorts\/|\/watch\/|\/v\/|\/u\/\w\/)([^/?#]+)/);
      if (m) return m[1];
    }
  } catch {
    // fallback regex
  }
  const m = text.match(/^.*(?:youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=|shorts\/)([^#&?]*).*/);
  return m && m[1] && m[1].length >= 11 ? m[1].split('/')[0] : '';
}

const MEME_TOP_CROP = 40;
const MEME_BOTTOM_CROP = 56;

interface MemePlayerOverlayProps {
  meme: MemeEntry | null;
  onClose: () => void;
  onShowToast: (msg: string, type: 'info' | 'success' | 'error') => void;
}

export const MemePlayerOverlay: React.FC<MemePlayerOverlayProps> = ({
  meme,
  onClose,
  onShowToast,
}) => {
  const clipRef = useRef<HTMLDivElement | null>(null);
  const playerMountRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const autoUnmuteAttemptedRef = useRef(false);
  const [playerLoading, setPlayerLoading] = useState(false);
  const [soundMuted, setSoundMuted] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;

  const fitMemePlayer = useCallback(() => {
    const clip = clipRef.current;
    const playerEl = document.getElementById('memePlayerDiv');
    if (!clip || !playerEl || clip.clientWidth === 0) return;
    const cw = clip.clientWidth;
    const ch = clip.clientHeight;
    const w = Math.max(cw, ((ch + MEME_TOP_CROP + MEME_BOTTOM_CROP) * 9) / 16);
    const h = (w * 16) / 9;
    playerEl.style.width = `${Math.round(w)}px`;
    playerEl.style.height = `${Math.round(h)}px`;
    playerEl.style.left = `${Math.round((cw - w) / 2)}px`;
    playerEl.style.top = `${-MEME_TOP_CROP}px`;
  }, []);

  const destroyPlayer = useCallback(() => {
    if (playerRef.current) {
      try {
        playerRef.current.destroy();
      } catch {
        // ignore
      }
      playerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const clip = clipRef.current;
    let observer: ResizeObserver | null = null;
    const ResizeObs =
      typeof ResizeObserver !== 'undefined'
        ? ResizeObserver
        : (window as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (clip && typeof ResizeObs === 'function') {
      observer = new ResizeObs(() => fitMemePlayer());
      observer.observe(clip);
    }
    window.addEventListener('resize', fitMemePlayer);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fitMemePlayer);
    };
  }, [fitMemePlayer]);

  useEffect(() => {
    if (!meme) {
      setPlayerLoading(false);
      setSoundMuted(false);
      autoUnmuteAttemptedRef.current = false;
      destroyPlayer();
      return;
    }

    const videoId = extractVideoId(meme.ytlink || meme.memeid || '');
    if (!videoId) {
      onShowToastRef.current('Invalid meme link', 'error');
      onCloseRef.current();
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToastRef.current('Internet required', 'error');
      onCloseRef.current();
      return;
    }

    setPlayerLoading(true);
    setSoundMuted(true);
    autoUnmuteAttemptedRef.current = false;

    const start = Number(meme.starttime) || 0;
    const rawEnd = Number(meme.endtime) || 0;
    const end = rawEnd > start ? rawEnd : undefined;
    let cancelled = false;
    let outerRafId = 0;
    let innerRafId = 0;
    let unmuteTimerId: number | null = null;

    outerRafId = requestAnimationFrame(() => {
      if (cancelled) return;
      fitMemePlayer();
      ensureYTApiLoaded()
        .then(() => {
          if (cancelled || !window.YT || !window.YT.Player || !playerMountRef.current) {
            return;
          }
          destroyPlayer();
          // Ensure fresh child div for YT.Player replacement
          const playerMountDiv = document.createElement('div');
          playerMountDiv.id = 'memePlayerDiv';
          playerMountRef.current.replaceChildren(playerMountDiv);
          fitMemePlayer();

          playerRef.current = new window.YT.Player('memePlayerDiv', {
            height: '100%',
            width: '100%',
            videoId,
            playerVars: {
              autoplay: 1,
              controls: 0,
              modestbranding: 1,
              rel: 0,
              showinfo: 0,
              iv_load_policy: 3,
              disablekb: 1,
              playsinline: 1,
              enablejsapi: 1,
              mute: 1,
              loop: 1,
              playlist: videoId,
              start,
              end,
              origin: window.location.origin,
            },
            events: {
              onReady: (e: { target: YTPlayerInstance }) => {
                if (cancelled) return;
                setPlayerLoading(false);
                e.target.playVideo();
                unmuteTimerId = window.setTimeout(() => {
                  unmuteTimerId = null;
                  if (cancelled) return;
                  try {
                    autoUnmuteAttemptedRef.current = true;
                    e.target.unMute();
                    e.target.setVolume(100);
                    setSoundMuted(false);
                  } catch {
                    setSoundMuted(true);
                  }
                }, 150);
              },
              onStateChange: (e: { data: number }) => {
                if (cancelled || !window.YT) return;
                const playingState = window.YT.PlayerState.PLAYING ?? 1;
                const pausedState = window.YT.PlayerState.PAUSED ?? 2;
                if (e.data === playingState) {
                  setPlayerLoading(false);
                } else if (
                  e.data === pausedState &&
                  autoUnmuteAttemptedRef.current &&
                  playerRef.current
                ) {
                  // iOS/Android autoplay policy paused playback on programmatic unMute():
                  // fall back to muted playback immediately so video stays alive until user taps.
                  autoUnmuteAttemptedRef.current = false;
                  try {
                    playerRef.current.mute?.();
                    playerRef.current.playVideo();
                    setSoundMuted(true);
                  } catch {
                    // ignore
                  }
                } else if (e.data === window.YT.PlayerState.ENDED && playerRef.current) {
                  try {
                    playerRef.current.seekTo(start);
                    playerRef.current.playVideo();
                  } catch {
                    // ignore
                  }
                }
              },
              onError: () => {
                if (cancelled) return;
                setPlayerLoading(false);
                onShowToastRef.current('Video unavailable', 'error');
                onCloseRef.current();
              },
            },
          });
          innerRafId = requestAnimationFrame(() => {
            if (!cancelled) fitMemePlayer();
          });
        })
        .catch(() => {
          if (!cancelled) {
            setPlayerLoading(false);
            onShowToastRef.current('Player unavailable', 'error');
            onCloseRef.current();
          }
        });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(outerRafId);
      cancelAnimationFrame(innerRafId);
      if (unmuteTimerId !== null) {
        window.clearTimeout(unmuteTimerId);
        unmuteTimerId = null;
      }
      destroyPlayer();
    };
  }, [meme, destroyPlayer, fitMemePlayer]);

  const handleAreaTap = () => {
    if (playerRef.current) {
      try {
        autoUnmuteAttemptedRef.current = false;
        playerRef.current.unMute();
        playerRef.current.setVolume(100);
        playerRef.current.playVideo();
        setSoundMuted(false);
      } catch {
        // ignore
      }
    }
  };

  return (
    <div id="memePlayerContainer" className={`${meme ? '' : 'hidden '}absolute inset-0 z-[130] bg-black`}>
      <div className="absolute inset-0 bg-black">
        <div id="memeVideoClip" ref={clipRef}>
          <div ref={playerMountRef} className="w-full h-full">
            <div id="memePlayerDiv"></div>
          </div>
        </div>

        {playerLoading && (
          <div className="absolute inset-0 z-[25] flex flex-col items-center justify-center gap-2.5 bg-black/85 pointer-events-none">
            <div className="w-7 h-7 rounded-full border-2 border-blue-400/30 border-t-blue-400 animate-spin" />
            <p className="font-pixel text-[10px] text-blue-300 tracking-wider">LOADING SIGNAL...</p>
          </div>
        )}

        <div
          onClick={handleAreaTap}
          style={{ position: 'absolute', inset: 0, zIndex: 20, background: 'transparent', cursor: 'pointer' }}
        />

        {!playerLoading && soundMuted && (
          <button
            type="button"
            onClick={handleAreaTap}
            className="absolute top-3 right-3 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-blue-400/50 bg-black/80 text-blue-200 font-pixel text-[9px] tracking-wider hover:bg-blue-950/70 transition-colors"
          >
            <AppIcon name="volume_up" className="text-sm text-blue-300" />
            TAP FOR SOUND
          </button>
        )}

        <div className="absolute bottom-0 left-0 right-0 z-30 flex justify-center p-3 sm:p-4 pointer-events-none">
          <button
            type="button"
            onClick={() => {
              playSound('cancel', 0.25);
              onClose();
            }}
            className="btn-pokedex player-cta-width pointer-events-auto"
          >
            <AppIcon name="arrow_back" className="text-base sm:text-lg" />
            BACK TO SCANNER
          </button>
        </div>
      </div>
    </div>
  );
};
