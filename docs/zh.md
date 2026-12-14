# DSH hooks（中文）

[English](../README.md) | 中文

一个适配 DeepSeek Harness 的原生 hooks 引擎，**不是** Claude Code 桥接器。
它读取 Claude Code 形状的 `hooks.json`，按事件/matcher 执行命令，把退出码和
JSON 映射成 DSH 的放行、拒绝、询问、阻断或上下文注入。

当前版本：**0.1.1**。支持 DSH `>=0.2.2-rc.5 <0.4.0`，已在
`0.2.2-rc.5` 和 `0.3.0-rc.2` 上验证。29 个自动化测试 + 7 条真实事件路径；见
[TEST-MATRIX.md](TEST-MATRIX.md) 和 [ISSUES.md](ISSUES.md)。变更见
[CHANGELOG.md](../CHANGELOG.md)。

## 安装

已发布到 npm：`@will2zhaoyc/dsh-hooks@0.1.1`（`latest`）：

```sh
npm install @will2zhaoyc/dsh-hooks@0.1.1
# 或：npm install @will2zhaoyc/dsh-hooks@latest
```

之前的 `beta` tag 仍在 `0.1.0-beta.1`；`alpha` 仍在 `0.1.0-alpha.3`。

也可以把仓库目录作为本地 bundle 安装：

- **Plugins** > **Add plugin**，选择仓库目录；或
- 在支持 `plugin_manager` 的 agent 里，用 `install_bundle` 指向该目录。

本地安装是 link，移动源码目录需要重新安装。

## 示例

[`examples/toolchain`](../examples/toolchain/guide.md) 是作者自己的 macOS
Homebrew + mise + OrbStack 配置：PreToolUse 守卫、SessionStart 项目提示、
BASH_ENV 自动激活 mise，以及常驻 policy。复制到 `~/.dsh/hooks/` 后按自己的
机器改包名列表即可。

## 能力

| Claude Code | DSH | 能力 |
|---|---|---|
| `SessionStart` | `agent/created` | 注入 context |
| `UserPromptSubmit` | `agent/pre-step` | 拒绝或追加 context |
| `PreToolUse` | `tools/pre-execute` | deny / ask；不能改写参数 |
| `PostToolUse` | `tools/post-execute` | 阻断结果或追加 context |
| `Stop` | `agent/turn-stopping` | 通过 steer 继续；带防循环 |
| `SubagentStop` | `subagent/end` | 只能观察 |
| `PreCompact` | `compaction/start` | 只能观察 |
| `SessionEnd` | `session/disposed` | 只能观察 |
| `Notification` | `agent/error` | 只能观察 |
| `PermissionRequest` | v1 未接线 | 用 PreToolUse 的 ask |

## 配置

默认 `~/.dsh/hooks.json`，可用 `DSH_HOOKS_CONFIG` 覆盖。完整字段和事件映射见
[README.md](../README.md)；最小示例：

```json
{
  "PreToolUse": [
    {
      "matcher": "bash",
      "hooks": [
        { "type": "command", "command": "node \"$HOME/.dsh/hooks/guard.mjs\"", "timeout": 10 }
      ]
    }
  ]
}
```

`hooks` 每个事件重读；`systemPromptFile` 每次组装重读；`env` 在插件激活时采样。

## 开发

```sh
npm test
```

29 个测试；无运行时依赖；CI 在 Node 22/24 上跑同一命令。

## 许可证

MIT，见 [LICENSE](../LICENSE)。
