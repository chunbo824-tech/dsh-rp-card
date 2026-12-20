import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const market = path.join(root, '.sync', 'local-marketplace');
const plugin = path.join(market, 'plugins', 'dsh-rp-card');
const json = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
json(path.join(plugin, '.codex-plugin', 'plugin.json'), {
  name: 'dsh-rp-card', version, description: '风月角色卡工作流与校验工具',
  skills: './skills/', mcpServers: './.mcp.json',
  interface: { displayName: 'DSH RP Card', shortDescription: '风月角色卡工作流与校验',
    longDescription: '本地角色卡阶段审核、导出和图像资源工具。', developerName: 'Local',
    category: 'Productivity', capabilities: ['Read', 'Write'] }
});
// Local installation uses the existing service and its dependencies.
json(path.join(plugin, '.mcp.json'), {
  mcpServers: { dsh_rp_card: { command: 'node', args: [path.join(root, 'stdio.js')],
    env: { RP_CARD_ALLOWED_DIRS: root, RP_CARD_DATA_DIR: path.join(root, 'data'),
      RP_CARD_ASSET_DIR: path.join(root, 'image-assets') } } }
});
fs.cpSync(path.join(root, '.agents', 'skills', 'fengyue-platform'),
  path.join(plugin, 'skills', 'fengyue-platform'), { recursive: true });
json(path.join(market, '.agents', 'plugins', 'marketplace.json'), {
  name: 'dsh-local', interface: { displayName: 'DSH Local' },
  plugins: [{ name: 'dsh-rp-card', source: { source: 'local', path: './plugins/dsh-rp-card' },
    policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }]
});
console.log('本地市场目录', market);
console.log('登记命令', 'codex plugin marketplace add "' + market + '"');
