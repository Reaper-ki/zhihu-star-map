'use strict';

const { config } = require('../../config');
const { logger } = require('../../utils/logger');
const { buildProviders, ProviderError } = require('./providers');

/**
 * LLM 客户端：负责重试、熔断、Provider 降级链。
 *
 * 执行顺序：
 *   对链上每个 Provider →
 *     若熔断器打开则跳过
 *     → 尝试请求，失败按 retryable 决定是否重试
 *     → 成功则记录并返回
 *   全部失败 → 抛 ProviderError（上层可降级到模板）
 */

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(new ProviderError('请求已取消', { retryable: false, code: 'ABORTED' }));
    return;
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(new ProviderError('请求已取消', { retryable: false, code: 'ABORTED' }));
  };
  signal?.addEventListener('abort', onAbort, { once: true });
});

class CircuitBreaker {
  constructor(threshold, cooldownMs) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.failures = new Map(); // providerName -> { count, openedAt }
  }

  isOpen(name) {
    const state = this.failures.get(name);
    if (!state) return false;
    if (!state.openedAt) return false;
    if (Date.now() - state.openedAt > this.cooldownMs) {
      // 冷却期结束，放一次探测请求
      this.failures.set(name, { count: 0, openedAt: null });
      return false;
    }
    return true;
  }

  recordSuccess(name) {
    this.failures.delete(name);
  }

  recordFailure(name) {
    const state = this.failures.get(name) || { count: 0, openedAt: null };
    state.count += 1;
    if (state.count >= this.threshold) {
      state.openedAt = Date.now();
      logger.warn('[llm] 熔断器打开', { provider: name, failures: state.count });
    }
    this.failures.set(name, state);
  }

  snapshot() {
    return Object.fromEntries(
      [...this.failures.entries()].map(([k, v]) => [k, { ...v, open: this.isOpen(k) }]),
    );
  }
}

class LLMClient {
  constructor() {
    this.providers = buildProviders();
    this.breaker = new CircuitBreaker(
      config.llm.circuitThreshold,
      config.llm.circuitCooldownMs,
    );
  }

  /**
   * @param {{system?:string, user:string, temperature?:number, maxTokens?:number, signal?:AbortSignal}} payload
   * @param {{budgetMs?:number}} [options] 总时间预算：整个降级链的最长耗时
   * @returns {Promise<{text:string, provider:string, model:string, usage:object, attempts:number}>}
   */
  async chat(payload, options = {}) {
    const started = Date.now();
    const budgetMs = options.budgetMs ?? config.llm.totalBudgetMs;
    const attempts = [];
    let lastError = null;

    if (payload.signal?.aborted) {
      throw new ProviderError('请求已取消', { retryable: false, code: 'ABORTED' });
    }

    for (const provider of this.providers) {
      if (payload.signal?.aborted) {
        throw new ProviderError('请求已取消', { retryable: false, code: 'ABORTED' });
      }
      // 预算耗尽：不再尝试后续 Provider，直接走降级
      if (Date.now() - started > budgetMs) {
        attempts.push({ provider: provider.name, skipped: 'budget-exhausted' });
        continue;
      }

      if (this.breaker.isOpen(provider.name)) {
        attempts.push({ provider: provider.name, skipped: 'circuit-open' });
        continue;
      }
      if (!provider.isAvailable()) {
        attempts.push({ provider: provider.name, skipped: 'not-configured' });
        continue;
      }

      let attempt = 0;
      // 截断重试时逐步放大 max_tokens，避免同样的截断重复发生
      let attemptMaxTokens = payload.maxTokens ?? config.llm.maxTokens;

      while (attempt <= config.llm.maxRetries) {
        attempt += 1;

        // 预算检查：剩余时间不足以完成一次请求时，直接放弃该 Provider
        const elapsed = Date.now() - started;
        const remaining = budgetMs - elapsed;
        if (remaining <= 2000) {
          attempts.push({ provider: provider.name, skipped: 'budget-exhausted' });
          break;
        }
        // 单次请求的超时不允许超过剩余预算
        const attemptTimeout = Math.min(config.llm.timeoutMs, remaining);

        try {
          const result = await provider.chat({
            ...payload,
            temperature: payload.temperature ?? config.llm.temperature,
            maxTokens: attemptMaxTokens,
            timeoutMs: attemptTimeout,
          });
          this.breaker.recordSuccess(provider.name);
          attempts.push({ provider: provider.name, ok: true, attempt });
          logger.info('[llm] 生成完成', {
            provider: provider.name,
            model: result.model,
            attempt,
            latencyMs: Date.now() - started,
          });
          return {
            text: result.text,
            provider: provider.name,
            model: result.model,
            usage: result.usage,
            attempts,
          };
        } catch (err) {
          // 用户主动取消不是 Provider 故障：不得重试，也不能触发熔断
          if (payload.signal?.aborted || err.code === 'ABORTED') throw err;

          const isProviderError = err instanceof ProviderError;
          lastError = err;
          attempts.push({
            provider: provider.name,
            attempt,
            error: err.message?.slice(0, 200),
            retryable: isProviderError ? err.retryable : true,
          });

          if (!isProviderError || !err.retryable || attempt > config.llm.maxRetries) {
            this.breaker.recordFailure(provider.name);
            break;
          }

          // 截断导致的失败：重试时放宽 max_tokens
          if (err.message?.includes('截断')) {
            attemptMaxTokens = Math.min(attemptMaxTokens * 2, 32000);
            logger.warn('[llm] 输出被截断，重试时放宽 token 上限', {
              provider: provider.name,
              attempt,
              nextMaxTokens: attemptMaxTokens,
            });
          }

          // 指数退避
          const backoff = 500 * 2 ** (attempt - 1);
          logger.warn('[llm] 请求失败，准备重试', {
            provider: provider.name,
            attempt,
            backoffMs: backoff,
            error: err.message?.slice(0, 160),
          });
          await sleep(backoff, payload.signal);
        }
      }
    }

    logger.error('[llm] 所有 Provider 均失败', {
      attempts,
      latencyMs: Date.now() - started,
    });
    const error = new ProviderError(
      lastError?.message || '所有 LLM Provider 均不可用',
      { retryable: true },
    );
    error.attempts = attempts;
    throw error;
  }

  /** 健康检查：逐个探测 Provider 是否可用（不发真实请求） */
  status() {
    return {
      chain: config.llm.providerChain,
      providers: this.providers.map((p) => ({
        name: p.name,
        model: p.model,
        available: p.isAvailable(),
        circuit: this.breaker.snapshot()[p.name]?.open ?? false,
      })),
    };
  }
}

module.exports = { LLMClient, ProviderError };
