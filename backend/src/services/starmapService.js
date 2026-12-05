'use strict';

const { LLMClient } = require('./llm/client');
const {
  RawPathSchema,
  PATH_SYSTEM,
  FOLLOWUP_SYSTEM,
  RECOMMEND_SYSTEM,
  buildPathUserPrompt,
  buildFollowupUserPrompt,
  buildRecommendUserPrompt,
  extractJson,
  checkQuality,
} = require('./llm/prompts');
const { config } = require('../config');
const { logger } = require('../utils/logger');
const { upstreamError } = require('../utils/errors');

/**
 * 星图生成服务。
 *
 * 职责：把「一句用户查询」变成「可交互的星图数据结构」。
 * 可靠性设计：LLM 失败或输出不合规时，降级到本地模板，绝不返回空图。
 */

const llm = new LLMClient();

/**
 * 成功星图的短时缓存。
 * 黑客松演示与真实用户都会反复搜索同一主题；缓存只保存已通过校验的内容，
 * 每次仍创建独立 Journey，因此不会共享用户进度或对话。
 */
const generationCache = new Map();
const GENERATION_CACHE_TTL_MS = 10 * 60 * 1000;
const GENERATION_CACHE_MAX = 30;

function generationKey(query) {
  return String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function readGenerationCache(query) {
  const key = generationKey(query);
  const entry = generationCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > GENERATION_CACHE_TTL_MS) {
    generationCache.delete(key);
    return null;
  }
  return {
    path: structuredClone(entry.path),
    meta: { ...entry.meta, cached: true },
  };
}

function writeGenerationCache(query, path, meta) {
  if (!String(meta.source || '').startsWith('llm')) return;
  const key = generationKey(query);
  generationCache.delete(key);
  generationCache.set(key, {
    path: structuredClone(path),
    meta: { ...meta, cached: false },
    createdAt: Date.now(),
  });
  while (generationCache.size > GENERATION_CACHE_MAX) {
    generationCache.delete(generationCache.keys().next().value);
  }
}

/** 兜底模板：LLM 不可用时的最小可用星图 */
function fallbackPath(query) {
  return {
    topic: query,
    summary: `围绕「${query}」的四步探索路径（模板模式）`,
    nodes: [
      {
        title: '起点 · 明确问题',
        desc: `先确认你想通过「${query}」解决什么具体问题`,
        keyPoints: [
          '把模糊的疑问写成一个能被证伪的具体问题',
          '列出你目前已经尝试过的做法和卡住的位置',
        ],
        links: [{ title: `知乎搜索：${query}`, url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}` }],
        debate: {
          topic: '应该先广泛收集信息，还是先动手试一次？',
          optionA: '先收集信息，避免走弯路',
          optionB: '先动手试，用反馈收敛',
          explanation:
            '两种策略各自对应不同的问题类型：如果你的不确定性来自「不知道有哪几种可能」，先收集信息更划算；如果不确定性来自「不知道哪种真的有效」，先动手更快。判断标准是：你能否用一次低成本尝试来区分这些可能性。能，就先动手；不能，先收集。',
        },
      },
      {
        title: '拆解 · 建立框架',
        desc: '把大问题拆成可验证的小问题，找到关键变量',
        keyPoints: [
          '把大问题拆成 2-3 层，每层都要能单独验证',
          '标出其中哪一层是你的真实瓶颈，只攻那一层',
        ],
        links: [{ title: `知乎搜索：${query} 方法`, url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(`${query} 方法`)}` }],
        debate: {
          topic: '拆解问题应该拆多细？',
          optionA: '拆得越细越好，每步都可验证',
          optionB: '保持粗粒度，避免过度分析',
          explanation:
            '细拆能提高每一步的成功率，但会显著拉长时间并增加脱离实际的风险。粗拆推进快，但失败时难以定位。实用做法是「两级拆解」：先粗到能动手的粒度，遇到具体卡点再针对该点细拆一层。',
        },
      },
      {
        title: '实践 · 做出样本',
        desc: '做一个最小可交付的成果，拿到真实反馈',
        keyPoints: [
          '把成果标准压到最小：能跑通、能给人看，就算完成',
          '找一个真实的人看你的东西，记录他卡在哪一步',
        ],
        links: [{ title: `知乎搜索：${query} 实践`, url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(`${query} 实践`)}` }],
        debate: {
          topic: '做样本时，要不要追求完整？',
          optionA: '做完整，宁可慢也不要残缺',
          optionB: '做残缺，先验证核心假设',
          explanation:
            '完整度换来的是「看起来专业」，残缺换来的是「更快知道方向对不对」。在假设未验证的阶段，完整实现的沉没成本往往无法回收。判断标准：这份样本的目的是展示品味，还是检验假设？前者求完整，后者求快。',
        },
      },
      {
        title: '复盘 · 形成方法',
        desc: '复盘判断依据，把经验沉淀成可复用的方法',
        keyPoints: [
          '写下这次哪个判断是对的，为什么对',
          '把有效的做法抽象成下次能直接套用的步骤',
        ],
        links: [{ title: `知乎搜索：${query} 复盘`, url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(`${query} 复盘`)}` }],
        debate: {
          topic: '经验应该立刻固化，还是多试几次再总结？',
          optionA: '立刻固化，形成可复用流程',
          optionB: '再试几次，避免过早总结规律',
          explanation:
            '立刻固化有利于快速积累，但一次成功的经验可能只是运气；多次验证更可靠，但成本高且容易拖延。折中是「先记成待验证的经验」：写下结论并标注置信度，同时明确下一次用什么来检验它。',
        },
      },
    ],
    edges: [
      { source: '0', target: '1' },
      { source: '1', target: '2' },
      { source: '2', target: '3' },
    ],
  };
}

