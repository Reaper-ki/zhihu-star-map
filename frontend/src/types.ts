/**
 * 前后端共享的数据契约。
 * 与 backend/src/services/llm/prompts.js 的 Zod schema 保持一致。
 */

export type NodeStatus = 'locked' | 'unlocked' | 'completed';

export interface LinkItem {
  title: string;
  url: string;
}

export interface DebateDetail {
  topic: string;
  optionA: string;
  optionB: string;
  explanation: string;
  /** 用户在本次会话中选择的立场（前端乐观状态） */
  userChoice?: 'A' | 'B';
}

export interface NodeDetail {
  keyPoints: string[];
  links: LinkItem[];
  debate: DebateDetail;
}

export interface StarNodeData {
  title: string;
  desc: string;
  status: NodeStatus;
  details: NodeDetail;
}

export interface PathNode {
  id: string;
  position: { x: number; y: number };
  data: StarNodeData;
}

export interface PathEdge {
  id: string;
  source: string;
  target: string;
  animated?: boolean;
}

/** 生成结果的元信息：来源、使用的模型、降级原因 */
export interface PathMeta {
  source: 'llm' | 'llm-repaired' | 'fallback';
  provider?: string;
  model?: string;
  reason?: string;
  error?: string;
  cached?: boolean;
  latencyMs?: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  corpusProvider?: string;
  attempts?: unknown[];
}

export interface StarMap {
  journeyId: string;
  topic: string;
  summary: string;
  nodes: PathNode[];
  edges: PathEdge[];
  meta: PathMeta;
}

/* ------------------------------- 用户与会话 ------------------------------- */

export interface SessionUser {
  id: string;
  phone: string | null;
  nickname: string | null;
  createdAt: string;
}

export interface SessionData {
  token: string;
  deviceId: string;
  /** 仅在新账号创建或老账号首次升级时返回，需持久化 */
  deviceSecret?: string;
  user: SessionUser;
  expiresIn: number;
}

/* -------------------------------- 探索历史 -------------------------------- */

export interface Journey {
  id: string;
  userId: string;
  title: string;
  topic: string;
  query: string;
  status: 'active' | 'completed';
  progress: number;
  totalNodes: number;
  source: 'llm' | 'llm-repaired' | 'fallback';
  provider: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JourneyList {
  items: Journey[];
  total: number;
  limit: number;
  offset: number;
}

export interface NodeProgress {
  nodeId: string;
  status: NodeStatus;
  debateChoice: 'A' | 'B' | null;
  updatedAt: string;
}

export interface JourneyDetail {
  journey: Journey;
  starmap: {
    id: string;
    journeyId: string;
    topic: string;
    summary: string;
    nodes: PathNode[];
    edges: PathEdge[];
    createdAt: string;
  } | null;
  progress: NodeProgress[];
}

/* -------------------------------- 追问对话 -------------------------------- */

export interface ChatMessage {
  id: string;
  journeyId: string;
  nodeId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface AskResponse {
  messageId: string;
  answer: string;
  meta: { provider?: string; model?: string; usage?: unknown };
}

/* -------------------------------- 个性化推荐 -------------------------------- */

export interface Recommendation {
  topic: string;
  reason: string;
  bridgeNode: string;
}

export interface RecommendResponse {
  recommendations: Recommendation[];
  meta: { provider?: string; model?: string; source?: string };
}

/* --------------------------------- 内容检索 -------------------------------- */

export interface ContentItem {
  questionId?: string;
  title: string;
  url: string;
  excerpt?: string;
  answerId?: string;
}

export interface ContentSearchResponse {
  items: ContentItem[];
  provider: string;
}

/* ------------------------------ SSE 流式事件 ------------------------------ */

export type StreamEvent =
  | { type: 'status'; stage: string; message: string }
  | { type: 'progress'; received: number; chars: number }
  | { type: 'result'; data: StarMap }
  | { type: 'error'; code: string; message: string };
