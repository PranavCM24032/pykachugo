import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { SyncStatusSummary } from '../types/game';

interface OfflineIndicatorProps {
  isLoggedIn?: boolean;
  syncSummary?: SyncStatusSummary;
  isFetching?: boolean;
}

type LedState = 'offline' | 'syncing' | 'online';

const EMPTY_SYNC_STATUS: SyncStatusSummary = {
  online: true,
  storageBackend: 'memory-fallback',
  pendingCount: 0,
  syncingCount: 0,
  failedCount: 0,
  syncedCount: 0,
  catalogSyncing: false,
  registrationStatus: null,
};

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({
  isLoggedIn = false,
  syncSummary = EMPTY_SYNC_STATUS,
  isFetching = false,
}) => {
  const isOnline = useOnlineStatus();
  const hasSyncFailure =
    syncSummary.failedCount > 0 || syncSummary.registrationStatus === 'failed';
  const isSyncingOrFetching =
    Boolean(isFetching) ||
    syncSummary.catalogSyncing ||
    syncSummary.pendingCount > 0 ||
    syncSummary.syncingCount > 0 ||
    syncSummary.registrationStatus === 'pending' ||
    syncSummary.registrationStatus === 'syncing';
  const hasVolatileStorage = syncSummary.storageBackend === 'memory-fallback';

  const ledState: LedState = !isOnline
    ? 'offline'
    : isSyncingOrFetching
      ? 'syncing'
      : 'online';

  const isRedActive = ledState === 'offline';
  const isYellowActive = ledState === 'syncing';
  const isGreenActive = ledState === 'online';

  const baseStatusLabel =
    ledState === 'offline'
      ? 'Offline — No network connection'
      : ledState === 'syncing'
        ? 'Syncing — Fetching or syncing data'
        : 'Online — Connected';

  const extraDetails: string[] = [];
  if (isLoggedIn && hasSyncFailure) {
    extraDetails.push(syncSummary.lastSyncError || 'Sync failed, retry queued');
  }
  if (isLoggedIn && hasVolatileStorage) {
    extraDetails.push('Local save unavailable');
  }
  const fullStatusLabel =
    extraDetails.length > 0 ? `${baseStatusLabel} (${extraDetails.join('; ')})` : baseStatusLabel;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={fullStatusLabel}
      title={fullStatusLabel}
      data-status={ledState}
      className="flex items-center gap-1.5 sm:gap-2"
    >
      {/* Red LED — Offline (classic Pokédex red; glows when offline) */}
      <div
        data-led="red"
        data-active={isRedActive ? 'true' : 'false'}
        className="status-led-dot"
      >
        {isRedActive && (
          <div
            className="status-led-halo absolute -inset-[2px] rounded-full bg-red-400/50 blur-[1.5px]"
            style={{ '--led-pulse-duration': '1.6s' } as React.CSSProperties}
          />
        )}
        <div
          className={`absolute inset-0 rounded-full bg-gradient-to-br from-red-500 via-red-600 to-red-700 border border-red-900/80 transition-shadow duration-200 ${
            isRedActive
              ? 'shadow-[0_0_5px_rgba(248,113,113,0.7),0_0_10px_rgba(239,68,68,0.35),inset_0_1px_2px_rgba(255,255,255,0.45),inset_0_-1px_2px_rgba(0,0,0,0.4)]'
              : 'shadow-[inset_0_1px_2px_rgba(255,255,255,0.3),inset_0_-1px_2px_rgba(0,0,0,0.5)]'
          }`}
        />
        <div className="absolute top-[15%] left-[15%] w-[35%] h-[35%] bg-white/60 rounded-full blur-[0.5px]" />
      </div>

      {/* Yellow LED — Syncing / Fetching (classic Pokédex yellow; glows when syncing/fetching) */}
      <div
        data-led="yellow"
        data-active={isYellowActive ? 'true' : 'false'}
        className="status-led-dot"
      >
        {isYellowActive && (
          <div
            className="status-led-halo absolute -inset-[2px] rounded-full bg-yellow-300/55 blur-[1.5px]"
            style={{ '--led-pulse-duration': '1.1s' } as React.CSSProperties}
          />
        )}
        <div
          className={`absolute inset-0 rounded-full bg-gradient-to-br from-yellow-300 via-yellow-400 to-yellow-500 border border-yellow-700/80 transition-shadow duration-200 ${
            isYellowActive
              ? 'shadow-[0_0_5px_rgba(253,224,71,0.75),0_0_10px_rgba(250,204,21,0.35),inset_0_1px_2px_rgba(255,255,255,0.55),inset_0_-1px_2px_rgba(0,0,0,0.3)]'
              : 'shadow-[inset_0_1px_2px_rgba(255,255,255,0.4),inset_0_-1px_2px_rgba(0,0,0,0.4)]'
          }`}
        />
        <div className="absolute top-[15%] left-[15%] w-[35%] h-[35%] bg-white/70 rounded-full blur-[0.5px]" />
      </div>

      {/* Green LED — Online (classic Pokédex green; glows when online) */}
      <div
        data-led="green"
        data-active={isGreenActive ? 'true' : 'false'}
        className="status-led-dot"
      >
        {isGreenActive && (
          <div
            className="status-led-halo absolute -inset-[2px] rounded-full bg-green-400/50 blur-[1.5px]"
            style={{ '--led-pulse-duration': '2s' } as React.CSSProperties}
          />
        )}
        <div
          className={`absolute inset-0 rounded-full bg-gradient-to-br from-green-400 via-green-500 to-green-600 border border-green-800/80 transition-shadow duration-200 ${
            isGreenActive
              ? 'shadow-[0_0_5px_rgba(134,239,172,0.7),0_0_10px_rgba(34,197,94,0.35),inset_0_1px_2px_rgba(255,255,255,0.45),inset_0_-1px_2px_rgba(0,0,0,0.4)]'
              : 'shadow-[inset_0_1px_2px_rgba(255,255,255,0.3),inset_0_-1px_2px_rgba(0,0,0,0.5)]'
          }`}
        />
        <div className="absolute top-[15%] left-[15%] w-[35%] h-[35%] bg-white/60 rounded-full blur-[0.5px]" />
      </div>
    </div>
  );
};
