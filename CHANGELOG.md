# 更新记录

## 1.8.7

适配 DSH 0.4.x：核对 0.3.0-rc.5 → 0.4.0-rc.1 的升级说明并在真实 0.4.0-rc.1 宿主验证宿主侧接口实际兼容，更新版本边界，未改动宿主接口调用代码。

- 兼容性核对：当前运行宿主为 `0.4.0-rc.1`（Cordis `4.3.0`）。升级说明中涉及插件所用接口的条目为 `remote.credentials` → `remote:credentials` 的 Cordis 关联服务键名迁移；0.4.0-rc.1 仍对旧点号键名提供静默规范化兼容，客户端保持 `['slots', 'remote', 'remote.credentials']` 以同时兼容仍在下界内的 0.3.x 宿主（0.3.x 的 Cordis 4.2.1 不识别冒号键名）。`ctx.agentLoop.create()` 迁移项不适用（插件未调用）；`ctx.agents.currentInitiator()` 与 `workingDirectory.get()/ensure()` 经源码核对仍在；`tools.register()/guard()`、`commands.register()`、`systemPrompt.section()` 与工具视图/设置页 slot 经真实宿主冒烟和运行态检查验证可用。
- 版本边界：`engines.dsh` 由 `>=0.3.0-rc.4 <0.4.0-0` 更新为 `>=0.3.0-rc.4 <0.5.0-0`：继续放行已核对的 0.3.x，新增放行 0.4.x 全部预发布、正式与补丁版本，仍拒绝 0.5.0 及以上（含预发布）以及 0.3.0-rc.3 及更早版本。边界用例由真实宿主 `evaluatePluginCompatibility` 锁定。
- 验证：在 `0.4.0-rc.1` 真实宿主服务（`SystemPrompt`、`ToolsService`、`CommandRuntime`、原生工具注册表）中加载插件，9 个工具、2 个命令与 `rp-card-workflow` 提示词段注册成功、无警告日志、卸载后全部清理；全量 63 个测试文件 / 247 项通过，`npm run preflight:host` 组合预检通过。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.6`。

## 1.8.6

加强 DSH 宿主兼容性防护：用精确的版本区间让不兼容宿主提前拦截，同时让插件在局部 API 缺失或注册失败时只停用对应能力，不再拖垮整个插件；新增真实宿主冒烟测试与发布前组合预检。

- 宿主版本门控：`package.json` 新增 `engines.dsh: ">=0.3.0-rc.4 <0.4.0-0"`。下界包含已核对兼容的 `0.3.0-rc.4`（与当前 `0.3.0-rc.5` 上插件使用的宿主接口实现一致），上界排除 `0.4.0` 的全部预发布与正式版；当前宿主是 `0.3.0-rc.5`，不再无版本限制地放行任意 DSH 版本。
- 局部失败隔离：`index.js` 的 `bindService` 改为按服务动态注册；某服务尚未就绪时记录一次 info 日志并延迟注册，某项能力注册失败时写宿主 warning 日志、只停用该项，其余工具、命令与系统提示词继续注册；日志不可用不影响插件加载。
- 真实宿主冒烟测试：新增 `tests/host-smoke.test.mjs`、`tests/helpers/host-runtime.mjs` 与 `tests/fixtures/host-child.mjs`，使用当前 DSH Desktop 自带的 Electron/Cordis 及真实 `SystemPrompt`、`ToolsService`、`CommandRuntime`、原生工具注册表加载插件，验证版本门控放行、9 个工具、2 个命令、`rp-card-workflow` 提示词段注册、无警告日志，以及卸载后全部清理；并用宿主真实 `evaluatePluginCompatibility` 锁定版本上下界。
- 注入时序测试改用当前宿主 Cordis：重写 `tests/inject.test.mjs`，不再读取 npm 全局旧版 `dsh 0.1.7-rc.2` 的 Cordis，也不再静默跳过（找不到当前宿主时在测试结果中明确 `skipped`）；覆盖“插件先于服务加载”和“单个工具注册失败不阻断其余能力并记录一条警告”两种场景。
- 发布前组合预检：新增 `scripts/host-preflight.mjs` 与 `npm run preflight:host`。DSH CLI 拒绝直接对 Electron 托管的 `desktop` profile 运行 `--dump-config`，因此脚本在临时 `DSH_HOME` 下创建只启用 `dsh-rp-card` 的沙箱 profile 执行预检，验证 `engines.dsh` 未被拒绝、`cordis.patch.yml` 命中 `rp-card` 行、无未命中 patch 告警；脚本已加入 `files` 随包分发。
- 测试与打包：新增/更新测试后共 63 个测试文件、247 项全量通过；`npm pack --dry-run` 共 68 个文件且包含预检脚本。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.5`。

## 1.8.5

修复开场白导入导出字段，新增 Seedream 模型可选，并加强流程状态、异常输入与供应商网络请求的保护。

