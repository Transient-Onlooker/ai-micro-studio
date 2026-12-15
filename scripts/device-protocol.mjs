// 无依赖的离线协议示例，不枚举或写入设备。实际收发、超时和释放见 src-tauri/src/device.rs。
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const api = JSON.parse(readFileSync(new URL('../docs/firmware-api.json', import.meta.url), 'utf8'));
const hid = api.transport;

export function encode(line) {
  if (typeof line !== 'string' || !line.length || line.length > hid.commandBytes || /[^\t\x20-\x7e]/.test(line)) {
    throw Error('命令长度或字符无效');
  }
  const packets = [];
  for (let pos = 0; pos < line.length; pos += hid.chunkBytes) {
    const part = line.slice(pos, pos + hid.chunkBytes);
    const flags = (pos ? 0 : 1) | (pos + part.length === line.length ? 2 : 0);
    const report = Buffer.alloc(hid.packetBytes);
    report.set([hid.reportId, hid.marker, flags, packets.length, part.length]);
    report.write(part, 5, 'ascii');
    packets.push(report);
  }
  return packets;
}

export function decode(packets) {
  if (!packets.length || packets.length > Math.ceil(hid.responseBytes / hid.chunkBytes)) throw Error('报告数量无效');
  let line = '';
  for (const [i, report] of packets.entries()) {
    const [id, marker, flags, index, len] = report;
    const end = i === packets.length - 1;
    if (report.length !== hid.packetBytes || id !== hid.reportId || marker !== hid.marker ||
        flags !== ((i === 0 ? 1 : 0) | (end ? 2 : 0)) || index !== i ||
        len < 1 || len > hid.chunkBytes || (!end && len !== hid.chunkBytes) ||
        report.slice(5 + len).some(b => b !== 0)) throw Error('分片格式或顺序错误');
    line += Buffer.from(report.slice(5, 5 + len)).toString('latin1');
  }
  if (line.length > hid.responseBytes || /[^\t\x20-\x7e]/.test(line)) throw Error('响应长度或字符无效');
  return line;
}

const range = (s, min, max) => /^\d+$/.test(s) && Number(s) >= min && Number(s) <= max;
function validPayload(kind, value) {
  if (typeof value !== 'string') return false;
  switch (kind) {
    case 'none': return value === '';
    case 'mode': return ['generic', 'codex', 'paused'].includes(value);
    case 'keyMode': return ['sessions', 'shortcuts'].includes(value);
    case 'selection': return /^[0-6]$/.test(value);
    case 'frame': return /^[0-6]{6}$/.test(value);
    case 'percent': return value.length <= 3 && range(value, 0, 100);
    case 'completion':
    case 'notice': {
      const parts = value.split(':');
      return range(parts[0], 1, kind === 'notice' ? 4 : 6) &&
        (parts.length === 1 || (parts.length === 4 && /^[01]$/.test(parts[1]) &&
        /^[01]$/.test(parts[2]) && range(parts[3], 0, 100)));
    }
    case 'keyboard': {
      if (!/^[a-f0-9]{14}$/i.test(value)) return false;
      const usages = [...Buffer.from(value, 'hex').subarray(1)].filter(Boolean);
      return usages.every(k => k >= 4 && k < 224) && new Set(usages).size === usages.length;
    }
    default: return false;
  }
}

// 只构造一次请求。真实连接必须等待对应 ACK 才提交新模式并发送下一条命令。
export function request(name, { token, seq, payload = '', mode = 'paused', capabilities = [] } = {}) {
  const def = Object.hasOwn(api.commands, name) && api.commands[name];
  if (!def) throw Error('未知命令');
  if (def.type === 'query' && payload === '') return encode(name);
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/i.test(token)) throw Error('设备会话格式错误');
  if (def.type === 'hello' && payload === '') return encode(name + '\t' + token);
  if (def.type || !Number.isSafeInteger(seq) || seq < 1 || seq > 0xffffffff) throw Error('请求参数或序号无效');
  if (def.cap && !capabilities.includes(def.cap)) throw Error('缺少能力 ' + def.cap);
  if (def.generic && mode !== 'generic') throw Error('需要 generic 模式');
  if (!validPayload(def.payload, payload)) throw Error('参数格式错误');
  if (name === 'AMCOMPLETE' && payload.includes(':') && !capabilities.includes('completion-options')) {
    throw Error('缺少能力 completion-options');
  }
  return encode([name, token, seq, ...(payload ? [payload] : [])].join('\t'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = randomBytes(16).toString('hex');
  const demo = [
    ['AMSTATUS'], ['AMHELLO'], ['AMMODE', 'generic'], ['AMKEYMODE', 'sessions'],
    ['AMFRAME', '241000'], ['AMSELECT', '2'], ['AMFRAME', '000000'], ['AMSELECT', '0'], ['AMBYE']
  ];
  console.log('离线演示，假设每一步均已确认，未发送任何设备指令。');
  for (const [i, [name, payload]] of demo.entries()) {
    const packets = request(name, { token, seq: i - 1, payload,
      mode: i > 2 ? 'generic' : 'paused', capabilities: api.capabilities });
    if (name === 'AMSTATUS') console.log('只读查询分片', packets[0].toString('hex'));
    console.log(decode(packets).replace(token, '<session>'), '分片数', packets.length);
  }
}
