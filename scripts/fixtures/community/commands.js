export function validId(value) {
  return typeof value === 'string' && value.length > 0 &&
    !/\p{Cc}/u.test(value) && Buffer.byteLength(value) <= 256;
}

export const cueKinds = Object.freeze(['completed', 'attention', 'error']);

// 表中每个动作只调用明确声明的回调。禁止把任意输入当成方法名。
const routes = {
  open: ['openSession', 'openSession'],
  newSession: ['newSession', 'newSession'],
  approve: ['approve', 'approve'],
  deny: ['deny', 'deny'],
  cancel: ['cancel', 'cancel'],
  send: ['send', 'send'],
  activate: ['activate', 'activate'],
  keyDown: ['keyEvents', 'onKeyDown'],
  keyUp: ['keyEvents', 'onKeyUp'],
  encoder: ['encoder', 'onEncoder'],
  joystick: ['joystick', 'onJoystick']
};

export function route(command, caps) {
  const { action, control, gesture } = command;
  if (typeof action !== 'string' || !Object.hasOwn(routes, action)) return null;
  const [capability, method] = routes[action];
  if (!caps[capability]) return null;
  if (action === 'keyDown' || action === 'keyUp') {
    if (typeof control !== 'string' || !/^K(?:0[7-9]|1[0-3])$/.test(control) ||
        gesture !== (action === 'keyDown' ? 'down' : 'up')) return null;
  }
  if (action === 'encoder' && (control !== 'ENC' || !['cw', 'ccw', 'press'].includes(gesture))) return null;
  if (action === 'joystick' && (control !== 'JOY' || !['up', 'down', 'left', 'right'].includes(gesture))) return null;
  return method;
}

export function allowed(command, view) {
  const { action, session, request } = command;
  if (action !== 'activate' && !view.focused) return false;
  if (action === 'activate' || action === 'newSession') {
    return session === null || (validId(session) && view.selected === session);
  }
  const row = view.sessions.find(item => item.id === session);
  if (!row || (action !== 'open' && view.selected !== session)) return false;
  if (action === 'approve' || action === 'deny') {
    return row.code === 3 && validId(request) && request === row.request;
  }
  return true;
}
