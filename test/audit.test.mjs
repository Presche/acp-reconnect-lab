import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { audit } from '../src/audit.mjs';

const fixtureUrl = name => new URL(`../fixtures/${name}.jsonl`, import.meta.url);
const fixture = name => readFileSync(fixtureUrl(name), 'utf8');
const parse = name => fixture(name).trim().split('\n').map(line => JSON.parse(line));
const report = rows => audit(rows.map(row => JSON.stringify(row)));
const after = row => row.connection === 'after';
const update = row => row.message?.params?.update?.sessionUpdate;
const reply = (row, id) => row.from === 'agent' && row.message?.id === id;
const marker = (row, sessionId) => after(row) && update(row) === 'replay_complete' && row.message.params.sessionId === sessionId;
const codes = result => result.diagnostics.map(item => item.code);

test('checks a retained-key retry and distinct root and child markers on reconnect', async () => {
  const result = await report(parse('healthy'));
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.resumes, [{
    connection: 'after', sessionId: 'root', requestedAt: 15, endedAt: 22,
    resumeStatus: 'succeeded', replayStatus: 'complete',
  }]);
});

test('reports the exact lines for a changed retry and an omitted child marker', async () => {
  const result = await report(parse('broken'));
  assert.deepEqual(result.diagnostics.map(item => [item.line, item.sessionId, item.code]), [
    [9, 'root', 'RETRY_CHANGED_MESSAGE'], [23, 'child', 'REPLAY_MARKER_MISSING'],
  ]);
  assert.equal(result.resumes[0].replayStatus, 'invalid');
});

test('does not guess a message ID if the initial prompt acknowledgement was lost', async () => {
  const result = await report(parse('lost-ack'));
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.resumes[0].replayStatus, 'complete');
  assert.deepEqual(result.unansweredPrompts, [{
    connection: 'before', sessionId: 'root', requestedAt: 5, endedAt: 11, reason: 'disconnected',
  }]);
});

test('distinguishes replay truncated by disconnect from a protocol violation', async () => {
  const result = await report(parse('truncated'));
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.resumes[0].resumeStatus, 'disconnected');
  assert.equal(result.resumes[0].replayStatus, 'truncated');
});

test('does not infer successful resume from the marker when the response is an error', async () => {
  const rows = parse('healthy').filter(row => !after(row) || row.message?.id !== 2);
  rows.find(row => after(row) && reply(row, 1)).message = {
    jsonrpc: '2.0', id: 1, error: { code: -32800, message: 'Request cancelled' },
  };
  const result = await report(rows);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.resumes[0].resumeStatus, 'failed');
  assert.equal(result.resumes[0].replayStatus, 'complete');
});

test('requires the current state after the marker even when it appeared during replay', async () => {
  const rows = parse('healthy');
  const state = rows.splice(rows.findIndex(row => after(row) && update(row) === 'state_update'), 1)[0];
  rows.splice(rows.findIndex(row => marker(row, 'root')), 0, state);
  const result = await report(rows);
  assert.deepEqual(codes(result), ['STATE_BEFORE_MARKER', 'CURRENT_STATE_MISSING']);
  assert.equal(result.resumes[0].resumeStatus, 'invalid');
});

test('accepts a child marker before its parent but flags a duplicate marker', async () => {
  const rows = parse('healthy');
  const rootIndex = rows.findIndex(row => marker(row, 'root'));
  const childIndex = rows.findIndex(row => marker(row, 'child'));
  [rows[rootIndex], rows[childIndex]] = [rows[childIndex], rows[rootIndex]];
  assert.deepEqual(codes(await report(rows)), []);
  rows.splice(rootIndex, 0, rows[rootIndex]);
  assert.deepEqual(codes(await report(rows)), ['DUPLICATE_MARKER']);
});

test('requires a marker even for an announced grandchild with no retained messages', async () => {
  const rows = parse('healthy');
  const grandchild = structuredClone(rows.find(row => after(row) && update(row) === 'subagent_update'));
  grandchild.message.params.sessionId = 'child';
  grandchild.message.params.update.sessionId = 'grandchild';
  rows.splice(rows.findIndex(row => marker(row, 'child')), 0, grandchild);
  const result = await report(rows);
  assert.deepEqual(result.diagnostics.map(item => [item.sessionId, item.code]), [
    ['grandchild', 'REPLAY_MARKER_MISSING'],
  ]);
});

