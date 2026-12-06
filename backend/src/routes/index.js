'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const { asyncHandler } = require('../middleware/errorHandler');
const { requireAuth, signToken } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const userRepository = require('../db/repositories/userRepository');
const journeyRepository = require('../db/repositories/journeyRepository');
const starmapService = require('../services/starmapService');
const { contentService } = require('../services/container');
const { badRequest, notFound, conflict, unauthorized } = require('../utils/errors');
const { id, deviceId: generateDeviceId, safeEqual } = require('../utils/id');

const router = express.Router();

/**
 * 路由分组。
 * 挂载点为 /api，因此：
 *   /api/auth/*        身份与设备会话
 *   /api/starmaps/*    星图生成
 *   /api/journeys/*    探索历史与节点操作
 *   /api/content/*     知乎内容检索
 */
const authRouter = express.Router();
const starmapRouter = express.Router();
const journeyRouter = express.Router();
const contentRouter = express.Router();

/* ------------------------------ 输入校验 Schema ----------------------------- */

const SessionSchema = z.object({
  deviceId: z.string().min(8).max(64),
  deviceSecret: z.string().min(16).max(128).optional(),
  nickname: z.string().trim().min(1).max(24).optional(),
});

const PhoneSchema = z.object({
  phone: z.string().regex(/^1[3-9]\d{9}$/, '手机号格式不正确'),
  code: z.string().regex(/^\d{6}$/, '验证码为 6 位数字'),
  nickname: z.string().trim().min(1).max(24).optional(),
});

const GenerateSchema = z.object({
  query: z.string().trim().min(1).max(60),
});

/** 对设备凭证做 SHA-256 哈希后再入库，数据库不存明文 */
function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

function newDeviceSecret() {
  return crypto.randomBytes(32).toString('hex');
}

/* ------------------------------ 知乎 OAuth 登录 ------------------------------ */

/**
 * 知乎 OAuth（Authorization Code Flow）。
 * 授权页：https://openapi.zhihu.com/authorize?app_id=..&redirect_uri=..&response_type=code
 * 换 token：POST https://openapi.zhihu.com/access_token
 * 回调参数实测为 authorization_code（兼容 code）。
 * app_id / app_key 需向 product-platform@zhihu.com 申请后填入环境变量。
 */
const ZHIHU_AUTHORIZE_URL = 'https://openapi.zhihu.com/authorize';
const ZHIHU_TOKEN_URL = 'https://openapi.zhihu.com/access_token';

/** 回调地址必须与申请时登记的一致；线上域名由环境变量指定 */
function getRedirectUri(req) {
  if (process.env.ZHIHU_REDIRECT_URI) return process.env.ZHIHU_REDIRECT_URI;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}/api/auth/zhihu/callback`;
}

/** 发起授权：把用户重定向到知乎授权页 */
authRouter.get(
  '/zhihu/start',
  rateLimit({ keyPrefix: 'auth', max: 30 }),
  asyncHandler(async (req, res) => {
    const appId = process.env.ZHIHU_APP_ID;
    if (!appId) {
      throw badRequest('尚未配置知乎 app_id，请先向知乎开放平台申请', 'ZHIHU_NOT_CONFIGURED');
    }
    const url = new URL(ZHIHU_AUTHORIZE_URL);
    url.searchParams.set('app_id', appId);
    url.searchParams.set('redirect_uri', getRedirectUri(req));
    url.searchParams.set('response_type', 'code');
    res.redirect(url.toString());
  }),
);

/**
 * 接收授权凭证的回调地址。
 * 知乎会把用户重定向到这里并附带授权码，这里用 code 换取 access_token，
 * 再签发本系统自己的 JWT，重定向回前端完成登录。
 */
authRouter.get(
  '/zhihu/callback',
  rateLimit({ keyPrefix: 'auth', max: 30 }),
  asyncHandler(async (req, res) => {
    const code = req.query.authorization_code || req.query.code;
    const appId = process.env.ZHIHU_APP_ID;
    const appKey = process.env.ZHIHU_APP_KEY;

    if (!code) {
      return res.redirect('/?zhihu_error=missing_code');
    }
    if (!appId || !appKey) {
      return res.redirect('/?zhihu_error=not_configured');
    }

    const redirectUri = getRedirectUri(req);
    const tokenRes = await fetch(ZHIHU_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        app_id: appId,
        app_key: appKey,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code: String(code),
      }),
      signal: req.abortSignal,
    });

    if (!tokenRes.ok) {
      return res.redirect('/?zhihu_error=token_exchange_failed');
    }

    const tokenData = await tokenRes.json().catch(() => ({}));
    const zhihuToken = tokenData.access_token;
    if (!zhihuToken) {
      return res.redirect('/?zhihu_error=no_access_token');
    }

    // 以知乎授权凭证的稳定标识派生本系统账号，避免保存知乎 token 明文
    const zhihuUid = String(
      tokenData.user_id || tokenData.uid || tokenData.open_id || zhihuToken.slice(0, 16),
    );
    const deviceId = `zh_${crypto.createHash('sha256').update(zhihuUid).digest('hex').slice(0, 32)}`;

    let user = userRepository.findByDeviceId(deviceId);
    if (!user) {
      user = userRepository.createUser(deviceId, hashSecret(newDeviceSecret()));
    }
    userRepository.touch(user.id);

    const jwtToken = signToken(user);
    // token 通过 URL 片段传递，避免进入服务端日志与 Referer
    return res.redirect(`/?zhihu_login=1#zsm_token=${encodeURIComponent(jwtToken)}`);
  }),
);