- 开场白字段实测修正：平台「对话开场白」的正文保存在数组字段（`sq` / `suggest_q` / `sug_q` 等随机别名），`opening_statement` 等单值键是「选择一段开场白」按钮文案。插件内部仍以单个 `opening_statement` 字符串承载作者写的开场白，导出时改为写入 `sq` 数组并保留选择按钮占位文案。写入卡导入、上传卡读入与补丁、源格式导出、对账和字段库同步更新；原生导出件四组随机别名均可读正文，旧插件导出件仍可兼容读入并迁回正文数组，平台回导后已丢失正文的件不再把按钮文案误判为开场白。同步修订 `docs/1-写卡提示词.txt`、`docs/supplements/平台键名对照.md` 与 README。
- Seedream 生图模型可选：新增 `lib/seedream-models.js`，统一维护火山方舟图片生成的 Doubao-Seedream-5.5、5.0-pro、5.0-flash（默认，保持原行为）、4.0 四个模型及各自请求默认参数。设置页新增「生图模型」下拉框，`image_asset` 的 `setup` / `generate` 支持 `seedream_model`，模型选择存入凭据文件 `RP_CARD_SEEDREAM_MODEL` 并可用同名环境变量覆盖；未指定尺寸时使用所选模型官方示例默认值 `2K`，资源清单记录实际模型与尺寸；README、SECURITY 与工具说明同步更新。模型需在火山方舟控制台已开通，调用失败仍原样上报给用户，不自动切换供应商或模型。
- 流程状态防旧产物复用：交付时记录上游内容摘要；重新交付、上游失败或文件被改动后，基于旧上游的下游待验证产物也会失效，不能直接 PASS；PASS 与组装前再次核验上游摘要。升级前没有交付快照的旧状态保持兼容。
- 异常输入不再中断校验：阶段 JSON 的 `ext` 缺失或为 `null`、`wb` 非数组或含非对象条目时，`lintStageJson` 返回对应 `STAGE` 诊断，不再抛 `TypeError`。
- 网络与本地测试服务加固：Seedream、Recraft 的接口响应限制 1 MB，下载图片限制 20 MB，流式读取提前拦截超限；供应商返回的图片地址及每次重定向目标只接受 HTTPS，拒绝带用户名密码的地址；接口请求不跟随重定向，图片下载最多两次重定向且每一跳重新校验；本地测试页只接受回环 Host，带 `Origin` 时必须同源。
- 新增测试 `tests/dependency-staleness.test.mjs`、`tests/input-guards.test.mjs`、`tests/network-limits.test.mjs`、`tests/opening-field-regression.test.mjs`、`tests/seedream-models.test.mjs` 及开场白回归夹具，并同步既有断言；共 62 个测试文件、244 项全量通过。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.4`。

## 1.8.4

新增「平台导入与保存」「创作图库图像上传」规范与常用网址一次性设置：把成品导入风月高级创作并真正落盘，不再把“导入完成”当成“已保存”；把本地生图上传到创作图库并复制长期 URL 回填 HTML。

- 新增 `docs/9-平台导入与保存.txt`：常用网址首次确认、之后复用；浏览器实测可达与登录；高级创作配置页「更多 → 导入json文件」的完整流程；导入只填编辑器，等待片刻再点「保存」，更新日志默认留空并确认；以平台出现「成功」为准，随后刷新并对照本次文件重新读取验证；保存失败最多重试两次，仍失败立即停下并报告用户；保存不等于发布。验收只按本次文件真实字段、分组与条目数，不写死任何测试卡的分类名或条数。明确「导入与保存可代办，平台实测与 PASS 不代办」。
- 新增 `card_platform` 工具（`status` / `set_url` / `reset`）：默认 `https://fengyue.ai`，未确认时由 agent 首次询问用户；只接受 http/https 并归一为根地址，不改写 `www`，不抓取地址发布页、不自动换域名；只校验格式并持久化到 `~/.dsh/rp-card-platform.json`（测试可用 `RP_CARD_DSH_DIR` 隔离），可达性与登录由 Chrome 实测。
- 系统提示词新增「平台导入与保存」触发段与规范路径，注入只问一次网址、导入/保存/发布边界、成功后刷新验证、失败重试上限与测试卡内容不得泛化的约束。
- 发包前措辞复核：清除「交付后停止等待人工平台验证」「请导入本部分文件到平台测试」「平台实测由玩家执行，助手不操作」等旧口径；流程摘要、交付提示、通过 PASS 后的分支、导出说明、组装报告、上传卡优化报告、README、界面文案与触发表参考规则统一改为：用户可自行导入保存，也可在明确要求时由助手按规范代办导入、保存与刷新核对；PASS 与实际试玩、正则/触发/变量等运行时效果仍由用户在平台确认，助手不代替判有效、不代用户调用 `pass`。
- 新增 `docs/10-创作图库图像上传.txt`：用户明确要求代办时才操作；从「我的作品」页右上「导入配置 → 创作图库 → 上传图片」选本地图片，在「编辑」确认框保持默认命名/分组并点「确认」，等待平台明确提示「上传成功 (N 张图片)」、图库容量增加且新图出现。上传后的三个悬浮按钮只在真实鼠标悬浮时出现：左＝复制 URL、中＝编辑、右＝删除；必须开启系统级鼠标输入（`systemInput:true`、`useSystemInput:true`），窗口消息模拟鼠标不会触发悬浮（`hoverRoute:"window-message"`、`systemPointerMoved:false`），禁止键盘/Tab 猜测或盲点；系统输入未开启或报 `FOREGROUND_REQUIRED` 时停下请用户开启或手动完成。点击左侧复制后以平台提示「已复制图片URL地址」和剪贴板实际 `http(s)` 内容为准；实测得到的是图片 CDN 地址（`catai.wiki`，HTTP 200 / `image/png`），不按文件名猜 URL、不因不是风月主域而拒绝。取得 URL 后按 `image_asset set_url → embed` 回填，上传成功不等于平台内渲染已验收。
- 系统提示词新增「创作图库图像上传」触发段与规范路径；`image_asset` 工具说明、`planAsset` 步骤/备注、生成/嵌入提示词与 `docs/2-档案页.txt` 同步改为：可提醒用户自行上传，也可在用户明确要求时由助手按规范代办；仍保留供应商临时 URL 不得写入交付 HTML、取得长期 URL 后才能 `embed`、平台内显示仍需用户实际查看确认的边界。README 与 SECURITY 补全平台网址配置位置及「用户明确发起后由原生电脑操作在已登录 Chrome 中访问确认网址」的上传/保存说明。
- 新增 `tests/platform-import.test.mjs`（19 项）与 `tests/gallery-upload.test.mjs`（8 项）；全量测试 223 项。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.3`。

## 1.8.3

新增「3D 资产：检索开源项目 / 本地建模」规范与系统提示词触发段：玩家需要 3D 模型/道具时先二选一；本地建模先读本机配置（Windows 优先），在配置达标且用户明确同意后部署建模工具（默认推荐 Sculta，也允许 Blender 等其他工具），并完成校验与交付衔接。

- 新增 `docs/8-本地建模与开源检索.txt`：触发与二选一提问；检索开源项目（现成 3D 模型/资产）的许可证、来源与校验规则；本地建模的只读配置检查（Windows 优先、Sculta 不需 GPU）、安装同意与 Windows 安装路线（npm/WASM、官方 release zip + SHA-256、不默认执行远程脚本、不改 PATH、不打包 GPL 工具）；Sculta 硬表面/CAD 能力边界（不适合人物/有机雕塑）；建模校验闭环与 GLB/PNG/SVG 交付衔接。
- 系统提示词新增「3D 资产：检索开源项目 / 本地建模（用户需要 3D 模型、3D 道具，或说建模／找开源模型时触发）」段：不塞进 `card_build` 四部分流程、不新增工具；用 `ask_user_question` 二选一；本地分支先读本机配置、征得用户明确同意后安装；默认推荐 Sculta（固定已验证版本 0.4.7），允许玩家已有/指定的其他工具；模型输出衔接外链托管/图像资源流程。
- 新增测试 `tests/local-modeling.test.mjs`；测试 196 项。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.2`。

## 1.8.2

新增「外链托管」规范与系统提示词触发段：3D／大动画／超大 HTML／上传超时时，先向玩家解释功能与操作，再按步骤引导注册/上传 Netlify（或用户已有可用静态托管），并完成跨域、加载与降级验收。

- 新增 `docs/7-外链托管.txt`：适用场景与托管选择、Netlify 注册与上传标准步骤、目录与一次上传原则、硬要求（HTTPS、`Access-Control-Allow-Origin: *`、`_headers`、资源压缩/预加载/并行加载/超时、失败占位与内嵌脚本备选）、验收清单、常见故障、版权与安全。
- 系统提示词新增「外链托管（3D／大动画／超大 HTML／上传超时／静态托管时触发）」段：先读规范；用大白话解释“平台里只放很小的 HTML + 外部静态站点”；默认 Netlify 并引导注册、拖文件夹上传、拿站点地址；平台 HTML 与托管资源分开、一次上传一个成品文件夹；不替用户注册账号、不索要密码或 API Key；用户上传后先验证地址与跨域头再回填平台 HTML；不得把本地或跨域模拟说成“平台已验证”；平台拦外链脚本时保留内嵌脚本备选。
- 新增测试 `tests/external-hosting.test.mjs`；测试 195 项。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.1`。

## 1.8.1

MOD 写作补两条实测规则：状态栏新增内容的样式询问与取原码路径；他人主卡先拿最近三次对话作参考。

- 规范补全（`docs/6-MOD写作规范.txt`）：
  - 新增「共用：MOD 在状态栏新增内容时」：MOD 让状态栏多出字段／行／小节时，先问玩家要不要为新内容做状态栏美化；自己的卡把样式写进主卡 `built_in_css` 并重新 PASS 对应部分，他人的卡写 `custom_css` 增量。
  - 写入平台 CSS 注入实测（2026-12-08）：卡内样式注入 `<style id="installedBuiltInCss_css">`；MOD 的 `custom_css` 注入 `<style id="modCustomCss_0_css">`，整段排在卡内样式之后；两边都由平台给每条选择器自动加 `#installedBuiltInCss` 前缀。因此不要自己再写这层 id（会双重作用域而整条失效），覆盖卡内规则只需同特异性 + 同 `!important`。§2.4、§六、§八 同步，§九 移除对应的未验证项。
  - 取原卡样式原文只复制 `<style id="installedBuiltInCss_css">` 里的文本，不复制正文 DOM。
  - 他人主卡：先建议玩家复制最近三次完整无截断的对话（含玩家输入与 AI 输出）作为参考，用来看清实际输出格式、状态栏字段与行文节奏。
- 测试 194 项（新增 3 条断言，锁住两个样式节点 id 与「不要自己再写这层 id」）。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.8.0`。

## 1.8.0

新增 MOD 写作支持（外置模块），并修复正式版 Release 正文。

- MOD 写作（规范随插件分发：`docs/6-MOD写作规范.txt`）：
  - 系统提示词新增触发段：用户提到「mod 写作 / 模组写作 / 写个 mod」时进入，不走 card_build 四部分流程，先读规范；
  - 第一步用 `ask_user_question` 硬 UI 两问：① 平台 MOD / 主卡内；② 主卡是自己的 / 他人的。已明确回答的问题不再重复问；
  - 规范内容：23 键「全局配置」文件形状（平台入口是「自定义配置」）；平台事实权威表；能力边界与读写边界（不能改变量面板，可挂主卡状态栏固定字符串做 AI 侧触发）；主卡优先、同名 key 均加载、多 MOD 未验证；校验（子串拆词比对、CSS 条件检查、导出件基准）；交付要求（保留原始 23 键文件、唯一入口、导出件不可再导入）；
  - 写作要求沿用 `docs/1-写卡提示词.txt` 模块四（条目类型、预算、触发词工程），MOD 只加平台差异；不提供内容实例。
- 修复：正式版 Release 正文也取 CHANGELOG 对应版本小节（此前只对预发布版生效，正式版退化成对比链接）。
- 测试 194 项。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15`。

## 1.7.15

正式版：内容继承 `1.7.15-beta.6`，移除自动化模式的切换功能。

