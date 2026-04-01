# 外部飞书创建命令

当用户希望真正做到端到端自动化，包括“创建飞书机器人凭证”这一步，但本地环境里没有现成的飞书创建脚本或 API 时，使用这份说明。

## 为什么需要这个入口

OpenClaw 和已安装的飞书插件原生支持：

- `agents.list`：存放 Agent 定义
- `channels.feishu.accounts`：存放飞书多账号凭证
- `bindings`：存放路由绑定

但在一个通用本地环境里，不一定存在“自动创建飞书机器人并返回 `appId` 和 `appSecret`”的官方命令。

所以这个技能支持一个外部命令钩子：

```text
--create-feishu-command "<你的命令>"
```

这个命令负责创建或获取飞书机器人凭证，并将结果以单个 JSON 对象输出到 stdout。

如果没有内部命令，就改用这个用户入口：

`https://open.feishu.cn/page/openclaw?form=multiAgent`

这是这个技能首选的人工引导入口。请这样告诉用户：

- 打开页面
- 输入机器人名称
- 选择头像
- 页面会自动配置权限和回调
- 复制生成的 `appId` 和 `appSecret`
- 把它们发回来，继续执行 OpenClaw 自动绑定

## JSON 返回格式

最少需要：

```json
{
  "appId": "cli_xxx",
  "appSecret": "secret"
}
```

推荐返回：

```json
{
  "appId": "cli_xxx",
  "appSecret": "secret",
  "accountId": "bot-sales-assistant",
  "botName": "销售助理机器人",
  "dmPolicy": "open",
  "allowFrom": ["*"]
}
```

## 传给命令的环境变量

脚本执行外部命令前，会注入这些环境变量：

- `OPENCLAW_AGENT_ID`
- `OPENCLAW_AGENT_NAME`
- `OPENCLAW_FEISHU_ACCOUNT_ID`
- `OPENCLAW_FEISHU_BOT_NAME`

可以用这些值保持内部脚本的命名一致性。

## 示例

```powershell
node scripts/provision-openclaw-feishu-agent.js `
  --agent-name "销售助理" `
  --create-feishu-command "powershell -File C:\internal\create-feishu-bot.ps1" `
  --json
```

## 失败处理规则

- 如果命令退出码非 0，立即停止，并输出 stderr。
- 如果 stdout 不是合法 JSON，立即停止，并报告原因。
- 不允许用半解析成功的凭证继续执行。
