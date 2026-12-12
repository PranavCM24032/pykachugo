import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Compass,
  Grid2x2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { MapConfig, MapRewardMode, Puzzle } from '../../types/game';
import {
  adminSetMapConfig,
  adminUpsertPuzzles,
  fetchTeamBlockStatus,
  readLocalMapConfig,
  subscribeMapConfigUpdates,
} from '../../services/gameBackend';
import {
  clampTotalMapFragments,
  computeMapTileRects,
  getMapRewardMeta,
  MAP_IMAGE_ASPECT_RATIO,
  MAP_IMAGE_PATH,
  MAP_REWARD_OPTIONS,
  MAX_MAP_FRAGMENTS,
  MIN_MAP_FRAGMENTS,
  resolveEffectiveMapReward,
} from '../../utils/mapProgress';
import { CustomSelect } from '../ui/CustomSelect';

interface AdminMapPanelProps {
  adminKey: string;
  puzzles: Puzzle[];
  onCatalogUpdated: () => Promise<void>;
  onMapConfigUpdated?: (cfg: MapConfig) => void;
}

type PuzzleMapFilter = 'ALL' | 'ASSIGNED' | 'FRAGMENT' | 'COMPLETE' | 'NONE';

const MAP_PARTITION_PRESETS = [4, 6, 8, 9, 12, 16] as const;