- 内容同 `1.7.15-beta.6`：世界书 14 类与两层预算、人工修改对账（reconcile / baseline / restore）、上传卡评估的玩家原文保护、卡资料任务工具守卫（opt-in）等。
- 移除模式切换：
  - 删除 `card_build` 的 `mode` 动作与 `mode` 参数、`/card-build mode` 命令、对话输入栏的模式按钮、`state.automationMode` 与 `status` 输出里的 `automationMode` / `automationLabel`。
  - 删除 `deliver` 的 auto 分支与「auto 允许已交付待验证作为前置」的例外；`missingPrerequisites` 一律要求前序部分真实 PASS。
- 保留三种推进方式的定义与执行规则：全自动 / 半自动 / 手动仍写在提示词里，改为由用户一句话指定（未指定按半自动），不再持久化、不提供切换入口；三种方式都只决定「问与停」，不放宽工具权限、审批与校验，进入下一部分前都需要该部分的真实 PASS。
- 测试总数 194。
- 风险：旧作品目录的 `state.json` 里若残留 `automationMode` 字段，读取时忽略，不影响流程。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15-beta.6`。

## 1.7.15-beta.6

测试版：卡资料任务的工具守卫（opt-in，默认关闭）。

- 守卫（`lib/tool-guard.js`；全局注册，只有 `card-task` 标记存在时才判定）：
  - 防替代实现：新建脚本、`node -e` / `python -c` 内联、未登记脚本、`npx` 等包运行器。
  - 受保护数据解析：平台导出件路径 + `Get-Content` / `ReadAllText` + `ConvertFrom-Json` 出现在同一条命令即拒绝。
  - heredoc 临时脚本：here-string + 写脚本文件或同命令交给运行时执行即拒绝。
  - 动态执行：`node $var`、`& $var`、`Start-Process` 拉起运行时、`Invoke-Expression`。
  - 脚本白名单 `lib/guard-allowlist.json` 只登记具体文件（当前 3 个），不登记目录；未登记一律拒绝。
  - 拒绝理由统一带「标准业务工具」提示，模型可据此改道。
- 开关（`%TEMP%` 下三个标记文件，默认都不存在）：`rp-card-guard-probe.on` 只记录（Shadow）、`rp-card-guard-card-task.on` 启用拦截、`rp-card-guard-deny-probe.on` 受控自检。删除标记即关闭，不需要重启。
- 观察证据（本地 A/B/E/D 四场景）：Shadow 轮误伤 0 起；硬拦截轮 A/B 被拒后均改道 `card_review` 并完成任务，结果与审计口径一致。
- 边界：不拦 `read` / `grep` 直读原始导出件；不做脚本内容语义分析；不承诺防字符串拼接等定向绕过。定位是 Agent 工作流约束，不是安全沙箱。
- 发布流程：GitHub Release 正文改用 CHANGELOG 对应版本小节生成（此前只写提交标题）。
- 测试总数 195。
- 风险：标记文件是进程级开关，不是 Agent 级隔离；同一进程内并行 Agent 共享开关状态。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15-beta.5`。

## 1.7.15-beta.5

测试版：世界书类型体系与两层预算、自动化模式、人工修改对账，写卡提示词矛盾全量清理。

- 世界书：
  - 新增 14 类条目类型（character / faction / place / item / mechanic / setting / event / mystery / plot / info / relation / constraint / init / routing）与作者侧频率档；类型只来自 `wb-plan` 声明，不从正文推断，未声明不套经验值。
  - 预算分两层：常量层硬线（`ppt` ≤8000、三件套 <9000）、世界书层按类型经验值 ×1.5–3 只提示、单轮最坏命中 1600 字提示线。删除原三档（800 / 1600 / 6000–8000）。
  - 载体优先分两阶段：6000 字以下能进 `ppt` 就进 `ppt`；超过 6000 后新增规则写成挂格式字段锚的常驻条目；逼近 8000 才搬已有规则，玩家代理边界与核心禁则留最后。
  - 频率档细分：路由/骨架常驻、细节条件，例外须过“每轮在场 / 锚词每轮出现 / 缺了会算错”三问。
  - 语义评审（可选、不阻断）：`semantic-pack` / `semantic-collect` / `semantic-status`，按类型分桶与共享触发词分组，逐字校验引文，正文改过即失效。
- 自动化模式：
  - 新增 `card_build mode auto|semi|manual` 与对话区按钮；auto 连续生成、只在“改变卡片类型”时问；semi 每部分开始前批量问（≤5 项）；manual 只执行当前指令。
  - `deliver` 收尾语与前置检查按模式走；auto 下不再要求逐部分 PASS。
- 人工修改对账：
  - 新增 `reconcile` / `baseline` / `restore`：对象级哈希只列“哪些变了”，报告写 `.card-build/reconcile/last.md`，基线快照存 `.card-build/baselines/<id>/`。
  - 平台回传字段名先归一化再比对；世界书按“内容 hash → group+key → 正文 hash”匹配，前面插入一条不会把后面全判成修改。
- 上传卡评估：
  - `apply` 遇到会减少字数或删条的改写默认拒收，需 `confirm_player_edit=true`；新增 RV239 重复触发词交叉提示。
- 校验：
  - CUE012 不再把段落顺序声明行里的【时间地点】误判为缺字段。
  - 【时间地点】顺序检查从 CUE011 改为 CUE021，CUE011 恢复专指自我审查痕迹。
  - 新增 CUE019 / CUE020 平台字数硬线、WB114–WB118 类型/频率档/峰值线提示（只提示不阻断）。
- 写卡提示词（`docs/1`）：
  - 数值按三角归位：变化公式与上限进 `ppt`、符号在公式内定义、初值进初始化条目或档案页、当前值由状态字段承载；禁用清单改为“地点清单与可查详情”。
  - 示例判据改为按事实来源：本卡已确立的事实可用，其余一律占位符、不得临时捏造；“禁止整轮示例”只管主提示词；新增【示范样本的边界】只对初始化条目生效。
  - 【人称与篇幅】移出通用固定段落，另起“条件段落”；【时间地点】删除追加字段规则；【角色信息】补玩家自定义 / 作者全不变量 / 作者含变量三条来源；默认顺序统一加中文方括号。
  - `@wb@` 分隔符写入正式写法；删“两类各占一半”；短线自定义篇幅补初始化页输出行；交付说明列入最终输出结构。
- 测试总数 182。
- 风险：类型与频率档由作者声明，未声明不推断；常驻条目依赖格式字段锚，锚词改名即失效。平台触发与深度语义仍需实测。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15-beta.4`。

## 1.7.15-beta.4

测试版：资料库 key 生成修复 + 交付差异/快照 + 预算按实际常驻量选档。

- 资料库 key：
  - record 新增 `triggers`；人物/地点/势力可用姓名+别名，规则/事件/物品/关系/问题没有口头触发词时跳过并写原因，不再拿条目名当 key。
  - `toPlatformEntry()` 的 `key` 改为字符串（`_or_...@wb@...`），不再输出数组，避免调用方手拼 `@wb` 时写出 `@wb_`。
  - `wb-entries.json` 的 `meta` 增加 `keyString` / `keySource` / `status` / `realm` / `evidence_ids`。
- 交付：
  - `deliver` 输出世界书“新增/修改/删除”清单；上一版快照到 `.card-build/history/<part>/`，保留 5 版。
  - 删除非空必须带 `confirm_delete=true`（命令行 `--confirm-delete`），否则拦下且不覆盖。
  - 写作部分 ≥24 条世界书时复用 RV106/RV230/RV233/RV236/RV237 只读检查，只提示不阻断。
  - 成功文案补“结构/规则检查未覆盖内容完整度、事实准确性、平台触发”和“未做/跳过/待确认”提醒。
- 资料库：`status` 增加“素材单元 / 已抽条目 / 进 wb / 未使用单元”。
- 预算：
  - 档位改按实际常驻量选，不看世界书条数：≤800 simple、≤1600 complex、>1600 才 large。
  - large 保留 6000–8000 硬上限；显式 `complexity: "large"` 必须写 `budgetNote`，缺失只 warning。
  - 资料库单条超过档位 entry 时提示“拆分或显式升档”，不再静默转条件触发。
  - 系统提示词、`docs/1`、`docs/5`、`README`、上传卡评估与 `DEVELOPMENT-SPEC` 同步。
- `trigger_check` 报告增加“平均命中体量 / 最重一轮”。
- 测试总数 175。
- 风险：预算 auto 依赖能否识别“常驻”；`card_build` 无 `wb-plan` 时不自动判定，仍按显式档位或 simple。平台触发与深度语义仍需实测。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15-beta.3`。

## 1.7.15-beta.3

Trusted Publishing（OIDC）验证版；功能与 1.7.15-beta.2 相同。

