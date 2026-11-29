import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Clock,
  Database,
  Layers,
  Loader2,
  Maximize2,
  Moon,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatMemory, ChatMessage, MemoryPack } from '../types/talk';
import {
  ACTIVE_WINDOW_MAX_MESSAGES,
  analyzeActiveWindow,
  COMPACTION_TRIGGER_TOKENS,
  estimateMessageTokens,
  estimateTokens,
  getRollingPacks,
  normalizeSingleParagraphMemory,
  PACK_SLOTS,
  sanitizeConsolidatedMemory,
} from '../utils/memoryEngine';
import { formatRelativeTime } from '../utils/formatters';
import { RichInlineText } from './RichMessage';

interface MemoryPanelProps {
  memory: ChatMemory;
  messages: ChatMessage[];
  isCompacting: boolean;
  isConsolidating: boolean;
  onCompactNow: () => void;
  onConsolidateNow: () => void;
  onClearConsolidated: () => void;
  onDeletePack: (packId: string) => void;
}

type ActiveMemoryModal =
  | { kind: 'active' }
  | { kind: 'waiting' }
  | { kind: 'consolidated' }
  | { kind: 'pack'; packId: string }
  | null;

function getSlotColorClass(slotIdx: number): string {
  if (slotIdx <= 2) {
    return 'bg-sky-600 text-white border-sky-700 dark:bg-sky-500 dark:border-sky-400';
  }
  if (slotIdx <= 7) {
    return 'bg-sky-500/80 text-white border-sky-600 dark:bg-sky-600/80 dark:border-sky-500';
  }
  if (slotIdx <= 13) {
    return 'bg-sky-200 text-sky-950 border-sky-300 dark:bg-sky-900/80 dark:text-sky-100 dark:border-sky-700';
  }
  return 'bg-slate-200 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
}

function getPackDisplayParagraph(pack: MemoryPack): string {
  const fromSummary = normalizeSingleParagraphMemory(pack.summary);
  if (fromSummary) return fromSummary;
  if (Array.isArray(pack.bullets) && pack.bullets.length > 0) {
    return normalizeSingleParagraphMemory(pack.bullets.join(' '));
  }
  return '';
}