/**
 * 把 LLM 的原始节点数组转成前端契约结构（含 id / position / status）。
 * @param {object} raw 校验通过的原始结构
 */
function materializePath(raw) {
  const nodes = raw.nodes.map((node, index) => ({
    id: `n${index + 1}`,
    position: layoutPosition(index, raw.nodes.length),
    data: {
      title: node.title,
      desc: node.desc,
      status: index === 0 ? 'unlocked' : 'locked',
      details: {
        keyPoints: node.keyPoints,
        links: node.links,
        debate: node.debate,
      },
    },
  }));

  // 边：LLM 用数字索引，这里转成节点 id；越界的边直接丢弃
  const idByIndex = new Map(nodes.map((n, i) => [String(i), n.id]));
  const seen = new Set();
  const edges = [];
  for (const edge of raw.edges || []) {
    const source = idByIndex.get(String(edge.source));
    const target = idByIndex.get(String(edge.target));
    if (!source || !target || source === target) continue;
    const key = `${source}->${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ id: key, source, target, animated: true });
  }

  // 边不足时补一条主干链，保证图连通
  if (edges.length < 2) {
    for (let i = 0; i < nodes.length - 1; i += 1) {
      const key = `${nodes[i].id}->${nodes[i + 1].id}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push({ id: key, source: nodes[i].id, target: nodes[i + 1].id, animated: true });
      }
    }
  }

  return { topic: raw.topic, summary: raw.summary || '', nodes, edges };
}

/** 节点在画布上的位置：蛇形排布，纵向延伸 */
function layoutPosition(index, total) {
  const column = index % 2;
  const row = Math.floor(index / 2);
  return {
    x: column === 0 ? 8 : 167,
    y: 14 + row * 138 + (total > 4 ? 0 : 0),
  };
}

/**
 * 生成星图。
 * @param {string} query
 * @param {ContentService} contentService
 * @returns {Promise<{path:object, meta:object}>}
 */
