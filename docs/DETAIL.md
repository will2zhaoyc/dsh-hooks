# DSH 钩子

这是一个适配 DSH 的通用 hooks 引擎，不是 Claude Code 桥接器。它读取
`~/.dsh/hooks.json`，按事件和 matcher 执行命令，把退出码/JSON 映射成 DSH 的
放行、拒绝、询问、阻断或上下文注入。

## 它能做什么

- **事件覆盖**：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、
  `PostToolUse`、`Stop`、`SubagentStop`、`PreCompact`、`SessionEnd`、
  `Notification`。
- **配置兼容**：hooks 数组、`matcher` 正则、`type: "command"`、`timeout`、
  `exit 2` + stderr、`hookSpecificOutput.permissionDecision` 等写法与
  Claude Code 一致。
- **DSH 增强**：`systemPromptFile` 常驻提示词、`env` 注入（如 `BASH_ENV`），
  以及 DSH 的 `ask` 审批决策。
- **策略外置**：具体规则在 `~/.dsh/hooks/toolchain-guard.mjs`；改规则不需要
  改插件名、重装插件或重启 DSH。

## 能力边界

| Claude Code | DSH 映射 | 能否阻断 |
|---|---|---|
| `SessionStart` | `agent/created` | 不能阻止创建，只能注入上下文 |
| `UserPromptSubmit` | `agent/pre-step` | 能拒绝提示或追加上下文 |
| `PreToolUse` | `tools/pre-execute` | 能 `deny` / `ask`；不能改写 `tool_input` |
| `PostToolUse` | `tools/post-execute` | 能阻断结果或追加上下文 |
| `Stop` | `agent/turn-stopping` | 能通过 steer 强制继续一轮 |
| `SubagentStop` | `subagent/end` | 只能观察 |
| `PreCompact` | `compaction/start` | 只能观察 |
| `SessionEnd` | `session/disposed` | 只能观察 |
| `Notification` | `agent/error` | 只能观察 |

`PermissionRequest` 在 v1 未单独接线；常见的权限判断请用 `PreToolUse` 的
`ask`。

## 配置

默认 `~/.dsh/hooks.json`，可用 `DSH_HOOKS_CONFIG` 覆盖。示例：

```json
{
  "enabled": true,
  "systemPromptFile": "~/.dsh/hooks/toolchain-policy.md",
  "env": { "BASH_ENV": "~/.dsh/hooks/mise-bash-env.sh" },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "bash",
        "hooks": [
          { "type": "command", "command": "node \"$HOME/.dsh/hooks/toolchain-guard.mjs\"", "timeout": 10 }
        ]
      }
    ]
  }
}
```

- `matcher` 是正则或 `*`；`PreToolUse` 匹配工具名，`SessionStart` 匹配来源。
- `timeout` 单位是秒；也支持 `timeoutMs`。
- 退出 `0` 放行；退出 `2` 阻断并用 stderr 作为原因；其他退出码视为非阻断错误。
- 脚本以 `/bin/bash -c` 运行，cwd 是会话目录，stdin 是 JSON 事件。
- `hooks` 每个事件重新读取，改 hook 不用重载；`systemPromptFile` 每次组装重读；
  `env` 在插件激活时采样，改 `env` 后需要在 Plugins 里禁用/启用一次。

## 安全

Hook 以 Host 权限运行，`~/.dsh/hooks.json` 及其脚本应视为可信代码。它不是
沙箱；配置读取失败或脚本非阻断错误会放行，只有明确 `exit 2` 或
`permissionDecision: "deny"` 才会拦截。

## 关闭

在 **Plugins** 中禁用/移除 `dsh-hooks`；或在 `~/.dsh/hooks.json` 设
`"enabled": false`。配置在每个事件上重新读取，不必重启。
