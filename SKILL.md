---
name: openclaw-feishu-agent-provisioning
description: 用脚本自动完成 OpenClaw Agent 与飞书机器人账号的一对一创建和绑定。适用于创建或复用 OpenClaw Agent、向 channels.feishu.accounts 新增飞书账号、写入 bindings 路由、修复飞书绑定关系，或在已有外部创建命令时完成从飞书机器人创建到 OpenClaw 绑定的整套流程。当用户提到“创建飞书机器人”“新增飞书账号”“绑定飞书机器人和 Agent”“为 Agent 配一个飞书机器人”“创建 OpenClaw Agent 并绑定飞书”“修复飞书绑定”“一个 Agent 对应一个飞书机器人”等请求时，应优先使用本技能。
---

# openclaw-feishu-agent-provisioning

为 OpenClaw Agent 创建或复用一个专属飞书机器人，并完成账号写入与路由绑定。

## 创建入口

本技能优先走脚本自动处理，不手工改 JSON。

飞书机器人创建有两种入口：

- 已有 `appId` 和 `appSecret`
- 已有会返回 JSON 的外部创建命令

如果两者都没有，先让用户去官方页面创建机器人，再继续后续绑定：

`https://open.feishu.cn/page/openclaw?form=multiAgent`

说明原则：

- 不要求用户手动配置权限、回调或内部字段
- 只告诉用户去哪里、填什么、发回什么
- 收到凭证后再继续自动处理

## 路由绑定方案

### 方案 1：账户级绑定

该飞书账号的所有消息都会路由到指定 Agent。

适用场景：

- 一个机器人专门服务一个 Agent
- 一个 Agent 对应一个独立飞书机器人

生成的绑定：

```json
{ "agentId": "sales-assistant", "match": { "channel": "feishu", "accountId": "bot-sales-assistant" } }
```

### 方案 2：群聊级绑定

特定群聊的消息会路由到指定 Agent。

适用场景：

- 只让某个群聊接入指定 Agent
- 同一套飞书账号体系下，不同群聊分给不同 Agent

生成的绑定：

```json
{ "agentId": "sales-assistant", "match": { "channel": "feishu", "peer": { "kind": "group", "id": "oc_xxx" } } }
```

### 方案 3：单聊用户级绑定

特定用户与机器人的单聊消息会路由到指定 Agent。

适用场景：

- 只让某个用户的私聊进入指定 Agent
- 需要按用户精确隔离消息入口

生成的绑定：

```json
{ "agentId": "sales-assistant", "match": { "channel": "feishu", "peer": { "kind": "direct", "id": "ou_xxx" } } }
```

注意：

- 群聊级和单聊用户级绑定都比账户级更具体
- 检测到绑定已被其他 Agent 占用时，不直接覆盖

## 使用方式

### 交互模式

用户如果说“创建飞书机器人并绑定 Agent”或“给 Agent 配一个专属飞书机器人”，按下面流程收集信息：

1. Agent 名称
2. Agent ID 或用途说明
3. 飞书创建入口：`appId/appSecret` 或外部创建命令
4. 路由模式：账户级、群聊级或单聊用户级
5. 群聊 ID 或用户 `open_id`（仅非账户级绑定时需要）
6. 先预演，再正式执行

如果缺少飞书凭证，直接发这段短话术：

```text
先去这个页面创建飞书机器人：
https://open.feishu.cn/page/openclaw?form=multiAgent

只要 3 步：
1. 填机器人名称
2. 选头像
3. 把生成的 appId 和 appSecret 发我

页面会自动配好权限和回调。
```

### 命令行调用

```powershell
# 账户级绑定
node scripts/provision-openclaw-feishu-agent.js `
  --agent-name "销售助理" `
  --agent-id sales-assistant `
  --feishu-account-id bot-sales-assistant `
  --feishu-bot-name "销售助理机器人" `
  --feishu-app-id cli_xxx `
  --feishu-app-secret yyy `
  --routing-mode account `
  --dry-run `
  --json
```

```powershell
# 群聊级绑定
node scripts/provision-openclaw-feishu-agent.js `
  --agent-name "销售助理" `
  --feishu-app-id cli_xxx `
  --feishu-app-secret yyy `
  --routing-mode group `
  --chat-id oc_xxx `
  --dry-run `
  --json
```

```powershell
# 外部命令创建飞书机器人后再绑定
node scripts/provision-openclaw-feishu-agent.js `
  --agent-name "销售助理" `
  --create-feishu-command "powershell -File C:\internal\create-feishu-bot.ps1" `
  --routing-mode account `
  --dry-run `
  --json