/* --------------------------------- 会话管理 -------------------------------- */

/**
 * POST /api/auth/session
 * 用 deviceId 换取 JWT。首次调用会创建匿名用户。
 */
authRouter.post(
  '/session',
  rateLimit({ keyPrefix: 'auth', max: 30 }),
  asyncHandler(async (req, res) => {
    const parsed = SessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');
    }

    let deviceId = parsed.data.deviceId;
    let secret = parsed.data.deviceSecret;
    // 需要在响应里回传给客户端的凭证（新账号创建 / 老账号首次升级时）
    let issuedSecret = null;

    let user = userRepository.findByDeviceId(deviceId);

    if (!user) {
      // 新账号：secret 由客户端生成或服务端兜底生成
      secret = secret || newDeviceSecret();
      issuedSecret = secret;
      user = userRepository.createUser(deviceId, hashSecret(secret));
      if (parsed.data.nickname) {
        user = userRepository.bindPhone(user.id, null, parsed.data.nickname);
      }
    } else {
      const existingHash = userRepository.getDeviceSecretHash(user.id);
      if (!existingHash) {
        // 老账号：首次补发凭证，从此凭 deviceId + secret 才可换令牌
        secret = secret || newDeviceSecret();
        issuedSecret = secret;
        userRepository.setDeviceSecretHash(user.id, hashSecret(secret));
      } else if (!secret || !safeEqual(hashSecret(secret), existingHash)) {
        throw unauthorized('设备凭证不匹配', 'DEVICE_SECRET_MISMATCH');
      }
    }

    const token = signToken(user);
    res.json({
      ok: true,
      data: {
        token,
        deviceId: user.deviceId,
        ...(issuedSecret ? { deviceSecret: issuedSecret } : {}),
        user: {
          id: user.id,
          phone: user.phone,
          nickname: user.nickname,
          createdAt: user.createdAt,
        },
        expiresIn: 30 * 24 * 3600,
      },
    });
  }),
);

/**
 * POST /api/auth/phone —— 绑定手机号（可选能力）
 * 说明：短信通道在演示环境不可用，验证码采用「服务端签发」模式：
 * 首次请求返回 devCode（仅非生产环境），生产环境需接入短信网关。
 */
