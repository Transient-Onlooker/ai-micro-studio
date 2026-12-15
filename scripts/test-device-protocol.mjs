import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { api, encode, decode, request } from './device-protocol.mjs';

const base = { token: '01'.repeat(16), seq: 1, capabilities: api.capabilities, mode: 'generic' };
test('完整覆盖当前协议命令、公开说明与 HID 往返', () => {
  const payloads = { AMHELLO:'', AMMODE:'generic', AMSTATUS:'', MKSTATUS:'', AMFRAME:'123456', AMSELECT:'6',
    AMBRIGHT:'0', AMHEARTBEAT:'', AMBYE:'', AMREPORT:'00000000000000', AMKEYMODE:'sessions',
    AMCOMPLETE:'6:0:1:30', AMNOTICE:'2:1:0:0', AMPREVIEW:'1:0:1:100' };
  const doc = readFileSync(new URL('../docs/firmware-api.md', import.meta.url),'utf8');
  assert.deepEqual(Object.keys(api.commands).sort(), Object.keys(payloads).sort());
  for (const word of [...api.capabilities, ...Object.keys(api.optionalExtensions),
    ...api.errors, ...api.messages, ...Object.keys(payloads)]) assert.ok(doc.includes(word),word);
  for (const [name, payload] of Object.entries(payloads)) {
    const line = decode(request(name, { ...base, payload }));
    assert.equal(line, name.endsWith('STATUS') ? name : name === 'AMHELLO' ? name + '\t' + base.token
      : [name,base.token,1,...(payload ? [payload] : [])].join('\t'));
  }
  assert.equal(request('AMSTATUS')[0].toString('hex'), '07a1030008414d53544154555300000000000000');
  assert.equal(api.inputs.length, 20);
  assert.equal(api.capabilities.includes('agent-state-readback'), false);
});

test('拒绝越权模式、未协商扩展、序号溢出和非法参数', () => {
  for (const [name, payload] of [
    ['AMSELECT','7'],['AMFRAME','345670'],['AMREPORT','00040400000000'],['AMREPORT','00e00000000000'],
    ['AMBRIGHT','101'],['AMSTATUS','1'],['AMMODE','other'],['AMNOTICE','5'],['AMPREVIEW','2:0:1:130'],
    ['AMKEYMODE','other'],['AMCOMPLETE','0:0:1:0'],['AMHEARTBEAT','1'],['constructor',''],['AMTEST','1']
  ]) assert.throws(() => request(name,{...base,payload}));
  for (const patch of [{mode:'codex'}, {seq:0}, {seq:0x100000000}, {capabilities:[]}, {token:'bad'}]) {
    assert.throws(() => request('AMFRAME',{...base,...patch,payload:'000000'}));
  }
  assert.throws(() => request('AMCOMPLETE',{...base,capabilities:['completion-sound'],payload:'1:1:1:50'}));
  assert.doesNotThrow(() => request('AMCOMPLETE',{...base,capabilities:['completion-sound'],payload:'1'}));
});

test('长度边界、错序、截断、填充和非法字节', () => {
  for (const len of [1,14,15,16,30,127]) assert.equal(decode(encode('a'.repeat(len))), 'a'.repeat(len));
  for (const line of ['', 'bad\n', 'x'.repeat(128), '汉']) assert.throws(() => encode(line));
  const [a,b] = encode('a'.repeat(18));
  for (const reports of [[], [a], [a,a], [b,a], [b], [a,b,b]]) assert.throws(() => decode(reports));
  for (const [offset, value] of [[0,6],[1,0],[2,6],[3,0],[4,0],[5,0xff],[19,1]]) {
    const bad = Buffer.from(b); bad[offset]=value;
    assert.throws(() => decode([a,bad]));
  }
});
