'use strict';

const express = require('express');
const { z } = require('zod');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const journeyRepository = require('../db/repositories/journeyRepository');
const starmapService = require('../services/starmapService');
const { contentService } = require('../services/container');
const { badRequest } = require('../utils/errors');

const router = express.Router();

const GenerateSchema = z.object({
  query: z.string().min(1).max(60),
});

/**
 * POST /api/starmaps/generate/stream —— SSE 流式生成星图
 *
 * 为什么需要流式：实测 LLM 生成一条星图需要 25-30 秒。
 * 流式接口让前端能实时显示「正在检索 / 正在规划第 N 个节点」，
 * 把一次黑屏等待变成可感知的进度。
 *
 * 事件格式（SSE data 字段为 JSON）：
 *   { type: 'status',  stage: 'searching'|'planning'|'writing', message: '文案' }
 *   { type: 'progress', received: number, chars: number }
 *   { type: 'result',  data: { journeyId, topic, nodes, edges, meta } }
 *   { type: 'error',   code, message }
 */
router.post(
  '/starmaps/generate/stream',
  requireAuth,
  rateLimit({ keyPrefix: 'generate', max: 12 }),
  asyncHandler(async (req, res) => {
    const parsed = GenerateSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');

    const query = parsed.data.query.trim();

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const send = (event) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    // 客户端断开时中止后续工作。
    // req.abortSignal 由 attachAbortSignal 中间件注入，
    // 这里额外监听 res.close 以覆盖响应已开始写入的场景。
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on('close', onClose);
    req.abortSignal?.addEventListener('abort', () => abortController.abort(), { once: true });
    let receivedChars = 0;

    try {
      send({ type: 'status', stage: 'searching', message: '正在检索知乎相关讨论…' });

      const corpus = await contentService.search(query, 6, abortController.signal);
      send({
        type: 'status',
        stage: 'searching',
        message: `已找到 ${corpus.items.length} 条相关讨论`,
      });
      send({ type: 'status', stage: 'planning', message: '刘看山正在规划探索路径…' });

      const { path, meta } = await starmapService.generatePath(
        query,
        contentService,
        {
          signal: abortController.signal,
          corpus,
          onToken: (piece) => {
            receivedChars += piece.length;
            send({
              type: 'progress',
              received: receivedChars,
              chars: receivedChars,
            });
          },
        },
      );

      if (abortController.signal.aborted) {
        send({ type: 'error', code: 'ABORTED', message: '生成已取消' });
        return res.end();
      }

      const journey = journeyRepository.createJourneyWithStarMap({
        userId: req.user.id,
        title: path.topic,
        topic: path.topic,
        query,
        source: meta.source,
        provider: meta.provider ?? null,
        model: meta.model ?? null,
        totalNodes: path.nodes.length,
        summary: path.summary,
        nodes: path.nodes,
        edges: path.edges,
      });

      send({
        type: 'result',
        data: {
          journeyId: journey.id,
          topic: path.topic,
          summary: path.summary,
          nodes: path.nodes,
          edges: path.edges,
          meta,
        },
      });
    } catch (err) {
      if (abortController.signal.aborted || err.code === 'ABORTED') {
        send({ type: 'error', code: 'ABORTED', message: '生成已取消' });
      } else {
        send({
          type: 'error',
          code: err.code || 'GENERATE_FAILED',
          message: err.message || '星图生成失败',
        });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  }),
);

module.exports = router;
