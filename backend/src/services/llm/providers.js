'use strict';

const { config } = require('../../config');
const { logger } = require('../../utils/logger');

/**
 * LLM Provider 抽象。
 * 每个 Provider 只负责「把 prompt 发出去、把结果取回来」，不关心重试/熔断/降级。
 * 这样新增一家厂商只需实现 isAvailable() + chat() 两个方法。
 */

class ProviderError extends Error {
  constructor(message, { retryable = false, status = 0, code = 'PROVIDER_ERROR' } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.retryable = retryable;
    this.status = status;
    this.code = code;
  }
}

/** 从各种响应形态里抽取文本 */
function extractText(payload) {
  if (!payload) return '';
  const choice = payload.choices?.[0];
  if (!choice) return '';
  const content = choice.message?.content ?? choice.text ?? '';
  return typeof content === 'string' ? content : '';
}

function extractUsage(payload) {
  return {
    promptTokens: payload?.usage?.prompt_tokens ?? 0,
    completionTokens: payload?.usage?.completion_tokens ?? 0,
    totalTokens: payload?.usage?.total_tokens ?? 0,
  };
}

/**
 * 解析 SSE 流式响应，逐块累积文本。
 * 用于长生成场景：首字节快，可实时反馈进度。
 */
async function readSseStream(res, onToken) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finishReason = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE 以空行分隔事件
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') continue;
      try {
        const chunk = JSON.parse(data);
        const choice = chunk.choices?.[0];
        const piece = choice?.delta?.content ?? choice?.text ?? '';
        if (piece) {
          full += piece;
          if (typeof onToken === 'function') {
            try {
              onToken(piece);
            } catch {
              /* 回调异常不影响主流程 */
            }
          }
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
      } catch {
        /* 忽略无法解析的 keep-alive 片段 */
      }
    }
  }

  return { text: full, finishReason };
}