test('flags an update for a child that has not been announced on the new connection', async () => {
  const rows = parse('healthy');
  const childUpdate = rows.splice(rows.findIndex(row => after(row) && row.message?.params?.sessionId === 'child'), 1)[0];
  const announcement = rows.findIndex(row => after(row) && update(row) === 'subagent_update');
  rows.splice(announcement, 0, childUpdate);
  const result = await report(rows);
  assert.deepEqual(codes(result), ['UNANNOUNCED_SESSION_UPDATE']);
  assert.equal(result.resumes[0].resumeStatus, 'invalid');
});

test('allows an early update while an overlapping new session request is pending', async () => {
  const rows = parse('healthy');
  const unrelatedRequest = structuredClone(rows.find(row => row.message?.method === 'session/new'));
  unrelatedRequest.connection = 'after';
  unrelatedRequest.message.id = 99;
  const childUpdate = structuredClone(rows.find(row => after(row) && row.message?.params?.sessionId === 'child'));
  childUpdate.message.params.sessionId = 'newly-created';
  const anchor = rows.findIndex(row => after(row) && update(row) === 'subagent_update');
  rows.splice(anchor, 0, unrelatedRequest, childUpdate, {
    connection: 'after', from: 'agent', message: { jsonrpc: '2.0', id: 99, result: { sessionId: 'newly-created' } },
  });
  assert.deepEqual(codes(await report(rows)), []);
});

test('uses the child marker to determine when its live state may arrive', async () => {
  const rows = parse('healthy');
  const rootState = rows.find(row => after(row) && update(row) === 'state_update');
  const childState = structuredClone(rootState);
  childState.message.params.sessionId = 'child';
  const anchor = rows.findIndex(row => marker(row, 'child'));
  rows.splice(anchor + 1, 0, childState);
  assert.deepEqual(codes(await report(rows)), []);
  rows.splice(anchor + 1, 1);
  rows.splice(anchor, 0, childState);
  assert.deepEqual(codes(await report(rows)), ['STATE_BEFORE_MARKER']);
});

test('accepts a resume without replay and flags a marker in that path', async () => {
  const original = parse('healthy');
  const rows = original.filter(row => !after(row) || !update(row) || update(row) === 'state_update');
  const params = rows.find(row => row.message?.method === 'session/resume').message.params;
  delete params.replayFrom;
  const result = await report(rows);
  assert.deepEqual(codes(result), []);
  assert.equal(result.resumes[0].replayStatus, 'not-requested');
  rows.splice(rows.findIndex(row => after(row) && reply(row, 1)), 0, original.find(row => marker(row, 'root')));
  assert.deepEqual(codes(await report(rows)), ['UNEXPECTED_MARKER']);
});

test('flags a changed ID if replay proves the original acknowledged item was retained', async () => {
  const rows = parse('healthy');
  rows.find(row => after(row) && reply(row, 2)).message.result.messageId = 'wrong';
  assert.deepEqual(codes(await report(rows)), ['RETRY_CHANGED_MESSAGE']);
});

test('compares a key only within one session and checks changes in prompt content', async () => {
  const rows = parse('healthy');
  const params = rows.find(row => after(row) && row.message?.method === 'session/prompt').message.params;
  params.prompt[0].text = 'Different submission';
  assert.deepEqual(codes(await report(rows)), ['KEY_REUSED_WITH_DIFFERENT_PROMPT']);
  params.sessionId = 'another-root';
  assert.deepEqual(codes(await report(rows)), []);
});

test('leaves EOF without a resume response or disconnect unresolved', async () => {
  const rows = parse('truncated');
  const result = await report(rows.slice(0, -1));
  assert.equal(result.resumes[0].resumeStatus, 'trace-ended');
  assert.equal(result.resumes[0].replayStatus, 'unresolved');
});

test('reports malformed envelopes without echoing values from the trace', async () => {
  const result = await audit(['', '{private', '{"connection":"a","from":"wrong","message":{}}']);
  assert.deepEqual(codes(result), ['TRACE_JSON', 'TRACE_FRAME', 'TRACE_EMPTY']);
  assert.equal(result.diagnostics[0].line, 2);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('CLI emits JSON and uses distinct exit status for clean, protocol and input results', () => {
  const cliPath = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const run = (file, input) => spawnSync(process.execPath, [cliPath, 'check', file], { encoding: 'utf8', input });
  const clean = run(fileURLToPath(fixtureUrl('healthy')));
  const broken = run('-', fixture('broken'));
  const invalid = run('-', 'invalid');
  const missing = run('unknown-trace-for-test.jsonl');
  assert.equal(clean.status, 0);
  assert.equal(broken.status, 1);
  assert.equal(invalid.status, 2);
  assert.equal(missing.status, 2);
  assert.deepEqual(JSON.parse(broken.stdout).diagnostics.map(item => item.code), ['RETRY_CHANGED_MESSAGE', 'REPLAY_MARKER_MISSING']);
});
