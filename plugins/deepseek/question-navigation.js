// 只操作当前请求自己的原生控件，草稿、多选与多题推进仍由 Harness 管理。
export function createQuestionNavigator(doc) {
  let cursor = null, signature = '', composing = false;
  const style = doc.createElement('style');
  style.textContent = '[data-ai-micro-question-current]{outline:3px solid #456cf4!important;outline-offset:2px!important;border-radius:6px!important}';
  doc.head.append(style);
  const clear = () => { cursor?.removeAttribute('data-ai-micro-question-current'); cursor = null; signature = ''; };
  const onStart = () => { composing = true; };
  const onEnd = () => { composing = false; };
  const onBlur = () => { composing = false; clear(); };
  const onPointer = () => clear();
  doc.addEventListener('compositionstart', onStart, true);
  doc.addEventListener('compositionend', onEnd, true);
  doc.addEventListener('pointerdown', onPointer, true);
  doc.defaultView.addEventListener('blur', onBlur);
  const visible = el => el && !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getClientRects().length > 0 && doc.defaultView.getComputedStyle(el).visibility !== 'hidden';
  const pendingFor = (ctx, session) => ctx.uiSession.sessionStatus.getSnapshot().get(session)?.pendingInteraction;
  function panel(pending) {
    if (pending?.kind !== 'question' || !Array.isArray(pending.questions) || pending.review !== undefined || composing) return null;
    const card = pending.snapshot?.();
    if (!card || card.closed || !['waterfall', 'rpc'].includes(card.channel)) return null;
    // 其他模态窗口存在时不从其背后操作问题。
    if ([...doc.querySelectorAll('[role="dialog"],dialog[open],[aria-modal="true"]')].some(visible)) return null;
    const frames = [...doc.querySelectorAll('[data-question-key]')].filter(el => el.dataset.questionKey === pending.key && visible(el));
    if (frames.length !== 1) return null;
    const frame = frames[0], body = frame.querySelector('[data-question-scroll]');
    if (!visible(body)) return null;
    const title = body.querySelector('h2[id]');
    const index = pending.questions.findIndex((_, i) => title?.id === `question-${pending.key}-${i}`);
    if (index < 0) return null;
    const question = pending.questions[index];
    const options = [...body.querySelectorAll('[data-option-row] > button[role="radio"], [data-option-row] > button[role="checkbox"]')];
    if (options.length !== (question.options?.length ?? 0) || options.some(el => el.disabled || !visible(el))) return null;
    const field = body.querySelector('textarea');
    const entries = [...options, ...(field && !field.disabled && visible(field) ? [field] : [])];
    if (!entries.length) return null;
    const buttons = [...frame.querySelectorAll('footer button')];
    const submit = buttons.at(-1);
    if (!submit || !visible(submit)) return null;
    return { frame, index, question, options, field, entries, submit };
  }
  function sync(ctx, focused, session) {
    const pending = session && pendingFor(ctx, session);
    if (!focused || pending?.kind !== 'question' || pending.sessionId !== session) { clear(); return null; }
    const p = panel(pending);
    const next = `${session}\0${pending.key}\0${p?.index ?? -1}`;
    if (signature !== next || (cursor && !p?.entries.includes(cursor))) { clear(); signature = next; }
    return { session, key: pending.key, index: p?.index ?? null };
  }
  function highlight(el) {
    cursor?.removeAttribute('data-ai-micro-question-current');
    cursor = el; cursor.setAttribute('data-ai-micro-question-current', '');
    cursor.focus({ preventScroll: true });
    cursor.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
  function selectedEntry(p) {
    return p.entries.includes(cursor) ? cursor :
      p.entries.includes(doc.activeElement) ? doc.activeElement :
      p.options.find(el => el.getAttribute('aria-checked') === 'true') ?? p.entries[0];
  }
  async function execute(ctx, command, isFocused) {
    const stillCurrent = () => {
      const list = ctx.sessions.list.getSnapshot();
      const selected = (list.ids ?? []).map(id => list.byId[id]).filter(row => row && !row.blank && row.origin !== 'subagent' && !row.parentId && (row.retainedBy?.mainView ?? 0) > 0);
      return list.phase !== 'pending' && isFocused() && Date.now() < command.expiresAt && selected.length === 1 && selected[0].id === command.session;
    };
    const current = () => {
      if (!stillCurrent()) return null;
      const pending = pendingFor(ctx, command.session);
      if (pending?.sessionId !== command.session || pending.key !== command.request) return null;
      const p = panel(pending);
      return p?.index === command.questionIndex ? p : null;
    };
    const p = current(); if (!p) { clear(); return false; }
    if (command.action === 'question-move') {
      const steps = command.steps;
      if (!Number.isInteger(steps) || steps === 0 || Math.abs(steps) > 32) return false;
      let index = p.entries.indexOf(cursor);
      if (index < 0) index = p.entries.indexOf(doc.activeElement);
      if (index < 0) index = steps > 0 ? -1 : 0;
      index = ((index + steps) % p.entries.length + p.entries.length) % p.entries.length;
      highlight(p.entries[index]); return true;
    }
    if (!['question-toggle', 'question-confirm'].includes(command.action)) return false;
    const entry = selectedEntry(p);
    highlight(entry);
    if (command.action === 'question-toggle') {
      if (entry !== p.field) entry.click();
      return true;
    }
    if (entry === p.field) {
      if (!entry.value.trim()) return true; // 空答案只进入编辑，不发送。
    } else if (!p.question.multiSelect) {
      const chosen = p.options.indexOf(entry);
      entry.click();
      // React 提交草稿后再检查按钮；自动推进到下一题时只做本题，不跨题提交。
      let settled = false;
      for (let i = 0; i < 10; i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        if (!stillCurrent()) { clear(); return false; }
        const pending = pendingFor(ctx, command.session);
        if (pending?.key !== command.request || pending.sessionId !== command.session) { clear(); return false; }
        const after = panel(pending);
        if (after && after.index !== p.index) { clear(); return true; }
        if (after?.options[chosen]?.getAttribute('aria-checked') === 'true') { settled = true; break; }
      }
      if (!settled) return false;
    }
    const after = current();
    if (!after || after.submit.disabled) return false;
    after.submit.click(); return true;
  }
  return { sync, execute, dispose() {
    clear(); style.remove();
    doc.removeEventListener('compositionstart', onStart, true);
    doc.removeEventListener('compositionend', onEnd, true);
    doc.removeEventListener('pointerdown', onPointer, true);
    doc.defaultView.removeEventListener('blur', onBlur);
  } };
}
