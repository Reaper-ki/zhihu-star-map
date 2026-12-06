import axios, { AxiosError } from 'axios';
import type {
  AskResponse,
  ContentSearchResponse,
  JourneyDetail,
  JourneyList,
  RecommendResponse,
  SessionData,
  StarMap,
} from '../types';

/**
 * API 客户端。
 *
 * 统一处理：令牌注入、错误规范化、超时控制。
 * 业务层不应该直接接触 axios，避免错误处理散落各处。
 */

export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(message: string, code = 'UNKNOWN', status = 0, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const TOKEN_KEY = 'zsm.token';
const DEVICE_KEY = 'zsm.deviceId';
const SECRET_KEY = 'zsm.deviceSecret';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

/** 设备标识：首次访问生成，后续复用，实现跨会话的探索进度留存 */
export function getDeviceId(): string {
  let deviceId = localStorage.getItem(DEVICE_KEY);
  if (!deviceId) {
    deviceId = `dev_${crypto.randomUUID().replace(/-/g, '').slice(0, 32)}`;
    localStorage.setItem(DEVICE_KEY, deviceId);
  }
  return deviceId;
}

/**
 * 设备凭证：与 deviceId 成对使用，作为「拥有这台设备」的证明。
 * 只在创建会话时发送，服务端存哈希、从不回显明文。
 */
export function getDeviceSecret(): string {
  let secret = localStorage.getItem(SECRET_KEY);
  if (!secret) {
    secret = `sec_${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}`;
    localStorage.setItem(SECRET_KEY, secret);
  }
  return secret;
}

/**
 * 知乎 OAuth 回调后，服务端把 JWT 放在 URL 片段（#zsm_token=...）里重定向回来。
 * 片段不会进入服务端日志与 Referer，读完立即从地址栏抹掉。
 */
export function consumeZhihuLoginToken(): string | null {
  const hash = window.location.hash;
  if (!hash || !hash.includes('zsm_token=')) return null;
  const match = hash.match(/zsm_token=([^&]+)/);
  if (!match) return null;
  const token = decodeURIComponent(match[1]);
  tokenStore.set(token);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return token;
}

function persistDeviceSecret(secret?: string) {
  if (secret) localStorage.setItem(SECRET_KEY, secret);
}

const http = axios.create({
  baseURL: '/api',
  timeout: 150_000,
  headers: { 'Content-Type': 'application/json' },
});

http.interceptors.request.use((config) => {
  const token = tokenStore.get();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
    // 反代网关可能覆盖 Authorization，附带自定义头作为可靠通道
    config.headers['X-ZSM-Token'] = token;
  }
  return config;
});

http.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    const payload = error.response?.data as
      | { ok?: false; error?: { code?: string; message?: string; details?: unknown } }
      | undefined;

    if (payload?.error) {
      const { code, message, details } = payload.error;
      return Promise.reject(
        new ApiError(message || '请求失败', code || 'UNKNOWN', error.response?.status ?? 0, details),
      );
    }

    if (error.code === 'ECONNABORTED') {
      return Promise.reject(new ApiError('请求超时，请稍后重试', 'TIMEOUT', 0));
    }
    if (!error.response) {
      return Promise.reject(new ApiError('网络连接失败，请检查服务是否启动', 'NETWORK_ERROR', 0));
    }
    return Promise.reject(new ApiError('请求失败', 'UNKNOWN', error.response.status));
  },
);

/** 拆出统一响应信封里的 data */
function unwrap<T>(response: { data: { ok: boolean; data: T } }): T {
  return response.data.data;
}