authRouter.post(
  '/phone/request-code',
  rateLimit({ keyPrefix: 'sms', max: 5 }),
  asyncHandler(async (req, res) => {
    const parsed = PhoneSchema.pick({ phone: true }).safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest('手机号格式不正确', 'INVALID_PHONE');

    const code = String(Math.floor(100000 + Math.random() * 900000));
    // 演示环境把验证码写进日志；生产环境应发送短信并写入 Redis
    req.app.locals.smsCodes.set(parsed.data.phone, {
      code,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });

    res.json({
      ok: true,
      data: {
        sent: true,
        expiresIn: 300,
        ...(process.env.NODE_ENV === 'production' ? {} : { devCode: code }),
      },
    });
  }),
);

authRouter.post(
  '/phone/bind',
  requireAuth,
  rateLimit({ keyPrefix: 'sms', max: 10 }),
  asyncHandler(async (req, res) => {
    const parsed = PhoneSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');

    const record = req.app.locals.smsCodes.get(parsed.data.phone);
    if (!record || record.expiresAt < Date.now()) {
      throw badRequest('验证码已过期，请重新获取', 'CODE_EXPIRED');
    }
    if (record.code !== parsed.data.code) {
      throw badRequest('验证码不正确', 'CODE_INVALID');
    }

    const existing = userRepository.findByPhone(parsed.data.phone);
    if (existing && existing.id !== req.user.id) {
      throw badRequest('该手机号已绑定其他账号', 'PHONE_TAKEN');
    }

    req.app.locals.smsCodes.delete(parsed.data.phone);
    const updated = userRepository.bindPhone(req.user.id, parsed.data.phone, parsed.data.nickname);
    // 作废此前所有令牌，签发新的
    userRepository.bumpTokenVersion(req.user.id);
    const fresh = userRepository.findById(req.user.id);

    res.json({
      ok: true,
      data: {
        token: signToken(fresh),
        user: {
          id: fresh.id,
          phone: fresh.phone,
          nickname: fresh.nickname,
          createdAt: fresh.createdAt,
        },
      },
    });
  }),
);

/* -------------------------------- 星图生成 -------------------------------- */

/**
 * POST /api/starmaps/generate —— 生成一条探索星图并落库
 */
starmapRouter.post(
  '/generate',
  requireAuth,
  rateLimit({ keyPrefix: 'generate', max: 12 }),
  asyncHandler(async (req, res) => {
    const parsed = GenerateSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');

    const query = parsed.data.query.trim();
    const { path, meta } = await starmapService.generatePath(query, contentService, {
      signal: req.abortSignal,
    });

    if (req.abortSignal?.aborted) throw new Error('ABORTED');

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

    res.json({
      ok: true,
      data: {
        journeyId: journey.id,
        topic: path.topic,
        summary: path.summary,
        nodes: path.nodes,
        edges: path.edges,
        meta,
      },
    });
  }),
);

/* ------------------------------ 旅程（历史） ------------------------------ */

/** GET /api/journeys —— 我的探索历史 */
journeyRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const limitRaw = Number(req.query.limit);
    const offsetRaw = Number(req.query.offset);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 30;
    const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 ? Math.min(offsetRaw, 10000) : 0;
    const list = journeyRepository.listJourneysByUser(req.user.id, { limit, offset });
    res.json({
      ok: true,
      data: {
        items: list,
        total: journeyRepository.countJourneysByUser(req.user.id),
        limit,
        offset,
      },
    });
  }),
);

/** GET /api/journeys/:id —— 单条旅程详情（含星图与进度） */
journeyRouter.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const journey = journeyRepository.findJourneyById(req.params.id);
    if (!journey || journey.userId !== req.user.id) {
      throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    }
    const starmap = journeyRepository.getStarMap(journey.id);
    res.json({
      ok: true,
      data: {
        journey,
        starmap,
        progress: journeyRepository.listNodeProgress(journey.id),
      },
    });
  }),
);

/** DELETE /api/journeys/:id */
journeyRouter.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ok = journeyRepository.deleteJourney(req.params.id, req.user.id);
    if (!ok) throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    res.json({ ok: true, data: { deleted: true } });
  }),
);

/* ------------------------------ 节点进度流转 ------------------------------ */

/**
 * POST /api/journeys/:id/nodes/:nodeId/progress
 * 点亮节点：当前节点 completed，下一个 unlocked。
 */
