# dsh-rp-card MCP for Codex

上游发布触发、DSH 桥接派单和 Codex UI 本地安装见 [同步与插件安装](docs/同步与插件安装.md)。

## 阶段审核与开场

调用 stage_schema 获取各阶段字段。stage_deliver 仅接受该阶段所属字段。可连续提交 writing、profile、chat 草稿，自动校验后一次展示给用户。用户明确批准后调用 stage_approve_bundle，传入各阶段的 revision。也可使用 stage_approve 单独确认。修改上游后需重新提交下游。

writing 的 opening_mode 可选 direct、initializer、fallback。默认 direct，需要开场白。initializer 允许开场白为空，组装时检查档案页 HTML。fallback 需要兜底开场白及档案页。初始化页复制功能仍需查看页面确认。

内部字段 opening_statement 在风月导出适配层使用本次平台回导中观察到的 open_st 键。其他导入键的兼容性仍需平台验证。field_sources 返回字段归属，建议问题独立保留。

基于 dsh-rp-card 1.8.4（MIT）。项目提供本地 stdio MCP 服务、角色卡工作流、图像资源工具和风月电脑操作技能。原始许可位于 vendor/LICENSE。

## Windows 安装

安装 Node.js 22 或更新版本。在 PowerShell 中执行

    Set-Location -LiteralPath 'C:\path\to\dsh-rp-card-codex'
    npm.cmd ci

将 codex-config.example.toml 中的条目合并到用户的 Codex config.toml。已有同名条目时先核对。重新启动 Codex 后加载 MCP 服务。配置位置通常为用户目录下的 .codex/config.toml。使用其他安装路径时同步修改 args。

本项目的 .agents/skills/fengyue-platform 可在受信任的项目中使用。若在其他项目工作，可将该技能目录复制到目标项目的 .agents/skills 下。平台操作需要当前 Codex 会话具备浏览器或 Computer Use 工具及相应权限。

## 环境配置

从可信的本地环境或凭据管理工具向启动 Codex 的进程传入变量。不要将密钥写进聊天、配置示例或版本库。

| 变量 | 用途 |
|---|---|
| RP_CARD_DATA_DIR | 项目数据与导出目录的绝对路径 |
| RP_CARD_ASSET_DIR | 图像文件与资源记录目录的绝对路径 |
| RP_CARD_ALLOWED_DIRS | 允许读取卡片 JSON 的目录，Windows 用分号分隔。默认进程工作目录 |
| IMAGE_GEN_PROVIDER_API_KEY | Seedream 密钥 |
| RECRAFT_API_KEY | Recraft 密钥 |
| RP_CARD_IMAGE_HOSTS | 可信供应商图片下载域名，逗号分隔，填写精确主机名 |
| RP_CARD_ENABLE_PAID_IMAGES | 设置为 1 才启用付费生成 |

建议配置绝对数据路径。未设置时，数据目录取服务进程工作目录。图片下载只接受允许名单中的 HTTPS 主机，拒绝重定向，限制响应体大小。允许名单应由管理员根据供应商可信资料配置，避免允许内网地址或不可信主机。供应商域名或模型变更时需要更新配置。

生成前需由用户同意发送提示词及可能产生的费用，工具调用还需传 approved=true。该参数由调用方提供，服务端无法验证用户身份或确认过程。默认禁用付费生成。

## 工具

- project_create、project_status 创建和查看项目。
- stage_deliver 校验并提交阶段，stage_approve 确认指定内容哈希。顺序为 writing、profile、chat、可选 variables。修改上游后需重新提交并确认下游。
- project_assemble 返回组装结果，project_export 将已确认卡片写入数据目录的新 JSON 文件。
- card_audit、card_validate、card_compare、card_export 提供卡片审查、校验、比较及格式转换。
- image_status、image_plan、image_generate、image_validate_svg 提供图像规划与生成。位图使用 Seedream，矢量图使用 Recraft。
- image_list、image_set_url、image_embed 管理本地资源记录、回填 HTTPS 地址及生成 HTML。记录 URL 不代表平台已验证该图片。
- platform_prepare 校验指定文件与站点地址。platform_compare 比较两个 JSON 的规范化核心字段，并返回完整 JSON 指纹是否一致。核心字段匹配不代表全部平台设置一致。

阶段 JSON 字段参考 docs 和 stage-validation.js。旧项目缺少依赖版本时需要重新提交阶段。并发更新使用锁文件。进程异常退出可能留下 .lock，确认没有进程操作该项目后再手动清理锁文件。

## 风月操作

使用 fengyue-platform 技能，通过当前会话的电脑或浏览器工具操作登录、图库上传、导入、保存与刷新核对。用户自行完成密码、验证码和身份验证。上传和保存需要明确授权。默认不发布。工具能力不足时由用户手动接手。平台页面变化时依据实际界面判断。

## 可选 HTTP

Codex 推荐使用 stdio。确需本机 HTTP 时，先在进程环境中设置随机且至少 32 字节的 RP_CARD_HTTP_TOKEN，再执行

    npm.cmd run http

服务仅监听 127.0.0.1:8787。请求 /mcp 时携带 Authorization Bearer 令牌。PORT 可修改端口。不要直接暴露至公网。多用户或远程部署需要额外的身份认证、授权、限流和审计。

## 验证与限制

可运行 npm.cmd test 执行本地测试。测试包含回环 HTTP 和 stdio 握手，不调用付费供应商。真实图像生成、平台登录、上传及保存需另外验证。

SVG 使用保守的元素和属性白名单，含样式、外链或不支持结构的供应商输出可能被拒绝。当前服务面向单用户本地使用。服务无法独立证明人工确认，需 Codex 遵循技能流程。
