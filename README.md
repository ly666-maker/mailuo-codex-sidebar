# 脉络 · Codex 对话侧栏

[![Windows 测试](https://github.com/ly666-maker/mailuo-codex-sidebar/actions/workflows/test.yml/badge.svg)](https://github.com/ly666-maker/mailuo-codex-sidebar/actions/workflows/test.yml)

在 Windows 版 Codex 的右侧查看当前对话的进展、待办和最近改动。切换对话时，侧栏会自动跟随。想回顾同项目的另一条对话，可以直接在侧栏预览，保留当前工作位置。

**[下载 ZIP](https://github.com/ly666-maker/mailuo-codex-sidebar/archive/refs/heads/main.zip)** · [使用说明](docs/使用说明.md) · [技术说明](docs/技术说明.md) · [问题反馈](https://github.com/ly666-maker/mailuo-codex-sidebar/issues)

## 快速开始

1. 在 Windows 上准备好 Codex 桌面端和 [Node.js](https://nodejs.org/) 24 或更高版本。可在 PowerShell 运行 `node --version` 检查版本。
2. 下载上方 ZIP，**完整解压到长期保留的目录**。如果用 Git，也可以运行 `git clone https://github.com/ly666-maker/mailuo-codex-sidebar.git`。
3. 在解压或克隆后的项目目录双击 **安装脉络.cmd**，或在该目录运行 `npm run setup`。安装会添加 `$mailuo` 技能，立即启动监听，并为当前 Windows 用户启用登录自启动。
4. 在 Codex 桌面端打开本地对话，等待右侧出现「实时同步」。若未出现，在对话中发送 `$mailuo`，也可以在项目目录运行 `npm start` 用默认浏览器查看。

只想手动打开时，第 3 步改用 `npm run skill -- --manual`。如果已经启用自启动，可用 `npm run auto:off` 关闭。安装后请保留项目文件夹的位置和名称。

## 侧栏预览

下图使用虚构的「旅行手账」项目。点击关联标题可预览摘要，点「返回」可回到原阅读位置。要在另一条对话中继续工作，点击标题旁的 ↗。

| 跟随当前对话 | 预览同项目对话 |
| :---: | :---: |
| <img src="artifacts/sidebar-470.png" width="300" alt="当前对话的最新进展、待办和最近变更"> | <img src="artifacts/sidebar-back.png" width="250" alt="预览离线地图缓存对话并返回原对话"> |

## 常用命令

在项目根目录运行以下命令。完整步骤见[调整宽度](docs/使用说明.md#调整宽度)和[启停、升级和卸载](docs/使用说明.md#启停升级和卸载)。

| 操作 | 命令 |
| --- | --- |
| 查看监听和登录启动状态 | `npm run auto:status` |
| 关闭或重新启用自动打开 | `npm run auto:off` 或 `npm run auto:on` |
| 暂停监听并停止本地服务 | `npm run stop` |
| 卸载技能并取消登录启动 | 先运行 `npm run stop`，再运行 `npm run skill -- --remove` |

## 数据与兼容性

- 侧栏在本机读取 Codex 的本地记录，只监听 `127.0.0.1`。无需 API 密钥，不会将对话发送给外部模型。摘要和任务状态由文本提取，关键结论请核对原对话。
- 自动打开依赖 Windows 版 Codex 的本地存储和内置浏览器。尚未同步到本机的对话可能无法显示。详见[常见情况](docs/使用说明.md#常见情况)。
- 提交 Issue 时请使用虚构示例，避免粘贴真实对话、启动链接、数据库或运行信息文件。

## 开发与测试

项目没有第三方运行时依赖，无需构建。使用 Node.js 24 或更高版本，在项目根目录运行 `npm test`。Windows 安装测试使用临时目录。界面测试需要 Playwright 和 Chromium，准备步骤见[验证](docs/技术说明.md#验证)。

| 目录 | 内容 |
| --- | --- |
| [src/server](src/server) | 读取本地会话、提取摘要、跟踪任务和提供 HTTP 服务 |
| [src/web](src/web) | 侧栏页面、样式和交互 |
| [integration/mailuo](integration/mailuo) | Codex 技能入口及启动器模板 |
| [scripts](scripts) | 安装、启动、停止、布局偏好和卸载脚本 |
| [tests](tests) | 自动化测试与虚构项目数据 |
| [docs](docs) | 使用说明与技术说明 |