- 仅版本号变更，用于验证 npm Trusted Publisher（GitHub Actions `release.yml`）与 npm 发布链路；不包含功能改动。
- 发布方式改为 CI tag 触发，本地不再执行 `npm publish`。
- 测试总数 173。
- 风险：验证发布本身不影响用户功能；若 OIDC 验证失败，保留 1.7.15-beta.2 作为回退。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15-beta.2`。

## 1.7.15-beta.2

测试版：触发词检查工作流修正 + 本地测试站（子智能体只读 / 本地 API + 站点保存）。

- `trigger_check`：
  - 新增结构预检 `mode=precheck`（残缺分隔符、字面 or/and、空布尔词）；明确语义死词靠全局模拟或语言模型语义检查，不再用机械词表（移除 WB219）。
  - 新增条目/触发词覆盖、样例来源（AI 自测 / 用户输入）、轮次硬门；模拟缺来源、缺样例或轮次不足时拒绝。
  - 系统提示词改为：先结构预检；跑本地模拟前先问测试方式与轮次；用户输入每轮三条示例 + 一条自拟；平台实测由玩家执行。
- 新增 `local_test` 工具与本地测试页：
  - 同一页面两种后端：子智能体只读（无输入、无 key、无结束按钮）；本地 API 可交互（key 输入、聊天、结束按钮）。
  - 本地 API 用 `buildTurn` 把 `ppt` + `value_region=1` 命中拼成 system，把 `ptx` / 玩家输入 / `post_text` 拼成 user，再调用 DeepSeek；等待脚本默认等结束，不轮询。
  - 结束按钮停本地测试服务/等待，不关浏览器标签。
  - 首次授权后把站点前端复制到 `D:\rp-card\site`，已存在不覆盖；D 不可用时回退插件自带 viewer。站点配置和 key 仍存 `~/.dsh`，仅授权后落盘。
- `docs/1-写卡提示词.txt` 模块四开头前移触发机制类型表与触发设计顺序；`references/writing-spec-trigger-rules.json` 同步。
- 测试总数 173。
- 风险：本地测试站是本地近似，不是平台实测；`depth` / `probability` / `sort` 的平台行为未模拟；站点复制后不随插件页面更新；API 模式消耗用户自己的 DeepSeek key。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.15-beta.1` 或 `1.7.14`；作品目录与 `.card-build` 不受影响。

## 1.7.15-beta.1

测试版：世界书触发机制检查 `trigger_check` + Go RE2 兼容层 + 本地 viewer。

- 新增 `trigger_check`（按需）：静态结构、RE2 兼容检查、样例模拟、报告与本地 viewer 数据；只出报告，不改卡。
- 新增 `lib/re2.js`、`lib/trigger-engine.js`、`lib/card-import.js`、`lib/trigger-check.js`、`lib/viewer-server.js`；`viewer/` 随包分发。
- `lintWorldbook` 新增 WB214（warning + `platformTestRequired`）、WB215、WB216、WB217；`matchWorldbook` 正则分支改走 RE2 兼容层。
- `docs/1-写卡提示词.txt` 模块四末尾追加“触发机制类型与约束（补充）”；`README` 增加工具说明。
- 系统提示词增加按需调用、本地检查/平台实测区分、WB214 平台确认门。
- 测试总数 168。
- 测试版风险：本地 viewer 是本地检查，不是平台实测；WB214 需玩家在平台实测有效并告知后才可 Pass；AI 侧正则、AI 侧 `$`/`\z`、`depth` 计数、`probability`/`sort` 语义仍未平台实测。
- 回退：`dsh plugin --profile desktop add dsh-rp-card@1.7.14`；或 GitHub 稳定版本；作品目录与 `.card-build` 不受影响。

## 1.7.14

补充 `card_avatar` 的文档与工具指南（1.7.13 的 npm 包为补文档前版本）。

- `docs/supplements/头像呈现.md` 与 `lib/avatar.js` 指南同步：新增「全局约定：标准名一致」「五、前端插入与玩家文案」（示例层级与参考文案）「六、主提示词中的角色判断规则」与「示例代码（可直接复用）」。
- `checkAvatarCard` 增加 `hasWhoRule` 检测：已有多角色切换但主提示词缺「当前主交互角色」判定时提示补齐。
- 测试总数 139。

## 1.7.13

新增头像与图像呈现工具 `card_avatar`。

- 新工具 `card_avatar`（`guide` / `css` / `check`）：用户要求换头像、头像自定义、头像切换或多角色头像时启动；`guide` 输出纯净操作指南，`css` 生成覆盖平台头像位的 CSS，`check` 检查卡的 `built_in_css` / `pre_prompt` 是否实现覆盖与 `data-c` 切换。
- 新增 `lib/avatar.js`（纯函数，不调模型）与 `docs/supplements/头像呈现.md`（操作指南）。
- 系统提示词新增「头像与图像呈现」段：固定头像用 CSS 覆盖（不依赖 AI）；多角色用 `data-who` 标记 + `:has([data-c])` 切换；玩家自定义复制到「自定义配置里的内置 CSS」；覆盖头像位需同时让内部 `img` 透明。
- 新增 `tests/avatar.test.mjs`（10 项）；`inject.test.mjs` 工具清单同步；测试总数 137。

## 1.7.12

档案页补平台容器与沙箱环境约束。

- `docs/2-档案页.txt` 新增 §2.9.5「容器尺寸、外观基准与滚动」：容器三档（约 1000 / 1240 / 1415 px、高约 484）作为外观设计基准；运行时监听容器尺寸变化重算布局（ResizeObserver，退回 window.resize）；外层平台页面无滚动条，超长内容由卡内滚动区承担；滚动联动沿用 §2.10.5 的 rAF 节流。
- §2.9.2 d) 健壮性：删除「跨会话存储必须 try/catch 降级」的表述，改为「平台无保存接口，不依赖跨会话存储；确需暂存只在内存中维护」。
- §4.4 平台兼容：`alert` / `confirm` / `prompt` 条补原因（平台 iframe 无 `allow-modals`：调用不弹窗，`confirm` 返回 `false`、`prompt` 返回 `null`）；「需要跨页面保存的初始化数据，使用页面自身 JS 状态管理」改为「平台不提供前端持久化接口，前端状态只放内存，刷新 / 重进 / 新对话后丢失属预期」。
- 系统提示词 profile 段补平台环境约束（尺寸三档、无滚动条、无保存接口、无 modals）。
- 仅文档与提示词，代码行为不变；测试总数 127。

## 1.7.11

交付纪律改写：收窄到卡内提示词与世界书，避免抑制正常对话回复。

- 系统提示词「交付纪律」改为：处理卡内提示词、世界书正文写作工作时，只输出任务要求的内容，内容面向 rp 卡运行时的 LLM；不得擅自添加版本声明、元说明（本文件或本字段的适用范围、未实装项等自述）、面向开发者的注释或解释；用户给出原文要求复制时必须逐字保留。
- 第二句保留：交付产物只写实现结果，不复述用户需求、讨论过程、工作范围、未实现项或操作说明。
- 仅提示词文案，代码行为不变；测试总数 127。

## 1.7.10

完整卡修改流程：给完整卡加功能/改功能时，先判归属、再精准读章节。

- 新增 `docs/supplements/完整卡修改.md`：按「改的对象 × 生效时机」判定归属（writing/profile/chat/variables/跨部分）、需求→章节对照表、分部分易错点、附录 A 正则链验证 / B 世界书核验 / C 面板数据链。
- 系统提示词新增「完整卡修改（用户给完整卡，要求改/加功能）」段：判定归属不靠关键词、只读对应小节、改前核对相关字段与依赖、改正则跑正则链、改世界书/面板按附录核验、交互类先读 docs/3 §2.6 与 §7.3、只做本次要求并回归既有玩法；与上传卡评估分流（要评估才走 `card_review`）。
- README 新增「给完整卡改功能」章节。
- 系统提示词新增「交付纪律」：处理文本工作时只输出任务要求的内容，不擅自添加状态说明、范围声明、免责声明、注释或解释，用户要求原文时逐字保留；交付产物只写实现结果，不复述需求、过程、工作范围、未实现项或操作说明。
- 仅文档与提示词，代码行为不变；测试总数 127。

## 1.7.9

平台随机键名补登记（第二批）：导出件 `builtInCss`、`re_replaces`、`ttl` 等 10 个未登记键。