```

外部命令返回格式见 [external-feishu-create-command.md](./references/external-feishu-create-command.md)。

## 参数说明

| 参数 | 必填 | 说明 |
|------|------|------|
| `--agent-name` | 是 | Agent 显示名称 |
| `--agent-id` | 否 | Agent ID，默认由名称自动生成 |
| `--feishu-app-id` | 条件必填 | 飞书 App ID，格式 `cli_xxx` |
| `--feishu-app-secret` | 条件必填 | 飞书 App Secret |
| `--create-feishu-command` | 条件必填 | 外部飞书创建命令，和飞书凭证二选一 |
| `--feishu-account-id` | 否 | 飞书账号 ID，默认 `bot-<agentId>` |
| `--feishu-bot-name` | 否 | 机器人名称，默认等于 Agent 名称 |
| `--routing-mode` | 否 | `account` / `group` / `direct-peer`，默认 `account` |
| `--chat-id` | 否 | 群聊 ID，群聊级绑定时必填 |
| `--peer-open-id` | 否 | 用户 `open_id`，单聊用户级绑定时必填 |
| `--config-path` | 否 | OpenClaw 配置文件路径 |
| `--force-update-account` | 否 | 飞书账号已存在但凭证不同的时候允许覆盖 |
| `--doctor-fix` | 否 | 写入后是否执行 `openclaw doctor --fix`，默认 `true` |
| `--restart` | 否 | `gateway` / `none`，默认 `gateway` |
| `--dry-run` | 否 | 只预演，不写入 |
| `--json` | 否 | 以 JSON 输出结果 |

## 对用户的提示风格

和用户沟通时，保持和 `feishu-bot-manager` 一致的简洁风格：

- 先说结果，再说下一步
- 一次只要当前最少必要信息
- 优先用短句和短列表，不写大段解释
- 少提内部字段名，必要时换成用户能理解的表达
- 不让用户自己排查权限、回调、JSON 结构
- 失败时先说明原因，再说明需要用户补什么

推荐话术：

```text
还差以下信息，收到后我继续处理：
- Agent 名称
- appId
- appSecret
```

```text
当前还不能继续。

原因：
- 该账号已被其他 Agent 占用

请确认：
1. 继续复用现有配置
2. 改用新的账号 ID
```

```text
已处理完成。
- Agent：销售助理 / sales-assistant
- 飞书机器人：bot-sales-assistant
- 接入方式：account

如有需要，我可以继续补做检查。
```

## 执行流程

1. 检查 `openclaw.json`、现有 Agent、现有飞书账号和现有绑定
2. 确认飞书创建入口可用；没有凭证时先引导去官方页面创建
3. 用脚本预演，确认不会覆盖错误对象或产生绑定冲突
4. 去掉 `--dry-run` 正式写入配置、创建或复用 Agent、写入飞书账号和绑定
5. 视参数执行 `openclaw doctor --fix` 与 `openclaw gateway restart`
6. 返回简洁结果，说明状态、关键 ID、是否存在警告

## 输出格式

默认返回“结论 + 关键信息 + 下一步”。

推荐格式：

```text
处理结果：applied
- Agent：销售助理 / sales-assistant
- 飞书机器人：销售助理机器人 / bot-sales-assistant
- 结果：已完成关联
- 验证：已执行 dry run，已写入配置，未重启 gateway

下一步：
- 暂无额外操作
```

如果当前被阻塞，优先这样写：

```text
当前还不能继续。

原因：
- 还缺 appId
- 还缺 appSecret

请先完成以下操作：
1. 打开创建页面
2. 创建机器人
3. 把 appId 和 appSecret 发我
```

## 注意事项

- 优先使用脚本，不手工改 JSON
- 默认先跑 `--dry-run`
- 保持幂等，可重复执行
- 如果绑定已归属其他 Agent，拒绝覆盖
- 如果飞书账号已存在且凭证不同，只有显式传了 `--force-update-account` 才允许覆盖
- 最终回复里不要输出明文 `appSecret`
- 缺少 `openclaw` CLI、`doctor` 失败或 `gateway restart` 失败时要明确告知

## 触发示例

以下请求都应该触发这个技能：

- 创建一个新的 OpenClaw Agent，并绑定专属飞书机器人
- 为一个新流程创建 Agent 和飞书机器人
- 修复某个 Agent 的飞书绑定
- 调用内部命令创建飞书机器人，并自动写入 OpenClaw
- 给这个 Agent 配一个飞书机器人
- 新增一个飞书机器人账号并绑定到 OpenClaw
- 一个 Agent 对应一个飞书机器人，帮我配一下
