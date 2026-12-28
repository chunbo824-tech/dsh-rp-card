// 由 tests/helpers/host-runtime.mjs 用当前 DSH 宿主自带的 Electron/Node 启动。
// 直接导入宿主安装里的 Cordis 与真实服务实现（不在 npm 全局旧版 dsh 里找）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PREFIX = '__DSH_CHILD_RESULT__';
const mode = process.argv[2] || 'smoke';
const installDir = process.env.DSH_INSTALL_DIR;
assert.ok(installDir, '缺少 DSH_INSTALL_DIR');
const scope = path.join(installDir, '..', '..', '@deepseek-ai');
const pluginEntry = fileURLToPath(new URL('../../index.js', import.meta.url));
const pluginManifest = fileURLToPath(new URL('../../package.json', import.meta.url));

const EXPECTED_TOOLS = [
  'card_avatar', 'card_build', 'card_evaluate', 'card_library', 'card_platform',
  'card_review', 'image_asset', 'local_test', 'trigger_check',
].sort();
const EXPECTED_COMMANDS = ['card-build', 'card-review'].sort();
const EXPECTED_REGISTERED = [
  ...EXPECTED_TOOLS.map((name) => `tool:${name}`),
  ...EXPECTED_COMMANDS.map((name) => `command:${name}`),
  'prompt:rp-card-workflow',
].sort();
// 版本边界：0.3.0-rc.3 及更早、0.5.0-0 及以后（含 0.5.0 预发布）拒绝；0.3.x 与 0.4.x 放行。
const BOUNDARY_CASES = [
  ['0.3.0-rc.3', false],
  ['0.3.0-rc.4', true],
  ['0.3.0-rc.5', true],
  ['0.3.0-rc.6', true],
  ['0.3.0-rc.10', true],
  ['0.3.0', true],
  ['0.3.1-alpha.1', true],
  ['0.3.99', true],
  ['0.4.0-alpha.1', true],
  ['0.4.0-rc.1', true],
  ['0.4.0', true],
  ['0.4.9', true],
  ['0.5.0-alpha.1', false],
  ['0.5.0-rc.1', false],
  ['0.5.0', false],
  ['1.0.0', false],
];

const load = (pkg, entry = 'lib/index.js') => import(pathToFileURL(path.join(scope, pkg, entry)).href);
const tick = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const readVersion = (pkgDir) => JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;

function captureLogs(ctx) {
  const logs = [];
  ctx.logger.exporter({
    // LoggerLevel：ERROR=0、WARN=1、INFO=2、DEBUG=3；默认 3 才能捕获全部级别。
    levels: { default: 3 },
    export: (message) => {
      const text = (message.args || []).map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.message === 'string') return item.message;
        return String(item);
      }).join(' ');
      logs.push({ type: message.type, name: message.name, text });
    },
  });
  return logs;
}

async function loadPlugin() {
  const mod = await import(pathToFileURL(pluginEntry).href);
  assert.equal(typeof mod.apply, 'function', 'index.js 必须导出 apply(ctx)');
  return mod;
}

async function smoke() {
  const { Context } = await load('cordis');
  const { SystemPrompt } = await load('dsh-system-prompt');
  const { ToolsService } = await load('dsh-tools');
  const { CommandRuntime } = await load('dsh-commands');
  const nativeRegistry = await load('dsh-tool-registry-native');
  const appBoot = await load('dsh-app-boot');
  const plugin = await loadPlugin();

  // 用宿主真实的兼容性判定函数核对 package.json 的 engines.dsh。
  const manifest = JSON.parse(fs.readFileSync(pluginManifest, 'utf8'));
  assert.equal(typeof manifest.engines?.dsh, 'string', 'package.json 必须声明 engines.dsh');
  assert.ok(manifest.engines.dsh.trim().length > 0, 'engines.dsh 不能为空');
  const runtimeVersion = appBoot.getDshRuntimeVersion();
  const refused = appBoot.evaluatePluginCompatibility(manifest, {}, runtimeVersion);
  assert.equal(refused, undefined, `当前宿主 ${runtimeVersion} 拒绝插件声明的 DSH 版本要求：${JSON.stringify(refused)}`);
  const bounds = [];
  for (const [candidate, shouldAllow] of BOUNDARY_CASES) {
    const issue = appBoot.evaluatePluginCompatibility(manifest, {}, candidate);
    const allowed = issue === undefined;
    assert.equal(allowed, shouldAllow, `版本边界不符：${candidate} 应${shouldAllow ? '放行' : '拒绝'}，实际${allowed ? '放行' : '拒绝'}（${JSON.stringify(issue)}）`);
    bounds.push(`${candidate}:${allowed ? 'allow' : 'refuse'}`);
  }

  const ctx = new Context();
  const logs = captureLogs(ctx);
  // SystemPrompt 初始化需要 sessionProjections.register；这里只替换该依赖，其余全部用宿主真实服务。
  ctx.provide('sessionProjections', { register: async () => ({ dispose() {} }) });
  await ctx.plugin(SystemPrompt, {});
  await ctx.plugin(ToolsService, {});
  await ctx.plugin(CommandRuntime, {});
  await ctx.plugin(nativeRegistry, {});

  const fiber = ctx.plugin({ name: 'dsh-rp-card-smoke', apply: plugin.apply, inject: plugin.inject ?? [] }, {});
  await fiber;
  await tick(40);

  const toolsService = ctx.get('tools');
  const commandsService = ctx.get('commands');
  const promptsService = ctx.get('systemPrompt');
  const toolDefinitions = toolsService.getAll();
  const tools = toolDefinitions.map((tool) => tool.name).sort();
  assert.deepEqual(tools, EXPECTED_TOOLS, '真实 tools 服务里注册的工具清单不符');
  for (const tool of toolDefinitions) {
    assert.equal(typeof tool.output?.render, 'function', `工具 ${tool.name} 缺少 output.render`);
    assert.ok(tool.output?.schema && typeof tool.output.schema === 'object', `工具 ${tool.name} 缺少 output.schema`);
  }
  const commands = EXPECTED_COMMANDS.filter((name) => commandsService.find(undefined, name));
  assert.deepEqual(commands, EXPECTED_COMMANDS, '真实 commands 服务里找不到注册的命令');
  assert.equal(commandsService.find(undefined, 'card.build'), undefined, '带点号的非法命令名不应存在');
  const promptSections = (await promptsService.assemble({})).sections.map((section) => section.name);
  assert.ok(promptSections.includes('rp-card-workflow'), '真实 systemPrompt 里未找到 rp-card-workflow 段');

  const badLogs = logs.filter((item) => item.type === 'warn' || item.type === 'error');
  assert.deepEqual(badLogs, [], '真实宿主加载插件时不应出现警告或错误日志');

  await fiber.dispose();
  await tick(40);
  assert.deepEqual(toolsService.getAll().map((tool) => tool.name), [], '卸载后工具应全部移除');
  assert.equal(commandsService.find(undefined, 'card-build'), undefined, '卸载后命令应移除');
  assert.equal(commandsService.find(undefined, 'card-review'), undefined, '卸载后命令应移除');
  const sectionsAfterDispose = (await promptsService.assemble({})).sections.map((section) => section.name);
  assert.ok(!sectionsAfterDispose.includes('rp-card-workflow'), '卸载后系统提示词段应移除');

  return {
    dshVersion: runtimeVersion,
    cordisVersion: readVersion(path.join(scope, 'cordis')),
    enginesDsh: manifest.engines.dsh,
    tools,
    commands,
    promptSections,
    warnings: [],
    bounds,
  };
}