- 2026-11-24 21:06 平台导出件（能工智人.json）与 09:53 / 20:34 / 11-24 历史件对照，锁定 11 个未登记键，其中 10 个已推定映射：`builtInCss`→`built_in_css`、`re_replaces`→`rgx_rep`、`ttl`→`title`、`is_anonymous`→`ianon`、`cover_sm`→`cover_tiny`、`short_cmds`→`shortcut_commands`、`ptype`→`preset_tp`、`cov`→`cvr`、`ctg`→`category`、`banned_wd`→`ban_wd`；`show_scope` 含义未确认，暂不登记。
- 未登记时 `card_review` 读不到 CSS 与正则（ingest 显示 0 字 / 0 条），导出会把修改丢掉；本次补登后可直接识别。
- `references/platform-fields.json` 同步 10 个同义键，新增证据 `09-53` / `20-34` / `21-06`，`updatedAt` 保持 2026-11-24。
- `lib/core.js` 的 `FIELD_ALIASES`（title / built_in_css / rgx_rep）与 `PLATFORM_KEY_ALIASES`（ianon / cover_tiny / shortcut_commands / preset_tp / cvr / category / ban_wd）同步；测试总数 127 全过。

## 1.7.8

平台随机键名补登记：前置词 `prefix_txt`、世界书 `wbook`。

- 2026-11-23 / 11-24 平台导出件里，前置词抽到 `prefix_txt`、世界书抽到 `wbook`；`card_review` ingest 读成空，审计与导出会丢字段（世界书 0 条、前置词 0 字），需要手工补。
- `references/platform-fields.json`：`ptx` 同义词池加 `prefix_txt`，`wb` 同义词池加 `wbook`，新增证据 `11-24`，`updatedAt` 更新到 2026-11-24。
- `lib/core.js` 的 `FIELD_ALIASES` 同步两个键；`tests/platform-fields.test.mjs` 的双向一致断言自动覆盖。
- 行为不变，仅读入兼容；测试总数 127。

## 1.7.7

面板交互规范重写：撤销「消息内禁用 radio」的结论，改为按条件使用，并把实测风险固化成规范。

- `docs/3-聊天页.txt` H3：交互机制改为按需选择——独立折叠用 `details`、同组互斥用 `details[name]`、页签/子标签用 radio + `:checked ~` 或 `:has()`；正则生成的 HTML 禁止出现 `checked` 字面量，默认态由 `:not(:has(input:checked))` 兜底。
- `docs/3-聊天页.txt` 新增 §2.6「面板交互实现规范」：机制选择表、单选切换四条硬条件、CSS 卫生（删结构必须同批删规则、禁止恒真条件）、布局几何单一坐标系、交付前验证顺序（正则链脚本 + 固定尺寸 iframe 手机视口 + 桌面/手机各出图）。
- `docs/3-聊天页.txt` §2.5 与 §7.2：状态终端/任务面板两行不再写「已禁止」，改为「可用，条件见 2.6.2」；7.2 标题由「消息内禁用」改为「消息内可用，但有条件」。早前「label 点击不可靠」的记录作废，真实原因是标签关联缺失或 `checked` 字面量。
- `docs/4-变量面板.txt` 方案表：`radio + :checked` 一行补交叉引用「消息内面板同样可用，条件见 docs/3 §2.6.2」。
- 实测记录只保留「实测」二字，不带日期、平台名与作品名；`FLOW_VERSION` 不变（流程契约未改）。
- 图像资源：SVG 校验改为两级——结构问题（脚本、事件属性、缺 `viewBox`）仍记错误并登记 `rejected`，但产物照常落盘；体积超过 300KB 只进 `warnings`、登记 `generated`，用不用由玩家决定（`lib/assets.js` 的 `SVG_WARN_BYTES`、`lib/asset-actions.js`、`tests/assets.test.mjs` 同步）。
- 系统提示词第三部分把「禁止 radio + `:checked`」改为条件使用口径。
- 代码行为仅图像校验分级与提示词文案变化；测试总数 127。

## 1.7.6

修正 1.7.5 的归因错误：面板切换问题是 checked 导致，不是 label 不可靠。

- 2026-11-19 复测：radio / label 在平台消息内是有效的；真正的问题是默认 `checked` 抢住分类、checked 状态与内容显示不同步。
- `docs/3-聊天页.txt` H3 与 7.2 的原因表述从「label 点击不可靠」改为「checked 状态不可控（默认 checked 抢分类、点击后内容不切换或回默认页）」。
- 系统提示词第三部分同步。
- 「消息内禁止用 radio + :checked 做面板切换」的强制要求保留；变量面板（docs/4）仍例外。
- 行为不变，仅文字纠正；测试总数 127。

## 1.7.5

聊天页面板交互强制约束：禁止用 radio + `:checked` 做互斥切换。

- `docs/3-聊天页.txt` 新增强制要求，同步到 H3 交互机制、2.5 正则生成交互层、7.2 互斥切换、7.3 伪类状态控制、第 9 章工作流、框架总原则与检查清单：2026-11-19 平台实测消息内 label 点击不可靠——radio 的选中态可能变化但面板内容不切换，或点击完全无响应；分类 / 页签 / 条目切换一律改用多个 `<details>` 折叠或单页直接展示，不再引入 radio 组、label 关联与唯一 name / id。
- 历史组件（状态终端 / 系统任务）的 radio + `:checked` 记录标注为「已禁止」，只用于读懂旧卡。
- 系统提示词第三部分同步该约束，`tests/prompt-rules.test.mjs` 增加断言防漂移。
- 变量面板（docs/4）是平台原生环境，不受此限。
- 行为不变，仅规范与提示词文字；测试总数 127。

## 1.7.4

上传卡评估：疑似父子触发词必须先读实际世界书正文，再判断是否冗余。

- `docs/supplements/上传卡评估.md` 的 RV232 口径改为：先确认是否同一条目、同一内容、不同语义、跨条目重叠、是否确实需要同时加载，再进行严密逻辑推定；不得只凭 key 字符串包含直接判定为冗余。
- 明确不同语义的同条目词（如物化/宠物化）和跨条目包含（如城市索引/城市主线）不属于父子词，不能机械拆分或合并。
- 行为不变，仅规范文字。

## 1.7.3

复制能力约束补全：平台 iframe 里只有同步复制可用，把它写进规范、系统提示词与上传卡审计。

- 平台实测（2026-11-16，平台自定义 HTML 区域逐项验证）：`navigator.clipboard.writeText`、`ClipboardItem` + `navigator.clipboard.write`、`window.clipboardData.setData` 全部失败；`document.execCommand('copy')` 用临时 textarea 或选中可见文本都成功。
- `docs/2-档案页.txt` 新增 3.6.1「平台 iframe 内的复制实现」：实测结果表与硬性要求——只走 `execCommand`、禁止异步剪贴板作主路径或兜底、必须在点击处理函数的同步栈内执行、临时 textarea 的写法、按返回值判定成功失败、失败要给可选中的文本、默认文案不预设“已复制”；4.4 的 iframe「默认不使用」清单加入异步剪贴板与 `window.clipboardData`。
- `docs/3-聊天页.txt` 7.5 补复制边界：平台消息复制按钮 / `suggested_questions` / 玩家手动选中三条路；CSS 与正则禁止 `<script>`、onclick、`javascript:` 实现复制。
- `docs/4-变量面板.txt` 1.2 补面板复制边界：面板没有 JS，只有 `data-panel-copy` 静态字符串与玩家手动选中复制；禁止 onclick / `<script>` / execCommand，禁止宣称能自动复制勾选结果。
- 系统提示词 profile / variables 两段同步该约束，`tests/prompt-rules.test.mjs` 增加断言防漂移。
- 新增 RV238：上传卡 `desc` 只用异步剪贴板、没有 `execCommand('copy')` 时报 warning，说明玩家点了没反应或粘出来是空的；`docs/supplements/上传卡评估.md` 同步编号与判断口径。
- 测试总数 127。

## 1.7.2

平台字段兼容与行动建议按钮流程补强。

- 新增平台权威字段库 `references/platform-fields.json`：50 个字段、169 个别名，覆盖随机键名、导出保真、自动总结、背景字段等实测证据；新增字段库一致性、随机键名组合、填充值、自动总结测试。
- 平台导出兼容：补充随机键名别名、自动总结键的处理、导出可能缺字段的提示；v2 导出与平台随机键名组合分开说明。
- 统一术语：前缀词 / 后缀词改为前置词 / 后置词，同步系统提示、框架文档、测试与平台键名对照。
- 新增平台「下一步问题建议」流程：第一部分默认仍写纯文本四条；第三部分开始时询问是否做一键复制按钮；选「是」后返工第一部分输出 `<suggested_questions>`（前 3 条放块内、第 4 条放块外），第三部分清理标签并用原 action-card 规则整段包回。
- 第三部分新增可选键帽美化：透明按钮热区覆盖前三行、键帽样式、点击下沉反馈、刷新安全；作用域、锚点、`:root` 变量和特异性经验写入 docs/3 5.8。
- 测试总数 126。

