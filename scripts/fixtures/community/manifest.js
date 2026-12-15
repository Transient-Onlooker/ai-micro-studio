const reserved = new Set([
  'codex-desktop', 'claude-desktop', 'claude-cli', 'codex-cli', 'workbuddy',
  'deepseek', 'antigravity', 'cursor', 'zcode', 'codex', 'claude', 'community'
]);

const capabilities = [
  'sessions', 'sessionStatus', 'openSession', 'newSession', 'approve', 'deny', 'cancel',
  'send', 'activate', 'keyEvents', 'encoder', 'joystick', 'notify'
];

const defaults = Object.freeze({ sessions: true, sessionStatus: true, openSession: true });

function validAgent(id) {
  return typeof id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(id)
    && !reserved.has(id) && !id.startsWith('community-');
}

function validName(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 &&
    [...value].length <= 64 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function validVersion(value) {
  if (typeof value !== 'string' || value.length > 64) return false;
  const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  return !!parts && parts.slice(1, 4).every(part => BigInt(part) <= 0xffffffffffffffffn) &&
    !parts[4]?.split('.').some(part => /^0\d+$/.test(part));
}

function onlyKeys(value, allowed) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key));
}

// 生成静态声明。真正注册、授权和注销均需用户在上位机完成。
export function defineManifest(input) {
  if (!onlyKeys(input, ['id', 'name', 'version', 'author', 'sdkVersion', 'capabilities']) ||
      !validAgent(input.id) || !validName(input.name) || !validName(input.author) ||
      !validVersion(input.version) || (input.sdkVersion !== undefined && input.sdkVersion !== '0.2')) {
    throw new TypeError('Agent 标识、名称、作者、版本或清单字段无效');
  }
  const caps = input.capabilities === undefined ? defaults : input.capabilities;
  if (!onlyKeys(caps, capabilities) || caps.sessions !== true ||
      Object.values(caps).some(value => typeof value !== 'boolean')) {
    throw new TypeError('能力需为布尔值，并开启 sessions');
  }
  const { id, name, version, author } = input;
  return Object.freeze({ id, name, version, author, sdkVersion: '0.2',
    capabilities: Object.freeze({ ...caps }) });
}

export function getCapabilities(manifest) {
  const caps = manifest === undefined ? defaults : defineManifest(manifest).capabilities;
  return Object.freeze(Object.fromEntries(capabilities.map(name => [name, caps[name] === true])));
}

export function checkConnection(port, token) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== 'string' || !/^[A-Za-z0-9._~-]{16,256}$/.test(token)) {
    throw new TypeError('需要本机端口和独立的配对凭据');
  }
}
