import { endpoint, token } from './connection.js';
import { createQuestionNavigator } from './question-navigation.js';
import { scrollConversation } from './conversation-scroll.js';
export const name = 'ai-micro-deepseek';
export const inject = ['sessions', 'uiSession', 'uiWorkspace'];

export function snapshot(ctx, focused) {
  const list = ctx.sessions.list.getSnapshot();
  if (list.phase === 'pending') return null;
  const statuses = ctx.uiSession.sessionStatus.getSnapshot();
  // Harness 的目录也包含隐藏的空白草稿；它们不能占据六键或被当成已有会话打开。
  const roots = (list.ids ?? []).map(id => list.byId[id]).filter(r => r && r.blank !== true && r.origin !== 'subagent' && !r.parentId);
  const current = roots.filter(r => (r.retainedBy?.mainView ?? 0) > 0);
  const selected = current.length === 1 ? current[0].id : null;
  // 大量历史会话时优先保留当前会话与近期会话，避免当前页落在截断范围外。
  const recent = [...roots].sort((a, b) => Number(b.id === selected) - Number(a.id === selected)
    || (b.updatedAt || 0) - (a.updatedAt || 0));
  const sessions = recent.slice(0, 512).map(row => {
    const s = statuses.get(row.id);
    const pending = s?.pendingInteraction;
    const code = pending?.kind === 'approval' ? 3 : pending ? 6 : (s?.running ?? row.running) ? 2 : s?.completionUnread ? 4 : 1;
    return { id: row.id, title: String(row.displayTitle ?? row.title ?? row.id).slice(0, 400), project: String(row.cwd ?? '').slice(0, 400),
      code, updated: Math.max(0, Math.floor(row.updatedAt || 0)), request: pending?.kind === 'approval' ? pending.key : null };
  });
  return { selected: sessions.some(s => s.id === selected) ? selected : null, focused, sessions };
}

export async function execute(ctx, command, instance, focused, isFocused = () => focused, navigator = null, doc = null) {
  if (command.instance !== instance || !Number.isFinite(command.expiresAt) || Date.now() >= command.expiresAt || command.expiresAt-Date.now()>2500 || !isFocused()) return false;
  const state = snapshot(ctx, focused);
  if (!state || !state.sessions.some(s => s.id === command.session)) return false;
  if (command.action === 'open') {
    if (!focused) return false;
    // 原生上位机先激活准确应用，再由官方工作区服务切换准确会话。
    ctx.uiWorkspace.openSession(command.session);
    for (let i = 0; i < 20; i++) {
      if (!isFocused() || Date.now() >= command.expiresAt) return false;
      if (snapshot(ctx, true)?.selected === command.session) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
  }
  if (!focused || state.selected !== command.session) return false;
  if (command.action === 'conversation-scroll') return doc ? scrollConversation(doc, command, () =>
    isFocused() && Date.now() < command.expiresAt && snapshot(ctx, true)?.selected === command.session) : false;
  if (command.action.startsWith('question-')) return navigator ? navigator.execute(ctx, command, isFocused) : false;
  const pending = ctx.uiSession.sessionStatus.getSnapshot().get(command.session)?.pendingInteraction;
  if (command.action === 'approve' || command.action === 'deny') {
    if (pending?.kind !== 'approval' || pending.answerable === false || !command.request || pending.key !== command.request) return false;
    await pending.answer(command.action === 'approve' ? 'allowed-once' : 'rejected');
    return true;
  }
  if (command.action === 'cancel') {
    const live = ctx.sessions.binding(command.session)?.session;
    if (!live) return false;
    const result = await live.cancel();
    // 原生接口可能正常返回业务失败，只有明确接受才回报成功。
    return result?.ok === true;
  }
  return false;
}

export function apply(ctx) {
  const navigator = createQuestionNavigator(document);
  const instance = crypto.randomUUID();
  let sequence = 0, disposed = false, busy = false, ack = null, lastTick = 0;
  const handled = new Set();
  const tick = async () => {
    if (disposed || busy) return;
    const data = snapshot(ctx, document.hasFocus());
    if (!data) return;
    data.question = navigator.sync(ctx, data.focused, data.selected);
    if (!data.focused && !data.question && !ack && Date.now() - lastTick < 250) return;
    lastTick = Date.now();
    busy = true;
    let continuePolling = false;
    try {
      const response = await fetch(`${endpoint}/snapshot`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ instance, sequence: ++sequence, ...data, ack }), signal: AbortSignal.timeout(1500) });
      if (!response.ok) return;
      ack = null;
      const { command, backgroundPoll } = await response.json();
      continuePolling = backgroundPoll === true || (data.focused && document.hidden);
      if (continuePolling) lastTick = 0;
      if (!command || disposed || command.instance !== instance || handled.has(command.id)) return;
      handled.add(command.id);
      if (handled.size > 256) handled.delete(handled.values().next().value);
      let ok = false;
      try { ok = await execute(ctx, command, instance, document.hasFocus(), () => document.hasFocus(), navigator, document); } catch { /* 失败回执，不自动重试操作。 */ }
      ack = { id: command.id, ok };
    } catch { /* 上位机未运行时不影响 Harness。 */ } finally {
      busy = false;
      // 托盘窗口的定时器可能一分钟才触发一次。桥端控制回包频率，收到回包就读取下一份真实快照。
      if (continuePolling && !disposed) void tick();
    }
  };
  const timer = setInterval(() => void tick(), 50);
  const onVisibility = () => { lastTick = 0; void tick(); };
  document.addEventListener('visibilitychange', onVisibility);
  ctx.on('dispose', () => {
    disposed = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    navigator.dispose();
  });
  void tick();
}