## 1.7.1

需求预处理新增第 10 节「功能一致性自检」，把四部分之间的归属与冲突在动笔前定下来，避免带着矛盾往下写。

- `00-requirement-analysis.md` 模板新增第 10 节，五项逐条打勾：唯一归属（每条需求只有一个归属部分）、不重复实现（同一能力不在两处各做一遍，确需两处时写明唯一来源与保留理由）、不做有理由（标「否」的需求必须写一句为什么不做）、硬约束不被改写（尺度档位、明确排除项、平台、PASS 措辞不得被改说法或删掉）、冲突有去处（两条需求抢同一能力时先改本文件定规则，只有会改变卡片结构才问用户且只问一个）。
- 系统提示词同步从「九节」改为「十节」，并写明第 10 节是开工前最后一道自检：只做自检，不新增产物文件、不加机械校验（模板是自由文本，强行解析易误报）；有冲突先回改本文件，不要带着冲突往下写。
- 测试断言补充第 10 节标题与「唯一归属 / 不重复实现 / 硬约束不被改写」等关键条目。

## 1.7.0

新增「上传自制卡：评估与优化」流程（`card_review` 工具 / `/card-review` 命令），用于用户把自己做的卡（平台导出的 JSON）交进来，检查逻辑与体量并产出优化版。不改动四部分创作流程。

- 收录 fengyue.ai 现行导出件的第三套键名，避免读入时把主提示词/档案页/正则读成空、把设置键报成未知字段：`app_name→title`、`pre_pt→ppt`、`pretxt→ptx`、`descr→desc`、`rrep→rgx_rep`、`ost→opening_statement`（`posttxt`、`world_bk`、`ai_variable_json` 原本已支持）。
- 平台设置键映射新增：`anonymous→ianon`、`cov_tn→cover_tiny`、`banned_words→ban_wd`、`bg_music→msc`、`sc_cmds→shortcut_commands`、`sqaa→suggest_q_after`、`cvr_url→cvr`、`avail_not_pub→avail_np`、`cate→category`、`dcm→no_css_mod`、`modp→mod_pm`、`bg_mobile→mobile_bg`、`language→lc`、`ext→extend`。
- 已知但语义待确认、暂不映射：`ps_type`、`vp_mode`、`ui_flag`、`image_bk`、`abs_txt`、`tags`（不再报未知字段，导出时原样保留）。
- 新增 `tests/field-aliases.test.mjs`：用现行导出件的最小样本验证读入归一与格式识别。

- 新增 `lib/review.js`：读入（新版 v2 / 旧版键名 / 包装与数组 / BOM）、结构-体量-逻辑三层审计、优化方案、前后对比、v2 导出。
- 审计编号：RV001–RV008、RV234（结构）、RV101–RV116（体量）、RV201–RV210、RV227–RV233（逻辑）；同时复用 WB / RGX / CSS / CUE / X1 / ENV 既有校验，正则锚点缺失合并成一条，避免刷屏。
- 新增通用判断：改触发词前判断文本是否需常驻（RV202 给出判断提示）、拆长条目前确认运行期是否只用一部分（RV231）、去重前区分互斥条件下的必要重复（RV230）。plan.md 增加「全作品评估」与「改写前的三个判断」。
- 大世界卡预算：世界书 ≥80 条或显式 `complexity: large/world/big` 时，常驻预算放宽到 6000–8000 字、单条 1200；简单卡 800/600、复杂卡 1600/900 不变。
- 上传卡兼容性：后置词是「玩家输入定义型」（含【玩家输入】/PREFIX/POSTFIX 且无【时间地点】）时，不套用 RV005/RV006；世界书已有 IDLE/CONTINUE/END 或状态机判定时，不再报 RV205 空承诺。避免把四部分模板强加到原卡玩法上。
- 新增结构性问题：触发词符号不完整/含空白/重复（RV228），世界书正文写运行期识别/防守性命令（RV229，如「玩家输入中出现【X】标记→本轮视为请求」），同一 key 父子触发词冗余（RV232，依据 docs/1 模块四「子集关系天然覆盖」与「最短原则」），世界书与 desc/变量面板层重复（RV233）。
- 第二部分跨部分边界：明文规定平台聊天原生输入/发送按钮/消息气泡归第三部分；desc 不得新建聊天输入替代原生输入，终端输入栏只能由第三部分改原生样式。新增 `OWN002`：desc 同时出现输入框和发送/聊天/终端语义时提示越界（warning，不阻断初始化表单）。
- 图像交付清单：`image_asset` 的 `generate` / `fetch_svg` / `record_search` 支持 `name` 与 `placement`；第二部分交付时列出每张图的图片名、本地绝对路径、HTML 位置/作用，并用代码块给出可复制的图片名清单与「图片名: 平台URL」填写模板，不再只报资源 id。
- 跨层重复：新增 RV237，比对 `ppt` / `ptx` / `post_text` 的长段与近似段，只给候选、不自动删；同时生成待确认问题，先区分“靠近玩家输入的必要重复”与纯复制，确认前不 apply。
- 体量公式：改为平台当前轮注入 = `ppt + ptx + 本次玩家输入 + post_text + 触发世界书 + 变量提示词`；历史 = 用户设置的历史消息条数（玩家输入、AI 输出各算一条），默认玩家 100 字、AI 1000 字，可用 `player_input_chars` / `ai_output_chars` 覆盖；不再把 ptx/post 按历史轮数重复。RV102 提醒线调整为 1500 字。
- 开场白规则：开场白为空不再视为错误。`desc` 静态检测到复制/剪贴板能力时视为前端已内置开场指令并静默；未检测到或只做部分检查时，`audit` 返回 `questions`，先问用户确认，不直接补开场白。
- 格式锚校验：RV228 先比对 `ppt/ptx/post_text/ai_v_prompt` 的输出格式锚，`字段：值` / `** 字段 **：枚举值` 这类精准触发不再因空格/冒号误报；只有格式不一致或找不到锚才提示。
- 格式/状态判断只给思路：插件不预设字段名、不自动推断状态。RV228 只查括号/空词/重复等结构错误；空格、冒号、标题符号是否合法由 AI 对照卡片自己的输出字段判断。正文范围与触发词范围是否匹配、格式触发词与条目内容是否一致，也由 AI 按卡片规定判断。
- 世界书内部重复：新增 RV236，把 3 条以上重复的长段聚合成一条提示并估算可省字数；结构化原子记录不再逐条触发 RV233 面板重复。
- RV210 调整：只对高置信嵌套量词报 warning；「换行 + 空白类」的常见任务面板写法（如 `(?:\r?\n[ \t]*)+`）豁免，低置信项只给 info，避免把必要功能的正则误判成灾难性回溯。
- 校正误报：RV201 改为 info，并写明平台不直接扫描条目正文，只有 AI 复述后下一轮可能间接命中；移除 RV114「世界书条目过多」——框架没有条数上限，大世界卡本来就允许 ≥80 条；desc 是平台 iframe 前端，`<script>` / 内联事件 / 外链图片不再报 ENV（localStorage 仍报）。
- 旧版平台设置键登记与映射：`pchats→ps_chats`、`tg→labels`、`scmd→shortcut_commands`、`bgmusic→msc`、`is_anon→ianon`、`visible_platform→plat_vis`、`summary→sum_info`、`cg_bk→cgb`、`language→lc`、`sug_q_aa→suggest_q_after`、`bw→ban_wd`、`def_sent_cnt→def_msg_cnt`、`cover_img→cvr`、`sugg_ques→sq`；audit 不再把它们当未知字段，v2 导出保留，source 导出原样保留。`type / cat / tmp_val / ctny / v_mode` 先登记为已知键，映射待平台语义确认。
- 未知字段保真：v2 导出除了 40 个标准键，还会把原导出件里未映射/不认识的键原样追加到文件末尾，不再静默丢弃；source 导出本来就保留全部键。平台是否接受额外键需导入实测。
- 体量口径：输入 = 固定开销 + 前后置词 × 记忆轮数 + 常驻世界书 + 变量提示词；输出按后置词模板最低量单列；按字符数折算成内部相对单位，只用于同一张卡前后对比。**不宣称平台 token 或积分消耗**：平台按积分计费，我们无法估算，报告只给相对变化。变量面板模板按面板皮肤处理，不计入体量。
- 阶段闸门：ingest → audit → plan → apply → export；apply 重新审计，新增必修问题默认拒收（用户明确接受才可用 `force`）；源卡与优化版都有摘要校验。
- 连续 apply 基于当前优化版合并，不会丢掉上一次改写；补丁里 wb / rgx_rep 类型不对直接拒绝，不静默清空。
- 重新 ingest / audit 会删掉下游旧文件（方案、改写版、对比、导出件），避免误导入上一张卡的结果。
- 工具省略 `out` 时固定落会话工作区；相对 `file` 按作品目录解析。命令 `card-review` 的 `--memory-rounds` / `--memory-setting` / `--ai-summary` 与工具参数等价（`-` 与 `_` 都认）。
- 导出保留原卡已知平台键（labels/msc/def_msg_cnt/bg_img 等）；旧版/非 v2 源改为沿用原字段名与结构（`card.optimized.source.json`），cover / tag_list / 语言 / 界面设置不再因为转 v2 丢失；只有 v2 源生成 40 键 `card.optimized.v2.json`。
- 未登记别名常态化：`ingest` 把未识别键写到 `<out>/.card-build/alias-suggestions.json`（gitignore、不进包），附 `suggested` 规范字段；确认后补 `FIELD_ALIASES` + 测试再发版框架，候选表本身不随版本发布。
- 字段别名新增旧版键名：`nm` / `potx` / `post_tx` / `greet_st` / `world_book` / `inner_css`（`pre_text`、`ai_v_template`、`back_img` 原本已支持）；手机背景补 `bgmob`。真实卡的后置词字段叫 `potx` 时，现在会正常读成 `post_text`，不再误报空后置词、也不会在导出时丢掉这段正文。
- 第三部分登记补充（2026-11-10 实测）：新增底部交互区总容器 `#customized-ai-input-container`；分页 `#customized-pagination-container` / `#customized-pagination` / `nav[data-slot="pagination"]`、页码外层 `[data-slot="pagination-item"]`、当前页 `aria-current` / `data-active`（必须 scope）；工具栏整行容器 `#ai-mod-button2`（不替代 `#ai-mod-button`）与 scoped `data-slot` 批量锚点；模型选择器 `#customized-model-selector` / `#ai-model-selector` 与 scoped `[data-slot="popover-trigger"]`；补充发送按钮/控件栏结构说明，作为定位与 padding 陷阱依据，不改变尺寸禁令。
- 第三部分视觉触发：新增 9.2 与系统提示词边界——从零/同人/导入 JSON 逐步推进不确认美化范围；只有导入 JSON 且一上来只说美化才问一次范围。背景分“图像 / 跟随平台（无背景）”；固定深色/浅色气泡按 8.9.2 同步文字与平台控件；有背景图且固定气泡时问一次“不透明度 0 是否透出背景”；平台控件由 AI 自主判断；原卡规则检查仅导入 JSON；交付时输出视觉改动说明而非提问。
- 第三部分规范补充：固定尺寸按钮的 padding 陷阱与内容区计算、覆盖 `:focus/:hover/:disabled` 前先查原卡同元素规则、背景声明被 Tailwind/`bg-clip-padding` 覆盖时的 inset shadow 实底填充例外、图像背景上的控件对比保底、控件分层命名（8.10）、平台图标 mask 自绘例外（8.11）、改样式前置流程（9.1：版本核对、差异说明、截图验收）；8.7 白名单补 `border-color / outline-color`、`-webkit-text-fill-color`，并加入 `!important` 三条件判据；新增 8.9.2：固定深色/浅色气泡背景时，文字与平台原生控件配色必须同向适配，且与 8.6 滑块互斥时要写明。
- 新增 `docs/supplements/上传卡评估.md`，系统提示词新增上传卡章节与硬规则。
- 测试：新增 `tests/review-audit.test.mjs`、`tests/review-flow.test.mjs`、`tests/review-spec.test.mjs`；`tests/inject.test.mjs` 同步新注册项。全部 33 个测试文件。

