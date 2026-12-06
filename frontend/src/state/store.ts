import { useSyncExternalStore } from 'react';
import { api, ApiError, consumeZhihuLoginToken, generatePathStream, tokenStore } from '../api/client';
import type {
  AskResponse,
  ChatMessage,
  Journey,
  NodeStatus,
  PathEdge,
  PathNode,
  RecommendResponse,
  SessionUser,
  StarMap,
} from '../types';

/**
 * 应用状态管理（自研轻量 store，发布订阅）。
 *
 * 关键并发设计：
 * - 每个异步动作带 requestId，落地前校验是否仍是「当前」请求，杜绝旧结果覆盖新状态；
 * - 生成 / 追问 / 推荐各自持有 AbortController，切换或重置时主动取消；
 * - 会话建立用 in-flight Promise 去重，避免 StrictMode 双跑与重复建号。
 */

export interface Toast {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'error';
}

export interface AppState {
  /* 会话 */
  session: SessionUser | null;
  sessionReady: boolean;

  /* 当前星图 */
  journeyId: string | null;
  topic: string;
  summary: string;
  nodes: PathNode[];
  edges: PathEdge[];
  meta: StarMap['meta'] | null;

  /* 生成状态 */
  generating: boolean;
  generateStage: string;
  generateMessage: string;
  generateChars: number;

  /* 交互状态 */
  activeNodeId: string | null;
  toasts: Toast[];

  /* 追问 */
  messages: ChatMessage[];
  asking: boolean;

  /* 历史 */
  journeys: Journey[];
  journeysLoading: boolean;
  journeysError: string | null;

  /* 推荐 */
  recommendations: RecommendResponse['recommendations'] | null;
  recommending: boolean;
}

const initialState: AppState = {
  session: null,
  sessionReady: false,
  journeyId: null,
  topic: '',
  summary: '',
  nodes: [],
  edges: [],
  meta: null,
  generating: false,
  generateStage: '',
  generateMessage: '',
  generateChars: 0,
  activeNodeId: null,
  toasts: [],
  messages: [],
  asking: false,
  journeys: [],
  journeysLoading: false,
  journeysError: null,
  recommendations: null,
  recommending: false,
};

let state: AppState = initialState;
const listeners = new Set<() => void>();

function setState(patch: Partial<AppState> | ((prev: AppState) => Partial<AppState>)) {
  const next = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return state;
}

/* ------------------------------ 请求与取消句柄 ------------------------------ */

let genReq = 0;
let genController: AbortController | null = null;
let askReq = 0;
let askController: AbortController | null = null;
let recReq = 0;
let sessionPromise: Promise<boolean> | null = null;
let lastProgressAt = 0;

/* ------------------------------ Toast 工具 ------------------------------ */

let toastSeq = 0;

export function toast(message: string, tone: Toast['tone'] = 'info') {
  const id = `t${++toastSeq}`;
  setState((prev) => ({ toasts: [...prev.toasts, { id, message, tone }] }));
  setTimeout(() => {
    setState((prev) => ({ toasts: prev.toasts.filter((t) => t.id !== id) }));
  }, 2800);
}

/* ------------------------------ 业务动作 ------------------------------ */

