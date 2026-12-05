'use strict';

const db = require('../index');
const { id } = require('../../utils/id');

const now = () => new Date().toISOString();

/* --------------------------------- Journeys --------------------------------- */

function mapJourney(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    topic: row.topic,
    query: row.query,
    status: row.status,
    progress: row.progress,
    totalNodes: row.total_nodes,
    source: row.source,
    provider: row.provider,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function createJourney({ userId, title, topic, query, source, provider, model, totalNodes }) {
  const journeyId = id('jrn');
  const ts = now();
  db.run(
    `INSERT INTO journeys
      (id, user_id, title, topic, query, status, progress, total_nodes, source, provider, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', 0, ?, ?, ?, ?, ?, ?)`,
    journeyId,
    userId,
    title,
    topic,
    query,
    totalNodes,
    source,
    provider ?? null,
    model ?? null,
    ts,
    ts,
  );
  return findJourneyById(journeyId);
}

function findJourneyById(journeyId) {
  return mapJourney(db.get('SELECT * FROM journeys WHERE id = ?', journeyId));
}

function listJourneysByUser(userId, { limit = 30, offset = 0 } = {}) {
  const rows = db.all(
    'SELECT * FROM journeys WHERE user_id = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?',
    userId,
    limit,
    offset,
  );
  return rows.map(mapJourney);
}

function countJourneysByUser(userId) {
  const row = db.get('SELECT COUNT(*) AS n FROM journeys WHERE user_id = ?', userId);
  return row ? row.n : 0;
}

function updateJourneyProgress(journeyId, { progress, status, title, totalNodes }) {
  const fields = [];
  const params = [];
  if (progress !== undefined) {
    fields.push('progress = ?');
    params.push(progress);
  }
  if (status !== undefined) {
    fields.push('status = ?');
    params.push(status);
  }
  if (title !== undefined) {
    fields.push('title = ?');
    params.push(title);
  }
  if (totalNodes !== undefined) {
    fields.push('total_nodes = ?');
    params.push(totalNodes);
  }
  if (!fields.length) return findJourneyById(journeyId);
  fields.push('updated_at = ?');
  params.push(now(), journeyId);
  db.run(`UPDATE journeys SET ${fields.join(', ')} WHERE id = ?`, ...params);
  return findJourneyById(journeyId);
}

function deleteJourney(journeyId, userId) {
  const result = db.run('DELETE FROM journeys WHERE id = ? AND user_id = ?', journeyId, userId);
  return result.changes > 0;
}

/* -------------------------------- Star Maps -------------------------------- */

function saveStarMap({ journeyId, topic, nodes, edges, summary = '' }) {
  const mapId = id('map');
  db.run(
    `INSERT INTO star_maps (id, journey_id, topic, summary, nodes_json, edges_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    mapId,
    journeyId,
    topic,
    summary,
    JSON.stringify(nodes),
    JSON.stringify(edges),
    now(),
  );
  return mapId;
}

function getStarMap(journeyId) {
  const row = db.get('SELECT * FROM star_maps WHERE journey_id = ? ORDER BY created_at DESC LIMIT 1', journeyId);
  if (!row) return null;
  return {
    id: row.id,
    journeyId: row.journey_id,
    topic: row.topic,
    summary: row.summary ?? '',
    nodes: JSON.parse(row.nodes_json),
    edges: JSON.parse(row.edges_json),
    createdAt: row.created_at,
  };
}

/** 事务：一条旅程与其星图必须同时落库，杜绝半成品 */
function createJourneyWithStarMap(args) {
  return db.transaction(() => {
    const journey = createJourney(args);
    saveStarMap({
      journeyId: journey.id,
      topic: args.topic,
      summary: args.summary ?? '',
      nodes: args.nodes,
      edges: args.edges,
    });
    return journey;
  });
}

/** 事务：子旅程 + 星图 + 延伸关系一次性写入 */
function createExtendedJourney({ parent, child, fromNodeId, reason }) {
  return db.transaction(() => {
    const journey = createJourney(child);
    saveStarMap({
      journeyId: journey.id,
      topic: child.topic,
      summary: child.summary ?? '',
      nodes: child.nodes,
      edges: child.edges,
    });
    createExtension({
      parentJourneyId: parent.id,
      childJourneyId: journey.id,
      fromNodeId,
      reason,
    });
    return journey;
  });
}

/* ------------------------------ Node Progress ------------------------------ */

function upsertNodeProgress({ journeyId, nodeId, status, debateChoice }) {
  const existing = db.get(
    'SELECT id FROM node_progress WHERE journey_id = ? AND node_id = ?',
    journeyId,
    nodeId,
  );
  if (existing) {
    db.run(
      `UPDATE node_progress
         SET status = ?,
             debate_choice = COALESCE(?, debate_choice),
             updated_at = ?
       WHERE id = ?`,
      status,
      debateChoice ?? null,
      now(),
      existing.id,
    );
  } else {
    db.run(
      `INSERT INTO node_progress (id, journey_id, node_id, status, debate_choice, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id('prg'),
      journeyId,
      nodeId,
      status,
      debateChoice ?? null,
      now(),
    );
  }
}

/** 某个节点的「生效状态」：有进度记录用记录，否则首节点默认 unlocked、其余 locked */
function effectiveNodeStatus(journeyId, nodeId, firstNodeId) {
  const record = getNodeProgress(journeyId, nodeId);
  if (record) return record.status;
  return nodeId === firstNodeId ? 'unlocked' : 'locked';
}

/**
 * 点亮节点的完整事务：校验状态机 → 完成当前节点 → 解锁所有下游 → 汇总旅程进度。
 * 只允许对 unlocked 节点操作；completed 为幂等；locked 拒绝。
 * @returns {{unlocked:string[], progress:number, total:number, journeyStatus:string}}
 */
function completeNode({ journeyId, nodeId, starmap, debateChoice }) {
  const firstNodeId = starmap.nodes[0]?.id ?? null;
  const current = effectiveNodeStatus(journeyId, nodeId, firstNodeId);

  if (current === 'locked') {
    const err = new Error('INVALID_NODE_TRANSITION');
    err.code = 'INVALID_NODE_TRANSITION';
    err.status = 409;
    throw err;
  }

  return db.transaction(() => {
    upsertNodeProgress({ journeyId, nodeId, status: 'completed', debateChoice });

    const unlocked = [];
    const outgoing = starmap.edges.filter((e) => e.source === nodeId);
    for (const edge of outgoing) {
      const target = starmap.nodes.find((n) => n.id === edge.target);
      if (!target) continue;
      if (effectiveNodeStatus(journeyId, target.id, firstNodeId) === 'locked') {
        upsertNodeProgress({ journeyId, nodeId: target.id, status: 'unlocked' });
        unlocked.push(target.id);
      }
    }

    const allProgress = listNodeProgress(journeyId);
    const completed = allProgress.filter((p) => p.status === 'completed').length;
    const isFinished = completed >= starmap.nodes.length;
    updateJourneyProgress(journeyId, {
      progress: completed,
      status: isFinished ? 'completed' : 'active',
      totalNodes: starmap.nodes.length,
    });

    return {
      unlocked,
      progress: completed,
      total: starmap.nodes.length,
      journeyStatus: isFinished ? 'completed' : 'active',
    };
  });
}

function listNodeProgress(journeyId) {
  return db
    .all('SELECT * FROM node_progress WHERE journey_id = ?', journeyId)
    .map((row) => ({
      nodeId: row.node_id,
      status: row.status,
      debateChoice: row.debate_choice,
      updatedAt: row.updated_at,
    }));
}

function getNodeProgress(journeyId, nodeId) {
  const row = db.get(
    'SELECT * FROM node_progress WHERE journey_id = ? AND node_id = ?',
    journeyId,
    nodeId,
  );
  if (!row) return null;
  return {
    nodeId: row.node_id,
    status: row.status,
    debateChoice: row.debate_choice,
    updatedAt: row.updated_at,
  };
}

/* --------------------------------- Messages --------------------------------- */

function addMessage({ journeyId, nodeId, role, content }) {
  const messageId = id('msg');
  db.run(
    `INSERT INTO messages (id, journey_id, node_id, role, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    messageId,
    journeyId,
    nodeId,
    role,
    content,
    now(),
  );
  return { id: messageId, journeyId, nodeId, role, content, createdAt: now() };
}

function listMessages(journeyId, nodeId, limit = 50) {
  // 取「最近」N 条再升序返回，保证多轮追问时模型看到的是最新上下文
  return db
    .all(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE journey_id = ? AND node_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ?
       ) ORDER BY created_at ASC, id ASC`,
      journeyId,
      nodeId,
      limit,
    )
    .map((row) => ({
      id: row.id,
      journeyId: row.journey_id,
      nodeId: row.node_id,
      role: row.role,
      content: row.content,
      createdAt: row.created_at,
    }));
}

/* -------------------------------- Extensions -------------------------------- */

function createExtension({ parentJourneyId, childJourneyId, fromNodeId, reason }) {
  db.run(
    `INSERT INTO journey_extensions (id, parent_journey_id, child_journey_id, from_node_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id('ext'),
    parentJourneyId,
    childJourneyId,
    fromNodeId ?? null,
    reason,
    now(),
  );
}

function listExtensions(parentJourneyId) {
  return db
    .all('SELECT * FROM journey_extensions WHERE parent_journey_id = ?', parentJourneyId)
    .map((row) => ({
      id: row.id,
      parentJourneyId: row.parent_journey_id,
      childJourneyId: row.child_journey_id,
      fromNodeId: row.from_node_id,
      reason: row.reason,
      createdAt: row.created_at,
    }));
}

module.exports = {
  createJourney,
  findJourneyById,
  listJourneysByUser,
  countJourneysByUser,
  updateJourneyProgress,
  deleteJourney,
  saveStarMap,
  getStarMap,
  createJourneyWithStarMap,
  createExtendedJourney,
  upsertNodeProgress,
  completeNode,
  listNodeProgress,
  getNodeProgress,
  addMessage,
  listMessages,
  createExtension,
  listExtensions,
};