const ProgressSchema = z.object({
  status: z.literal('completed'),
  debateChoice: z.enum(['A', 'B']).optional(),
});

journeyRouter.post(
  '/:id/nodes/:nodeId/progress',
  requireAuth,
  asyncHandler(async (req, res) => {
    const journey = journeyRepository.findJourneyById(req.params.id);
    if (!journey || journey.userId !== req.user.id) {
      throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    }

    const parsed = ProgressSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');

    const starmap = journeyRepository.getStarMap(journey.id);
    if (!starmap) throw notFound('星图数据不存在', 'STARMAP_NOT_FOUND');

    if (!starmap.nodes.some((n) => n.id === req.params.nodeId)) {
      throw notFound('节点不存在', 'NODE_NOT_FOUND');
    }

    let result;
    try {
      result = journeyRepository.completeNode({
        journeyId: journey.id,
        nodeId: req.params.nodeId,
        starmap,
        debateChoice: parsed.data.debateChoice,
      });
    } catch (err) {
      if (err.code === 'INVALID_NODE_TRANSITION') {
        throw conflict('这颗星还未点亮，先完成上一步', 'INVALID_NODE_TRANSITION');
      }
      throw err;
    }

    res.json({
      ok: true,
      data: {
        nodeId: req.params.nodeId,
        status: 'completed',
        unlocked: result.unlocked[0] ?? null,
        unlockedIds: result.unlocked,
        progress: result.progress,
        total: result.total,
        journeyStatus: result.journeyStatus,
      },
    });
  }),
);

/* ------------------------------- 多轮追问 ------------------------------- */

/**
 * POST /api/journeys/:id/nodes/:nodeId/ask —— 向答主追问（带上下文）
 */
const AskSchema = z.object({
  question: z.string().trim().min(1).max(500),
});

journeyRouter.post(
  '/:id/nodes/:nodeId/ask',
  requireAuth,
  rateLimit({ keyPrefix: 'ask', max: 30 }),
  asyncHandler(async (req, res) => {
    const journey = journeyRepository.findJourneyById(req.params.id);
    if (!journey || journey.userId !== req.user.id) {
      throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    }

    const parsed = AskSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');

    const starmap = journeyRepository.getStarMap(journey.id);
    const node = starmap?.nodes.find((n) => n.id === req.params.nodeId);
    if (!node) throw notFound('节点不存在', 'NODE_NOT_FOUND');

    const history = journeyRepository.listMessages(journey.id, req.params.nodeId, 20);
    const debateChoice = journeyRepository.getNodeProgress(journey.id, req.params.nodeId)?.debate_choice;

    journeyRepository.addMessage({
      journeyId: journey.id,
      nodeId: req.params.nodeId,
      role: 'user',
      content: parsed.data.question,
    });

    const { answer, meta } = await starmapService.askFollowup({
      question: parsed.data.question,
      node: node.data,
      history,
      debateChoice,
      signal: req.abortSignal,
    });

    const saved = journeyRepository.addMessage({
      journeyId: journey.id,
      nodeId: req.params.nodeId,
      role: 'assistant',
      content: answer,
    });

    res.json({
      ok: true,
      data: { messageId: saved.id, answer, meta },
    });
  }),
);

/** GET /api/journeys/:id/nodes/:nodeId/messages —— 追问历史 */
journeyRouter.get(
  '/:id/nodes/:nodeId/messages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const journey = journeyRepository.findJourneyById(req.params.id);
    if (!journey || journey.userId !== req.user.id) {
      throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    }
    res.json({
      ok: true,
      data: {
        items: journeyRepository.listMessages(journey.id, req.params.nodeId, 100),
      },
    });
  }),
);

/* ------------------------------- 个性化推荐 ------------------------------- */

/**
 * POST /api/journeys/:id/recommend —— 基于已点亮节点推荐后续路径
 */
