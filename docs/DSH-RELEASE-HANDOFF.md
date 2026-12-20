# DSH 发布成功后的派单步骤

将以下说明交给负责 dsh-rp-card 发布的 DSH agent。发布成功前不要触发移植。移植失败需报告，不改变已发布版本。

1. 确认 npm 发布成功，取得正式版本 V。进入 D:\评估\dsh-rp-card-mcp，运行 npm.cmd --silent run sync:upstream -- trigger V。
2. 读取 JSON 的 status 和 next。ready 时运行 npm.cmd --silent run sync:upstream -- claim V，保存 token 和绝对 project 路径。
3. 调用 codex_ask，传 cwd 为 project，label 为 dsh-rp-card-V，new_thread=true，purpose=implement，wait_seconds=15。message 使用下方任务说明。不要额外指定精确模型 ID。记录返回的 thread_id、turn_id、model 和 model_fallback。
4. 运行 npm.cmd --silent run sync:upstream -- dispatched V TOKEN THREAD TURN MODEL FALLBACK。无回退时 FALLBACK 填 none，有回退时填写实际回退说明并向发布者报告。参数含空格时加引号。
5. 若 status=running，使用 codex_poll，传 thread_id、turn_id、wait_seconds=60。每轮运行 heartbeat V TOKEN 续期，直到桥接返回终态。若 ask 已完成，直接进入下一步。
6. 仅在桥接确认成功结束后运行 complete V TOKEN，再运行 verify V。检查 SYNC-REPORT.md、实际差异、测试日志和 tested 状态，将结果交给人工审查。
7. 桥接失败或取消时运行 fail V TOKEN "原因"。若请求超时且无法确定是否已派单，保留状态，先用桥接状态和历史核实。不要重复派单。

| 状态 | 操作 |
|---|---|
| ready | claim 后派单 |
| dispatching | 核实桥接是否已接单，避免重复派单 |
| running | 使用记录的 turn_id 继续 poll |
| awaiting_test | verify |
| tested | 通知人工审查 |
| failed | 查看原因，测试失败可修复后 verify；派单失败核实停止后 retry |
| stalled | 先核实旧任务停止，再 retry 并重新 claim |
| blocked / legacy | 核实停止后 archive，再 trigger |
| acknowledged / baseline | 无需派单 |

如果 ask 已返回成功但缺少 thread_id 或 turn_id，记录桥接结果，使用 complete 的派单令牌进入验收。若桥接失败无法取得标识，使用 fail 记录原因。无法确认桥接状态时应报告待人工核实。

人工审查后合并候选源码，再由操作者执行 ack。不要自动合并、推送或发布 codex-release。

## 可复制的 codex_ask message

在指定 cwd 中读取 docs/CODEX-SYNC-TASK.md，按其要求将 .sync-input/before 到 .sync-input/after 的上游变更移植到 Codex MCP 项目。保留本地安全措施，补充回归测试和文档，写入 SYNC-REPORT.md。完成后报告实际修改和测试结果。禁止合并、推送或发布。