async function timing() {
  const { Context } = await load('cordis');
  const plugin = await loadPlugin();
  const ctx = new Context();
  const logs = captureLogs(ctx);
  const registered = [];

  const fiber = ctx.plugin({ name: 'dsh-rp-card-timing', apply: plugin.apply, inject: plugin.inject ?? [] }, {});
  await tick(50);
  assert.deepEqual(registered, [], '服务尚未提供时不应注册任何东西');
  for (const name of ['commands', 'tools', 'systemPrompt']) {
    const notices = logs.filter((item) => item.type === 'info' && item.text.includes(`"${name}"`));
    assert.equal(notices.length, 1, `等待服务 ${name} 应只提示一次`);
    assert.ok(notices[0].text.includes('尚未就绪'), `等待服务 ${name} 的日志措辞不符`);
  }

  ctx.provide('commands', { register: (definition) => { registered.push(`command:${definition.name}`); return () => {}; } });
  ctx.provide('tools', { register: (definition) => { registered.push(`tool:${definition.name}`); return () => {}; } });
  ctx.provide('systemPrompt', { section: (section) => { registered.push(`prompt:${section.name}`); return () => {}; } });
  await tick(90);
  assert.deepEqual([...registered].sort(), EXPECTED_REGISTERED, '服务就绪后应完成全部注册');
  await fiber.dispose();

  return {
    registered: [...registered].sort(),
    waitingNotices: logs.filter((item) => item.type === 'info').map((item) => item.text),
  };
}

async function failure() {
  const { Context } = await load('cordis');
  const plugin = await loadPlugin();
  const ctx = new Context();
  const logs = captureLogs(ctx);
  const registered = [];
  let toolCalls = 0;

  ctx.provide('commands', { register: (definition) => { registered.push(`command:${definition.name}`); return () => {}; } });
  ctx.provide('systemPrompt', { section: (section) => { registered.push(`prompt:${section.name}`); return () => {}; } });
  ctx.provide('tools', {
    register: (definition) => {
      toolCalls += 1;
      if (definition.name === 'card_build') throw new Error('模拟 tools.register 契约失败');
      registered.push(`tool:${definition.name}`);
      return () => {};
    },
  });

  const fiber = ctx.plugin({ name: 'dsh-rp-card-failure', apply: plugin.apply, inject: plugin.inject ?? [] }, {});
  await fiber;
  await tick(50);

  const expected = EXPECTED_REGISTERED.filter((item) => item !== 'tool:card_build');
  assert.deepEqual([...registered].sort(), expected, '单个工具注册失败不应阻断其余工具与命令、提示词注册');
  assert.equal(toolCalls, EXPECTED_TOOLS.length, '所有工具注册都应被尝试');
  const warnings = logs.filter((item) => item.type === 'warn' || item.type === 'error');
  assert.equal(warnings.length, 1, '注册失败应只写一条警告日志');
  assert.ok(warnings[0].text.includes('"tools"'), '警告应点名失败的服务');
  assert.ok(warnings[0].text.includes('注册失败'), '警告应说明注册失败');
  assert.ok(warnings[0].text.includes('模拟 tools.register 契约失败'), '警告应包含原始错误信息');
  await fiber.dispose();

  return { registered: [...registered].sort(), toolCalls, warnings: warnings.map((item) => item.text) };
}

const handlers = { smoke, timing, failure };

try {
  const handler = handlers[mode];
  if (!handler) throw new Error(`未知的宿主子脚本模式：${mode}`);
  const result = await handler();
  console.log(PREFIX + JSON.stringify({ ok: true, mode, ...result }));
} catch (error) {
  console.error(error && error.stack ? error.stack : String(error));
  process.exitCode = 1;
}
