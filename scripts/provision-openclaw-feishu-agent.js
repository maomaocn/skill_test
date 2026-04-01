#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");

function printHelp() {
  console.log(`
创建或修复 OpenClaw Agent 与飞书机器人账号的一对一绑定。

用法:
  node scripts/provision-openclaw-feishu-agent.js [options]

必填:
  --agent-name <name>              Agent 显示名称

以下二选一:
  --feishu-app-id <cli_xxx> --feishu-app-secret <secret>
  --create-feishu-command <cmd>

可选:
  --agent-id <id>                 指定 Agent ID；默认由名称自动规范化
  --workspace <path>              指定 Agent workspace
  --agent-dir <path>              指定 Agent 目录
  --model <model>                 指定 Agent 模型
  --feishu-account-id <id>        指定飞书 account ID；默认 bot-<agentId>
  --feishu-bot-name <name>        飞书机器人名称；默认等于 Agent 名称
  --dm-policy <mode>              open | pairing | allowlist，默认 open
  --allow-from-json <json>        allowFrom 的 JSON 数组，默认 ["*"]
  --routing-mode <mode>           account | group | direct-peer，默认 account
  --chat-id <oc_xxx>              routing-mode=group 时必填
  --peer-open-id <ou_xxx>         routing-mode=direct-peer 时必填
  --config-path <path>            OpenClaw 配置路径；默认 OPENCLAW_CONFIG_PATH 或 ~/.openclaw/openclaw.json
  --backup-dir <path>             备份目录；默认 <stateDir>/backups
  --create-feishu-command <cmd>   外部飞书创建命令，返回 JSON 凭证
  --force-update-account          允许覆盖已存在的飞书账号配置
  --dm-scope <mode>               auto | preserve | main | per-peer | per-channel-peer | per-account-channel-peer
                                  默认 auto
  --doctor-fix <bool>             写入后执行 openclaw doctor --fix，默认 true
  --restart <mode>                gateway | none，默认 gateway
  --dry-run                       只预演，不写入
  --json                          以 JSON 输出结果
  --help                          显示帮助

外部创建命令返回格式:
  命令必须向 stdout 输出一个 JSON 对象，支持以下字段:
    {
      "appId": "cli_xxx",
      "appSecret": "secret",
      "accountId": "bot-sales",
      "botName": "Sales Bot",
      "dmPolicy": "open",
      "allowFrom": ["*"]
    }
`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      continue;
    }
    const key = token.slice(2);
    if (key === "dry-run" || key === "json" || key === "help" || key === "force-update-account") {
      args[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value == null || value.startsWith("--")) {
      throw new Error(`缺少 --${key} 的值`);
    }
    args[key] = value;
    i += 1;
  }
  return args;
}

function normalizeId(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

function boolFrom(value, defaultValue) {
  if (value == null) {
    return defaultValue;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  throw new Error(`无效的布尔值: ${value}`);
}

function defaultConfigPath() {
  if (process.env.OPENCLAW_CONFIG_PATH && process.env.OPENCLAW_CONFIG_PATH.trim()) {
    return path.resolve(process.env.OPENCLAW_CONFIG_PATH.trim());
  }
  return path.join(os.homedir(), ".openclaw", "openclaw.json");
}

function loadJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function ensureArrayJson(value, fallbackValue) {
  if (value == null) {
    return fallbackValue;
  }
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed)) {
    throw new Error("allowFrom 必须是 JSON 数组");
  }
  return parsed;
}

function ensureDir(dirPath, dryRun) {
  if (dryRun) {
    return;
  }
  fs.mkdirSync(dirPath, { recursive: true });
}

