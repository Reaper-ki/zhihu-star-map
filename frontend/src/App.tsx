import { useEffect, useMemo, useState } from 'react';
import ReactFlow, {
  MarkerType,
  type Edge,
  type Node,
  type NodeMouseHandler,
} from 'reactflow';
import 'reactflow/dist/style.css';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Search,
  Bell,
  Home,
  Sparkles,
  Plus,
  MessageCircle,
  User,
  Signal,
  Wifi,
  BatteryFull,
  RotateCcw,
  Compass,
  Loader2,
  History,
  Cpu,
} from 'lucide-react';
import CustomNode from './components/CustomNode';
import DetailDrawer from './components/DetailDrawer';
import HistoryPanel from './components/HistoryPanel';
import { useAppActions, useAppState, toast } from './state/store';
import type { PathEdge, PathNode, StarNodeData } from './types';

type StarFlowNode = Node<StarNodeData>;

const toFlowNode = (n: PathNode): StarFlowNode => ({
  id: n.id,
  type: 'star',
  position: n.position,
  data: n.data,
  draggable: false,
});

const toFlowEdge = (e: PathEdge): Edge => ({
  id: e.id,
  source: e.source,
  target: e.target,
  type: 'smoothstep',
  animated: e.animated,
  style: { stroke: 'rgba(96,165,250,0.35)', strokeWidth: 1.4 },
  markerEnd: {
    type: MarkerType.ArrowClosed,
    color: 'rgba(96,165,250,0.55)',
    width: 12,
    height: 12,
  },
});

const SUGGESTIONS = [
  '转行产品经理',
  '线性代数入门',
  '怎么做自媒体',
  '要不要考研',
  '怎么理解群论',
];

