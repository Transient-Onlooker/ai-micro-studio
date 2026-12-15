// 仅供 Rust 回环测试。配对由父进程管道传入，回调只记录虚构操作，绝不接触真实 Agent。
import { createInterface } from 'node:readline';
import { createClient } from '@xiami-lab/ai-micro-agent-sdk';

const calls = [];
const view = { focused: true, selected: 'mock', sessions: [
  { id: 'mock', title: '隔离测试', status: 'approval', updated: 1, request: 'first' }
] };
const adapter = { snapshot: () => view };
for (const name of ['newSession', 'activate', 'send', 'cancel', 'approve', 'deny',
  'onKeyDown', 'onKeyUp', 'onEncoder', 'onJoystick']) {
  adapter[name] = (session, context) => {
    calls.push([name, session, context.control ?? null, context.gesture ?? null, context.request ?? null]);
    return true;
  };
}
let client;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  const args = JSON.parse(line);
  if (!client) client = createClient({ ...args, adapter });
  if (args.request) view.sessions[0].request = args.request;
  if (args.notify) client.notify(args.notify);
  await client.tick();
  console.log(JSON.stringify(calls.splice(0)));
}
client?.stop();
