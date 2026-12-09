import React, { useEffect, useRef, useState } from 'react';

interface LoaderSplashProps {
  booted: boolean;
}

const MIN_SPLASH_DURATION_MS = 2000;

export const LoaderSplash: React.FC<LoaderSplashProps> = ({ booted }) => {
  const [visible, setVisible] = useState(true);
  const [exiting, setExiting] = useState(false);
  const mountedAtRef = useRef(Date.now());

  useEffect(() => {
    if (!booted) return;
    const remainingMs = Math.max(
      0,
      MIN_SPLASH_DURATION_MS - (Date.now() - mountedAtRef.current)
    );
    const exitTimer = window.setTimeout(() => setExiting(true), remainingMs);
    return () => window.clearTimeout(exitTimer);
  }, [booted]);

  useEffect(() => {
    if (!exiting) return;
    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
      setVisible(false);
      return;
    }
    const removeTimer = window.setTimeout(() => {
      setVisible(false);
    }, 220);
    return () => window.clearTimeout(removeTimer);
  }, [exiting]);

  if (!visible) return null;

  return (
    <div
      id="appLoader"
      className={`loader-surface${exiting ? ' is-done' : ''}`}
      role="status"
      aria-label="Loading Pykachu Go"
    >
      <div className="loader-stage is-ready">
        <div className="partner-row">
          <span className="mark mark--csi">
            <img id="markCsi" src="/assets/img/csi.jpg" alt="CSI" width={225} height={225} />
          </span>

          <span className="cross" aria-hidden="true">
            &times;
          </span>

          <span className="mark mark--auron">
            <img id="markAuron" src="/assets/img/auron.png" alt="Auron" width={699} height={727} />
          </span>
        </div>

        <p className="presents">presents</p>

        <img
          className="main-logo"
          id="mainLogo"
          src="/assets/img/logo1.png"
          alt="Pykachu Go"
          width={558}
          height={285}
        />

        <div
          className="progress"
          role="progressbar"
          aria-label="Loading"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={exiting ? 100 : 50}
        >
          <span className="progress-fill"></span>
        </div>
      </div>
    </div>
  );
};
