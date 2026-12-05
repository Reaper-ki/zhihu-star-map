import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  X,
  Link2,
  MessageCircle,
  Send,
  Sparkles,
  Check,
  Lightbulb,
  Loader2,
  Compass,
  Route,
} from 'lucide-react';
import { useAppActions, useAppState } from '../state/store';
import type { StarNodeData } from '../types';

interface Props {
  node: StarNodeData | null;
  nodeId: string | null;
  onClose: () => void;
  onComplete: (nodeId: string, debateChoice?: 'A' | 'B') => void;
}

/**
 * 节点详情抽屉。
 * 包含四块：核心要点 / 延伸阅读 / 答主辩论 / 向答主追问（多轮带上下文）。
 */
export default function DetailDrawer({ node, nodeId, onClose, onComplete }: Props) {
  const actions = useAppActions();
  const messages = useAppState((s) => s.messages);
  const asking = useAppState((s) => s.asking);

  const [selected, setSelected] = useState<'A' | 'B' | null>(null);
  const [question, setQuestion] = useState('');
  const [showRecommend, setShowRecommend] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // 切换节点时重置本地状态
  useEffect(() => {
    setSelected(node?.details.debate.userChoice ?? null);
    setQuestion('');
    setShowRecommend(false);
  }, [nodeId, node?.details.debate.userChoice]);

  // 对话框可访问性：Escape 关闭 + 打开后聚焦关闭按钮
  useEffect(() => {
    if (!node) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const t = window.setTimeout(() => closeRef.current?.focus(), 60);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(t);
    };
  }, [node, onClose]);

  // 新消息到达时滚动到底部
  useEffect(() => {
    if (messages.length && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, asking]);

  if (!node || !nodeId) {
    return (
      <AnimatePresence>
        {null}
      </AnimatePresence>
    );
  }

  const completed = node.status === 'completed';

  const handleSelect = (key: 'A' | 'B') => {
    setSelected(key);
    actions.selectDebate(nodeId, key);
  };

  const handleAsk = () => {
    const text = question.trim();
    if (!text || asking) return;
    setQuestion('');
    void actions.ask(text);
  };

  return (
    <AnimatePresence>
      {node && (
        <>
          <motion.div
            className="absolute inset-0 z-40 bg-black/60 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            data-testid="drawer-overlay"
          />

          <motion.div
            data-testid="detail-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={node.title}
            className="absolute bottom-0 z-50 flex h-[76%] w-full flex-col rounded-t-3xl border-t border-white/10 bg-[#111]/95 text-white shadow-[0_-8px_40px_rgba(0,0,0,0.6)] backdrop-blur-xl"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
          >
            <div className="flex justify-center pt-2.5">
              <div className="h-1 w-10 rounded-full bg-white/20" />
            </div>

            <header className="flex items-start justify-between px-5 pb-3 pt-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] text-blue-300">
                  <Sparkles size={11} />
                  星图节点 · {completed ? '已点亮' : '可探索'}
                </div>
                <h2 className="mt-1 truncate text-[17px] font-semibold">{node.title}</h2>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-white/45">
                  {node.desc}
                </p>
              </div>
              <button
                ref={closeRef}
                onClick={onClose}
                className="ml-2 mt-1 rounded-full bg-white/10 p-1.5 text-white/60 active:scale-95"
                aria-label="关闭"
              >
                <X size={14} />
              </button>
            </header>

            <div ref={scrollRef} className="no-scrollbar flex-1 space-y-4 overflow-y-auto px-5 pb-4">
              {/* 核心要点 */}
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-white/85">
                  <Lightbulb size={13} className="text-amber-300" />
                  核心要点
                </h3>
                <ul className="space-y-2">
                  {node.details.keyPoints.map((point, i) => (
                    <li
                      key={i}
                      className="flex gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] p-2.5"
                    >
                      <span className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-[9px] font-semibold text-blue-300">
                        {i + 1}
                      </span>
                      <span className="text-[11px] leading-relaxed text-white/70">{point}</span>
                    </li>
                  ))}
                </ul>
              </section>

              {/* 延伸阅读 */}
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-white/85">
                  <Link2 size={13} className="text-blue-300" />
                  延伸阅读
                </h3>
                <div className="space-y-1.5">
                  {node.details.links.map((link, i) => (
                    <a
                      key={i}
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between rounded-lg bg-white/[0.04] px-2.5 py-2 text-[11px] text-white/65 active:bg-white/10"
                    >
                      <span className="line-clamp-1">{link.title}</span>
                      <span className="ml-2 shrink-0 text-blue-300">知乎 ›</span>
                    </a>
                  ))}
                </div>
              </section>

              {/* 答主辩论 */}
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-white/85">
                  <MessageCircle size={13} className="text-violet-300" />
                  答主辩论 · {node.details.debate.topic}
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['A', node.details.debate.optionA, 'blue'],
                      ['B', node.details.debate.optionB, 'violet'],
                    ] as const
                  ).map(([key, label, tone]) => {
                    const active = selected === key;
                    const dim = selected !== null && !active;
                    return (
                      <button
                        key={key}
                        onClick={() => handleSelect(key)}
                        data-testid={`debate-option-${key}`}
                        className={`rounded-xl border p-2.5 text-left transition-all ${
                          active
                            ? tone === 'blue'
                              ? 'border-blue-400/80 bg-blue-500/15'
                              : 'border-violet-400/80 bg-violet-500/15'
                            : 'border-white/10 bg-white/[0.04]'
                        } ${dim ? 'opacity-40' : 'opacity-100'}`}
                      >
                        <div className="text-[10px] font-semibold text-white/50">选项 {key}</div>
                        <div className="mt-1 text-[11px] leading-snug text-white/80">{label}</div>
                      </button>
                    );
                  })}
                </div>

                <AnimatePresence>
                  {selected && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div
                        className="mt-2 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] p-2.5"
                        data-testid="debate-explanation"
                      >
                        <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold text-emerald-300">
                          <Check size={11} /> 解析
                        </div>
                        <p className="text-[11px] leading-relaxed text-white/65">
                          {node.details.debate.explanation}
                        </p>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </section>

              {/* 追问答主 */}
              <section className="pb-1">
                <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-white/85">
                  <MessageCircle size={13} className="text-blue-300" />
                  向答主追问
                  {messages.length > 0 && (
                    <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] text-white/50">
                      {messages.length} 条
                    </span>
                  )}
                </h3>

                {messages.length > 0 && (
                  <div className="mb-2 space-y-2" data-testid="followup-thread">
                    {messages.map((item, i) => (
                      <div key={item.id ?? i} className="space-y-1.5" data-testid="followup-item">
                        {item.role === 'assistant' ? (
                          <div className="flex justify-start">
                            <span className="max-w-[90%] rounded-xl rounded-bl-sm bg-white/[0.06] px-2.5 py-1.5 text-[10px] leading-relaxed text-white/70">
                              {item.content}
                            </span>
                          </div>
                        ) : (
                          <div className="flex justify-end">
                            <span className="max-w-[85%] rounded-xl rounded-br-sm bg-blue-500/20 px-2.5 py-1.5 text-[10px] leading-relaxed text-blue-100">
                              {item.content}
                            </span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {asking && (
                  <div className="mb-2 flex items-center gap-1.5 text-[10px] text-white/40" data-testid="asking-indicator">
                    <Loader2 size={11} className="animate-spin" /> 答主正在结合上下文整理思路…
                  </div>
                )}

                <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.05] py-1 pl-3 pr-1">
                  <input
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAsk();
                    }}
                    placeholder="继续问：这一步最难的是什么？"
                    className="min-w-0 flex-1 bg-transparent text-[11px] text-white placeholder:text-white/30"
                    aria-label="追问输入框"
                    data-testid="followup-input"
                  />
                  <button
                    onClick={handleAsk}
                    disabled={asking || !question.trim()}
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-500 text-white disabled:bg-white/10 disabled:text-white/30"
                    aria-label="发送追问"
                    data-testid="followup-send"
                  >
                    <Send size={11} />
                  </button>
                </div>
              </section>

              {/* 延伸路径 */}
              <section className="pb-1">
                <button
                  onClick={() => {
                    setShowRecommend((v) => !v);
                    if (!showRecommend) void actions.loadRecommendations();
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2.5 text-[11px] text-white/70 active:bg-white/10"
                  data-testid="toggle-recommend"
                >
                  <span className="flex items-center gap-1.5">
                    <Route size={13} className="text-cyan-300" />
                    这一步之后，可以往哪走？
                  </span>
                  <span className="text-[10px] text-white/35">{showRecommend ? '收起' : '展开'}</span>
                </button>

                <AnimatePresence>
                  {showRecommend && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="mt-2 space-y-2" data-testid="recommend-list">
                        <RecommendationsInline />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </section>
            </div>

            {/* 底部主按钮 */}
            <div className="border-t border-white/5 bg-[#111]/95 px-5 pb-4 pt-3">
              <button
                onClick={() => onComplete(nodeId, selected ?? undefined)}
                disabled={completed}
                data-testid="complete-button"
                className={`flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-[12px] font-semibold transition-all ${
                  completed
                    ? 'bg-amber-400/15 text-amber-200'
                    : 'bg-gradient-to-r from-blue-500 to-sky-500 text-white shadow-[0_0_20px_rgba(59,130,246,0.45)] active:scale-[0.98]'
                }`}
              >
                {completed ? <Check size={13} /> : <Sparkles size={13} />}
                {completed ? '已点亮这颗星' : '点亮星图'}
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

/* --------------------------- 推荐列表（内嵌） --------------------------- */

function RecommendationsInline() {
  const actions = useAppActions();
  const recommendations = useAppState((s) => s.recommendations);
  const recommending = useAppState((s) => s.recommending);

  if (recommending) {
    return (
      <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-3 text-[10px] text-white/40">
        <Loader2 size={12} className="animate-spin" /> 正在根据你的进度推荐下一步…
      </div>
    );
  }

  if (!recommendations || recommendations.length === 0) {
    return (
      <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-3 text-[10px] text-white/40">
        <Compass size={12} /> 暂时没有推荐，先点亮这颗星吧
      </div>
    );
  }

  return (
    <>
      {recommendations.map((rec, i) => (
        <button
          key={i}
          onClick={() => void actions.extendFrom(rec.topic, rec.reason)}
          data-testid={`recommend-item-${i}`}
          className="block w-full rounded-xl border border-cyan-400/15 bg-cyan-400/[0.04] p-2.5 text-left active:bg-cyan-400/10"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-cyan-200">{rec.topic}</span>
            {rec.bridgeNode && (
              <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] text-white/45">
                承接 {rec.bridgeNode}
              </span>
            )}
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-white/55">{rec.reason}</p>
        </button>
      ))}
    </>
  );
}
