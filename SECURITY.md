# 安全说明

## 本仓库不含任何 API Key

插件源码、规范文档、测试与示例中都没有真实密钥。测试里出现的 `sk-seedream-test` 一类字符串是假值，只用于验证读写逻辑。

## 密钥存在哪里

| 数据 | 位置 | 说明 |
|---|---|---|
| 图像模型密钥（Seedream / Recraft） | `~/.dsh/.credentials.yaml` 的 `refs` 段 | 通过 DSH 凭据服务读写；写入前自动备份，保留其他插件的凭据 |
| Seedream 模型选择 | 同文件的 `RP_CARD_SEEDREAM_MODEL` | 非密钥；只保存模型 ID，省略时用默认 `doubao-seedream-5-0-flash-260915` |
| 是否接入图像模型 | 同文件的 `RP_CARD_IMAGE_MODE`（`keys` / `none`） | 选择「不接入」后不再弹设置卡 |
| 常用平台网址 | `~/.dsh/rp-card-platform.json` | 仅保存用户确认的根地址、确认状态与更新时间，不含账号密码或验证码 |
| 生成的作品产物 | 用户当前工作区 | `card.json`、`part-*.json`、`0X-*` 等；不写系统目录 |

插件不会把密钥写入工作区、日志或卡片 JSON。

## 环境变量（可选）

密钥也可以放在环境变量里，优先级高于凭据文件：

```text
IMAGE_GEN_PROVIDER_API_KEY   Seedream（火山方舟）
RECRAFT_API_KEY             Recraft
RP_CARD_SEEDREAM_MODEL      Seedream 模型 ID（可选）
```

## 网络请求

只有在用户主动生成图像时，插件代码才会请求：

- `https://ark.cn-beijing.volces.com/api/v3`（Seedream）
- `https://external.api.recraft.ai/v1`（Recraft）

平台导入、保存与创作图库图片上传属于用户主动发起的浏览器操作：经用户明确要求，原生电脑操作能力在用户已登录的 Chrome 中访问用户确认的风月网址，导入用户指定的 JSON、保存，或上传用户指定的本地图片并复制平台返回的图片地址。平台可能使用自己的图片 CDN（实测复制到的图片地址在 `catai.wiki`）。此类操作不会静默发起，不把作品或图片发送到与用户确认的风月平台无关的第三方位置，也不收集或代填账号密码、验证码。

图像资源回填使用的 `image_asset set_url` 只把取得的长效图片地址写入本地资源清单，不下载或上传图片本体。

## 报告问题

发现密钥泄漏或安全问题，请开 issue 并**不要**在 issue 里粘贴任何真实密钥。若已泄漏，请立刻到对应服务商后台吊销并重新生成。