function maskSecret(secret) {
  if (!secret) {
    return "";
  }
  if (secret.length <= 8) {
    return "*".repeat(secret.length);
  }
  return `${secret.slice(0, 4)}...${secret.slice(-4)}`;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function resolveStateDir(configPath) {
  return path.dirname(configPath);
}

function resolveDefaultWorkspace(cfg, stateDir, agentId) {
  const configured = cfg?.agents?.defaults?.workspace;
  if (configured && typeof configured === "string" && configured.trim()) {
    const trimmed = configured.trim();
    const normalized = trimmed.replace(/[\\/]+$/, "");
    if (path.basename(normalized).toLowerCase() === "workspace") {
      return `${normalized}-${agentId}`;
    }
  }
  return path.join(stateDir, `workspace-${agentId}`);
}

function resolveAgentWorkspace(cfg, stateDir, agentId, explicitWorkspace) {
  if (explicitWorkspace && explicitWorkspace.trim()) {
    return path.resolve(explicitWorkspace.trim());
  }
  return path.resolve(resolveDefaultWorkspace(cfg, stateDir, agentId));
}

function resolveAgentDir(stateDir, agentId, explicitAgentDir) {
  if (explicitAgentDir && explicitAgentDir.trim()) {
    return path.resolve(explicitAgentDir.trim());
  }
  return path.join(stateDir, "agents", agentId, "agent");
}

function findAgent(cfg, agentId) {
  return (cfg?.agents?.list || []).find((entry) => normalizeId(entry.id) === agentId);
}

function bindingKey(match) {
  return [
    match.channel || "",
    match.accountId || "",
    match.peer?.kind || "",
    match.peer?.id || "",
    match.guildId || "",
    match.teamId || "",
  ].join("|");
}

function findBinding(cfg, match) {
  const key = bindingKey(match);
  return (cfg.bindings || []).find((binding) => bindingKey(binding.match || {}) === key);
}

function runExternalCreateCommand(command, envVars) {
  const result = childProcess.spawnSync(command, {
    shell: true,
    encoding: "utf8",
    env: { ...process.env, ...envVars },
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    throw new Error(`外部创建命令执行失败 (${result.status}): ${stderr || "无 stderr 输出"}`);
  }
  const stdout = (result.stdout || "").trim();
  if (!stdout) {
    throw new Error("外部创建命令没有输出内容");
  }
  let payload;
  try {
    payload = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`外部创建命令返回的不是合法 JSON: ${error.message}`);
  }
  if (!payload || typeof payload !== "object") {
    throw new Error("外部创建命令返回的 JSON 必须是对象");
  }
  return payload;
}

function resolveFeishuProvisioning(args, agentId, agentName) {
  const createCommand = args["create-feishu-command"];
  const explicit = {
    appId: args["feishu-app-id"],
    appSecret: args["feishu-app-secret"],
    accountId: args["feishu-account-id"],
    botName: args["feishu-bot-name"],
    dmPolicy: args["dm-policy"],
    allowFrom: args["allow-from-json"] ? ensureArrayJson(args["allow-from-json"], ["*"]) : undefined,
  };

  let external = {};
  if (createCommand) {
    external = runExternalCreateCommand(createCommand, {
      OPENCLAW_AGENT_ID: agentId,
      OPENCLAW_AGENT_NAME: agentName,
      OPENCLAW_FEISHU_ACCOUNT_ID: explicit.accountId || `bot-${agentId}`,
      OPENCLAW_FEISHU_BOT_NAME: explicit.botName || agentName,
    });
  }

  const appId = explicit.appId || external.appId;
  const appSecret = explicit.appSecret || external.appSecret;
  if (!appId || !appSecret) {
    throw new Error(
      "必须提供 --feishu-app-id/--feishu-app-secret，或者提供 --create-feishu-command",
    );
  }

  return {
    accountId: normalizeId(explicit.accountId || external.accountId || `bot-${agentId}`),
    appId,
    appSecret,
    botName: explicit.botName || external.botName || agentName,
    dmPolicy: explicit.dmPolicy || external.dmPolicy || "open",
    allowFrom: explicit.allowFrom || external.allowFrom || ["*"],
  };
}

function buildBindingMatch(args, accountId) {
  const routingMode = String(args["routing-mode"] || "account").trim().toLowerCase();
  if (routingMode === "account") {
    return {
      routingMode,
      match: { channel: "feishu", accountId },
    };
  }
  if (routingMode === "group") {
    const chatId = String(args["chat-id"] || "").trim();
    if (!chatId) {
      throw new Error("routing-mode=group 时必须提供 --chat-id");
    }
    return {
      routingMode,
      match: { channel: "feishu", peer: { kind: "group", id: chatId } },
    };
  }
  if (routingMode === "direct-peer") {
    const peerOpenId = String(args["peer-open-id"] || "").trim();
    if (!peerOpenId) {
      throw new Error("routing-mode=direct-peer 时必须提供 --peer-open-id");
    }
    return {
      routingMode,
      match: { channel: "feishu", peer: { kind: "direct", id: peerOpenId } },
    };
  }
  throw new Error(`不支持的 routing-mode: ${routingMode}`);
}

function maybeSetDmScope(cfg, dmScopeMode) {
  const current = cfg.session?.dmScope;
  if (dmScopeMode === "preserve") {
    return { changed: false, value: current || null };
  }
  if (dmScopeMode === "auto") {
    if (current && current !== "main") {
      return { changed: false, value: current };
    }
    cfg.session = { ...(cfg.session || {}), dmScope: "per-account-channel-peer" };
    return { changed: true, value: "per-account-channel-peer" };
  }
  cfg.session = { ...(cfg.session || {}), dmScope: dmScopeMode };
  return { changed: current !== dmScopeMode, value: dmScopeMode };
}

function createBackup(configPath, backupDir, dryRun) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `openclaw.json.${timestamp}.bak`);
  if (!dryRun) {
    ensureDir(backupDir, false);
    fs.copyFileSync(configPath, backupPath);
  }
  return backupPath;
}