async function generatePath(query, contentService, { signal, onToken, corpus: providedCorpus } = {}) {
  if (signal?.aborted) {
    const err = new Error('生成已取消');
    err.code = 'ABORTED';
    throw err;
  }

  const cached = readGenerationCache(query);
  if (cached) return cached;

  const startedAt = Date.now();
  const deadline = startedAt + config.llm.totalBudgetMs;
  const remainingBudget = () => Math.max(0, deadline - Date.now());
  const corpus = providedCorpus ?? await contentService.search(query, 6, signal);
  const userPrompt = buildPathUserPrompt(query, corpus.items);

  try {
    let result = await llm.chat({
      system: PATH_SYSTEM,
      user: userPrompt,
      temperature: 0.7,
      signal,
      responseFormat: 'json',
      ...(onToken ? { onToken } : {}),
    }, { budgetMs: remainingBudget() });

    let parsed = null;
    try {
      parsed = extractJson(result.text);
    } catch (parseErr) {
      logger.warn('[starmap] LLM 输出无法解析为 JSON', { error: parseErr.message });
    }

    let validated = RawPathSchema.safeParse(parsed);

    if (!validated.success) {
      // 结构不完整时不直接降级：先尝试修复缺失字段，再决定是否降级
      const repaired = repairRawPath(parsed, query);
      if (repaired) {
        logger.warn('[starmap] LLM 输出结构不完整，已修复缺失字段', {
          issues: validated.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`),
        });
        const path = materializePath(repaired);
        path.nodes = enrichLinks(path.nodes, corpus.items, query);
        const meta = {
          source: 'llm-repaired',
          provider: result.provider,
          model: result.model,
          cached: false,
          latencyMs: Date.now() - startedAt,
          qualityIssues: checkQuality(repaired),
        };
        writeGenerationCache(query, path, meta);
        return { path, meta };
      }

      logger.warn('[starmap] LLM 输出无法修复，降级为模板', {
        issues: validated.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return {
        path: materializePath(fallbackPath(query)),
        meta: { source: 'fallback', reason: 'schema-invalid', provider: result.provider },
      };
    }

    // 质量闸门：内容深度不达标时，带反馈重试一次
    let qualityIssues = checkQuality(validated.data);
    if (qualityIssues.length && remainingBudget() > 15_000) {
      logger.warn('[starmap] 内容深度未达标，在剩余预算内重试一次', {
        issues: qualityIssues.slice(0, 4),
        remainingMs: remainingBudget(),
      });
      result = await llm.chat({
        system: PATH_SYSTEM,
        user:
          `${userPrompt}\n\n【重要：上一版输出不合格，必须修正】\n` +
          `${qualityIssues.map((issue) => `- ${issue}`).join('\n')}\n` +
          '请重新输出完整 JSON，debate.explanation 必须写满 160 字以上并包含：你的判断、双方各自的成立条件与代价、可操作的取舍标准。',
        temperature: 0.75,
        signal,
        responseFormat: 'json',
        ...(onToken ? { onToken } : {}),
      }, { budgetMs: remainingBudget() });

      let retryParsed = null;
      try {
        retryParsed = extractJson(result.text);
      } catch (parseErr) {
        logger.warn('[starmap] 重试输出无法解析为 JSON，沿用首版', {
          error: parseErr.message,
        });
      }

      if (retryParsed) {
        const retryValidated = RawPathSchema.safeParse(retryParsed);
        if (retryValidated.success) {
          validated = retryValidated;
          qualityIssues = checkQuality(validated.data);
          if (qualityIssues.length) {
            logger.warn('[starmap] 重试后仍未达标，采用当前结果', {
              issues: qualityIssues.slice(0, 3),
            });
          }
        } else {
          // 重试输出结构仍不完整：尝试修复，修复失败才沿用首版
          const repaired = repairRawPath(retryParsed, query);
          if (repaired) {
            validated = { success: true, data: repaired };
            logger.warn('[starmap] 重试输出结构不完整，已修复');
          } else {
            logger.warn('[starmap] 重试输出仍不合规，沿用首版');
          }
        }
      }
    }

    const path = materializePath(validated.data);
    // 语料链接与 LLM 链接合并：保证每个节点至少有 2 条真实知乎链接
    path.nodes = enrichLinks(path.nodes, corpus.items, query);

    const meta = {
      source: 'llm',
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      corpusProvider: corpus.provider,
      attempts: result.attempts,
      cached: false,
      latencyMs: Date.now() - startedAt,
      qualityIssues,
    };
    writeGenerationCache(query, path, meta);
    return { path, meta };
  } catch (err) {
    // 主动取消必须向上传递，不能把取消伪装成一次成功的模板生成
    if (signal?.aborted || err.code === 'ABORTED') throw err;

    logger.error('[starmap] LLM 调用失败，降级为模板', { error: err.message });
    return {
      path: materializePath(fallbackPath(query)),
      meta: {
        source: 'fallback',
        reason: 'llm-failed',
        error: err.message,
        cached: false,
        latencyMs: Date.now() - startedAt,
      },
    };
  }
}

/**
 * 修复 LLM 输出的结构缺失。
 *
 * 背景：模型偶尔会漏掉某些节点的 debate 字段。直接丢弃整份输出太浪费，
 * 这里做最小修复：缺失的 debate 用节点要点兜底生成，缺失的 links 用知乎搜索补齐。
 * 修复后仍不满足 schema 则返回 null，由调用方降级到模板。
 */
function repairRawPath(parsed, query) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (!Array.isArray(parsed.nodes) || parsed.nodes.length < 3) return null;

  const searchUrl = `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}`;

  const nodes = parsed.nodes.map((node, index) => {
    if (!node || typeof node !== 'object') return null;

    const title =
      typeof node.title === 'string' && node.title.trim().length >= 2
        ? node.title.trim().slice(0, 24)
        : `节点 ${index + 1}`;

    // desc 至少 6 字（Schema 约束），不足则补足
    let desc = typeof node.desc === 'string' ? node.desc.trim() : '';
    if (desc.length < 6) {
      desc = `这一步要解决的是「${title}」对应的具体问题`;
    }
    desc = desc.slice(0, 80);

    const keyPoints = Array.isArray(node.keyPoints)
      ? node.keyPoints.filter((k) => typeof k === 'string' && k.trim().length > 3).slice(0, 4)
      : [];

    // keyPoints 至少 2 条（Schema 约束）
    if (keyPoints.length < 2) {
      keyPoints.push(`先把这个节点的「${desc}」拆成一件本周能做完的具体动作。`);
    }
    if (keyPoints.length < 2) {
      keyPoints.push(`动手做一次最小样本，用真实反馈检验「${title}」的判断是否成立。`);
    }

    // 补 links
    let links = Array.isArray(node.links)
      ? node.links
          .filter((l) => l && typeof l.title === 'string' && /^https:\/\//.test(String(l.url || '')))
          .slice(0, 3)
      : [];
    if (!links.length) {
      links = [{ title: `知乎搜索：${title}`, url: searchUrl }];
    }

    // 补 debate：用节点自身的要点构造一个可用的辩论
    let debate = node.debate;
    if (!debate || typeof debate !== 'object') {
      debate = {
        topic: `关于「${title}」，你更认同哪种做法？`,
        optionA: '先把这一层做扎实，再往下走',
        optionB: '先看完整路径，回头再补细节',
        explanation:
          `这个节点的要点是：${keyPoints.join('；')}。\n` +
          '选 A 的人，理由是当前层次正是后面所有步骤的前提，跳过它会让后面的判断失去依据，代价是前期慢；选 B 的人，理由是先建立全局地图能避免在局部投入过多，代价是缺少深度、遇到细节问题容易卡住。\n' +
          '判断标准：如果这一步卡住已经超过一周，说明 A 更适合你；如果只是担心「是不是还有更快的路」，那 B 更适合。别用「哪个听起来更专业」来选，用「哪一步真的阻碍了你」来选。',
      };
    } else {
      const topic = String(debate.topic || '').trim();
      const optionA = String(debate.optionA || '').trim();
      const optionB = String(debate.optionB || '').trim();
      const explanation = String(debate.explanation || '').trim();

      debate = {
        topic: topic.length >= 4 ? topic.slice(0, 80) : `关于「${title}」，你更认同哪种做法？`,
        optionA: optionA.length >= 2 ? optionA.slice(0, 120) : '先把这一层做扎实，再往下走',
        optionB: optionB.length >= 2 ? optionB.slice(0, 120) : '先看完整路径，回头再补细节',
        explanation:
          explanation.length >= 40
            ? explanation
            : `这个节点的要点是：${keyPoints.join('；')}。\n` +
              '两种做法各自成立的条件不同：前者适合当前层次正是后续步骤前提的情况，代价是前期慢；后者适合需要先建立全局判断的情况，代价是深度不足。\n' +
              '判断标准：如果这一步卡住超过一周，选前者；如果只是担心走弯路，选后者。',
      };
    }

    return { title, desc, keyPoints, links, debate };
  }).filter(Boolean);

  if (nodes.length < 3) return null;

  // 补 edges：缺失时用顺序链
  let edges = Array.isArray(parsed.edges)
    ? parsed.edges.filter((e) => e && e.source !== undefined && e.target !== undefined)
    : [];
  if (edges.length < 2) {
    edges = nodes.slice(0, -1).map((_, i) => ({ source: String(i), target: String(i + 1) }));
  }

  const candidate = {
    topic: typeof parsed.topic === 'string' && parsed.topic.trim() ? parsed.topic.trim() : query,
    summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 300) : '',
    nodes,
    edges,
  };

  const check = RawPathSchema.safeParse(candidate);
  return check.success ? check.data : null;
}

/**
 * 补充节点链接：LLM 生成的链接 + 语料库相关链接，去重后取前 3 条。
 * 这样即使模型给的链接质量不稳定，用户也总能点到真实的知乎页面。
 */
function enrichLinks(nodes, corpusItems, query) {
  const fallbackSearch = `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}`;
  // 只保留知乎域名链接，避免模型臆造的外部地址被当作「知乎内容」展示
  const isZhihuUrl = (url) => /^https:\/\/(?:www\.)?zhihu\.com\//.test(String(url || ''));

  return nodes.map((node, index) => {
    const existing = node.data.details.links
      .filter((l) => isZhihuUrl(l?.url))
      .map((l, i) => ({ ...l, source: l.source ?? 'llm', _i: i }));
    const seenUrls = new Set(existing.map((l) => l.url));

    // 优先用「已验证语料」填充，保证至少有真实可点的知乎链接
    const rotated = corpusItems.length
      ? [...corpusItems.slice(index % corpusItems.length), ...corpusItems.slice(0, index % corpusItems.length)]
      : [];

    for (const item of rotated) {
      if (existing.length >= 3) break;
      if (!item?.url || seenUrls.has(item.url)) continue;
      existing.push({ title: item.title, url: item.url, source: 'curated' });
      seenUrls.add(item.url);
    }

    if (!existing.length) {
      existing.push({ title: `知乎搜索：${query}`, url: fallbackSearch, source: 'search' });
    }

    return {
      ...node,
      data: {
        ...node.data,
        details: {
          ...node.data.details,
          links: existing.slice(0, 3).map(({ source, _i, ...link }) => link),
        },
      },
    };
  });
}

/**
 * 净化模型输出。
 * 模型偶尔会复述 system prompt 里的条目（如「结尾给出一个可立刻执行的动作：」），
 * 这里把这类痕迹清掉，保证呈现给用户的是纯回答。
 */
function sanitizeAnswer(text) {
  if (typeof text !== 'string') return '';
  let cleaned = text
    // 形如 "结尾给出一个可立刻执行的动作：" 这类指令性残留
    .replace(/^\s*(?:结尾|最后|末尾)?(?:给出|写出一个?|提供)(?:一个|一条)?可(?:立刻|马上)?执行的动作[：:]\s*/gim, '')
    // 形如 "回答要求：" 开头的元叙述（连同其后的一行说明）
    .replace(/^\s*(?:回答要求|回答规则|要求|说明)[：:][^\n]*\n?/gm, '')
    .trim();

  // 去掉结尾多余的孤立标记
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  return cleaned || text.trim();
}

/**
 * 追问答主：带上下文的多轮对话。
 *
 * 注意：入参 node 是 StarNodeData（即 PathNode.data），
 * 不是 PathNode 本身 —— 取值层级错了会把 undefined 喂给模型。
 */
async function askFollowup({ question, node, history = [], debateChoice, signal }) {
  const userPrompt = buildFollowupUserPrompt({
    question,
    nodeTitle: node?.title ?? '当前知识点',
    nodeDesc: node?.desc ?? '',
    keyPoints: node?.details?.keyPoints || [],
    debateTopic: node?.details?.debate?.topic,
    history,
  });

  const choiceHint = debateChoice
    ? `\n\n【用户已选择的立场】${debateChoice === 'A' ? '选项 A' : '选项 B'}，回答时应针对该立场继续。`
    : '';

  try {
    const result = await llm.chat({
      system: FOLLOWUP_SYSTEM + choiceHint,
      user: userPrompt,
      temperature: 0.8,
      maxTokens: 900,
      signal,
      responseFormat: 'text',
    }, { budgetMs: 45_000 });
    return {
      answer: sanitizeAnswer(result.text),
      meta: { provider: result.provider, model: result.model, usage: result.usage },
    };
  } catch (err) {
    if (signal?.aborted || err.code === 'ABORTED') throw err;
    logger.error('[starmap] 追问调用失败', { error: err.message });
    throw upstreamError('答主暂时无法回答，请稍后重试', 'LLM_UNAVAILABLE', {
      reason: err.message,
    });
  }
}

/**
 * 推荐后续路径：基于已完成的节点给出 3 个延伸方向。
 */
async function recommendNextPaths({ topic, completedTitles = [], remainingTitles = [], signal }) {
  const userPrompt = buildRecommendUserPrompt({ topic, completedTitles, remainingTitles });

  try {
    let adopted = await llm.chat({
      system: RECOMMEND_SYSTEM,
      user: userPrompt,
      temperature: 0.85,
      maxTokens: 1200,
      signal,
      responseFormat: 'json',
    }, { budgetMs: 45_000 });

    let recommendations = parseRecommendations(adopted.text);

    // 质量闸门：不足 3 条则带反馈重试一次
    if (recommendations.length < 3) {
      logger.warn('[starmap] 推荐数量不足，重试一次', { count: recommendations.length });
      const retry = await llm.chat({
        system: RECOMMEND_SYSTEM,
        user:
          `${userPrompt}\n\n【重要：上一版只给出了 ${recommendations.length} 个推荐，必须恰好给出 3 个】\n` +
          '三个方向的 reason 各写 60-120 字，分别对应：更深入、更应用、更跨界。',
        temperature: 0.9,
        maxTokens: 1200,
        signal,
        responseFormat: 'json',
      }, { budgetMs: 45_000 });
      const retryList = parseRecommendations(retry.text);
      if (retryList.length > recommendations.length) {
        adopted = retry;
        recommendations = retryList;
      }
    }

    // 仍不足 3 条时用模板补齐，保证「恰好 3 条」的契约
    if (recommendations.length < 3) {
      const existingTopics = new Set(recommendations.map((r) => r.topic));
      const fallback = buildFallbackRecommendations(topic, completedTitles).filter(
        (r) => !existingTopics.has(r.topic),
      );
      for (const item of fallback) {
        if (recommendations.length >= 3) break;
        recommendations.push(item);
      }
      recommendations = recommendations.slice(0, 3);
      logger.warn('[starmap] 推荐仍不足 3 条，已用模板补齐', { count: recommendations.length });
    }

    return {
      recommendations,
      meta: { provider: adopted.provider, model: adopted.model, source: 'llm' },
    };
  } catch (err) {
    if (signal?.aborted || err.code === 'ABORTED') throw err;
    logger.warn('[starmap] 推荐生成失败，使用模板', { error: err.message });
    return {
      recommendations: buildFallbackRecommendations(topic, completedTitles),
      meta: { source: 'fallback' },
    };
  }
}

/** 从 LLM 输出里解析推荐列表 */
function parseRecommendations(text) {
  let parsed;
  try {
    parsed = extractJson(text);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.recommendations) ? parsed.recommendations : [];
  return list
    .filter((r) => r && typeof r.topic === 'string' && typeof r.reason === 'string')
    .slice(0, 3)
    .map((r) => ({
      topic: r.topic.slice(0, 40),
      reason: r.reason.slice(0, 240),
      bridgeNode: typeof r.bridgeNode === 'string' ? r.bridgeNode.slice(0, 30) : '',
    }));
}

function buildFallbackRecommendations(topic, completedTitles) {
  const base = completedTitles.length ? completedTitles[completedTitles.length - 1] : topic;
  return [
    {
      topic: `${topic}的进阶方法`,
      reason: `你已经完成了「${base}」，这一步解决的是方法本身够不够扎实。往下走意味着从「知道该做什么」推进到「能解释为什么这样做」：把上一步的关键判断拆成可证伪的假设，再用具体案例检验，方法才能迁移到新场景。适合当你已经能照着做、但换个场景就不会的情况。`,
      bridgeNode: base,
    },
    {
      topic: `${topic}的实战案例`,
      reason: `你已经完成了「${base}」，理论部分走完之后最有效的巩固方式是动手。找一个真实的小项目，只保留最能体现「${base}」里那个判断的最小部分，做完拿给真实的人看，用对方的反应反过来检验你的理解。实战能暴露理论里被略过的边界条件，这是继续读材料很难替代的。`,
      bridgeNode: base,
    },
    {
      topic: `${topic}与其他领域的交叉`,
      reason: `你已经完成了「${base}」，接下来往跨界走，通常能获得单线深入得不到的新视角。因为「${base}」的核心方法在另一个领域往往以另一种形式出现过，把两边的直觉对照着看，能更快判断哪些是本质规律、哪些只是当前场景的特例。对已经学得比较深的方向，跨界比纵向加码更有增量。`,
      bridgeNode: base,
    },
  ];
}

module.exports = {
  generatePath,
  askFollowup,
  recommendNextPaths,
  materializePath,
  fallbackPath,
  sanitizeAnswer,
  repairRawPath,
  llmStatus: () => llm.status(),
};