export const actions = {
  /** 建立（或恢复）会话。用 in-flight Promise 去重，失败后允许下次重试。 */
  async initSession(): Promise<boolean> {
    // 知乎 OAuth 回调带回的 token 优先使用，不再新建匿名设备账号
    const zhihuToken = consumeZhihuLoginToken();
    if (zhihuToken) {
      setState({ sessionReady: true });
      toast('已通过知乎账号登录', 'success');
      return true;
    }

    if (state.session && tokenStore.get()) return true;
    if (sessionPromise) return sessionPromise;

    sessionPromise = (async () => {
      try {
        const data = await api.createSession();
        setState({ session: data.user, sessionReady: true });
        return true;
      } catch (err) {
        setState({ sessionReady: true });
        const message = err instanceof ApiError ? err.message : '无法连接服务';
        toast(message, 'error');
        return false;
      } finally {
        sessionPromise = null;
      }
    })();

    return sessionPromise;
  },

  /** 流式生成星图 */
  async generate(query: string): Promise<void> {
    const text = query.trim();
    if (!text || state.generating) return;

    if (!tokenStore.get()) {
      const ok = await actions.initSession();
      if (!ok) {
        toast('请稍后重试，服务正在启动', 'error');
        return;
      }
    }

    // 取消上一次尚未完成的生成，避免旧结果覆盖新请求
    genController?.abort();
    const reqId = ++genReq;
    const controller = new AbortController();
    genController = controller;

    setState({
      generating: true,
      generateStage: 'searching',
      generateMessage: '正在检索知乎相关讨论…',
      generateChars: 0,
      activeNodeId: null,
      nodes: [],
      edges: [],
      topic: '',
      summary: '',
      meta: null,
      messages: [],
      recommendations: null,
      asking: false,
    });

    try {
      const result = await generatePathStream(text, {
        signal: controller.signal,
        onStatus: (stage, message) => {
          if (reqId !== genReq) return;
          setState({ generateStage: stage, generateMessage: message });
        },
        onProgress: (chars) => {
          if (reqId !== genReq) return;
          const now = Date.now();
          if (now - lastProgressAt < 120) return;
          lastProgressAt = now;
          setState({ generateChars: chars });
        },
      });

      if (reqId !== genReq || controller.signal.aborted) return;

      setState({
        journeyId: result.journeyId,
        topic: result.topic,
        summary: result.summary,
        nodes: result.nodes,
        edges: result.edges,
        meta: result.meta,
        generating: false,
        generateStage: '',
        generateMessage: '',
      });

      if (result.meta.source === 'fallback') {
        toast('AI 暂时不可用，已切换为内置路径', 'info');
      } else {
        toast('星图已铺开', 'success');
      }
      void actions.loadJourneys();
    } catch (err) {
      if (reqId !== genReq || controller.signal.aborted) return;
      setState({ generating: false, generateStage: '', generateMessage: '' });
      const message = err instanceof ApiError ? err.message : '星图生成失败';
      toast(message, 'error');
    }
  },

  /** 取消正在进行的生成 */
  cancelGenerate() {
    genController?.abort();
    genController = null;
    genReq += 1;
    setState({ generating: false, generateStage: '', generateMessage: '', generateChars: 0 });
  },

  /** 打开节点详情 */
  openNode(nodeId: string) {
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    if (node.data.status === 'locked') {
      toast('这颗星还未点亮，先完成上一步', 'info');
      return;
    }
    askController?.abort();
    askReq += 1;
    setState({
      activeNodeId: nodeId,
      messages: [],
      recommendations: null,
      asking: false,
      recommending: false,
    });
    if (state.journeyId) {
      void actions.loadMessages(nodeId);
    }
  },

  closeNode() {
    askController?.abort();
    askReq += 1;
    setState({ activeNodeId: null, messages: [], recommendations: null, asking: false, recommending: false });
  },

  /** 记录辩论选择（本地立即反馈，随后与后端同步） */
  selectDebate(nodeId: string, choice: 'A' | 'B') {
    setState((prev) => ({
      nodes: prev.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              data: {
                ...n.data,
                details: {
                  ...n.data.details,
                  debate: {
                    ...n.data.details.debate,
                    userChoice: choice,
                  },
                },
              },
            }
          : n,
      ),
    }));
  },

  /** 点亮节点：本地乐观更新 + 服务端确认，失败完整回滚 */
  async completeNode(nodeId: string, debateChoice?: 'A' | 'B'): Promise<void> {
    const { journeyId, edges, nodes } = state;
    if (!journeyId) return;

    const targetIds = edges.filter((e) => e.source === nodeId).map((e) => e.target);
    const affected = new Set<string>([nodeId, ...targetIds]);
    const snapshot = new Map<string, NodeStatus>();
    for (const n of nodes) {
      if (affected.has(n.id)) snapshot.set(n.id, n.data.status);
    }

    setState((prev) => ({
      nodes: prev.nodes.map((n) => {
        if (n.id === nodeId) {
          return { ...n, data: { ...n.data, status: 'completed' as NodeStatus } };
        }
        if (targetIds.includes(n.id) && n.data.status === 'locked') {
          return { ...n, data: { ...n.data, status: 'unlocked' as NodeStatus } };
        }
        return n;
      }),
      activeNodeId: null,
      messages: [],
    }));

    try {
      const result = await api.updateNodeProgress(journeyId, nodeId, 'completed', debateChoice);
      if (state.journeyId !== journeyId) return;
      toast(
        result.progress >= result.total
          ? '整条星图已点亮'
          : result.unlocked
            ? '已点亮，下一颗星已解锁'
            : '点亮完成',
        'success',
      );
      void actions.loadJourneys();
    } catch (err) {
      if (state.journeyId === journeyId) {
        setState((prev) => ({
          nodes: prev.nodes.map((n) =>
            snapshot.has(n.id)
              ? { ...n, data: { ...n.data, status: snapshot.get(n.id)! } }
              : n,
          ),
        }));
      }
      const message = err instanceof ApiError ? err.message : '进度保存失败';
      toast(message, 'error');
    }
  },

  /** 向答主追问 */
  async ask(question: string): Promise<void> {
    const { journeyId, activeNodeId } = state;
    const text = question.trim();
    if (!text || !journeyId || !activeNodeId || state.asking) return;

    const reqId = ++askReq;
    const controller = new AbortController();
    askController = controller;

    const optimistic: ChatMessage = {
      id: `local_${Date.now()}`,
      journeyId,
      nodeId: activeNodeId,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    setState((prev) => ({ messages: [...prev.messages, optimistic], asking: true }));

    try {
      const result: AskResponse = await api.askFollowup(journeyId, activeNodeId, text, controller.signal);
      if (reqId !== askReq || state.journeyId !== journeyId || state.activeNodeId !== activeNodeId) return;
      setState((prev) => ({
        messages: [
          ...prev.messages,
          {
            id: result.messageId,
            journeyId,
            nodeId: activeNodeId,
            role: 'assistant',
            content: result.answer,
            createdAt: new Date().toISOString(),
          },
        ],
        asking: false,
      }));
    } catch (err) {
      if (controller.signal.aborted) return;
      if (reqId !== askReq || state.journeyId !== journeyId || state.activeNodeId !== activeNodeId) return;
      setState((prev) => ({
        messages: [
          ...prev.messages,
          {
            id: `err_${Date.now()}`,
            journeyId,
            nodeId: activeNodeId,
            role: 'assistant',
            content: err instanceof ApiError ? err.message : '暂时没连上答主，稍后再问一次。',
            createdAt: new Date().toISOString(),
          },
        ],
        asking: false,
      }));
    }
  },

  /** 加载追问历史（校验上下文，防止旧请求覆盖新节点） */
  async loadMessages(nodeId: string) {
    const journeyId = state.journeyId;
    if (!journeyId) return;
    const reqId = ++askReq;
    try {
      const items = await api.listMessages(journeyId, nodeId);
      if (reqId !== askReq || state.journeyId !== journeyId || state.activeNodeId !== nodeId) return;
      setState({
        messages: items.map((item) => ({
          id: item.id,
          journeyId,
          nodeId,
          role: item.role,
          content: item.content,
          createdAt: item.createdAt,
        })),
      });
    } catch {
      /* 历史加载失败不阻断使用 */
    }
  },

  /** 加载探索历史 */
  async loadJourneys(): Promise<void> {
    if (!state.session && !tokenStore.get()) {
      await actions.initSession();
    }
    if (!tokenStore.get()) {
      setState({ journeysLoading: false });
      return;
    }

    setState({ journeysLoading: true, journeysError: null });
    try {
      const list = await api.listJourneys();
      setState({ journeys: list.items, journeysLoading: false });
    } catch (err) {
      setState({
        journeysLoading: false,
        journeysError: err instanceof ApiError ? err.message : '历史加载失败',
      });
    }
  },

  /** 打开一条历史旅程（断点续玩） */
  async openJourney(journeyId: string): Promise<void> {
    genController?.abort();
    genReq += 1;
    try {
      const detail = await api.getJourney(journeyId);
      const progressMap = new Map(detail.progress.map((p) => [p.nodeId, p]));

      const nodes = (detail.starmap?.nodes ?? []).map((node) => {
        const record = progressMap.get(node.id);
        return {
          ...node,
          data: {
            ...node.data,
            status: (record?.status ?? node.data.status) as NodeStatus,
            details: {
              ...node.data.details,
              debate: {
                ...node.data.details.debate,
                userChoice: record?.debateChoice ?? node.data.details.debate.userChoice,
              },
            },
          },
        };
      });

      setState({
        journeyId: detail.journey.id,
        topic: detail.journey.topic,
        summary: detail.starmap?.summary ?? '',
        nodes,
        edges: detail.starmap?.edges ?? [],
        meta: {
          source: detail.journey.source,
          provider: detail.journey.provider ?? undefined,
          model: detail.journey.model ?? undefined,
        },
        activeNodeId: null,
        messages: [],
        recommendations: null,
        generating: false,
        generateStage: '',
        generateMessage: '',
        generateChars: 0,
        asking: false,
      });
      toast(`已恢复「${detail.journey.title}」的探索进度`, 'success');
    } catch (err) {
      const message = err instanceof ApiError ? err.message : '加载失败';
      toast(message, 'error');
    }
  },

  /** 删除历史记录 */
  async removeJourney(journeyId: string): Promise<void> {
    try {
      await api.deleteJourney(journeyId);
      setState((prev) => ({ journeys: prev.journeys.filter((j) => j.id !== journeyId) }));
      if (state.journeyId === journeyId) {
        setState({ journeyId: null, nodes: [], edges: [], topic: '', summary: '' });
      }
      toast('已删除', 'info');
    } catch (err) {
      const message = err instanceof ApiError ? err.message : '删除失败';
      toast(message, 'error');
    }
  },

  /** 生成个性化推荐（绑定当前节点上下文） */
  async loadRecommendations(): Promise<void> {
    const journeyId = state.journeyId;
    const nodeId = state.activeNodeId;
    if (!journeyId || !nodeId || state.recommending) return;
    const reqId = ++recReq;
    setState({ recommending: true });
    try {
      const result = await api.recommend(journeyId);
      if (reqId !== recReq || state.journeyId !== journeyId || state.activeNodeId !== nodeId) return;
      setState({ recommendations: result.recommendations, recommending: false });
    } catch (err) {
      if (reqId !== recReq || state.journeyId !== journeyId) return;
      setState({ recommending: false });
      const message = err instanceof ApiError ? err.message : '推荐生成失败';
      toast(message, 'error');
    }
  },

  /** 从推荐延伸出一条新路径 */
  async extendFrom(topic: string, reason: string): Promise<void> {
    const { journeyId, nodes, activeNodeId, generating } = state;
    if (!journeyId || generating) return;

    const fromNodeId =
      (activeNodeId && nodes.find((n) => n.id === activeNodeId)?.data.status === 'completed'
        ? activeNodeId
        : null) ??
      nodes.filter((n) => n.data.status === 'completed').pop()?.id;

    genController?.abort();
    const reqId = ++genReq;

    setState({
      generating: true,
      generateStage: 'planning',
      generateMessage: `正在铺开「${topic}」…`,
      generateChars: 0,
    });

    try {
      const result = await api.extendJourney(journeyId, topic, reason, fromNodeId);
      if (reqId !== genReq) return;
      setState({
        journeyId: result.journeyId,
        topic: result.topic,
        summary: result.summary,
        nodes: result.nodes,
        edges: result.edges,
        meta: result.meta,
        generating: false,
        generateStage: '',
        generateMessage: '',
        activeNodeId: null,
        recommendations: null,
      });
      toast('新路径已铺开', 'success');
      void actions.loadJourneys();
    } catch (err) {
      if (reqId !== genReq) return;
      setState({ generating: false, generateStage: '', generateMessage: '' });
      const message = err instanceof ApiError ? err.message : '延伸失败';
      toast(message, 'error');
    }
  },

  /** 清空当前星图 */
  reset() {
    genController?.abort();
    genReq += 1;
    askController?.abort();
    askReq += 1;
    setState({
      journeyId: null,
      topic: '',
      summary: '',
      nodes: [],
      edges: [],
      meta: null,
      activeNodeId: null,
      messages: [],
      recommendations: null,
      generating: false,
      generateStage: '',
      generateMessage: '',
      generateChars: 0,
      asking: false,
      recommending: false,
    });
  },
};

/* ------------------------------ React 绑定 ------------------------------ */

export function useAppState<T>(selector: (state: AppState) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(getSnapshot()),
    () => selector(initialState),
  );
}

export function useAppActions() {
  return actions;
}
