// 定向滚动当前会话正文，不改变鼠标位置、输入焦点或问题选项。
export function scrollConversation(doc, command, isCurrent) {
  if (!isCurrent() || !Number.isInteger(command.steps) || command.steps === 0 || Math.abs(command.steps) > 32) return false;
  const visible = el => el && !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getClientRects().length > 0 && doc.defaultView.getComputedStyle(el).visibility !== 'hidden';
  if ([...doc.querySelectorAll('[role="dialog"],dialog[open],[aria-modal="true"]')].some(visible)) return false;
  const roots = [...doc.querySelectorAll('[data-conversation-content][data-conversation-session]')]
    .filter(el => el.dataset.conversationSession === command.session && visible(el));
  if (roots.length !== 1) return false;
  const root = roots[0];
  const bodies = [...root.querySelectorAll('[data-conversation-scroll]')]
    .filter(el => el.closest('[data-conversation-content]') === root && visible(el) && el.querySelector('[data-chat-flow]'));
  if (bodies.length !== 1 || !isCurrent()) return false;
  const body = bodies[0], top = command.steps * 120;
  // 原生视口用 wheel 标记主动阅读意图，解除生成时的自动跟随。
  // 合成 wheel 不产生浏览器默认滚动，实际位移仅由下方 scrollBy 执行一次。
  body.dispatchEvent(new doc.defaultView.WheelEvent('wheel', { deltaY: top, deltaMode: 0, bubbles: true }));
  if (!isCurrent() || !body.isConnected || !visible(body)) return false;
  body.scrollBy({ top, behavior: 'instant' });
  return true;
}