function commandExists(command) {
  const checker = process.platform === "win32" ? "where" : "which";
  const result = childProcess.spawnSync(checker, [command], {
    encoding: "utf8",
    stdio: "ignore",
    windowsHide: true,
  });
  return result.status === 0;
}

function maybeRunOpenClawCommand(command, dryRun, warnings) {
  if (dryRun) {
    return { skipped: true, reason: "dry-run" };
  }
  if (!commandExists("openclaw")) {
    warnings.push(`跳过 "${command}"，因为系统中未找到 openclaw 命令`);
    return { skipped: true, reason: "missing-openclaw" };
  }
  const result = childProcess.spawnSync(command, {
    shell: true,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    warnings.push(
      `命令执行失败: ${command}${result.stderr ? ` | stderr: ${result.stderr.trim()}` : ""}`,
    );
    return { skipped: true, reason: "failed" };
  }
  return { skipped: false, reason: null };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const agentName = String(args["agent-name"] || "").trim();
  if (!agentName) {
    throw new Error("必须提供 --agent-name");
  }

  const agentId = normalizeId(args["agent-id"] || agentName);
  if (!agentId) {
    throw new Error("无法从提供的名称生成合法的 Agent ID");
  }
  if (agentId === "main") {
    throw new Error('"main" 是默认 Agent 的保留 ID，请使用其他 --agent-id');
  }

  const dryRun = Boolean(args["dry-run"]);
  const outputJson = Boolean(args.json);
  const configPath = path.resolve(args["config-path"] || defaultConfigPath());
  if (!fs.existsSync(configPath)) {
    throw new Error(`未找到 OpenClaw 配置文件: ${configPath}`);
  }

  const cfg = loadJson(configPath);
  const stateDir = resolveStateDir(configPath);
  const backupDir = path.resolve(args["backup-dir"] || path.join(stateDir, "backups"));
  const agentWorkspace = resolveAgentWorkspace(cfg, stateDir, agentId, args.workspace);
  const agentDir = resolveAgentDir(stateDir, agentId, args["agent-dir"]);
  const feishu = resolveFeishuProvisioning(args, agentId, agentName);
  const { routingMode, match } = buildBindingMatch(args, feishu.accountId);
  const warnings = [];

  const next = clone(cfg);
  next.channels = next.channels || {};
  next.channels.feishu = next.channels.feishu || { enabled: true };
  next.channels.feishu.accounts = next.channels.feishu.accounts || {};
  next.agents = next.agents || {};
  next.agents.list = Array.isArray(next.agents.list) ? next.agents.list : [];
  next.bindings = Array.isArray(next.bindings) ? next.bindings : [];

  const existingAgent = findAgent(next, agentId);
  let agentStatus = "reused";
  if (!existingAgent) {
    next.agents.list.push({
      id: agentId,
      name: agentName,
      workspace: agentWorkspace,
      agentDir,
      ...(args.model ? { model: args.model } : {}),
    });
    agentStatus = "created";
  } else {
    if (!existingAgent.workspace) {
      existingAgent.workspace = agentWorkspace;
    }
    if (!existingAgent.agentDir) {
      existingAgent.agentDir = agentDir;
    }
    if (args.model) {
      existingAgent.model = args.model;
    }
  }

  const existingAccount = next.channels.feishu.accounts[feishu.accountId];
  let accountStatus = "reused";
  if (!existingAccount) {
    next.channels.feishu.accounts[feishu.accountId] = {
      appId: feishu.appId,
      appSecret: feishu.appSecret,
      botName: feishu.botName,
      dmPolicy: feishu.dmPolicy,
      allowFrom: feishu.allowFrom,
      enabled: true,
    };
    accountStatus = "created";
  } else {
    const sameCredentials =
      existingAccount.appId === feishu.appId && existingAccount.appSecret === feishu.appSecret;
    if (!sameCredentials && !args["force-update-account"]) {
      throw new Error(
        `飞书账号 "${feishu.accountId}" 已存在且凭证不同。如需覆盖，请显式传入 --force-update-account。`,
      );
    }
    if (!sameCredentials) {
      existingAccount.appId = feishu.appId;
      existingAccount.appSecret = feishu.appSecret;
      accountStatus = "updated";
    }
    if (!existingAccount.botName && feishu.botName) {
      existingAccount.botName = feishu.botName;
    }
    if (!existingAccount.dmPolicy && feishu.dmPolicy) {
      existingAccount.dmPolicy = feishu.dmPolicy;
    }
    if (!existingAccount.allowFrom && feishu.allowFrom) {
      existingAccount.allowFrom = feishu.allowFrom;
    }
    existingAccount.enabled = existingAccount.enabled !== false;
  }

  const existingBinding = findBinding(next, match);
  let bindingStatus = "reused";
  if (!existingBinding) {
    next.bindings.push({ agentId, match });
    bindingStatus = "created";
  } else if (normalizeId(existingBinding.agentId) !== agentId) {
    throw new Error(
      `绑定冲突: ${JSON.stringify(match)} 已被 Agent "${existingBinding.agentId}" 占用`,
    );
  }

  const dmScopeMode = String(args["dm-scope"] || "auto").trim().toLowerCase();
  const dmScope = maybeSetDmScope(next, dmScopeMode);

  const summary = {
    status:
      dryRun || [agentStatus, accountStatus, bindingStatus].includes("created") ? "planned" : "reused",
    configPath,
    backupPath: createBackup(configPath, backupDir, true),
    agent: {
      status: agentStatus,
      id: agentId,
      name: agentName,
      workspace: agentWorkspace,
      agentDir,
      model: args.model || existingAgent?.model || null,
    },
    feishu: {
      status: accountStatus,
      accountId: feishu.accountId,
      appId: feishu.appId,
      appSecretMasked: maskSecret(feishu.appSecret),
      botName: feishu.botName,
      dmPolicy: feishu.dmPolicy,
      allowFrom: feishu.allowFrom,
    },
    binding: {
      status: bindingStatus,
      routingMode,
      match,
    },
    session: {
      dmScope: dmScope.value,
      changed: dmScope.changed,
    },
    warnings,
  };

  if (!dryRun) {
    ensureDir(agentWorkspace, false);
    ensureDir(agentDir, false);
    summary.backupPath = createBackup(configPath, backupDir, false);
    fs.writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");

    if (boolFrom(args["doctor-fix"], true)) {
      maybeRunOpenClawCommand("openclaw doctor --fix", false, warnings);
    }
    if (String(args.restart || "gateway").trim().toLowerCase() === "gateway") {
      maybeRunOpenClawCommand("openclaw gateway restart", false, warnings);
    }
    summary.status = warnings.length > 0 ? "applied-with-warnings" : "applied";
  }

  if (outputJson) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(`状态: ${summary.status}`);
  console.log(`配置文件: ${summary.configPath}`);
  console.log(`备份文件: ${summary.backupPath}`);
  console.log(`Agent: ${summary.agent.id} (${summary.agent.status})`);
  console.log(`工作区: ${summary.agent.workspace}`);
  console.log(`Agent 目录: ${summary.agent.agentDir}`);
  console.log(`飞书账号: ${summary.feishu.accountId} (${summary.feishu.status})`);
  console.log(`飞书 App ID: ${summary.feishu.appId}`);
  console.log(`机器人名称: ${summary.feishu.botName}`);
  console.log(`绑定: ${JSON.stringify(summary.binding.match)} (${summary.binding.status})`);
  console.log(`DM Scope: ${summary.session.dmScope}${summary.session.changed ? " (已更新)" : ""}`);
  if (warnings.length > 0) {
    console.log("警告:");
    for (const warning of warnings) {
      console.log(`- ${warning}`);
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`错误: ${error.message}`);
  process.exit(1);
}
