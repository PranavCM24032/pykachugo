import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Compass,
  Grid2x2,
  Link2,
  X,
} from 'lucide-react';
import type { MapConfig, Puzzle } from '../../types/game';
import {
  adminSetMapConfig,
  fetchTeamBlockStatus,
  readLocalMapConfig,
  subscribeMapConfigUpdates,
} from '../../services/gameBackend';
import {
  clampTotalMapFragments,
  computeMapTileRects,
  formatPuzzleIdArrayInput,
  MAP_IMAGE_ASPECT_RATIO,
  MAP_IMAGE_PATH,
  MAX_MAP_FRAGMENTS,
  MIN_MAP_FRAGMENTS,
  normalizePartPuzzleIds,
  parsePuzzleIdArrayInput,
} from '../../utils/mapProgress';
import { CustomSelect } from '../ui/CustomSelect';

interface AdminMapPanelProps {
  adminKey: string;
  puzzles: Puzzle[];
  onMapConfigUpdated?: (cfg: MapConfig) => void;
}

const MAP_PARTITION_PRESETS = [4, 6, 8, 9, 12, 16] as const;

export const AdminMapPanel: React.FC<AdminMapPanelProps> = ({
  adminKey,
  puzzles,
  onMapConfigUpdated,
}) => {
  const initialConfig = useMemo(() => readLocalMapConfig(), []);
  const [mapConfig, setMapConfig] = useState<MapConfig>(() => initialConfig);
  const [mapEnabledDraft, setMapEnabledDraft] = useState<boolean>(() => initialConfig.enabled);
  const [fragmentsDraft, setFragmentsDraft] = useState<string>(() =>
    String(initialConfig.totalFragments)
  );
  const [partPuzzleIdsDraft, setPartPuzzleIdsDraft] = useState<number[][]>(() =>
    normalizePartPuzzleIds(initialConfig.partPuzzleIds, initialConfig.totalFragments)
  );
  const [partInputsDraft, setPartInputsDraft] = useState<string[]>(() =>
    normalizePartPuzzleIds(initialConfig.partPuzzleIds, initialConfig.totalFragments).map((ids) =>
      formatPuzzleIdArrayInput(ids)
    )
  );
  const [fullMapPuzzleIdsDraft, setFullMapPuzzleIdsDraft] = useState<number[]>(() =>
    parsePuzzleIdArrayInput(initialConfig.fullMapPuzzleIds)
  );
  const [fullMapInputDraft, setFullMapInputDraft] = useState<string>(() =>
    formatPuzzleIdArrayInput(parsePuzzleIdArrayInput(initialConfig.fullMapPuzzleIds))
  );
  const [savingConfig, setSavingConfig] = useState(false);
  const [previewImgError, setPreviewImgError] = useState(false);

  const [banner, setBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const applyPartMappingSize = useCallback(
    (nextCount: number, sourceParts: number[][]) => {
      const normalized = normalizePartPuzzleIds(sourceParts, nextCount);
      setPartPuzzleIdsDraft(normalized);
      setPartInputsDraft(normalized.map((ids) => formatPuzzleIdArrayInput(ids)));
    },
    []
  );

  const syncFromConfig = useCallback(
    (cfg: MapConfig) => {
      const normalizedParts = normalizePartPuzzleIds(cfg.partPuzzleIds, cfg.totalFragments);
      const normalizedFull = parsePuzzleIdArrayInput(cfg.fullMapPuzzleIds);
      setMapConfig(cfg);
      setMapEnabledDraft(cfg.enabled);
      setFragmentsDraft(String(cfg.totalFragments));
      setPartPuzzleIdsDraft(normalizedParts);
      setPartInputsDraft(normalizedParts.map((ids) => formatPuzzleIdArrayInput(ids)));
      setFullMapPuzzleIdsDraft(normalizedFull);
      setFullMapInputDraft(formatPuzzleIdArrayInput(normalizedFull));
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

  const sortedPuzzles = useMemo(
    () => [...puzzles].sort((a, b) => a.id - b.id),
    [puzzles]
  );

  const puzzleQuickAddOptions = useMemo(
    () => [
      { value: '', label: '+ Add puzzle...' },
      ...sortedPuzzles.map((p) => ({
        value: String(p.id),
        label: `P${p.id} · ${p.linkid}${p.pokemonName ? ` (${p.pokemonName})` : ''}`,
      })),
    ],
    [sortedPuzzles]
  );

  const normalizedPartDraft = useMemo(
    () => normalizePartPuzzleIds(partPuzzleIdsDraft, previewPartitionCount),
    [partPuzzleIdsDraft, previewPartitionCount]
  );

  const fragmentPartCount = Math.max(0, previewPartitionCount - 1);

  const normalizedFullDraft = useMemo(
    () => parsePuzzleIdArrayInput(fullMapPuzzleIdsDraft),
    [fullMapPuzzleIdsDraft]
  );

  const linkedPuzzleCounts = useMemo(() => {
    const partSet = new Set<number>();
    for (let i = 0; i < fragmentPartCount; i++) {
      for (const pid of normalizedPartDraft[i] || []) {
        partSet.add(pid);
      }
    }
    return {
      partPuzzleCount: partSet.size,
      fullMapPuzzleCount: normalizedFullDraft.length,
    };
  }, [fragmentPartCount, normalizedPartDraft, normalizedFullDraft]);

  const handlePartitionCountChange = (nextCount: number) => {
    const clamped = clampTotalMapFragments(nextCount);
    setFragmentsDraft(String(clamped));
    applyPartMappingSize(clamped, partPuzzleIdsDraft);
  };

  const handlePartInputChange = (partIndex: number, nextRaw: string) => {
    const parsed = parsePuzzleIdArrayInput(nextRaw);
    setPartInputsDraft((prev) => {
      const copy = [...prev];
      copy[partIndex] = nextRaw;
      return copy;
    });
    setPartPuzzleIdsDraft((prev) => {
      const copy = normalizePartPuzzleIds(prev, previewPartitionCount);
      copy[partIndex] = parsed;
      return copy;
    });
  };

  const handlePartInputBlur = (partIndex: number) => {
    const formatted = formatPuzzleIdArrayInput(normalizedPartDraft[partIndex] || []);
    setPartInputsDraft((prev) => {
      const copy = [...prev];
      copy[partIndex] = formatted;
      return copy;
    });
  };

  const handleAddPuzzleToPart = (partIndex: number, puzzleIdStr: string) => {
    const pid = Math.floor(Number(puzzleIdStr));
    if (!Number.isSafeInteger(pid) || pid < 1) return;
    const copy = normalizePartPuzzleIds(partPuzzleIdsDraft, previewPartitionCount);
    const updated = parsePuzzleIdArrayInput([...(copy[partIndex] || []), pid]);
    copy[partIndex] = updated;
    setPartPuzzleIdsDraft(copy);
    setPartInputsDraft((prev) => {
      const next = [...prev];
      next[partIndex] = formatPuzzleIdArrayInput(updated);
      return next;
    });
  };

  const handleRemovePuzzleFromPart = (partIndex: number, puzzleId: number) => {
    const copy = normalizePartPuzzleIds(partPuzzleIdsDraft, previewPartitionCount);
    const updated = (copy[partIndex] || []).filter((id) => id !== puzzleId);
    copy[partIndex] = updated;
    setPartPuzzleIdsDraft(copy);
    setPartInputsDraft((prev) => {
      const next = [...prev];
      next[partIndex] = formatPuzzleIdArrayInput(updated);
      return next;
    });
  };

  const handleFullMapInputChange = (nextRaw: string) => {
    setFullMapInputDraft(nextRaw);
    setFullMapPuzzleIdsDraft(parsePuzzleIdArrayInput(nextRaw));
  };

  const handleFullMapInputBlur = () => {
    setFullMapInputDraft(formatPuzzleIdArrayInput(normalizedFullDraft));
  };

  const handleAddPuzzleToFullMap = (puzzleIdStr: string) => {
    const pid = Math.floor(Number(puzzleIdStr));
    if (!Number.isSafeInteger(pid) || pid < 1) return;
    const updated = parsePuzzleIdArrayInput([...normalizedFullDraft, pid]);
    setFullMapPuzzleIdsDraft(updated);
    setFullMapInputDraft(formatPuzzleIdArrayInput(updated));
  };

  const handleRemovePuzzleFromFullMap = (puzzleId: number) => {
    const updated = normalizedFullDraft.filter((id) => id !== puzzleId);
    setFullMapPuzzleIdsDraft(updated);
    setFullMapInputDraft(formatPuzzleIdArrayInput(updated));
  };

  const handleSaveMapConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const totalFragments = clampTotalMapFragments(fragmentsDraft);
    const nextPartPuzzleIds = normalizePartPuzzleIds(partPuzzleIdsDraft, totalFragments);
    if (totalFragments >= 1) {
      nextPartPuzzleIds[totalFragments - 1] = [];
    }
    const nextFullMapPuzzleIds = parsePuzzleIdArrayInput(fullMapPuzzleIdsDraft);
    setFragmentsDraft(String(totalFragments));
    setSavingConfig(true);
    try {
      const res = await adminSetMapConfig(
        {
          enabled: mapEnabledDraft,
          totalFragments,
          partPuzzleIds: nextPartPuzzleIds,
          fullMapPuzzleIds: nextFullMapPuzzleIds,
        },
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
          ? `Global map partition & puzzle links saved: ${res.mapConfig.totalFragments} part${res.mapConfig.totalFragments === 1 ? '' : 's'} (orb map active).`
          : `Global map partition & puzzle links saved: ${res.mapConfig.totalFragments} part${res.mapConfig.totalFragments === 1 ? '' : 's'} (orb map hidden).`,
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

  const savedPartsSerialized = useMemo(
    () =>
      JSON.stringify(
        normalizePartPuzzleIds(mapConfig.partPuzzleIds, mapConfig.totalFragments).slice(
          0,
          Math.max(0, mapConfig.totalFragments - 1)
        )
      ),
    [mapConfig.partPuzzleIds, mapConfig.totalFragments]
  );
  const draftPartsSerialized = useMemo(
    () => JSON.stringify(normalizedPartDraft.slice(0, fragmentPartCount)),
    [normalizedPartDraft, fragmentPartCount]
  );
  const savedFullSerialized = useMemo(
    () => JSON.stringify(parsePuzzleIdArrayInput(mapConfig.fullMapPuzzleIds)),
    [mapConfig.fullMapPuzzleIds]
  );
  const draftFullSerialized = useMemo(
    () => JSON.stringify(normalizedFullDraft),
    [normalizedFullDraft]
  );

  const hasUnsavedConfigChanges =
    mapEnabledDraft !== mapConfig.enabled ||
    previewPartitionCount !== mapConfig.totalFragments ||
    draftPartsSerialized !== savedPartsSerialized ||
    draftFullSerialized !== savedFullSerialized;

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
                  Split the map into parts and link each part to an editable array of puzzle IDs.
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
                          handlePartitionCountChange(
                            Math.max(MIN_MAP_FRAGMENTS, previewPartitionCount - 1)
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
                        onChange={(e) => {
                          setFragmentsDraft(e.target.value);
                          const parsed = clampTotalMapFragments(
                            e.target.value,
                            previewPartitionCount
                          );
                          applyPartMappingSize(parsed, partPuzzleIdsDraft);
                        }}
                        disabled={savingConfig}
                        className="w-16 h-9 bg-transparent text-center text-sm font-mono font-bold text-white tabular-nums focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={savingConfig || previewPartitionCount >= MAX_MAP_FRAGMENTS}
                        onClick={() =>
                          handlePartitionCountChange(
                            Math.min(MAX_MAP_FRAGMENTS, previewPartitionCount + 1)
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
                          onClick={() => handlePartitionCountChange(preset)}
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
                      Part Puzzles
                    </div>
                    <div className="text-sm font-mono font-bold text-white tabular-nums mt-0.5">
                      {linkedPuzzleCounts.partPuzzleCount}
                    </div>
                  </div>
                  <div className="rounded-md bg-[#0E1420] border border-slate-800/80 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400 uppercase tracking-wider">
                      Full Map Puzzles
                    </div>
                    <div className="text-sm font-mono font-bold text-amber-300 tabular-nums mt-0.5">
                      {linkedPuzzleCounts.fullMapPuzzleCount}
                    </div>
                  </div>
                </div>
              </div>

              {/* Per-Part Editable Puzzle ID Arrays (N - 1 parts + 1 Full Map = N total) */}
              <div className="rounded-lg border border-slate-800/80 bg-[#090D16] px-3.5 py-3.5 space-y-3">
                <div>
                  <div className="text-xs font-medium text-white flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span>Per-Part Puzzle ID Arrays ({previewPartitionCount} Total)</span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {fragmentPartCount > 0
                      ? `Parts 1–${fragmentPartCount} reveal their assigned map piece, and Part ${previewPartitionCount} reveals the Full Map.`
                      : 'Assign puzzle IDs to reveal the Full Map.'}
                  </p>
                </div>

                <div className="max-h-72 overflow-y-auto pr-1 space-y-2">
                  {Array.from({ length: fragmentPartCount }, (_, idx) => {
                    const partNum = idx + 1;
                    const assignedIds = normalizedPartDraft[idx] || [];
                    const rawText =
                      partInputsDraft[idx] ?? formatPuzzleIdArrayInput(assignedIds);
                    return (
                      <div
                        key={`map-part-row-${idx}`}
                        className="rounded-lg border border-slate-800 bg-[#0E1420] p-2.5 space-y-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-[11px] font-mono font-bold text-cyan-200 tabular-nums shrink-0">
                            Part {partNum}
                          </span>
                          <input
                            type="text"
                            value={rawText}
                            onChange={(e) => handlePartInputChange(idx, e.target.value)}
                            onBlur={() => handlePartInputBlur(idx)}
                            disabled={savingConfig}
                            placeholder="Puzzle IDs e.g. 1, 3"
                            aria-label={`Puzzle IDs for map part ${partNum}`}
                            className="flex-1 min-w-[130px] h-8 rounded-md bg-[#090D16] border border-slate-700/80 px-2.5 text-xs font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                          />
                          <div className="w-40 shrink-0">
                            <CustomSelect
                              id={`adminMapPartAddSelect_${idx}`}
                              size="compact"
                              value=""
                              onChange={(val) => {
                                if (val) handleAddPuzzleToPart(idx, val);
                              }}
                              options={puzzleQuickAddOptions}
                            />
                          </div>
                        </div>

                        {assignedIds.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {assignedIds.map((pid) => (
                              <span
                                key={`part-${idx}-pid-${pid}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-cyan-500/35 bg-cyan-500/10 text-[10px] font-mono font-semibold text-cyan-200 tabular-nums"
                              >
                                <span>P{pid}</span>
                                <button
                                  type="button"
                                  disabled={savingConfig}
                                  onClick={() => handleRemovePuzzleFromPart(idx, pid)}
                                  aria-label={`Remove P${pid} from Part ${partNum}`}
                                  className="text-cyan-300/80 hover:text-white cursor-pointer"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Nth Partition Slot: Full Map */}
                  <div className="rounded-lg border border-amber-500/35 bg-[#0E1420] p-2.5 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[11px] font-mono font-bold text-amber-200 tabular-nums shrink-0">
                        Part {previewPartitionCount} · Full Map
                      </span>
                      <input
                        type="text"
                        value={fullMapInputDraft}
                        onChange={(e) => handleFullMapInputChange(e.target.value)}
                        onBlur={handleFullMapInputBlur}
                        disabled={savingConfig}
                        placeholder="Puzzle IDs that reveal full map e.g. 4, 8"
                        aria-label="Puzzle IDs for full map unlock"
                        className="flex-1 min-w-[130px] h-8 rounded-md bg-[#090D16] border border-slate-700/80 px-2.5 text-xs font-mono text-amber-100 placeholder-slate-500 focus:outline-none focus:border-amber-400"
                      />
                      <div className="w-40 shrink-0">
                        <CustomSelect
                          id="adminMapFullAddSelect"
                          size="compact"
                          value=""
                          onChange={(val) => {
                            if (val) handleAddPuzzleToFullMap(val);
                          }}
                          options={puzzleQuickAddOptions}
                        />
                      </div>
                    </div>

                    {normalizedFullDraft.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {normalizedFullDraft.map((pid) => (
                          <span
                            key={`full-map-pid-${pid}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-[10px] font-mono font-semibold text-amber-200 tabular-nums"
                          >
                            <span>P{pid}</span>
                            <button
                              type="button"
                              disabled={savingConfig}
                              onClick={() => handleRemovePuzzleFromFullMap(pid)}
                              aria-label={`Remove P${pid} from Full Map`}
                              className="text-amber-300/80 hover:text-white cursor-pointer"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-slate-400">
                  {hasUnsavedConfigChanges
                    ? 'Unsaved partition or puzzle-array changes ready to publish.'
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
                Parts are numbered from bottom-left (1) toward top-right ({previewPartitionCount}) and show their linked puzzle IDs.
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
              {previewRects.map((tile) => {
                const isFullMapSlot = tile.index === previewPartitionCount - 1;
                const linkedIds = isFullMapSlot
                  ? normalizedFullDraft
                  : normalizedPartDraft[tile.index] || [];
                return (
                  <div
                    key={`preview-tile-${tile.index}`}
                    style={{
                      left: `${tile.leftPct}%`,
                      top: `${tile.topPct}%`,
                      width: `${tile.widthPct}%`,
                      height: `${tile.heightPct}%`,
                    }}
                    className={`absolute border border-dashed flex flex-col items-center justify-center gap-1 p-1 ${
                      isFullMapSlot ? 'border-amber-300/85' : 'border-cyan-300/85'
                    }`}
                  >
                    <span
                      className={`px-1.5 py-0.5 rounded bg-slate-950/85 text-[10px] font-mono font-bold tabular-nums shadow border ${
                        isFullMapSlot
                          ? 'border-amber-400/60 text-amber-200'
                          : 'border-cyan-400/60 text-cyan-200'
                      }`}
                    >
                      {isFullMapSlot
                        ? `Part ${tile.index + 1} · Full Map`
                        : `Part ${tile.index + 1}`}
                    </span>
                    {linkedIds.length > 0 && (
                      <span className="max-w-full truncate px-1.5 py-0.5 rounded bg-slate-950/90 border border-amber-400/45 text-[9px] font-mono font-semibold text-amber-200 tabular-nums shadow">
                        {linkedIds.map((pid) => `P${pid}`).join(', ')}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