journeyRouter.post(
  '/:id/recommend',
  requireAuth,
  rateLimit({ keyPrefix: 'recommend', max: 20 }),
  asyncHandler(async (req, res) => {
    const journey = journeyRepository.findJourneyById(req.params.id);
    if (!journey || journey.userId !== req.user.id) {
      throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    }

    const starmap = journeyRepository.getStarMap(journey.id);
    if (!starmap) throw notFound('星图数据不存在', 'STARMAP_NOT_FOUND');

    const progress = journeyRepository.listNodeProgress(journey.id);
    const completedIds = new Set(progress.filter((p) => p.status === 'completed').map((p) => p.nodeId));
    const completedTitles = starmap.nodes
      .filter((n) => completedIds.has(n.id))
      .map((n) => n.data.title);
    const remainingTitles = starmap.nodes
      .filter((n) => !completedIds.has(n.id))
      .map((n) => n.data.title);

    const { recommendations, meta } = await starmapService.recommendNextPaths({
      topic: journey.topic,
      completedTitles,
      remainingTitles,
      signal: req.abortSignal,
    });

    res.json({ ok: true, data: { recommendations, meta } });
  }),
);

/**
 * POST /api/journeys/:id/extend —— 从推荐生成一条新的子路径并落库
 */
const ExtendSchema = z.object({
  topic: z.string().trim().min(1).max(60),
  reason: z.string().trim().max(300).optional(),
  fromNodeId: z.string().trim().min(1).max(16).optional(),
});

journeyRouter.post(
  '/:id/extend',
  requireAuth,
  rateLimit({ keyPrefix: 'generate', max: 12 }),
  asyncHandler(async (req, res) => {
    const parent = journeyRepository.findJourneyById(req.params.id);
    if (!parent || parent.userId !== req.user.id) {
      throw notFound('探索记录不存在', 'JOURNEY_NOT_FOUND');
    }

    const parsed = ExtendSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_BODY');

    // fromNodeId 必须真实存在于父星图，防止引用无关节点
    const parentStarMap = journeyRepository.getStarMap(parent.id);
    if (parsed.data.fromNodeId && !parentStarMap?.nodes.some((n) => n.id === parsed.data.fromNodeId)) {
      throw badRequest('延伸起点不存在于当前星图', 'INVALID_FROM_NODE');
    }

    const { path, meta } = await starmapService.generatePath(parsed.data.topic, contentService, {
      signal: req.abortSignal,
    });
    if (req.abortSignal?.aborted) throw new Error('ABORTED');

    const child = journeyRepository.createExtendedJourney({
      parent,
      child: {
        userId: req.user.id,
        title: path.topic,
        topic: path.topic,
        query: parsed.data.topic,
        source: meta.source,
        provider: meta.provider ?? null,
        model: meta.model ?? null,
        totalNodes: path.nodes.length,
        summary: path.summary,
        nodes: path.nodes,
        edges: path.edges,
      },
      fromNodeId: parsed.data.fromNodeId ?? null,
      reason: parsed.data.reason ?? '',
    });

    res.json({
      ok: true,
      data: {
        journeyId: child.id,
        parentJourneyId: parent.id,
        topic: path.topic,
        summary: path.summary,
        nodes: path.nodes,
        edges: path.edges,
        meta,
      },
    });
  }),
);

/* -------------------------------- 内容检索 -------------------------------- */

/** GET /api/content/search?q= —— 知乎内容检索（供前端做联想） */
const ContentSearchSchema = z.object({
  q: z.string().trim().min(1).max(60),
});

contentRouter.get(
  '/search',
  requireAuth,
  rateLimit({ keyPrefix: 'content', max: 60 }),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ ok: true, data: { items: [], provider: 'none' } });
    const parsed = ContentSearchSchema.safeParse({ q });
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, 'INVALID_QUERY');
    const result = await contentService.search(parsed.data.q, 8, req.abortSignal);
    res.json({ ok: true, data: result });
  }),
);

router.use('/auth', authRouter);
router.use('/starmaps', starmapRouter);
router.use('/journeys', journeyRouter);
router.use('/content', contentRouter);

module.exports = router;
module.exports.helpers = { id };
