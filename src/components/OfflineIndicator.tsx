import React from 'react';
import { AppIcon } from './AppIcon';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { SyncStatusSummary } from '../types/game';

interface OfflineIndicatorProps {
  isLoggedIn?: boolean;
  syncSummary?: SyncStatusSummary;
}

const EMPTY_SYNC_STATUS: SyncStatusSummary = {
  online: true,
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
}) => {
  const isOnline = useOnlineStatus();
  const hasSyncFailure =
    syncSummary.failedCount > 0 || syncSummary.registrationStatus === 'failed';
  const hasPendingSync =
    syncSummary.pendingCount > 0 ||
    syncSummary.syncingCount > 0 ||
    syncSummary.registrationStatus === 'pending' ||
    syncSummary.registrationStatus === 'syncing';
  const cloudStatus = hasSyncFailure
    ? 'Cloud save failed'
    : hasPendingSync
      ? 'Saving to cloud'
      : syncSummary.registrationStatus === 'synced'
        ? 'Saved to cloud'
        : '';

  if (isOnline && (!isLoggedIn || !cloudStatus)) {
    return null;
  }

  return (
    <>
      {!isOnline && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-1 rounded-full border border-amber-400/60 bg-amber-950 px-2.5 py-1 text-[10px] font-bold tracking-wider text-amber-200 uppercase shadow-sm"
        >
          <AppIcon name="cloud_off" className="text-xs leading-none" />
          <span>Offline</span>
        </div>
      )}
      {isLoggedIn && cloudStatus && (
        <div
          role="status"
          aria-live="polite"
          title={syncSummary.lastSyncError || cloudStatus}
          className={`flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold tracking-wider uppercase shadow-sm ${
            hasSyncFailure
              ? 'border-rose-400/60 bg-rose-950 text-rose-200'
              : hasPendingSync
                ? 'border-amber-400/60 bg-amber-950 text-amber-200'
                : 'border-emerald-400/60 bg-emerald-950 text-emerald-200'
          }`}
        >
          <AppIcon
            name={hasSyncFailure ? 'warning' : 'check_circle'}
            className="text-xs leading-none"
          />
          <span>{cloudStatus}</span>
        </div>
      )}
    </>
  );
};