export default function App() {
  const actions = useAppActions();

  /* ------------------------------ 状态 ------------------------------ */
  const nodes = useAppState((s) => s.nodes);
  const edges = useAppState((s) => s.edges);
  const topic = useAppState((s) => s.topic);
  const journeyId = useAppState((s) => s.journeyId);
  const generating = useAppState((s) => s.generating);
  const generateStage = useAppState((s) => s.generateStage);
  const generateMessage = useAppState((s) => s.generateMessage);
  const generateChars = useAppState((s) => s.generateChars);
  const activeNodeId = useAppState((s) => s.activeNodeId);
  const toasts = useAppState((s) => s.toasts);
  const meta = useAppState((s) => s.meta);
  const summary = useAppState((s) => s.summary);
  const session = useAppState((s) => s.session);

  const [query, setQuery] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  const nodeTypes = useMemo(() => ({ star: CustomNode }), []);

  /* ------------------------------ 副作用 ------------------------------ */
  useEffect(() => {
    // 串行：先建立会话（拿到令牌），再拉取历史，避免无凭证请求
    void (async () => {
      await actions.initSession();
      await actions.loadJourneys();
    })();
  }, []);

  /* ------------------------------ 交互 ------------------------------ */
  const runSearch = (raw?: string) => {
    const text = (raw ?? query).trim();
    if (!text || generating) return;
    setQuery(text);
    void actions.generate(text);
  };

  const handleNodeClick: NodeMouseHandler = (_event, node) => {
    actions.openNode(node.id);
  };

  const activeNode = nodes.find((n) => n.id === activeNodeId)?.data ?? null;
  const completedCount = nodes.filter((n) => n.data.status === 'completed').length;
  const idle = !generating && nodes.length === 0;

  const flowNodes = useMemo(() => nodes.map(toFlowNode), [nodes]);
  const flowEdges = useMemo(() => edges.map(toFlowEdge), [edges]);

  return (
    <div className="app-stage relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-[#0a0a0a] py-6">
      {/* 深空背景 */}
      <div className="starfield pointer-events-none absolute inset-0 opacity-50" />
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-[760px] w-[760px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(37,99,235,0.16),transparent_62%)]" />
      <div className="pointer-events-none absolute left-1/2 top-[18%] h-[380px] w-[380px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle,rgba(139,92,246,0.12),transparent_65%)]" />

      {/* 手机壳 */}
      <div
        data-testid="phone-shell"
        className="phone-shell relative z-10 mx-auto my-6 flex h-[812px] w-[375px] shrink-0 flex-col overflow-hidden rounded-[3rem] border-[8px] border-gray-800 bg-[#0a0a0a] shadow-2xl"
      >
        {/* 状态栏 */}
        <div className="relative z-30 flex h-7 shrink-0 items-center justify-between bg-black/40 px-6 text-[10px] tabular-nums text-white/70">
          <span>9:41</span>
          <span className="notch absolute left-1/2 top-0 h-4 w-24 -translate-x-1/2 rounded-b-2xl bg-black" />
          <span className="flex items-center gap-1">
            <Signal size={11} />
            <Wifi size={11} />
            <BatteryFull size={13} />
          </span>
        </div>

        {/* 顶栏：知乎搜索 */}
        <header className="relative z-20 flex h-14 shrink-0 items-center gap-2 px-3">
          <div className="flex items-center">
            <span className="text-[15px] font-bold tracking-tight text-[#0084ff]">知乎</span>
            <span className="ml-1 text-[9px] text-white/35">星图</span>
          </div>

          <form
            className="flex h-8 flex-1 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.07] px-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              runSearch();
            }}
          >
            <Search size={12} className="shrink-0 text-white/40" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索你想探索的领域"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-white placeholder:text-white/30"
              aria-label="搜索探索主题"
              data-testid="search-input"
            />
            {generating && <Loader2 size={11} className="shrink-0 animate-spin text-blue-400" />}
          </form>

          <button
            onClick={() => setHistoryOpen(true)}
            className="relative p-1 text-white/55"
            aria-label="探索历史"
            data-testid="history-button"
          >
            <History size={15} />
          </button>
          <button
            className="relative p-1 text-white/55"
            aria-label="消息"
            onClick={() => toast('消息中心即将上线', 'info')}
          >
            <Bell size={15} />
            <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-red-400" />
          </button>
        </header>

        {/* 主区域 */}
        <main className="relative min-h-0 flex-1 overflow-hidden">
          <div className="starfield pointer-events-none absolute inset-0 opacity-40" />
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(30,64,175,0.18),transparent_55%)]" />

          {/* 星图状态条 */}
          {nodes.length > 0 && (
            <div className="absolute left-0 right-0 top-0 z-20 flex items-center justify-between px-3 py-2">
              <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-2 py-1 backdrop-blur">
                <Compass size={10} className="text-blue-300" />
                <span className="max-w-[150px] truncate text-[9px] text-white/65">
                  星图 · {topic}
                </span>
                {meta?.source === 'fallback' && (
                  <span
                    className="rounded bg-amber-400/20 px-1 py-0.5 text-[8px] text-amber-300"
                    title={meta.reason ?? 'AI 暂不可用'}
                  >
                    离线
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-full border border-white/10 bg-black/40 px-2 py-1 text-[9px] tabular-nums text-white/50 backdrop-blur">
                  {completedCount}/{nodes.length} 已点亮
                </span>
                <button
                  onClick={() => actions.reset()}
                  className="rounded-full border border-white/10 bg-black/40 p-1 text-white/45 backdrop-blur active:scale-95"
                  aria-label="重置星图"
                  data-testid="reset-button"
                >
                  <RotateCcw size={10} />
                </button>
              </div>
            </div>
          )}

          {/* 星图摘要 */}
          {nodes.length > 0 && summary && (
            <div className="absolute left-3 right-3 top-11 z-10">
              <p
                className="line-clamp-2 rounded-xl border border-white/[0.06] bg-black/35 px-2.5 py-1.5 text-[9px] leading-relaxed text-white/45 backdrop-blur"
                data-testid="starmap-summary"
              >
                {summary}
              </p>
            </div>
          )}

          {/* React Flow 画布 */}
          <div className="absolute inset-0">
            <ReactFlow
              key={journeyId || 'idle'}
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              onNodeClick={handleNodeClick}
              fitView
              fitViewOptions={{ padding: 0.14 }}
              nodesDraggable={false}
              nodesConnectable={false}
              panOnDrag={false}
              zoomOnScroll={false}
              zoomOnPinch={false}
              zoomOnDoubleClick={false}
              elementsSelectable={false}
              proOptions={{ hideAttribution: true }}
              className="bg-transparent"
            />
          </div>

          {/* 空态 */}
          <AnimatePresence>
            {idle && (
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                className="absolute inset-0 z-20 flex flex-col items-center justify-center px-7 text-center"
                data-testid="empty-state"
              >
                <div className="relative mb-5 flex h-24 w-24 items-center justify-center">
                  <div className="orbit-slow absolute inset-0 rounded-full border border-blue-400/25" />
                  <div className="orbit-fast absolute inset-3 rounded-full border border-violet-400/30" />
                  <div className="twinkle absolute left-2 top-3 h-1.5 w-1.5 rounded-full bg-blue-300" />
                  <div className="twinkle absolute bottom-2 right-3 h-1 w-1 rounded-full bg-amber-300 [animation-delay:1.2s]" />
                  <div className="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-blue-500/30 to-violet-500/20 backdrop-blur">
                    <Compass size={24} className="text-blue-200" />
                  </div>
                </div>

                <h1 className="text-[17px] font-semibold leading-snug">
                  把一次搜索
                  <br />
                  变成一条探索路径
                </h1>
                <p className="mt-2 text-[11px] leading-relaxed text-white/45">
                  输入一个目标，知乎星图会为你铺开
                  <br />
                  由浅入深的 4–5 颗知识星球
                </p>

                <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      onClick={() => runSearch(s)}
                      data-testid={`suggestion-${s}`}
                      className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[10px] text-white/60 backdrop-blur transition-colors active:bg-white/15"
                    >
                      {s}
                    </button>
                  ))}
                </div>

                <div className="mt-7 flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.04] py-1 pl-1 pr-3 backdrop-blur">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br from-orange-400/30 to-amber-300/20 text-[9px] text-amber-200">
                    看山
                  </span>
                  <span className="text-[9px] text-white/45">我是刘看山，选一颗发光的星开始</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 生成中 */}
          <AnimatePresence>
            {generating && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#0a0a0a]/70 backdrop-blur-[2px]"
                data-testid="generating-overlay"
              >
                <div className="relative mb-6 flex h-28 w-28 items-center justify-center">
                  <div className="orbit-slow absolute inset-0 rounded-full border border-blue-400/30" />
                  <div className="orbit-fast absolute inset-4 rounded-full border border-violet-400/35" />
                  <div className="twinkle absolute left-1 top-8 h-1.5 w-1.5 rounded-full bg-blue-300" />
                  <div className="twinkle absolute bottom-4 right-1 h-1 w-1 rounded-full bg-amber-300 [animation-delay:0.8s]" />
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-blue-500/25 to-violet-500/20">
                    <Sparkles size={26} className="text-blue-200" />
                  </div>
                </div>
                <p className="text-[12px] font-medium text-white/80" data-testid="generating-message">
                  {generateMessage || '刘看山正在铺开星图…'}
                </p>

                {/* 进度条：真实反映 LLM 已吐出的字符数 */}
                <div className="mt-3 h-1 w-40 overflow-hidden rounded-full bg-white/10">
                  <motion.div
                    className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-300"
                    animate={{ width: `${Math.min(96, (generateChars / 3200) * 100)}%` }}
                    transition={{ duration: 0.4 }}
                    data-testid="generating-progress"
                  />
                </div>
                <p className="mt-1.5 text-[9px] tabular-nums text-white/30">
                  {generateChars > 0
                    ? `已生成 ${generateChars} 字`
                    : generateStage === 'searching'
                      ? '正在检索高赞回答'
                      : '正在规划学习顺序'}
                </p>

                <button
                  onClick={() => actions.cancelGenerate()}
                  className="mt-4 rounded-full border border-white/15 bg-white/[0.06] px-4 py-1.5 text-[10px] text-white/60 active:bg-white/15"
                  data-testid="cancel-generate"
                >
                  取消生成
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Toast */}
          <div className="pointer-events-none absolute left-0 right-0 top-14 z-40 flex flex-col items-center gap-1.5 px-4">
            <AnimatePresence>
              {toasts.map((t) => (
                <motion.div
                  key={t.id}
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  data-testid="toast"
                  className={`pointer-events-auto max-w-full truncate rounded-full border px-3 py-1.5 text-[10px] backdrop-blur ${
                    t.tone === 'success'
                      ? 'border-emerald-400/25 bg-emerald-500/15 text-emerald-100'
                      : t.tone === 'error'
                        ? 'border-red-400/25 bg-red-500/15 text-red-100'
                        : 'border-white/10 bg-black/75 text-white/80'
                  }`}
                >
                  {t.message}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </main>

        {/* 底部 Tab */}
        <nav
          data-testid="tab-bar"
          className="tab-bar relative z-30 flex h-16 shrink-0 items-center justify-around border-t border-white/[0.08] bg-[#0b0b0b]/95 px-1 backdrop-blur"
        >
          {[
            { icon: Home, label: '首页', active: false, onClick: () => actions.reset() },
            {
              icon: Sparkles,
              label: '直答',
              active: true,
              onClick: () => document.querySelector<HTMLInputElement>('[data-testid="search-input"]')?.focus(),
            },
            { icon: Plus, label: '', active: false, onClick: () => document.querySelector<HTMLInputElement>('[data-testid="search-input"]')?.focus() },
            { icon: MessageCircle, label: '消息', active: false, onClick: () => toast('消息中心即将上线', 'info') },
            { icon: User, label: '我的', active: false, onClick: () => toast('个人中心即将上线', 'info') },
          ].map((item, i) => {
            const Icon = item.icon;
            if (i === 2) {
              return (
                <button
                  key="plus"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-sky-500 text-white shadow-[0_0_16px_rgba(59,130,246,0.4)]"
                  aria-label="发布"
                  onClick={item.onClick}
                >
                  <Plus size={17} />
                </button>
              );
            }
            return (
              <button
                key={item.label || i}
                onClick={item.onClick}
                className={`flex w-12 flex-col items-center gap-1 ${
                  item.active ? 'text-[#38bdf8]' : 'text-white/40'
                }`}
              >
                <Icon size={18} />
                <span className="text-[9px]">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 详情抽屉 */}
        <DetailDrawer
          node={activeNode}
          nodeId={activeNodeId}
          onClose={() => actions.closeNode()}
          onComplete={(nodeId, choice) => void actions.completeNode(nodeId, choice)}
        />

        {/* 历史面板 */}
        <HistoryPanel open={historyOpen} onClose={() => setHistoryOpen(false)} />
      </div>

      {/* 壳外信息栏 */}
      <div className="desktop-only relative z-10 flex items-center gap-3 text-[10px] tracking-wider text-white/25">
        <span>知乎星图 · AI × 知识与探索</span>
        {session && (
          <span className="flex items-center gap-1 rounded-full border border-white/10 px-2 py-0.5">
            <Cpu size={9} />
            {session.phone ? `已绑定 ${session.phone}` : '匿名设备身份'}
          </span>
        )}
      </div>
    </div>
  );
}