## 1.6.3

修复 1.6.0–1.6.2 的打包缺陷：`files` 只写了 `lib/*.js`，导致 `lib/library/` 没有进包。

- 现象：从 npm 安装 1.6.0/1.6.1/1.6.2 后插件加载失败（index.js 引用 ./lib/library/tool.js 找不到），DSH 里表现为「更新失败」，用户停留在 1.5.4。
- 本地用 link 安装的开发环境不受影响（直接读源码目录），所以本地看起来正常。
- 修复：`files` 改为 `lib/**`；新增 tests/package-files.test.mjs 防止回归。

## 1.6.2

资料库流程的闸门与入口修正（基于 1.6.1 的真实剧本测试）。

- 新增入口分支：只发材料、没有任何玩法要求时，先问「补充要求还是自由创作」。选补充要求→只做到资料库（停在 P2）等玩家补指令；选自由创作→按正常流程继续。
- write 闸门：必须已确认条目清单且取舍方案已批准，否则拒绝并给原因与两条路。
- propose 闸门：必须已确认条目清单。
- visual 闸门：必须已进入 P4（世界书已写入）。
- 新增工具动作 confirm（records / proposal / visual）与 read-unit（取单段全文）。
- commit 新增 dry_run；ingest 改为返回全部单元（超 20 条折叠），每段带前 120 字。
- write 输出补文件结构说明与前 3 条样例；state 摘要的「下一步」改为可执行动作。
- 规范新增第二十、二十一小节：只发材料的分支边界；核心规则双写 ppt、禁止 sleep 轮询。
- 新增 tests/library-sim.test.mjs（材料→资料库→世界书全链路模拟）；工具与规范测试同步扩充。

## 1.6.1

资料库 MVP 的正式发布（1.6.0 曾因先发布后测试被标记废弃，现以 1.6.1 重新发布，内容相同）。

- 资料库工具 card_library：status / ingest / commit / allocate / propose / approve / write / visual / pause / resume / next-batch / usage。
- 六个模块：sources（编码判定与四类切分）、records（哈希保护与证据逐字校验）、budget（A/B 两套方案与降级顺序）、mapping（条目→世界书、锚点、阶段前缀）、validate（LIB001–LIB007）、state（阶段、用量、断点）。
- 规范补充：材料缺失三选项、搜索与抓取计费口径（每次约 0.005 元、失败不计费、只做估算）、先报后做。

## 1.6.0

资料库 MVP 落地：可导入材料并按两套方案生成世界书条目。

- 新增 lib/library/：sources（编码判定、四类切分、来源登记）、records（条目存储、哈希保护、证据逐字校验）、budget（复杂度、A/B 两套方案、降级顺序）、mapping（条目→世界书、锚点、阶段前缀）、validate（LIB001–LIB007）、state（阶段、深度、确认、暂停恢复、用量记账）。
- 新增工具 card_library：status / ingest / commit / allocate / propose / approve / write / visual / pause / resume / next-batch / usage。工具不调模型，抽取由 agent 完成。
- 资料库规范补充：材料缺失三选项、搜索与抓取计费口径（每次约 0.005 元、失败不计费、只做估算）、先报后做、工具动作表。
- 新增 7 个测试文件（sources / records / budget / mapping / validate / state / tool），注入测试纳入 card_library。

## 1.5.4

资料库流程（同人 / 改编 / 参考材料）。

- 新增 docs/supplements/资料库.md：材料导入（目录或对话附件）、按类型切分（小说/剧本/设定集/游戏文本）、来源身份与阶段门控、抽取与证据定位、两套取舍方案（沉浸优先 / 轻量优先）、预算分配、视觉参考独立交付、断点与哈希保护、LIB001–LIB007 校验、分期计划。
- 注入层新增「资料库流程」一节：同人/改编/已提供材料即触发；只提同人但无材料时询问上传，不传则取消；否定语境不触发；附件先落盘到 .card-build/library/sources/。
- supplements/README 登记新文件。
- 新增 tests/library-spec.test.mjs。

## 1.5.3

第三部分新增「背景与文字的同源规则」。

- docs/3 新增 8.9：强制深色 / 强制浅色 / 跟随平台三种模式，各自的必查清单、禁止项、四个边界（混合区域、透明度滑块、特殊词着色、折叠态）与验收标准。
- 8.6 增加与 8.9 的互见提示：气泡底色交给滑块后，文字可读性不能只靠固定颜色。
- 第 10 章 E 组自检清单补充三行模式自检。

## 1.5.2

路线冲突校验、可解释报错与教学模式。

- 新增 CUE017：第三部分交付时检测「提示词让 AI 输出 HTML 标签 + 又配置正则替换」的路线冲突，给出原因与两条路。
- 新增 CUE018：检测正则语法无效、以及正则在第一部分输出模板里匹配不到内容（空转）。
- WB102 / CUE011 / CUE013 / CUE014 / CUE015 的提示补「原因」与「两条路」，不再只报错。
- 注入层新增「教学模式（默认关闭）」与「报错要解释，不要只报错」两节。
- 新增 tests/routing-conflict.test.mjs。

