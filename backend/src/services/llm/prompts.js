'use strict';

/**
 * 提示词与输出契约。
 *
 * 关键设计：LLM 只负责「内容创意」，结构化部分由 schema 校验。
 * 输出用 JSON 模式（OpenAI 兼容协议均支持 response_format: json_object）。
 */

const { z } = require('zod');

/* ------------------------------- 输出 Schema ------------------------------- */

const LinkSchema = z.object({
  title: z.string().min(2).max(80),
  url: z.string().url(),
});

const DebateSchema = z.object({
  topic: z.string().min(4).max(80),
  optionA: z.string().min(2).max(120),
  optionB: z.string().min(2).max(120),
  explanation: z.string().min(20).max(900),
});

const NodeSchema = z.object({
  title: z.string().min(2).max(24),
  desc: z.string().min(6).max(80),
  keyPoints: z.array(z.string().min(6).max(160)).min(2).max(4),
  links: z.array(LinkSchema).min(1).max(3),
  debate: DebateSchema,
});

const EdgeSchema = z.object({
  source: z.string().min(1).max(8),
  target: z.string().min(1).max(8),
});

/** LLM 原始输出结构（不含运行时状态字段） */
const RawPathSchema = z.object({
  topic: z.string().min(1).max(60),
  summary: z.string().max(300).optional().default(''),
  nodes: z.array(NodeSchema).min(3).max(6),
  edges: z.array(EdgeSchema).min(2).max(8),
});

/* -------------------------------- 提示词 -------------------------------- */

const PATH_SYSTEM = `你是一位知乎「星图」的知识路径规划师。你的任务是把用户的一个模糊问题，拆解成一条有先后顺序、可执行的学习/探索路径。

硬性要求：
1. 只输出 JSON，不要任何解释文字、不要 Markdown 代码块包裹。
2. JSON 结构严格如下：
{
  "topic": "对用户问题的精炼概括，不超过 20 字",
  "summary": "一句话说明这条路径的总体逻辑，不超过 80 字",
  "nodes": [
    {
      "title": "节点标题，格式为「阶段名 · 关键词」，不超过 14 字",
      "desc": "一句话说明这个阶段要解决什么，不超过 30 字",
      "keyPoints": ["2-4 条可执行的具体要点，每条 15-45 字，必须是动作或判断标准，不是空话"],
      "links": [{ "title": "相关知乎问题标题或知乎搜索", "url": "优先使用材料中的真实链接" }],
      "debate": {
        "topic": "这个阶段最值得辩一次的争议点，不超过 30 字",
        "optionA": "立场 A 的具体主张，不超过 30 字",
        "optionB": "立场 B 的具体主张，不超过 30 字",
        "explanation": "两方各自的成立条件与代价，以及你的判断建议，180-320 字，必须给出取舍标准"
      }
    }
  ],
  "edges": [{ "source": "节点id", "target": "节点id" }]
}
3. nodes 的数量为 4 或 5 个，构成一条主干路径（可有一个分支）。
4. edges 的 source/target 必须使用节点数组的顺序索引，从 0 开始，例如 edges: [{"source":"0","target":"1"}]。
5. 每个节点的 links 优先使用用户材料中给出的知乎链接；没有合适材料时，使用 https://www.zhihu.com/search?type=content&q={URL编码后的节点关键词}。禁止编造 question 数字 ID 或未提供的文章链接。
6. keyPoints 必须具体：写清楚「先做什么、怎么判断做到了」，禁止出现「深入学习」「加强理解」这类空话。
7. debate 的 explanation 是本产品的核心内容，必须写成一段完整的分析文字，严格遵守以下结构：
   - 第一句直接给出你的判断（不是「各有道理」）；
   - 然后分别说明 A 在什么条件下成立、代价是什么，以及 B 在什么条件下成立、代价是什么；
   - 最后给出一条可操作的判断标准（什么信号出现时该选哪一边）。
   全文不少于 180 字，不得少于 3 句话，不得使用「建议根据具体情况而定」这类空洞结论。
8. 内容必须针对用户真实提出的这个主题，不要写通用模板。`;

const FOLLOWUP_SYSTEM = `你是一位知乎答主，正在回答用户对自己正在探索的某个知识点提出的追问。

回答要求：
1. 直接回答问题，不要复述用户的问题，不要「这是个好问题」这类开场。
2. 先给结论或核心判断，再给理由。
3. 结合用户所在的整条探索路径来回答，说明这个答案对他下一步的影响。
4. 如果用户的选择（他已经做过某个选择）影响答案，要针对该选择回答。
5. 200-500 字，口语化但有信息量。用短句，不要 Markdown 列表，不要小标题。
6. 最后一段给出一个本周就能立刻执行的具体动作，用自然语言写成，不要写成清单项。
7. 只输出回答正文本身。不要复述、不要引用、不要提及本段说明里的任何要求或条目编号。`;

