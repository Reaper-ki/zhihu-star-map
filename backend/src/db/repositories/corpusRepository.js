'use strict';

const db = require('../index');
const { id } = require('../../utils/id');

const now = () => new Date().toISOString();

/**
 * 知乎内容语料库。
 *
 * 背景：知乎没有开放的公开搜索 API，未登录请求会被风控拦截（实测 403）。
 * 因此这里内置一份精选语料作为「可靠底座」，同时抽象出 Provider 接口：
 * 配置了 ZHIHU_COOKIE 后可切换到官方接口实时检索。
 */

/** 内置精选语料：真实存在的知乎问题及其链接 */
const SEED_CORPUS = [
  {
    question_id: '19550225',
    title: '有哪些值得一看的机器学习入门书籍？',
    excerpt:
      '从《机器学习》周志华到《统计学习方法》李航，再到 Hands-On ML 系列，入门阶段的取舍比书单长度更重要。',
    topics: ['机器学习', 'AI', '读书', '自学'],
    upvotes: 12000,
  },
  {
    question_id: '20296042',
    title: '如何看待深度学习的发展现状和未来趋势？',
    excerpt:
      '讨论集中在：模型能力是否已经接近瓶颈、工程落地是否才是真问题、以及算力投入的边际收益。',
    topics: ['AI', '深度学习', '行业'],
    upvotes: 8600,
  },
  {
    question_id: '19553175',
    title: '普通人如何系统地学习数学？',
    excerpt:
      '从考研、刷题到读教材，核心争议在于：做题带来的熟练度是否等于真正的理解。',
    topics: ['数学', '学习方法', '自学'],
    upvotes: 24000,
  },
  {
    question_id: '19551782',
    title: '有哪些相见恨晚的数学书籍？',
    excerpt:
      '常被提及的有《数学之美》《什么是数学》《 Princeton Companion to Mathematics》等。',
    topics: ['数学', '读书', '推荐'],
    upvotes: 31000,
  },
  {
    question_id: '19551678',
    title: '如何高效地学习英语？',
    excerpt:
      '高频回答集中在输入量、语料选择、输出反馈三个环节，反对以背单词书为主线。',
    topics: ['英语', '学习方法', '自学'],
    upvotes: 15000,
  },
  {
    question_id: '19551398',
    title: '有哪些相见恨晚的计算机书籍？',
    excerpt:
      '从 CSAPP 到《计算机程序的构造和解释》，讨论重点在于按目标而非按名著顺序阅读。',
    topics: ['编程', '读书', '计算机'],
    upvotes: 28000,
  },
  {
    question_id: '20295649',
    title: '有哪些值得推荐的职场经验？',
    excerpt:
      '回答多聚焦于向上沟通、复盘习惯、以及如何选择能让自己成长的环境。',
    topics: ['职场', '转行', '成长'],
    upvotes: 19000,
  },
  {
    question_id: '19551080',
    title: '有哪些适合新手入门的产品经理书籍？',
    excerpt: '入门阶段强调需求分析与用户访谈方法，而非商业模型与增长黑客。',
    topics: ['产品', '转行', '读书'],
    upvotes: 6800,
  },
  {
    question_id: '19654936',
    title: '如何做好一次演讲？',
    excerpt: '结论先行、结构化叙事、明确听众的三个动作，是被反复提到的共识。',
    topics: ['表达', '职场', '沟通'],
    upvotes: 11000,
  },
  {
    question_id: '19550563',
    title: '有哪些提高专注力的方法？',
    excerpt: '讨论指出：环境设计的收益大于意志力对抗，但两者需要配合。',
    topics: ['专注', '学习方法', '效率'],
    upvotes: 17000,
  },
  {
    question_id: '19705522',
    title: '如何看待人工智能对教育的冲击？',
    excerpt: '核心分歧在于 AI 是放大老师能力，还是削弱师生之间的连接。',
    topics: ['AI', '教育'],
    upvotes: 9800,
  },
  {
    question_id: '20296742',
    title: '有哪些适合程序员的副业？',
    excerpt: '多数回答认为技术内容输出是门槛最低、复利最长的一条。',
    topics: ['副业', '自媒体', '编程'],
    upvotes: 14000,
  },
  {
    question_id: '19606935',
    title: '如何入门摄影？',
    excerpt: '从构图、光线、设备三方面展开，强调先练构图再买器材。',
    topics: ['摄影', '入门', '爱好'],
    upvotes: 13000,
  },
  {
    question_id: '19552345',
    title: '有哪些提升写作水平的书？',
    excerpt: '被提及最多的包括《风格的要素》《金字塔原理》与《写作这回事》。',
    topics: ['写作', '读书', '表达'],
    upvotes: 21000,
  },
  {
    question_id: '20294520',
    title: '普通人如何理解经济周期？',
    excerpt: '用消费与投资的交替解释繁荣与萧条，避免陷入具体指标的争论。',
    topics: ['经济', '财经', '认知'],
    upvotes: 7600,
  },
  {
    question_id: '19554089',
    title: '有哪些关于时间管理的经典方法？',
    excerpt: '争议在于：方法论本身不重要，重要的是能否持续执行同一套流程。',
    topics: ['效率', '时间管理', '成长'],
    upvotes: 16000,
  },
];

