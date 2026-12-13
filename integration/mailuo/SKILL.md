---
name: mailuo
description: 用户说“打开脉络侧栏”、调用 $mailuo 或要求在 Codex 侧栏实时回顾当前对话和同项目对话的关联时使用。普通文字总结无需启动侧栏。
---

# 打开脉络侧栏

使用本技能目录中的 `scripts/open.mjs`，将脚本路径解析为绝对路径，保留当前会话的 `CODEX_THREAD_ID`。请勿运行用户当前项目中的同名脚本。

1. 检查是否有 `mcp__codex_app__open_in_codex` 工具。可用时，在同一次 `functions.exec` 内用 `tools.exec_command` 执行 `node "<脚本绝对路径>"`，保留命令结果供下一步使用。
2. 确认退出码为 0，标准输出去掉首尾空白后为单行 `http://127.0.0.1:<端口>/#ticket=...` 地址。将完整地址作为 `url` 调用 `tools.mcp__codex_app__open_in_codex({placement:"right", target:{type:"browser", url}})`。省略 `threadId`，让面板打开在当前对话。
3. 工具不可用时，直接执行 `node "<脚本绝对路径>" --browser`，向用户说明打开位置。

票据仅供本地面板使用。不要打印命令输出、完整工具返回或链接，不要把票据发到聊天里。根据执行结果简短说明打开位置或错误原因。