const RECOMMEND_SYSTEM = `你是一位知识探索顾问。根据用户已经走完的路径，推荐下一步可以探索的方向。

只输出 JSON，不要任何解释文字，不要 Markdown 代码块包裹：
{
  "recommendations": [
    {
      "topic": "推荐探索的主题，不超过 16 字",
      "reason": "为什么这个方向是他当前路径的自然延伸，60-120 字，要具体到能理解的知识关联，说明承接关系",
      "bridgeNode": "承接的节点标题，不超过 14 字"
    },
    {
      "topic": "第二个推荐主题，不超过 16 字",
      "reason": "60-120 字，与第一个角度明显不同",
      "bridgeNode": "承接的节点标题，不超过 14 字"
    },
    {
      "topic": "第三个推荐主题，不超过 16 字",
      "reason": "60-120 字，与前两个角度明显不同",
      "bridgeNode": "承接的节点标题，不超过 14 字"
    }
  ]
}

硬性要求：
1. 必须给出 3 个推荐，一个都不能少。数组长度必须恰好为 3。
2. 三个方向彼此角度不同：一个更深入（同一主题的下一层）、一个更应用（动手做一件事）、一个更跨界（与其他领域的连接）。
3. topic 不能与用户已完成的节点标题重复或高度雷同。
4. reason 必须写出具体的知识承接关系（为什么从已完成的节点自然走到这里），不能只说「很有价值」「值得探索」。`;

/* ------------------------------ Prompt 组装 ------------------------------ */

/** 把知乎语料拼进生成提示，给 LLM 提供真实的链接素材 */
function buildPathUserPrompt(query, corpusItems = []) {
  const corpusText = corpusItems.length
    ? `\n\n以下是知乎上与该主题相关的真实问题，可直接作为 links 的素材（title 用问题标题，url 用给定链接）：\n${corpusItems
        .map((item, i) => `${i + 1}. ${item.title}\n   ${item.url}`)
        .join('\n')}`
    : '';

  return `用户想探索的主题：「${query}」

请为这个主题生成一条 4-5 节点的探索路径。${corpusText}`;
}

/** 多轮追问：把历史对话与节点上下文一起给模型 */
function buildFollowupUserPrompt({ question, nodeTitle, nodeDesc, keyPoints, debateTopic, history = [] }) {
  const historyText = history.length
    ? `\n\n【之前的对话】\n${history
        .map((m) => `${m.role === 'user' ? '用户' : '你'}：${m.content}`)
        .join('\n')}`
    : '';

  return `用户当前探索的知识点：「${nodeTitle}」
这个知识点的说明：${nodeDesc}
要点：${(keyPoints || []).join('；')}
本知识点正在辩论的问题：${debateTopic || '暂无'}
${historyText}

【用户追问】${question}`;
}

function buildRecommendUserPrompt({ topic, completedTitles, remainingTitles }) {
  return `用户已探索的主题：「${topic}」
已完成节点：${completedTitles.length ? completedTitles.join('、') : '暂无'}
未完成节点：${remainingTitles.length ? remainingTitles.join('、') : '暂无'}

请给出 3 个下一步探索方向。`;
}

/** 辩论解析的最低字数；低于此值视为质量不达标，触发重试 */
const MIN_DEBATE_LENGTH = 100;

/**
 * 质量闸门：检查生成结果是否达到内容深度要求。
 * 返回不合格的原因列表；为空表示通过。
 */
function checkQuality(path) {
  const issues = [];
  const nodes = path?.nodes ?? [];

  nodes.forEach((node, index) => {
    const explanation = node?.debate?.explanation ?? '';
    if (explanation.length < MIN_DEBATE_LENGTH) {
      issues.push(`节点${index} 的 debate.explanation 仅 ${explanation.length} 字，需不少于 ${MIN_DEBATE_LENGTH} 字`);
    }
    const keyPoints = node?.keyPoints ?? [];
    if (keyPoints.length < 2) {
      issues.push(`节点${index} 的 keyPoints 仅 ${keyPoints.length} 条，需至少 2 条`);
    }
    keyPoints.forEach((point, i) => {
      if (point.length < 10) {
        issues.push(`节点${index} 的 keyPoints[${i}] 过短（${point.length} 字），需具体可执行`);
      }
    });
  });

  return issues;
}

/**
 * 从 LLM 返回文本里提取 JSON。
 * 容忍模型偶尔带上 ```json 包裹或前后多余文字。
 */
function extractJson(text) {
  if (typeof text !== 'string') throw new Error('LLM 输出不是字符串');
  let raw = text.trim();

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) raw = fenced[1].trim();

  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last > first) {
    raw = raw.slice(first, last + 1);
  }

  return JSON.parse(raw);
}

module.exports = {
  RawPathSchema,
  NodeSchema,
  LinkSchema,
  DebateSchema,
  PATH_SYSTEM,
  FOLLOWUP_SYSTEM,
  RECOMMEND_SYSTEM,
  MIN_DEBATE_LENGTH,
  checkQuality,
  buildPathUserPrompt,
  buildFollowupUserPrompt,
  buildRecommendUserPrompt,
  extractJson,
};