export const api = {
  /* ------------------------------ 会话 ------------------------------ */

  async createSession(nickname?: string): Promise<SessionData> {
    const response = await http.post<{ ok: boolean; data: SessionData }>('/auth/session', {
      deviceId: getDeviceId(),
      deviceSecret: getDeviceSecret(),
      nickname,
    });
    const data = unwrap(response);
    tokenStore.set(data.token);
    persistDeviceSecret(data.deviceSecret);
    return data;
  },

  async requestPhoneCode(phone: string): Promise<{ sent: boolean; devCode?: string }> {
    const response = await http.post<{ ok: boolean; data: { sent: boolean; devCode?: string } }>(
      '/auth/phone/request-code',
      { phone },
    );
    return unwrap(response);
  },

  async bindPhone(
    phone: string,
    code: string,
    nickname?: string,
  ): Promise<SessionData> {
    const response = await http.post<{ ok: boolean; data: SessionData }>('/auth/phone/bind', {
      phone,
      code,
      nickname,
    });
    const data = unwrap(response);
    tokenStore.set(data.token);
    return data;
  },

  /* ------------------------------ 星图 ------------------------------ */

  async generatePath(query: string): Promise<StarMap> {
    const response = await http.post<{ ok: boolean; data: StarMap }>('/starmaps/generate', {
      query,
    });
    return unwrap(response);
  },

  /* ---------------------------- 探索历史 ---------------------------- */

  async listJourneys(limit = 30, offset = 0): Promise<JourneyList> {
    const response = await http.get<{ ok: boolean; data: JourneyList }>('/journeys', {
      params: { limit, offset },
    });
    return unwrap(response);
  },

  async getJourney(journeyId: string): Promise<JourneyDetail> {
    const response = await http.get<{ ok: boolean; data: JourneyDetail }>(
      `/journeys/${journeyId}`,
    );
    return unwrap(response);
  },

  async deleteJourney(journeyId: string): Promise<void> {
    await http.delete(`/journeys/${journeyId}`);
  },

  /* ---------------------------- 节点进度 ---------------------------- */

  async updateNodeProgress(
    journeyId: string,
    nodeId: string,
    status: 'completed' | 'unlocked' | 'locked',
    debateChoice?: 'A' | 'B',
  ): Promise<{
    nodeId: string;
    status: string;
    unlocked: string | null;
    progress: number;
    total: number;
    journeyStatus: string;
  }> {
    const response = await http.post<{ ok: boolean; data: any }>(
      `/journeys/${journeyId}/nodes/${nodeId}/progress`,
      { status, debateChoice },
    );
    return unwrap(response);
  },

  /* ---------------------------- 多轮追问 ---------------------------- */

  async askFollowup(
    journeyId: string,
    nodeId: string,
    question: string,
    signal?: AbortSignal,
  ): Promise<AskResponse> {
    const response = await http.post<{ ok: boolean; data: AskResponse }>(
      `/journeys/${journeyId}/nodes/${nodeId}/ask`,
      { question },
      { signal },
    );
    return unwrap(response);
  },

  async listMessages(journeyId: string, nodeId: string): Promise<
    { id: string; role: 'user' | 'assistant'; content: string; createdAt: string }[]
  > {
    const response = await http.get<{ ok: boolean; data: { items: any[] } }>(
      `/journeys/${journeyId}/nodes/${nodeId}/messages`,
    );
    return unwrap(response).items;
  },

  /* ---------------------------- 个性化推荐 ---------------------------- */

  async recommend(journeyId: string): Promise<RecommendResponse> {
    const response = await http.post<{ ok: boolean; data: RecommendResponse }>(
      `/journeys/${journeyId}/recommend`,
      {},
    );
    return unwrap(response);
  },

  async extendJourney(
    journeyId: string,
    topic: string,
    reason?: string,
    fromNodeId?: string,
  ): Promise<StarMap> {
    const response = await http.post<{ ok: boolean; data: StarMap }>(
      `/journeys/${journeyId}/extend`,
      { topic, reason, fromNodeId },
    );
    return unwrap(response);
  },

  /* ---------------------------- 内容检索 ---------------------------- */

  async searchContent(query: string): Promise<ContentSearchResponse> {
    const response = await http.get<{ ok: boolean; data: ContentSearchResponse }>(
      '/content/search',
      { params: { q: query } },
    );
    return unwrap(response);
  },

  /* ---------------------------- 健康检查 ---------------------------- */

  async health(): Promise<Record<string, unknown>> {
    const response = await http.get('/health');
    return response.data;
  },
};

/* ------------------------------ SSE 流式生成 ------------------------------ */

/**
 * 流式生成星图。
 * 用 fetch + ReadableStream 手动解析 SSE（axios 不支持流式响应）。
 */
export async function generatePathStream(
  query: string,
  handlers: {
    onStatus?: (stage: string, message: string) => void;
    onProgress?: (chars: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<StarMap> {
  const token = tokenStore.get();
  const response = await fetch('/api/starmaps/generate/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}`, 'X-ZSM-Token': token } : {}),
    },
    body: JSON.stringify({ query }),
    signal: handlers.signal,
  });

  if (!response.ok || !response.body) {
    let message = '星图生成失败';
    let code = 'GENERATE_FAILED';
    try {
      const payload = await response.json();
      if (payload?.error) {
        message = payload.error.message;
        code = payload.error.code;
      }
    } catch {
      /* 响应不是 JSON，沿用默认提示 */
    }
    throw new ApiError(message, code, response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';

    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed.startsWith('data:')) continue;
      const raw = trimmed.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;

      let event: any;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }

      if (event.type === 'status') {
        handlers.onStatus?.(event.stage, event.message);
      } else if (event.type === 'progress') {
        handlers.onProgress?.(event.chars);
      } else if (event.type === 'error') {
        throw new ApiError(event.message || '星图生成失败', event.code || 'GENERATE_FAILED');
      } else if (event.type === 'result') {
        return event.data as StarMap;
      }
    }
  }

  throw new ApiError('星图生成中断', 'STREAM_INTERRUPTED');
}