/** 话题关键词 → 语料话题标签 的映射，用于检索相关性 */
const TOPIC_ALIASES = {
  机器学习: ['机器学习', 'AI', '深度学习'],
  人工智能: ['AI', '深度学习', '机器学习'],
  AI: ['AI', '机器学习', '深度学习'],
  深度学习: ['深度学习', 'AI', '机器学习'],
  数学: ['数学', '学习方法'],
  线代: ['数学', '学习方法'],
  线性代数: ['数学', '学习方法'],
  概率论: ['数学', '学习方法'],
  编程: ['编程', '计算机', '读书'],
  写代码: ['编程', '计算机'],
  python: ['编程', '计算机'],
  英语: ['英语', '学习方法'],
  读书: ['读书', '学习方法', '推荐'],
  阅读: ['读书', '学习方法'],
  产品: ['产品', '转行', '读书'],
  产品经理: ['产品', '转行', '职场'],
  转行: ['转行', '职场', '成长'],
  职场: ['职场', '成长', '转行'],
  写作: ['写作', '表达', '读书'],
  文案: ['写作', '表达'],
  表达: ['表达', '沟通', '写作'],
  演讲: ['表达', '沟通'],
  自媒体: ['自媒体', '副业', '写作'],
  副业: ['副业', '自媒体'],
  效率: ['效率', '学习方法', '专注'],
  时间管理: ['时间管理', '效率'],
  专注: ['专注', '效率', '学习方法'],
  学习方法: ['学习方法', '读书', '专注'],
  考研: ['学习方法', '读书'],
  教育: ['教育', 'AI'],
  摄影: ['摄影', '爱好'],
  经济学: ['经济', '财经', '认知'],
  经济: ['经济', '财经'],
  理财: ['经济', '财经'],
  认知: ['认知', '经济'],
};

/* -------------------------------------------------------------------------- */
/*                              Repository 访问                                */
/* -------------------------------------------------------------------------- */

function mapCorpusItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    questionId: row.question_id,
    title: row.title,
    answerId: row.answer_id,
    url: row.url,
    excerpt: row.excerpt,
    topics: JSON.parse(row.topics_json || '[]'),
    upvotes: row.upvotes,
  };
}

function seedCorpus() {
  const stmt = db.getDb().prepare(`
    INSERT OR IGNORE INTO corpus_items
      (id, question_id, title, answer_id, url, excerpt, topics_json, upvotes, created_at)
    VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)
  `);
  const ts = now();
  let inserted = 0;
  for (const item of SEED_CORPUS) {
    const before = db.get('SELECT id FROM corpus_items WHERE question_id = ?', item.question_id);
    stmt.run(
      id('cor'),
      item.question_id,
      item.title,
      `https://www.zhihu.com/question/${item.question_id}`,
      item.excerpt,
      JSON.stringify(item.topics),
      item.upvotes,
      ts,
    );
    if (!before) inserted += 1;
  }
  return inserted;
}

function allCorpus() {
  return db.all('SELECT * FROM corpus_items ORDER BY upvotes DESC').map(mapCorpusItem);
}

/**
 * 按查询词检索相关语料。
 * 命中策略：查询词本身命中话题标签 → 取该标签下全部；否则退回热门语料。
 */
function searchCorpus(query, limit = 6) {
  const q = String(query || '').trim();
  if (!q) return allCorpus().slice(0, limit);

  // 把查询词拆成关键词片段，任一命中即视为相关
  const fragments = q
    .split(/[\s,，。、/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const matchedTopics = new Set();
  for (const fragment of fragments) {
    for (const [alias, tags] of Object.entries(TOPIC_ALIASES)) {
      if (fragment.includes(alias) || alias.includes(fragment)) {
        tags.forEach((t) => matchedTopics.add(t));
      }
    }
  }

  const items = allCorpus();
  // 没有命中任何主题时，返回空结果而不是全站热门：
  // 否则陌生主题会被附上无关内容，并误导 LLM 称其「相关」
  if (!matchedTopics.size) return [];

  const scored = items
    .map((item) => {
      const hits = item.topics.filter((t) => matchedTopics.has(t)).length;
      return { item, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.item.upvotes - a.item.upvotes);

  if (!scored.length) return [];
  return scored.slice(0, limit).map((x) => x.item);
}

function countCorpus() {
  const row = db.get('SELECT COUNT(*) AS n FROM corpus_items');
  return row ? row.n : 0;
}

module.exports = {
  SEED_CORPUS,
  TOPIC_ALIASES,
  seedCorpus,
  allCorpus,
  searchCorpus,
  countCorpus,
  mapCorpusItem,
};
