// 仅用于回环测试，保留原协议 0.2 客户端的快照、动作校验与回执行为。许可见本目录 LICENSE。
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { allowed, cueKinds, route, validId } from './commands.js';
import { checkConnection, defineManifest, getCapabilities } from './manifest.js';

const statusCodes = Object.freeze({
  idle: 1, running: 2, approval: 3, completed: 4, error: 5, input: 6
});

function check(condition, message) {
  if (!condition) throw new TypeError(message);
}

function label(value) {
  check(typeof value === 'string' && Buffer.byteLength(value) <= 2048, '标题或项目别名无效');
  return value;
}

// 只序列化协议字段，避免将宿主对象、正文或认证信息整体交给上位机。
function snapshot(view, caps) {
  check(typeof view?.focused === 'boolean', 'focused 必须是布尔值');
  check(Array.isArray(view.sessions) && view.sessions.length <= 512, '会话列表无效');
  const ids = new Set();
  const sessions = view.sessions.map(row => {
    check(validId(row?.id) && !ids.has(row.id), '会话 ID 无效或重复');
    ids.add(row.id);
    check(typeof row.status === 'string' && Object.hasOwn(statusCodes, row.status), '未知会话状态');
    check(Number.isSafeInteger(row.updated) && row.updated >= 0, 'updated 应为毫秒时间戳');
    const approval = caps.sessionStatus && (caps.approve || caps.deny) && row.status === 'approval';
    if (approval && row.request != null) check(validId(row.request), '待审批请求 ID 无效');
    return {
      id: row.id, title: label(row.title ?? ''), project: label(row.project ?? ''),
      code: caps.sessionStatus ? statusCodes[row.status] : statusCodes.idle, updated: row.updated,
      ...(approval && row.request != null ? { request: row.request } : {})
    };
  });
  check(view.selected === null || ids.has(view.selected), '选中会话不存在');
  return { sessions, selected: view.selected, focused: view.focused };
}

function post(port, token, payload, signal) {
  const body = Buffer.from(JSON.stringify(payload));
  check(body.length <= 1024 * 1024, '快照超过 1 MiB');
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, path: '/snapshot', method: 'POST', agent: false, signal,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json',
        'content-length': body.length }
    }, res => {
      res.on('error', reject);
      if (res.statusCode !== 200) {
        res.destroy();
        reject(Object.assign(new Error('本地桥返回 HTTP ' + res.statusCode), { statusCode: res.statusCode }));
        return;
      }
      let length = 0;
      const chunks = [];
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 16384) res.destroy(new Error('本地桥响应过长'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          check(reply && Object.hasOwn(reply, 'command'), '缺少命令字段');
          resolve(reply.command);
        } catch {
          reject(new Error('本地桥响应无效'));
        }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

export function createClient({ port, token, adapter, manifest, agentId, onConnect, onDisconnect }) {
  checkConnection(port, token);
  check(typeof adapter?.snapshot === 'function', '需要 adapter.snapshot()');
  if (agentId !== undefined) check(defineManifest(manifest).id === agentId, '配对身份与清单不匹配');
  const caps = getCapabilities(manifest);
  const instance = randomUUID();
  const stopped = new AbortController();
  const results = new Map();
  let sequence = 0, ack = null, busy = false, timer, started = false;
  let connected = false, cue = null;

  function transition(online) {
    if (connected === online) return;
    connected = online;
    if (!online) cue = null;
    // 连接提示不会阻塞命令、影响回执或获得本地令牌。
    const callback = online ? onConnect : onDisconnect;
    if (callback) void Promise.resolve().then(() => callback()).catch(() => {});
  }

  function notify(kind) {
    check(connected && !stopped.signal.aborted, '连接后才可提醒');
    check(caps.notify && cueKinds.includes(kind), '未声明的提醒能力或未知类型');
    cue = { id: randomUUID(), kind };
    return cue.id;
  }

  async function execute(command) {
    if (!validId(command?.id) || command.instance !== instance) return null;
    const { id, session, expiresAt, action } = command;
    const now = Date.now();
    for (const [key, entry] of results) {
      if (entry.until <= now) results.delete(key);
    }
    const fingerprint = JSON.stringify([action, session, expiresAt, command.request, command.control, command.gesture]);
    const previous = results.get(id);
    if (previous) return { id, ok: previous.ok && previous.fingerprint === fingerprint };
    if (results.size >= 256) return { id, ok: false };
    const result = { fingerprint, until: now + 5000, ok: false };
    results.set(id, result);
    const method = route(command, caps);
    if (!method || typeof adapter[method] !== 'function' || !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now || expiresAt - now > 2500) {
      return { id, ok: false };
    }
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(expiresAt - now)]);
    const live = () => !signal.aborted && Date.now() < expiresAt;
    try {
      const current = snapshot(await adapter.snapshot(), caps);
      if (allowed(command, current) && live()) {
        const context = { expiresAt, signal };
        if (action === 'approve' || action === 'deny') context.request = command.request;
        if (['keyDown', 'keyUp', 'encoder', 'joystick'].includes(action)) {
          context.control = command.control;
          context.gesture = command.gesture;
        }
        const accepted = await adapter[method](session, context);
        if (accepted === true && live()) {
          if (action === 'open' || action === 'activate') {
            const after = snapshot(await adapter.snapshot(), caps);
            result.ok = live() && after.focused && (action === 'activate' || after.selected === session);
          } else result.ok = true;
        }
      }
    } catch {
      // 回调可能携带聊天内容或内部异常，回执只包含布尔结果。
    }
    return { id, ok: result.ok };
  }

  async function tick() {
    check(!stopped.signal.aborted, '客户端已停止');
    check(!busy, '上次同步尚未结束');
    busy = true;
    try {
      const view = snapshot(await adapter.snapshot(), caps);
      const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(1800)]);
      const notice = cue;
      cue = null;
      const command = await post(port, token, {
        instance, sequence: ++sequence, ...view, ack, ...(notice ? { notify: notice } : {})
      }, signal);
      if (!stopped.signal.aborted) transition(true);
      ack = null;
      if (command !== null && !stopped.signal.aborted) ack = await execute(command);
      return { ack: ack && { ...ack } };
    } catch (error) {
      transition(false);
      throw error;
    } finally {
      busy = false;
    }
  }

  function stop() {
    clearTimeout(timer);
    stopped.abort();
    transition(false);
  }

  function start({ interval = 300, onError = () => {} } = {}) {
    check(!started && !busy && !stopped.signal.aborted, '客户端已启动或已停止');
    check(Number.isInteger(interval) && interval >= 50 && interval <= 1500, '轮询间隔应在 50 到 1500 毫秒之间');
    check(typeof onError === 'function', 'onError 应为函数');
    started = true;
    async function poll() {
      let delay = interval;
      try {
        const response = await tick();
        // 回执赶在命令过期前发出。连续重复投递时仍保留最短轮询间隔。
        if (response.ack) delay = Math.min(interval, 50);
      }
      catch (error) {
        if (!stopped.signal.aborted) {
          delay = Math.max(1000, interval);
          if (error?.statusCode === 401) stop();
          onError(error);
        }
      }
      if (!stopped.signal.aborted) timer = setTimeout(poll, delay);
    }
    void poll();
    return stop;
  }
  return { tick, start, stop, notify };
}