/** OpenAI 兼容协议：智谱 / 硅基流动 / DeepSeek 共用一套实现 */
function createOpenAICompatibleProvider({ name, apiKey, baseUrl, model, timeoutMs: timeoutMsDefault }) {
  return {
    name,
    model,
    isAvailable: () => Boolean(apiKey),
    async chat({ system, user, temperature, maxTokens, signal, timeoutMs: overrideTimeout, onToken, responseFormat }) {
      if (!apiKey) throw new ProviderError(`${name}: 缺少 API Key`, { retryable: false });
      const timeoutMs = overrideTimeout ?? timeoutMsDefault;
      const streaming = typeof onToken === 'function';

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      // 外部 signal（客户端断开）也要能中断请求
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      const body = {
        model,
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: user },
        ],
        temperature: temperature ?? config.llm.temperature,
        max_tokens: maxTokens ?? config.llm.maxTokens,
        stream: streaming,
      };
      // 仅结构化输出开启 JSON 模式；纯文本（追问）不能强制，否则宽松实现会返回带引号的字符串
      if (responseFormat !== 'text') {
        body.response_format = { type: 'json_object' };
      }

      try {
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!res.ok) {
          const body = await res.text().catch(() => '');
          const retryable = res.status === 429 || res.status >= 500;
          throw new ProviderError(
            `${name} HTTP ${res.status}: ${body.slice(0, 300)}`,
            { retryable, status: res.status },
          );
        }

        if (streaming) {
          const { text, finishReason } = await readSseStream(res, onToken);
          if (!text) throw new ProviderError(`${name}: 返回内容为空`, { retryable: true });
          if (finishReason === 'length') {
            throw new ProviderError(`${name}: 输出被 max_tokens 截断 (finish_reason=length)`, {
              retryable: true,
            });
          }
          return { text, usage: {}, model, streamed: true };
        }

        const payload = await res.json();
        const text = extractText(payload);
        if (!text) throw new ProviderError(`${name}: 返回内容为空`, { retryable: true });

        // 截断检测：finish_reason=length 说明 max_tokens 不够，输出必然不完整
        const finishReason = payload?.choices?.[0]?.finish_reason;
        const truncated = finishReason === 'length';
        if (truncated) {
          throw new ProviderError(
            `${name}: 输出被 max_tokens 截断 (finish_reason=length)`,
            { retryable: true },
          );
        }

        return { text, usage: extractUsage(payload), model: payload.model || model };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (err.name === 'AbortError') {
          if (signal?.aborted) {
            throw new ProviderError(`${name}: 请求已取消`, {
              retryable: false,
              code: 'ABORTED',
            });
          }
          throw new ProviderError(`${name}: 请求超时 (${timeoutMs}ms)`, { retryable: true });
        }
        throw new ProviderError(`${name}: ${err.message}`, { retryable: true });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Ollama：本地模型，接口形态与 OpenAI 不同，单独实现 */
function createOllamaProvider({ baseUrl, model, timeoutMs: timeoutMsDefault }) {
  return {
    name: 'ollama',
    model,
    isAvailable: () => true, // 本地服务不可用时由 chat() 抛错触发降级
    async chat({ system, user, temperature, maxTokens, signal, timeoutMs: overrideTimeout }) {
      const timeoutMs = overrideTimeout ?? timeoutMsDefault;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      try {
        const res = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [
              ...(system ? [{ role: 'system', content: system }] : []),
              { role: 'user', content: user },
            ],
            stream: false,
            options: {
              temperature: temperature ?? config.llm.temperature,
              num_predict: maxTokens ?? config.llm.maxTokens,
            },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw new ProviderError(
            `ollama HTTP ${res.status}: ${body.slice(0, 200)}`,
            { retryable: res.status >= 500, status: res.status },
          );
        }

        const payload = await res.json();
        const text = payload?.message?.content ?? '';
        if (!text) throw new ProviderError('ollama: 返回内容为空', { retryable: true });
        const truncated = payload?.done_reason === 'length';
        if (truncated) {
          throw new ProviderError('ollama: 输出被长度限制截断', { retryable: true });
        }
        return {
          text,
          usage: {
            promptTokens: payload?.prompt_eval_count ?? 0,
            completionTokens: payload?.eval_count ?? 0,
            totalTokens: (payload?.prompt_eval_count ?? 0) + (payload?.eval_count ?? 0),
          },
          model,
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (err.name === 'AbortError') {
          if (signal?.aborted) {
            throw new ProviderError('ollama: 请求已取消', {
              retryable: false,
              code: 'ABORTED',
            });
          }
          throw new ProviderError(`ollama: 请求超时 (${timeoutMs}ms)`, { retryable: true });
        }
        throw new ProviderError(`ollama: ${err.message}`, { retryable: true });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function buildProviders() {
  const { llm } = config;
  const all = {
    zhipu: createOpenAICompatibleProvider({
      name: 'zhipu',
      apiKey: llm.zhipu.apiKey,
      baseUrl: llm.zhipu.baseUrl,
      model: llm.zhipu.model,
      timeoutMs: llm.timeoutMs,
    }),
    siliconflow: createOpenAICompatibleProvider({
      name: 'siliconflow',
      apiKey: llm.siliconflow.apiKey,
      baseUrl: llm.siliconflow.baseUrl,
      model: llm.siliconflow.model,
      timeoutMs: llm.timeoutMs,
    }),
    deepseek: createOpenAICompatibleProvider({
      name: 'deepseek',
      apiKey: llm.deepseek.apiKey,
      baseUrl: llm.deepseek.baseUrl,
      model: llm.deepseek.model,
      timeoutMs: llm.timeoutMs,
    }),
    ollama: createOllamaProvider({
      baseUrl: llm.ollama.baseUrl,
      model: llm.ollama.model,
      timeoutMs: llm.timeoutMs,
    }),
  };

  const chain = llm.providerChain
    .map((name) => all[name])
    .filter(Boolean);

  if (!chain.length) {
    logger.warn('[llm] Provider 链为空，请检查 LLM_PROVIDER_CHAIN 配置');
  }

  return chain;
}

module.exports = { buildProviders, ProviderError };