export function MemoryPanel({
  memory,
  messages,
  isCompacting,
  isConsolidating,
  onCompactNow,
  onConsolidateNow,
  onClearConsolidated,
  onDeletePack,
}: MemoryPanelProps) {
  const [openModal, setOpenModal] = useState<ActiveMemoryModal>(null);

  const analysis = analyzeActiveWindow(messages, memory.compactedCount);
  const rollingPacks = getRollingPacks(memory.packs);
  const consolidatedText = sanitizeConsolidatedMemory(memory.condensedArchive || '');
  const consolidatedTokens = estimateTokens(consolidatedText);

  const selectedPackId = openModal?.kind === 'pack' ? openModal.packId : null;
  const selectedSlotIndex = selectedPackId
    ? rollingPacks.findIndex((p) => p.id === selectedPackId)
    : -1;
  const selectedPack: MemoryPack | null =
    selectedSlotIndex >= 0 ? rollingPacks[selectedSlotIndex] : null;

  const progressTokens = Math.min(COMPACTION_TRIGGER_TOKENS, analysis.uncompactedOutsideTokens);
  const progressPct = Math.round((progressTokens / COMPACTION_TRIGGER_TOKENS) * 100);

  useEffect(() => {
    if (!openModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openModal]);

  return (
    <div className="doc-scroll flex-1 min-h-0 overflow-y-auto bg-slate-50 dark:bg-slate-950 px-4 sm:px-5 pt-14 pb-5">
      <div className="max-w-4xl mx-auto space-y-4">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Database className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <div>
              <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                Memory Inspector
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {memory.compactedCount} packed msgs · {memory.compactedTokens.toLocaleString()} tok
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isCompacting || isConsolidating || analysis.uncompactedTotalCount === 0}
            onClick={onCompactNow}
            className="px-3.5 py-2 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            {isCompacting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Packing…</span>
              </>
            ) : memory.lastError ? (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry pack</span>
              </>
            ) : (
              <span>Pack now</span>
            )}
          </button>
        </div>

        {memory.lastError ? (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 px-4 py-3 flex items-start gap-2 text-xs text-red-700 dark:text-red-400 bg-red-50/70 dark:bg-red-950/20">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{memory.lastError}</span>
          </div>
        ) : null}

        {/* Card 1: Active Messages (Separate card & separate popup) */}
        <button
          type="button"
          onClick={() => setOpenModal({ kind: 'active' })}
          aria-haspopup="dialog"
          className="w-full text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center justify-between gap-3 hover:border-sky-300 dark:hover:border-sky-700 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors group"
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
              <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Active Messages
              </span>
              <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                Excluded · Verbatim
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Last {ACTIVE_WINDOW_MAX_MESSAGES} messages (5 you, 5 aling) stay untouched and are subtracted before waiting to pack.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="text-right tabular-nums">
              <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                {analysis.activeWindow.length} / {ACTIVE_WINDOW_MAX_MESSAGES} msgs
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {analysis.activeTokens.toLocaleString()} tok
              </div>
            </div>
            <Maximize2 className="w-3.5 h-3.5 text-slate-400 group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors" />
          </div>
        </button>

        {/* Card 2: Waiting to Pack (Separate card & separate popup) */}
        <button
          type="button"
          onClick={() => setOpenModal({ kind: 'waiting' })}
          aria-haspopup="dialog"
          className="w-full text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5 hover:border-amber-300 dark:hover:border-amber-700 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors group"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                Waiting to Pack
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                · {analysis.uncompactedOutsideTokens.toLocaleString()} /{' '}
                {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok ({progressPct}%)
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                {analysis.uncompactedOutsideWindow.length} msg
                {analysis.uncompactedOutsideWindow.length === 1 ? '' : 's'}
              </span>
              <Maximize2 className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors" />
            </div>
          </div>

          <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-sky-600 dark:bg-sky-500 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {analysis.uncompactedOutsideWindow.length > 0
              ? `${analysis.uncompactedOutsideWindow.length} older msg${analysis.uncompactedOutsideWindow.length === 1 ? '' : 's'} queued — packs into P1 at ${COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok and clears.`
              : `Empty — older messages beyond the last ${ACTIVE_WINDOW_MAX_MESSAGES} accumulate here until ${COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok.`}
          </p>
        </button>

        {/* Card 3: Rolling Memory Packs (P1 -> P20) */}
        <section
          aria-label="Memory packs"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Rolling Memory Packs
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Single-paragraph semantic memory (P1 newest → P{PACK_SLOTS} oldest), triggered at{' '}
                {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tokens.
              </p>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
              {rollingPacks.length} / {PACK_SLOTS} slots
            </span>
          </div>

          <div className="grid grid-cols-5 gap-2">
            {Array.from({ length: PACK_SLOTS }, (_, slotIdx) => {
              const pack = rollingPacks[slotIdx];
              const slotLabel = `P${slotIdx + 1}`;
              if (!pack) {
                return (
                  <div
                    key={slotLabel}
                    className="h-12 rounded-md border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-xs text-slate-400 dark:text-slate-600 font-mono"
                  >
                    {slotLabel}
                  </div>
                );
              }
              const isSelected = selectedPackId === pack.id;
              const colorClass = getSlotColorClass(slotIdx);
              return (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => setOpenModal({ kind: 'pack', packId: pack.id })}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (selectedPackId === pack.id) setOpenModal(null);
                    onDeletePack(pack.id);
                  }}
                  aria-label={`Open Pack ${slotLabel} (${pack.tokenCount} tokens)`}
                  title={`${slotLabel} (${pack.tokenCount} tok) — click to open, right-click to delete`}
                  className={`h-12 rounded-md border flex flex-col items-center justify-center text-xs font-mono transition-transform hover:scale-[1.02] ${colorClass} ${
                    isSelected ? 'ring-2 ring-offset-1 ring-sky-500 dark:ring-offset-slate-900' : ''
                  }`}
                >
                  <span className="font-semibold">{slotLabel}</span>
                  <span className="text-[10px] opacity-85 tabular-nums">{pack.tokenCount}t</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Card 4: Big-Picture Consolidated Memory (5h Inactivity Synthesis) */}
        <section
          aria-label="Big-picture memory"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="min-w-0 space-y-1 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Moon className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Big-Picture Memory
                </h2>
                <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                  5h Idle Synthesis
                </span>
                {consolidatedText ? (
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    · {consolidatedTokens.toLocaleString()} tok
                  </span>
                ) : null}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                After 5 hours of inactivity, aling synthesizes P1–P{PACK_SLOTS} into a clear larger-picture memory across subjects and clears the daily pack queue.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {rollingPacks.length > 0 ? (
                <button
                  type="button"
                  disabled={isConsolidating || isCompacting}
                  onClick={onConsolidateNow}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 transition-colors"
                >
                  {isConsolidating ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Synthesizing…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>Synthesize now</span>
                    </>
                  )}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setOpenModal({ kind: 'consolidated' })}
                aria-haspopup="dialog"
                aria-label="Open Big-Picture Memory"
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 hover:border-sky-300 dark:hover:border-sky-700 inline-flex items-center gap-1.5 transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Inspect</span>
              </button>
            </div>
          </div>

          {consolidatedText ? (
            <button
              type="button"
              onClick={() => setOpenModal({ kind: 'consolidated' })}
              className="w-full text-left p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
            >
              <p
                dir="auto"
                className="bidi-plaintext text-xs text-slate-700 dark:text-slate-300 line-clamp-3 leading-relaxed"
              >
                {consolidatedText}
              </p>
            </button>
          ) : (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 px-3 py-2.5 rounded-lg border border-dashed border-slate-200 dark:border-slate-800">
              No big-picture synthesis yet. Accumulate packs and pause 5 hours (or click Synthesize now) to consolidate them into long-term recall.
            </p>
          )}
        </section>
      </div>

      {/* 1. Separate 95% Popup: Active Messages ONLY */}
      {openModal?.kind === 'active' && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="active-messages-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Layers className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2
                          id="active-messages-dialog-title"
                          className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                        >
                          Active Messages
                        </h2>
                        <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300 shrink-0">
                          Excluded · Verbatim
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {analysis.activeWindow.length} / {ACTIVE_WINDOW_MAX_MESSAGES} messages ·{' '}
                        {analysis.activeTokens.toLocaleString()} tok · Always kept untouched as-is (5 you, 5 aling)
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setOpenModal(null)}
                    aria-label="Close active messages popup"
                    className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto space-y-2.5">
                    {analysis.activeWindow.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-12 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        No messages in the active window yet.
                      </p>
                    ) : (
                      analysis.activeWindow.map((msg, idx) => (
                        <div
                          key={msg.id}
                          className="p-3.5 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs sm:text-[13px] space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              #{idx + 1} · {msg.role === 'user' ? 'Student' : 'aling'}
                            </span>
                            <span className="tabular-nums">
                              {estimateMessageTokens(msg).toLocaleString()} tok ·{' '}
                              {formatRelativeTime(msg.createdAt)}
                            </span>
                          </div>
                          <p
                            dir="auto"
                            className="bidi-plaintext text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed"
                          >
                            {msg.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* 2. Separate 95% Popup: Waiting to Pack ONLY */}
      {openModal?.kind === 'waiting' && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="waiting-to-pack-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <h2
                        id="waiting-to-pack-dialog-title"
                        className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                      >
                        Waiting to Pack
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        {analysis.uncompactedOutsideWindow.length} msgs ·{' '}
                        {analysis.uncompactedOutsideTokens.toLocaleString()} /{' '}
                        {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok ({progressPct}%) · Compresses into P1 when threshold passes, then clears
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isCompacting || isConsolidating || analysis.uncompactedTotalCount === 0}
                      onClick={onCompactNow}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white inline-flex items-center gap-1.5 transition-colors"
                    >
                      {isCompacting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Packing…</span>
                        </>
                      ) : (
                        <span>Pack now</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenModal(null)}
                      aria-label="Close waiting to pack popup"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="px-4 sm:px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 shrink-0">
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-sky-600 dark:bg-sky-500 transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto space-y-2.5">
                    {analysis.uncompactedOutsideWindow.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-12 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        Waiting queue is empty — once older messages accumulate beyond the last {ACTIVE_WINDOW_MAX_MESSAGES}, they queue here until passing{' '}
                        {COMPACTION_TRIGGER_TOKENS.toLocaleString()} tok.
                      </p>
                    ) : (
                      analysis.uncompactedOutsideWindow.map((msg, idx) => (
                        <div
                          key={msg.id}
                          className="p-3.5 sm:p-4 rounded-xl border border-amber-200/80 dark:border-amber-900/50 bg-white dark:bg-slate-900 text-xs sm:text-[13px] space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              #{idx + 1} · {msg.role === 'user' ? 'Student' : 'aling'}
                            </span>
                            <span className="tabular-nums">
                              {estimateMessageTokens(msg).toLocaleString()} tok ·{' '}
                              {formatRelativeTime(msg.createdAt)}
                            </span>
                          </div>
                          <p
                            dir="auto"
                            className="bidi-plaintext text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words leading-relaxed"
                          >
                            {msg.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* 3. Separate 95% Popup: Big-Picture Memory */}
      {openModal?.kind === 'consolidated' && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="big-picture-memory-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Moon className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                      <h2
                        id="big-picture-memory-dialog-title"
                        className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                      >
                        Big-Picture Memory
                      </h2>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        Synthesized automatically after 5 hours of inactivity ·{' '}
                        {consolidatedText ? `${consolidatedTokens.toLocaleString()} tok` : 'Not synthesized yet'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {rollingPacks.length > 0 ? (
                      <button
                        type="button"
                        disabled={isConsolidating || isCompacting}
                        onClick={onConsolidateNow}
                        className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                      >
                        {isConsolidating ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Synthesizing…</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>Synthesize P1–P{rollingPacks.length}</span>
                          </>
                        )}
                      </button>
                    ) : null}
                    {consolidatedText ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClearConsolidated();
                          setOpenModal(null);
                        }}
                        aria-label="Clear Big-Picture Memory"
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800 inline-flex items-center gap-1.5 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setOpenModal(null)}
                      aria-label="Close big-picture memory popup"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-5 sm:p-8 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto">
                    {consolidatedText ? (
                      <div className="p-5 sm:p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        <div
                          dir="auto"
                          className="bidi-plaintext text-[15px] sm:text-base text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed"
                        >
                          <RichInlineText text={consolidatedText} />
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-12 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                        No consolidated memory yet. Once rolling packs exist and the conversation rests for 5 hours, aling weaves them into a high-clarity big-picture recall layer here.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}

      {/* 4. Pack Inspector 95% Popup (P1..P20) */}
      {selectedPack && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-950/55 backdrop-blur-[1px]"
              onClick={() => setOpenModal(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="memory-pack-dialog-title"
                onClick={(e) => e.stopPropagation()}
                className="w-[95vw] h-[95vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
              >
                <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Database className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                    <h2
                      id="memory-pack-dialog-title"
                      className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
                    >
                      Pack P{selectedSlotIndex + 1}
                      {selectedSlotIndex === 0 ? ' (Newest)' : ''}
                    </h2>
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {selectedPack.tokenCount.toLocaleString()} tok
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const id = selectedPack.id;
                        setOpenModal(null);
                        onDeletePack(id);
                      }}
                      aria-label={`Delete Pack P${selectedSlotIndex + 1}`}
                      className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800 inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenModal(null)}
                      aria-label="Close pack popup"
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="doc-scroll flex-1 min-h-0 overflow-y-auto p-5 sm:p-8 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="max-w-4xl mx-auto space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-medium">Single-Paragraph Semantic Memory</span>
                      <span className="tabular-nums">
                        {selectedPack.sourceRange
                          ? `Msgs ${selectedPack.sourceRange[0] + 1}–${selectedPack.sourceRange[1]} · `
                          : ''}
                        {formatRelativeTime(selectedPack.createdAt)}
                      </span>
                    </div>

                    <div className="p-5 sm:p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <p
                        dir="auto"
                        className="bidi-plaintext text-[15px] sm:text-base text-slate-800 dark:text-slate-200 leading-relaxed"
                      >
                        <RichInlineText text={getPackDisplayParagraph(selectedPack)} />
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
