import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { makeMcpServer, startHttp } from './server.js';
import { normalizeSite, cardSummary } from './platform.js';

process.env.RP_CARD_HTTP_TOKEN = 'local-test-token-at-least-32-bytes-long';
const authorization = 'Bearer ' + process.env.RP_CARD_HTTP_TOKEN;
test('platform preparation summaries', () => {
  assert.equal(normalizeSite('https://fengyue.ai/zh/apps'), 'https://fengyue.ai');
  assert.throws(() => normalizeSite('https://user:pass@example.org'));
  const a = cardSummary({ name: 'Test', pre_prompt: 'Rules', lore_bk: [] });
  const b = cardSummary({ name: 'Test', pre_prompt: 'Changed', lore_bk: [] });
  assert.notEqual(a.fields.ppt.hash, b.fields.ppt.hash);
});

test('MCP tools audit, validate and export', async () => {
  const server = makeMcpServer();
  const client = new Client({ name: 'test', version: '1' });
  const [a,b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const tools = await client.listTools();
    assert(tools.tools.some(t => t.name === 'stage_approve'));
    const audit = await client.callTool({ name: 'card_audit', arguments: { card: { name: 'Test', pre_prompt: 'Test rules' } } });
    assert(!audit.isError, audit.content[0].text);
    assert(JSON.parse(audit.content[0].text).plan);
    const validation = await client.callTool({ name: 'card_validate', arguments: { card: { name: 'Test' } } });
    assert(!validation.isError);
    const exported = await client.callTool({ name: 'card_export', arguments: { card: { name: 'Test', pre_prompt: 'Test rules' } } });
    assert(!exported.isError, exported.content[0].text);
    assert(JSON.parse(exported.content[0].text).card);
  } finally { await client.close(); await server.close(); }
});

test('HTTP rejects foreign origins', async () => {
  const http = startHttp(0);
  await new Promise(r => http.listening ? r() : http.once('listening', r));
  try {
    const response = await fetch('http://127.0.0.1:' + http.address().port + '/mcp', {
      method: 'POST', headers: { origin: 'https://example.org', authorization }, body: '{}'
    });
    assert.equal(response.status, 403);
  } finally { await new Promise(r => http.close(r)); }
});

test('HTTP MCP handshake and tool call', async () => {
  const http = startHttp(0);
  await new Promise(r => http.listening ? r() : http.once('listening', r));
  const client = new Client({ name: 'http-test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + http.address().port + '/mcp'), {
      requestInit: { headers: { authorization } }
    }));
    const tools = await client.listTools();
    assert(tools.tools.some(t => t.name === 'card_audit'));
    const result = await client.callTool({ name: 'card_validate', arguments: { card: { name: 'Test' } } });
    assert(!result.isError);
  } finally {
    await client.close();
    await new Promise(r => http.close(r));
  }
});

test('image tools do not call paid providers without approval', async () => {
  const server = makeMcpServer();
  const client = new Client({ name: 'image-test', version: '1' });
  const [a,b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const status = await client.callTool({ name: 'image_status', arguments: {} });
    assert.equal(typeof JSON.parse(status.content[0].text).seedream, 'boolean');
    const denied = await client.callTool({ name: 'image_generate', arguments: { type: 'icon_svg', prompt: 'A simple star' } });
    assert(denied.isError);
    const svg = await client.callTool({ name: 'image_validate_svg', arguments: { svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="3"/></svg>' } });
    assert.equal(JSON.parse(svg.content[0].text).errors.length, 0);
  } finally { await client.close(); await server.close(); }
});

test('Codex stdio entry point', async () => {
  const client = new Client({ name: 'codex-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['stdio.js'] }));
  try {
    const tools = await client.listTools();
    assert(tools.tools.some(t => t.name === 'image_generate'));
    assert(tools.tools.some(t => t.name === 'project_create'));
  } finally { await client.close(); }
});