export const AdminMapPanel: React.FC<AdminMapPanelProps> = ({
  adminKey,
  puzzles,
  onCatalogUpdated,
  onMapConfigUpdated,
}) => {
  const [mapConfig, setMapConfig] = useState<MapConfig>(() => readLocalMapConfig());
  const [mapEnabledDraft, setMapEnabledDraft] = useState<boolean>(
    () => readLocalMapConfig().enabled
  );
  const [fragmentsDraft, setFragmentsDraft] = useState<string>(() =>
    String(readLocalMapConfig().totalFragments)
  );
  const [savingConfig, setSavingConfig] = useState(false);

  const [puzzleSearch, setPuzzleSearch] = useState('');
  const [puzzleFilter, setPuzzleFilter] = useState<PuzzleMapFilter>('ALL');
  const [updatingPuzzleId, setUpdatingPuzzleId] = useState<number | null>(null);
  const [previewImgError, setPreviewImgError] = useState(false);

  const [banner, setBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const syncFromConfig = useCallback(
    (cfg: MapConfig) => {
      setMapConfig(cfg);
      setMapEnabledDraft(cfg.enabled);
      setFragmentsDraft(String(cfg.totalFragments));
      onMapConfigUpdated?.(cfg);
    },
    [onMapConfigUpdated]
  );

  useEffect(() => {
    let active = true;
    void fetchTeamBlockStatus('')
      .then((res) => {
        if (!active) return;
        syncFromConfig(res.mapConfig);
      })
      .catch(() => {});

    const unsub = subscribeMapConfigUpdates(
      (next) => {
        if (!active) return;
        syncFromConfig(next);
      },
      { enableRealtime: true }
    );

    return () => {
      active = false;
      unsub();
    };
  }, [syncFromConfig]);

  const previewPartitionCount = useMemo(
    () => clampTotalMapFragments(fragmentsDraft, mapConfig.totalFragments),
    [fragmentsDraft, mapConfig.totalFragments]
  );

  const previewRects = useMemo(
    () => computeMapTileRects(previewPartitionCount),
    [previewPartitionCount]
  );

  const puzzleRewardCounts = useMemo(() => {
    let fragmentCount = 0;
    let completeCount = 0;
    let noneCount = 0;
    for (const p of puzzles) {
      const reward = resolveEffectiveMapReward(p);
      if (reward === 'fragment') fragmentCount++;
      else if (reward === 'complete') completeCount++;
      else noneCount++;
    }
    return {
      total: puzzles.length,
      fragmentCount,
      completeCount,
      assignedCount: fragmentCount + completeCount,
      noneCount,
    };
  }, [puzzles]);

  const filteredPuzzles = useMemo(() => {
    const q = puzzleSearch.trim().toLowerCase();
    return [...puzzles]
      .sort((a, b) => a.id - b.id)
      .filter((p) => {
        const reward = resolveEffectiveMapReward(p);
        if (puzzleFilter === 'ASSIGNED' && reward === 'none') return false;
        if (puzzleFilter === 'FRAGMENT' && reward !== 'fragment') return false;
        if (puzzleFilter === 'COMPLETE' && reward !== 'complete') return false;
        if (puzzleFilter === 'NONE' && reward !== 'none') return false;
        if (!q) return true;
        const idStr = `p${p.id}`;
        const link = String(p.linkid || '').toLowerCase();
        const snippet = String(p.questionPython || p.questionCpp || p.pokemonName || '').toLowerCase();
        return (
          idStr.includes(q) ||
          String(p.id).includes(q) ||
          link.includes(q) ||
          snippet.includes(q)
        );
      });
  }, [puzzles, puzzleFilter, puzzleSearch]);

  const handleSaveMapConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const totalFragments = clampTotalMapFragments(fragmentsDraft);
    setFragmentsDraft(String(totalFragments));
    setSavingConfig(true);
    try {
      const res = await adminSetMapConfig(
        { enabled: mapEnabledDraft, totalFragments },
        adminKey
      );
      syncFromConfig(res.mapConfig);
      if (!res.syncedToServer && res.warning) {
        setBanner({ type: 'warning', message: res.warning });
        return;
      }
      setBanner({
        type: 'success',
        message: res.mapConfig.enabled
          ? `Global map partition saved: ${res.mapConfig.totalFragments} part${res.mapConfig.totalFragments === 1 ? '' : 's'} (auto-reveal active).`
          : `Global map partition saved: ${res.mapConfig.totalFragments} part${res.mapConfig.totalFragments === 1 ? '' : 's'} (auto-reveal paused).`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not save map partition settings.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handlePuzzleRewardChange = async (puzzle: Puzzle, nextReward: MapRewardMode) => {
    if (updatingPuzzleId !== null) return;
    setBanner(null);
    setUpdatingPuzzleId(puzzle.id);
    try {
      await adminUpsertPuzzles([{ ...puzzle, mapReward: nextReward }], adminKey);
      await onCatalogUpdated();
      const meta = getMapRewardMeta(nextReward);
      setBanner({
        type: 'success',
        message: `Puzzle P${puzzle.id} (${puzzle.linkid}) updated to "${meta.label}".`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : `Failed to update map reveal on P${puzzle.id}.`,
      });
    } finally {
      setUpdatingPuzzleId(null);
    }
  };

  const hasUnsavedConfigChanges =
    mapEnabledDraft !== mapConfig.enabled ||
    previewPartitionCount !== mapConfig.totalFragments;

  return (
    <div className="space-y-5">
      {banner && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            banner.type === 'error'
              ? 'border-rose-500/40 bg-rose-950/35 text-rose-200'
              : banner.type === 'warning'
                ? 'border-amber-500/40 bg-amber-950/35 text-amber-200'
                : 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {banner.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            ) : banner.type === 'warning' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            )}
            <span className="break-words">{banner.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Global Map Partition + Live Visual Grid Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0E1420] p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Compass className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span>Global Map Partition</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Configure how many total parts split the Explorer Map globally. Players open the map via the Blue Speaker Orb.
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-md text-xs font-mono font-semibold border tabular-nums shrink-0 ${
                  mapConfig.enabled
                    ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
                    : 'bg-slate-800/80 border-slate-700 text-slate-400'
                }`}
              >
                {mapConfig.enabled
                  ? `On · ${mapConfig.totalFragments} parts`
                  : `Off · Orb map hidden`}
              </span>
            </div>

            <form id="globalMapPartitionForm" onSubmit={handleSaveMapConfig} className="space-y-4">
              {/* Auto-reveal toggle */}
              <div className="rounded-lg border border-slate-800/80 bg-[#090D16] px-3.5 py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-white">Puzzle Map Reveal</div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    On shows solved &amp; unsolved map parts on the Speaker Orb; Off hides the special map screen on orb click.
                  </p>
                </div>
                <div className="inline-flex rounded-lg border border-slate-700/80 bg-[#0E1420] p-0.5 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setMapEnabledDraft(true)}
                    disabled={savingConfig}
                    className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                      mapEnabledDraft
                        ? 'bg-cyan-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    onClick={() => setMapEnabledDraft(false)}
                    disabled={savingConfig}
                    className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer ${
                      !mapEnabledDraft
                        ? 'bg-slate-700 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Off
                  </button>
                </div>
              </div>

              {/* Partition Count Stepper & Presets */}
              <div className="rounded-lg border border-slate-800/80 bg-[#090D16] px-3.5 py-3.5 space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <label
                      htmlFor="adminMapPartitionInput"
                      className="block text-[10px] uppercase tracking-wider font-semibold text-slate-400 mb-1.5"
                    >
                      Total Map Partitions ({MIN_MAP_FRAGMENTS}–{MAX_MAP_FRAGMENTS})
                    </label>
                    <div className="inline-flex items-center rounded-lg border border-slate-700 bg-[#0E1420] overflow-hidden">
                      <button
                        type="button"
                        disabled={savingConfig || previewPartitionCount <= MIN_MAP_FRAGMENTS}
                        onClick={() =>
                          setFragmentsDraft(
                            String(Math.max(MIN_MAP_FRAGMENTS, previewPartitionCount - 1))
                          )
                        }
                        aria-label="Decrease partitions"
                        className="w-9 h-9 flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40 cursor-pointer font-bold"
                      >
                        −
                      </button>
                      <input
                        id="adminMapPartitionInput"
                        type="number"
                        min={MIN_MAP_FRAGMENTS}
                        max={MAX_MAP_FRAGMENTS}
                        step={1}
                        value={fragmentsDraft}
                        onChange={(e) => setFragmentsDraft(e.target.value)}
                        disabled={savingConfig}
                        className="w-16 h-9 bg-transparent text-center text-sm font-mono font-bold text-white tabular-nums focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={savingConfig || previewPartitionCount >= MAX_MAP_FRAGMENTS}
                        onClick={() =>
                          setFragmentsDraft(
                            String(Math.min(MAX_MAP_FRAGMENTS, previewPartitionCount + 1))
                          )
                        }
                        aria-label="Increase partitions"
                        className="w-9 h-9 flex items-center justify-center text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40 cursor-pointer font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div>
                    <span className="block text-[10px] uppercase tracking-wider font-semibold text-slate-400 mb-1.5">
                      Quick Splits
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {MAP_PARTITION_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          disabled={savingConfig}
                          onClick={() => setFragmentsDraft(String(preset))}
                          className={`h-9 px-2.5 rounded-md border text-xs font-mono font-semibold cursor-pointer disabled:opacity-50 tabular-nums transition-colors ${
                            previewPartitionCount === preset
                              ? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-200'
                              : 'border-slate-700/80 bg-[#0E1420] hover:border-cyan-500/50 hover:text-cyan-300 text-slate-300'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Live Counts Summary */}
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800/80 text-center">
                  <div className="rounded-md bg-[#0E1420] border border-slate-800/80 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400 uppercase tracking-wider">
                      Total Parts
                    </div>
                    <div className="text-sm font-mono font-bold text-cyan-300 tabular-nums mt-0.5">
                      {previewPartitionCount}
                    </div>
                  </div>
                  <div className="rounded-md bg-[#0E1420] border border-slate-800/80 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400 uppercase tracking-wider">
                      Fragment Puzzles
                    </div>
                    <div className="text-sm font-mono font-bold text-white tabular-nums mt-0.5">
                      {puzzleRewardCounts.fragmentCount}
                    </div>
                  </div>
                  <div className="rounded-md bg-[#0E1420] border border-slate-800/80 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400 uppercase tracking-wider">
                      Full Map Puzzles
                    </div>
                    <div className="text-sm font-mono font-bold text-amber-300 tabular-nums mt-0.5">
                      {puzzleRewardCounts.completeCount}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-slate-400">
                  {hasUnsavedConfigChanges
                    ? 'Unsaved partition changes ready to publish.'
                    : 'All global map settings are live.'}
                </span>
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="h-9 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  {savingConfig ? 'Saving...' : 'Save Map Partition'}
                </button>
              </div>
            </form>
          </div>
        </section>

        {/* Live Partition Preview Card */}
        <section className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0E1420] p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Grid2x2 className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>Partition Preview ({previewPartitionCount} Parts)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Tiles unlock in numbered order from bottom-left (1) toward top-right ({previewPartitionCount}).
              </p>
            </div>
          </div>

          <div
            className="relative w-full rounded-xl overflow-hidden border border-cyan-500/35 bg-[#070b14]"
            style={{ aspectRatio: MAP_IMAGE_ASPECT_RATIO }}
          >
            {!previewImgError ? (
              <img
                src={MAP_IMAGE_PATH}
                alt="Global Map Partition Preview"
                onError={() => setPreviewImgError(true)}
                draggable={false}
                className="block w-full h-full object-fill select-none opacity-100"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center bg-[#090D16] text-slate-400 text-xs">
                <Compass className="w-6 h-6 text-cyan-400 mb-1" />
                <span>Map artwork preview unavailable.</span>
              </div>
            )}

            {/* Admin Partition Grid Overlay */}
            <div className="absolute inset-0 pointer-events-none">
              {previewRects.map((tile) => (
                <div
                  key={`preview-tile-${tile.index}`}
                  style={{
                    left: `${tile.leftPct}%`,
                    top: `${tile.topPct}%`,
                    width: `${tile.widthPct}%`,
                    height: `${tile.heightPct}%`,
                  }}
                  className="absolute border border-dashed border-cyan-300/85 flex items-center justify-center"
                >
                  <span className="px-1.5 py-0.5 rounded bg-slate-950/85 border border-cyan-400/60 text-[10px] font-mono font-bold text-cyan-200 tabular-nums shadow">
                    {tile.index + 1}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Puzzle Map Reward Assignments Table */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0E1420] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Puzzle Map Reveals ({filteredPuzzles.length})</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Choose which puzzles reveal a map fragment or unlock the full map when solved.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative w-full sm:w-72">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={puzzleSearch}
                onChange={(e) => setPuzzleSearch(e.target.value)}
                placeholder="Search puzzle ID, link ID, or text..."
                className="w-full h-9 bg-[#090D16] border border-slate-800 rounded-lg pl-9 pr-8 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
              {puzzleSearch && (
                <button
                  type="button"
                  onClick={() => setPuzzleSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-[#090D16] border border-slate-800 text-[11px] font-medium">
              {(
                [
                  { id: 'ALL', label: `All (${puzzleRewardCounts.total})` },
                  { id: 'ASSIGNED', label: `Assigned (${puzzleRewardCounts.assignedCount})` },
                  { id: 'FRAGMENT', label: `Fragment (${puzzleRewardCounts.fragmentCount})` },
                  { id: 'COMPLETE', label: `Full Map (${puzzleRewardCounts.completeCount})` },
                  { id: 'NONE', label: `None (${puzzleRewardCounts.noneCount})` },
                ] as Array<{ id: PuzzleMapFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPuzzleFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                    puzzleFilter === tab.id
                      ? 'bg-cyan-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 bg-[#090D16] text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-2.5 px-4 w-20">ID</th>
                <th className="py-2.5 px-4 w-32">Link ID</th>
                <th className="py-2.5 px-4">Puzzle</th>
                <th className="py-2.5 px-4 w-28">Status</th>
                <th className="py-2.5 px-4 w-56">Map Reveal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-xs">
              {filteredPuzzles.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-4 text-center text-slate-500">
                    No puzzles match the current filter.
                  </td>
                </tr>
              ) : (
                filteredPuzzles.map((p) => {
                  const reward = resolveEffectiveMapReward(p);
                  const meta = getMapRewardMeta(reward);
                  const busy = updatingPuzzleId === p.id;
                  const snippet = p.questionPython || p.questionCpp || p.pokemonName || '—';
                  return (
                    <tr key={p.id} className="hover:bg-slate-800/25 transition-colors">
                      <td className="py-3 px-4 font-mono font-semibold text-white tabular-nums">
                        P{p.id}
                      </td>
                      <td className="py-3 px-4 font-mono text-cyan-300 truncate max-w-[140px]">
                        {p.linkid}
                      </td>
                      <td className="py-3 px-4 text-slate-300 max-w-[380px] truncate" title={snippet}>
                        {snippet}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded border font-mono text-[10px] whitespace-nowrap ${meta.badgeClass}`}
                        >
                          {meta.shortLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className={busy ? 'pointer-events-none opacity-60' : ''}>
                          <CustomSelect
                            id={`adminMapPuzzleSelect_${p.id}`}
                            size="compact"
                            value={reward}
                            onChange={(val) => {
                              if (!busy) {
                                void handlePuzzleRewardChange(p, val as MapRewardMode);
                              }
                            }}
                            options={MAP_REWARD_OPTIONS.map((opt) => ({
                              value: opt.value,
                              label: opt.label,
                            }))}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