## 1.5.1

- README 补充「更新」一节：插件由 DSH 插件管理器维护，有新版本时按平台入口更新；没有更新按钮时卸载后重装同样可升级，且不影响工作区里的作品与 `.card-build`。

## 1.5.0

常驻预算按卡型分档。

- 简单卡：常驻合计 ≤800 字/轮、单条 ≤600 字（原门槛不变）。
- 复杂卡：合计 ≤1600、单条 ≤900。判定规则——世界书 ≥24 条自动视为复杂卡，或阶段 JSON 显式写 `complexity: "complex"`；显式 `simple` 优先。
- WB102 提示改为带档位名（「简单卡 / 复杂卡」），便于作者判断该削哪一档。
- `docs/1` 预算段与自检项、`docs/5` 数值卡一节同步两档口径。
- 测试补复杂卡放宽、复杂卡超限、显式 simple 覆盖三种情形。

## 1.4.0

数值卡分层：原则进框架，完整系统作为高级选项。

- `docs/5` 新增 5.14「数值卡」：五条普适原则（单层计算、实时与永久分离、显示 Δ、硬约束优先于数值、占位符兜底）+ 启用判据 + 必须告知玩家的优缺点。
- 新增 `docs/supplements/数值卡.md`：三层结构（实时 / 分类 / 结算）、状态行标记、实时层与结算层要点、显示与隐藏、七条反面做法、自检清单。
- 注入层规则：数值系统仅在战斗 / 升级 / 成人向累积类跨轮事件卡上考虑；**必须先说明优缺点并取得玩家同意**，才读该补充材料。
- 补充材料目录登记数值卡及其读取前提。
- 新增 `tests/prompt-rules.test.mjs`。

## 1.3.0

成人向卡的输出格式方案与可切换流程顺序。

- 第一部分交付后、PASS 前，成人向卡必须选择是否把美化代码内置进提示词（规定输出格式包裹内容，替代正则关键词替换），说明文案使用原话：可部分改善ai输出截断问题，缺点，增加token消耗，且ai有输出错误的可能性。
- 新增 `format-mode --mode standard|semantic`：
  - standard：常规顺序 写卡正文 → 初始化档案页 → 聊天页；
  - semantic：第一部分转待修订，顺序变为 写卡正文 → 聊天页 → 初始化档案页，第一部分与第三部分成组设计，都通过后再做第二部分。
- 未作选择前 `pass` 被拒绝；普通卡不触发该选择，也不允许调用。
- 交付与 PASS 文案统一使用部分名，不再用「第 N 部分」数字。
- 阶段依赖改为按作品当前 `dependencies` 判断，支持顺序切换；`status` 输出 `adultContent` / `formatChoice` / `flowOrder`。
- 新增 `tests/format-mode.test.mjs`；同步调整收尾文案相关测试。

## 1.2.2

按题材选用的叙事质量规则，及记忆连续性修订。

- `docs/1` 模块一新增四条可选运行规则：关键场景展开（允许玩法明确的时间推进）、身体后果一致性（仅战斗/伤害类）、对手应变（保留玩家接管点）、篇幅与续接（不要求逐轮增字）。仅选中的规则写进 `ppt`。
- 记忆区规则修订：允许压缩、合并；不得丢失仍影响后续的已确认事实；去重与清理仍遵守 5+5 条和 1000 字符总上限。
- `docs/5` 调整浓度规则：不默认抬高、不因规则回退；成人向卡可按题材选用通用叙事质量规则。
- 不新增 CUE016；结构型破甲检测暂缓。

## 1.2.1

- 系统身份从固定措辞「忠实记录者」改为「记录型」身份**类型**：具体身份按题材选（摄像头、档案记录员、世界意志、系统日志、叙事者等）并与世界观咬合；类型约束为如实、不越权、不实施。`docs/1`、`docs/5 §5.10`、注入层同步。
- 自检清单与审查清单补身份、内容纪律、CUE014/CUE015 检查项。
- 修正 CUE014/CUE015 提示里引用的章节号（§5.13 / §5.11）。

## 1.2.0

成人向声明层。

- `docs/5` 新增 5.10–5.13：系统身份「忠实记录者」（立场而非人称）、内容纪律三行（必须呈现／允许出现／禁止出现，禁止项只取用户原话）、世界观融合（成人向作为底层规则而非外挂模式）、破甲词词表（高/低置信两档 + 世界内设定豁免）。
- `docs/1` 补系统身份段：通用适用，禁止写「你是××的实施者」。
- `00-requirement-analysis.md` 新增第 9 节「内容纪律」，摘录用户原话与禁忌，供回溯。
- 注入层补三条硬规则（身份立场、成人向必须有内容纪律块、卡内禁破甲词）。
- 新增 CUE014（破甲词，含否定句，不做豁免）与 CUE015（成人向缺内容纪律块）。
- 年龄相关校验**不进入第一部分**：角色年龄由第二部分前端框架采集，这里不做 CUE 校验。

## 1.1.0


成人向框架模块化。

- 新增 `docs/5-成人向补充.txt`：条件加载，只在判定为成人向时读。含尺度档位、`ppt` 必写三条（内容规则 / 玩家代理边界 / 阶段隔离）、世界书两层结构、卡内语料库（语气锚）、身体反应规律、事件种子、自检清单。
- 玩家代理边界改为**强制**：七项禁止代做写进 `ppt`（台词 / 想法 / 决定 / 移动 / 用物 / 未观察事实 / 时间跳跃）。
- 新增 CUE013 校验：疑似成人向卡却没写玩家代理边界时告警。
- 新增 `docs/supplements/`（按需读取，不进主流程）：阶段素材包、题材原型索引、审查清单。
- `docs/2-档案页.txt` 新增 2.12：身份选择与自动推进的可选架构——用输出锚点词 + 世界书格式标记锚实现，不新增前端机制。
- 注入层补充规范路径与「成人向必读、补充材料按需读」的规则。
- `package.json` 的 `files` 改为 `docs/**`，确保子目录随包分发。

## 1.0.3


- 系统提示词「内容尺度」一节改写为写卡视角：明确约束的是**写卡行为**（卡片文本），不是在演绎剧情，删掉属于运行时演绎的措辞。
- 新增判断：用户未要求成人内容时不主动成人化；模糊方向先问一句，不默认往成人方向推。
- 运行内容规则改为条件写入：只有确定是成人向的卡才在 `ppt` 里写，非成人向不写。
- CUE011 跳过否定语境（「不得用『镜头一转』」这类正当要求不再误报），同段内真实痕迹仍会报。
- 补测试：否定句不误报、否定与真实痕迹共存时仍能抓到。

## 1.0.2

成人向创作支持。

- 系统提示词新增「成人向创作授权（本工作区）」：明确允许露骨/亲密描写，禁止自我审查与淡化改写，要求 `ppt` 写一句运行时内容规则。
- 新增 CUE011 校验：检测 `ppt` / `post_text` 中的自我审查痕迹（此处省略、镜头一转、不可描述、此处不表等），提示换用不审查的模型重写。
- 第一部分规范补「成人向执行细则」。
- 新增 `tests/content-policy.test.mjs`。

## 1.0.1

文档与发布流程，功能无变化。

- README 安装段改为 npm 优先，GitHub 与本地检出作为备选。
- 新增 `.github/workflows/release.yml`：推 `v*` 标签即跑测试并用 Trusted Publishing（OIDC）发布，不需要 token 或 OTP。
- `package.json`：`repository.url` 规范化为 `git+https://...`，消除 npm 的自动修正警告。

## 1.0.0

首个公开版本。

- 四部分流程：写卡正文 / 初始化档案页 / 聊天页 CSS 与正则 / 变量面板（可选）。
- 每部分交付后停止，等待用户到平台手动验证；只有明确 PASS 才进入下一部分。
- 前三部分完成即为可玩版本，可选择组装、评估或继续做变量面板。
- 世界书规则层：知识 / 规则 / 路由 / 控制词四类职责，内容锚、格式字段锚、格式标记锚三类触发源，常驻预算与路由兜底校验（WB101–WB113）。
- 头脑风暴：需求模糊时先出方案、用户确认后再动手；每部分同样先方案后实现。
- 图像能力：设置卡弹窗 + 设置页常驻入口；缺密钥时强制提示；可选择「不接入图像模型」改用纯代码前端。
- 平台导出：按 40 键卡片结构组装，附组装报告与待验证清单。
- 四份创作规范随包分发（`docs/`），不依赖用户工作区。
