import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { lintCard, PARTS } from './vendor/lib/core.js';
import { validateStage, stageSchema } from './stage-validation.js';
import { normalizeReviewCard, auditReview, buildPlan, buildPlatformExport, compareCards } from './vendor/lib/review.js';
import * as workflow from './workflow.js';
import { registerImages } from './images.js';
import { registerPlatform } from './platform.js';
import { withNativeOpening } from './fengyue-format.js';

const object = z.record(z.string(), z.unknown());
function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('卡片必须是 JSON 对象');
  return normalizeReviewCard(raw).card;
}
function result(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}
function safe(fn) {
  return async args => {
    try { return result(await fn(args)); }
    catch (e) { return { ...result({ error: e.message }), isError: true }; }
  };
}
export function makeMcpServer() {
  const server = new McpServer({ name: 'dsh-rp-card', version: '0.1.0' });
  registerImages(server);
  registerPlatform(server);
  const id = z.string().uuid();
  const part = z.enum(PARTS);
  server.registerTool('stage_schema', {
    description: '读取阶段字段规范。每次只提交所属字段。',
    inputSchema: { part }, annotations: { readOnlyHint: true }
  }, safe(({part}) => stageSchema(part)));
  server.registerTool('project_create', {
    description: '创建角色卡项目并在服务端保存。',
    inputSchema: { title: z.string().min(1).max(200) }
  }, safe(({title}) => workflow.createProject(title)));
  server.registerTool('project_status', {
    description: '读取项目阶段和确认状态。',
    inputSchema: { id }, annotations: { readOnlyHint: true }
  }, safe(({id}) => workflow.projectStatus(id)));
  server.registerTool('stage_deliver', {
    description: '提交当前阶段所属字段并校验。可先提交各阶段草稿，再一次展示并确认。修改阶段撤销后续确认。',
    inputSchema: { id, part, content: object }
  }, safe(({id, part, content}) => workflow.deliver(id, part, content)));
  server.registerTool('stage_approve', {
    description: '仅在用户明确确认该版本后调用，revision 使用提交返回的哈希。',
    inputSchema: { id, part, revision: z.string().length(64) }
  }, safe(({id, part, revision}) => workflow.approve(id, part, revision)));
  server.registerTool('stage_approve_bundle', {
    description: '用户审阅并明确同意所列阶段后，一次确认这些版本。revisions 为阶段名到提交哈希的映射。',
    inputSchema: { id, revisions: z.partialRecord(z.enum(PARTS), z.string().length(64)) }
  }, safe(({id, revisions}) => workflow.approveBundle(id, revisions)));
  server.registerTool('field_sources', {
    description: '查看组装字段所属阶段。', inputSchema: {}, annotations: { readOnlyHint: true }
  }, safe(() => workflow.fieldSources()));
  server.registerTool('project_assemble', {
    description: '组装所有已确认阶段为风月 v2 卡片。',
    inputSchema: { id }, annotations: { readOnlyHint: true }
  }, safe(({id}) => ({ card: workflow.assemble(id), fieldSources: workflow.fieldSources() })));
  server.registerTool('project_export', {
    description: '将已确认项目组装并保存为服务数据目录中的新 JSON 文件。',
    inputSchema: { id }
  }, safe(({id}) => workflow.exportProject(id)));
  server.registerTool('card_audit', {
    description: '审查风月角色卡 JSON，返回问题、相对体量和优化计划。体量不代表平台实际费用。',
    inputSchema: { card: object, memory_rounds: z.number().int().min(0).max(1000).optional() },
    annotations: { readOnlyHint: true }
  }, safe(({card, memory_rounds}) => {
    const normalized = normalize(card);
    const audit = auditReview(normalized, { memory_rounds });
    return { audit, plan: buildPlan(audit) };
  }));
  server.registerTool('card_validate', {
    description: '校验角色卡或指定阶段的内部格式。',
    inputSchema: { card: object, part: z.enum(PARTS).optional() },
    annotations: { readOnlyHint: true }
  }, safe(({card, part}) => ({ issues: part ? validateStage(part, card) : lintCard(normalize(card)) })));
  server.registerTool('card_compare', {
    description: '比较修改前后的角色卡，检查新增问题及体量变化。',
    inputSchema: { before: object, after: object },
    annotations: { readOnlyHint: true }
  }, safe(({before, after}) => compareCards(normalize(before), normalize(after))));
  server.registerTool('card_export', {
    description: '将卡片转换为风月 v2 JSON。返回内容供下载，导入平台前需自行备份。',
    inputSchema: { card: object },
    annotations: { readOnlyHint: true }
  }, safe(({card}) => {
    const normalized = normalize(card);
    const issues = lintCard(normalized, { requireMainPrompt: true });
    if (issues.some(i => i.severity === 'error')) return { issues, exported: false };
    return { exported: true, issues, card: withNativeOpening(buildPlatformExport(card, normalized).platform) };
  }));
  return server;
}

export function startHttp(port = 8787) {
  const token = process.env.RP_CARD_HTTP_TOKEN;
  if (!token || Buffer.byteLength(token) < 32) throw new Error('HTTP 模式需要至少 32 字节的 RP_CARD_HTTP_TOKEN');
  const expected = Buffer.from('Bearer ' + token);
  const http = createServer(async (req, res) => {
    if (req.url !== '/mcp') { res.writeHead(404).end(); return; }
    const host = req.headers.host || '';
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) { res.writeHead(403).end(); return; }
    const supplied = Buffer.from(req.headers.authorization || '');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.writeHead(401).end(); return;
    }
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      res.writeHead(403).end(); return;
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let size = 0;
    const chunks = [];
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const server = makeMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) res.writeHead(400).end('Invalid request');
    }
  });
  return http.listen(port, '127.0.0.1');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8787);
  startHttp(port);
  console.log('MCP listening on http://127.0.0.1:' + port + '/mcp');
}
