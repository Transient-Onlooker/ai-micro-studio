import { createHmac, randomBytes } from 'node:crypto';

function state(row) {
  if (row.hasActiveRun === true || (row.hasActiveRun == null && row.status === 'running')) {
    return 'running';
  }
  if (row.status === 'failed' || row.status === 'timeout') return 'error';
  if (row.status === 'done' && row.unread === true) return 'completed';
  return 'idle';
}

// 接收现有插件的本地缓存，避免在每次键盘轮询时查询远程 Gateway。
function createOpenClawAdapter({
  listSessions, readView, openSession, aliasKey = randomBytes(32)
}) {
  if (typeof listSessions !== 'function' || !(aliasKey instanceof Uint8Array) || aliasKey.length < 32) {
    throw new TypeError('请提供 listSessions 和至少 32 字节的本地别名密钥');
  }
  const alias = (agentId, key) => createHmac('sha256', aliasKey)
    .update(JSON.stringify([agentId ?? null, key])).digest('hex');
  let keys = new Map();
  return {
    async snapshot() {
      const data = await listSessions();
      if (!Array.isArray(data?.sessions)) throw new Error('缺少 sessions.list 结果');
      const view = await readView?.();
      const next = new Map();
      const sessions = [];
      for (const row of data.sessions) {
        if (typeof row?.key !== 'string' || !row.key) continue;
        if (row.agentId != null && (typeof row.agentId !== 'string' || !row.agentId)) continue;
        const id = alias(row.agentId, row.key);
        if (next.has(id)) throw new Error('请先合并重复的 OpenClaw 会话');
        next.set(id, { key: row.key, agentId: row.agentId ?? null });
        sessions.push({
          id, title: 'OpenClaw · ' + id.slice(0, 6), project: 'OpenClaw', status: state(row),
          updated: Number.isSafeInteger(row.updatedAt) && row.updatedAt >= 0 ? row.updatedAt : 0
        });
      }
      const current = typeof view?.selectedKey === 'string' ? alias(view.agentId, view.selectedKey) : null;
      sessions.sort((a, b) => Number(b.id === current) - Number(a.id === current) || b.updated - a.updated);
      const visible = sessions.slice(0, 512);
      keys = new Map(visible.map(row => [row.id, next.get(row.id)]));
      return {
        selected: keys.has(current) ? current : null, focused: view?.focused === true, sessions: visible
      };
    },
    async openSession(id, context) {
      const target = keys.get(id);
      if (!target || typeof openSession !== 'function') return false;
      const view = await readView?.();
      if (view?.focused !== true || context.signal.aborted || Date.now() >= context.expiresAt) return false;
      return (await openSession(target.key, context, target.agentId)) === true;
    }
  };
}

// 以下数据与界面都在内存中模拟。接入自己的插件时，用真实会话缓存和界面方法替换。
const rows = [
  { key: 'agent:demo:a', updatedAt: 3000, hasActiveRun: true },
  { key: 'agent:demo:b', updatedAt: 2000, status: 'done', unread: true },
  { key: 'agent:demo:c', updatedAt: 1000, status: 'failed' }
];
let selectedKey = rows[0].key;

export default createOpenClawAdapter({
  listSessions: () => ({ sessions: rows }),
  readView: () => ({ selectedKey, focused: true }),
  async openSession(key, { signal, expiresAt }) {
    if (signal.aborted || Date.now() >= expiresAt) return false;
    const target = rows.find(row => row.key === key);
    if (!target) return false;
    selectedKey = key;
    target.unread = false;
    return selectedKey === key;
  }
});
