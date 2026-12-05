import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { History, Trash2, Loader2, ChevronRight, X, Star, AlertCircle } from 'lucide-react';
import { useAppActions, useAppState } from '../state/store';

/**
 * 探索历史面板。
 * 展示用户走过的每条星图，支持断点续玩与删除。
 */
export default function HistoryPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const actions = useAppActions();
  const journeys = useAppState((s) => s.journeys);
  const loading = useAppState((s) => s.journeysLoading);
  const error = useAppState((s) => s.journeysError);
  const currentJourneyId = useAppState((s) => s.journeyId);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  useEffect(() => {
    if (open) void actions.loadJourneys();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) setConfirmId(null);
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="absolute inset-0 z-40 bg-black/55 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            data-testid="history-overlay"
          />
          <motion.div
            data-testid="history-panel"
            role="dialog"
            aria-modal="true"
            aria-label="探索历史"
            className="absolute right-0 top-0 z-50 flex h-full w-[84%] max-w-[320px] flex-col border-l border-white/10 bg-[#0d0d0f]/97 text-white shadow-[-8px_0_40px_rgba(0,0,0,0.6)] backdrop-blur-xl"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 300 }}
          >
            <header className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3.5">
              <div className="flex items-center gap-2">
                <History size={15} className="text-blue-300" />
                <h2 className="text-[14px] font-semibold">探索历史</h2>
                {journeys.length > 0 && (
                  <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] text-white/50">
                    {journeys.length}
                  </span>
                )}
              </div>
              <button
                onClick={onClose}
                className="rounded-full bg-white/10 p-1.5 text-white/60 active:scale-95"
                aria-label="关闭历史"
                data-testid="history-close"
              >
                <X size={14} />
              </button>
            </header>

            <div className="no-scrollbar flex-1 overflow-y-auto p-3">
              {loading && journeys.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-white/35">
                  <Loader2 size={18} className="animate-spin" />
                  <span className="text-[11px]">正在加载…</span>
                </div>
              ) : error && journeys.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                  <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-full border border-red-400/20 bg-red-500/10">
                    <AlertCircle size={20} className="text-red-300" />
                  </div>
                  <p className="text-[12px] text-white/60">历史加载失败</p>
                  <p className="mt-1 text-[10px] text-white/35">{error}</p>
                  <button
                    onClick={() => void actions.loadJourneys()}
                    className="mt-3 rounded-full border border-white/15 bg-white/[0.06] px-4 py-1.5 text-[11px] text-white/70 active:bg-white/15"
                  >
                    重新加载
                  </button>
                </div>
              ) : journeys.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                  <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-full border border-white/10 bg-white/[0.04]">
                    <Star size={20} className="text-white/30" />
                  </div>
                  <p className="text-[12px] text-white/50">还没有探索记录</p>
                  <p className="mt-1 text-[10px] leading-relaxed text-white/30">
                    在搜索框输入一个你想探索的主题，
                    <br />
                    点亮的每颗星都会留在这里
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {journeys.map((journey) => {
                    const isCurrent = journey.id === currentJourneyId;
                    const percent = journey.totalNodes
                      ? Math.round((journey.progress / journey.totalNodes) * 100)
                      : 0;
                    return (
                      <div
                        key={journey.id}
                        data-testid="history-item"
                        className={`group rounded-xl border p-3 transition-colors ${
                          isCurrent
                            ? 'border-blue-400/40 bg-blue-500/[0.07]'
                            : 'border-white/[0.07] bg-white/[0.03] active:bg-white/[0.06]'
                        }`}
                      >
                        <button
                          onClick={() => {
                            void actions.openJourney(journey.id);
                            onClose();
                          }}
                          className="w-full text-left"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="line-clamp-1 flex-1 text-[12px] font-medium text-white/90">
                              {journey.title}
                            </h3>
                            <ChevronRight size={13} className="mt-0.5 shrink-0 text-white/25" />
                          </div>

                          <div className="mt-2 flex items-center gap-2">
                            <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  journey.status === 'completed'
                                    ? 'bg-amber-400/80'
                                    : 'bg-gradient-to-r from-blue-500 to-sky-400'
                                }`}
                                style={{ width: `${percent}%` }}
                              />
                            </div>
                            <span className="shrink-0 text-[9px] tabular-nums text-white/45">
                              {journey.progress}/{journey.totalNodes}
                            </span>
                          </div>

                          <div className="mt-1.5 flex items-center gap-1.5 text-[9px] text-white/30">
                            <span className="rounded bg-white/[0.06] px-1 py-0.5">
                              {journey.source === 'fallback' ? '内置路径' : 'AI 生成'}
                            </span>
                            {journey.provider && (
                              <span className="rounded bg-white/[0.06] px-1 py-0.5">
                                {journey.provider}
                              </span>
                            )}
                            {journey.status === 'completed' && (
                              <span className="rounded bg-amber-400/15 px-1 py-0.5 text-amber-300/80">
                                已完成
                              </span>
                            )}
                          </div>
                        </button>

                        {confirmId === journey.id ? (
                          <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-red-400/20 bg-red-500/10 p-1.5">
                            <span className="flex-1 px-1 text-[9px] text-red-200">确认删除？</span>
                            <button
                              onClick={() => {
                                void actions.removeJourney(journey.id);
                                setConfirmId(null);
                              }}
                              className="rounded bg-red-500/80 px-2 py-1 text-[9px] font-medium text-white"
                              data-testid={`history-delete-${journey.id}`}
                            >
                              删除
                            </button>
                            <button
                              onClick={() => setConfirmId(null)}
                              className="rounded bg-white/10 px-2 py-1 text-[9px] text-white/60"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmId(journey.id)}
                            className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-white/[0.06] py-1 text-[9px] text-white/35 active:bg-red-500/10 active:text-red-300"
                            aria-label="删除记录"
                            data-testid={`history-delete-trigger-${journey.id}`}
                          >
                            <Trash2 size={10} /> 删除
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
