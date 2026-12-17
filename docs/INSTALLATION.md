# 安装、配置与回滚

本指南部署的是源码版自动化层。已在一台 Windows / Revit 2020 环境完成历史实机验收，其他机器需要按以下依赖与检查步骤验证。

## 1. 前置依赖

| 依赖 | 要求与用途 |
| --- | --- |
| Windows x64 | 当前用户保持登录；允许创建当前用户交互式计划任务 |
| Autodesk Revit 2020 | 已安装且可以正常打开；授权、登录由使用者自行配置 |
| Revit 命令插件 | 可在 Revit 2020 加载的 `RevitMCPPlugin.dll`，以及它的命令程序集、SDK 和 `Newtonsoft.Json.dll` |
| Node.js | Windows x64，24.x；历史实机验证版本 24.19.0 |
| Python | 3.11+，供 TOML 配置迁移使用，命令可从 PATH 找到 |
| .NET SDK | 提供 Roslyn `csc.dll`；历史构建使用 SDK 7.0.400 |
| .NET Framework 4.8 targeting pack | 提供构建引用程序集；Revit API DLL 来自本机 Revit 安装 |
| Visual Studio C++ Build Tools | 包含 MSVC x64/x86 和 Windows SDK，用于从源码构建锁定的 `better-sqlite3` 原生模块 |

原生插件必须包含下列接口；自动化宿主使用反射调用，因此版本兼容性需要单独确认：

```text
revit_mcp_plugin.Core.SocketService
  static Instance
  Initialize(UIApplication)
  non-public ProcessJsonRPCRequest(string)
```

`send_code_to_revit` 的 `transactionMode=none` 还要求原生命令处理器支持该参数。仅升级 Node 适配器不能给不支持它的 DLL 增加能力。

上游项目入口：[MCP Server](https://github.com/mcp-servers-for-revit/mcp-servers-for-revit)、[Revit 插件](https://github.com/mcp-servers-for-revit/revit-mcp-plugin)。这些链接不是对任意上游发行包的 Revit 2020 兼容承诺。当前仓库不包含原生兼容插件二进制；如果没有可用的 Revit 2020 插件，需要先自行构建或取得兼容版本，再进行宿主实机验证。历史验证插件的指纹见[验证说明](VERIFICATION.md)。

## 2. 获取源码并准备本地目录

在持久路径克隆；注册后移动目录需要重新配置加载项、任务和 MCP 路径。

```powershell
git clone https://github.com/ArchitectureWorld/revit-mcp-automation.git
Set-Location revit-mcp-automation
node --version
python --version
```

确保 `node` 是 24.x x64。初始化脚本只生成忽略提交的 `settings.json`、本地工作目录和 `runtime/node.exe`，不启动或注册 Revit：

```powershell
.\scripts\Initialize-Local.ps1
```

非默认路径可显式指定：

```powershell
.\scripts\Initialize-Local.ps1 `
  -RevitExe 'C:\Program Files\Autodesk\Revit 2020\Revit.exe' `
  -PluginDll 'C:\MyRevitPlugin\RevitMCPPlugin.dll' `
  -NodeExe 'C:\Tools\node-v24.19.0-win-x64\node.exe'
```

脚本不会覆盖已有 `settings.json`。需要调整时手动修改，字段参考 [settings.example.json](../examples/settings.example.json)。其他插件依赖和命令程序集仍须位于该插件预期的位置。

安装依赖时，确保 npm 也运行在 Node 24 环境。不能拿 Node 25 安装出来的原生模块直接配 Node 24 使用：

```powershell
npm ci --no-audit --no-fund
```

`npm ci` 的 `postinstall` 只适配**本仓库目录内**的两个上游 JS 文件：连接管理器改接本项目 Broker，C# 工具增加 `transactionMode` 转发。不修改原生插件或全局 npm 包；重新安装后会再次应用适配。

锁定的 `better-sqlite3@11.10.0` 没有 Node 24 ABI 对应的 Windows x64 预编译发行文件，首次安装会尝试源码构建，需要上表的 C++ 工具、Python，以及可访问的 Node 官方头文件下载地址。网络中断会导致安装失败；应修复网络或预先准备对应版本的 Node headers，而不是删除存储工具。连接 MCP 后应检查 32 个工具是否完整注册。

## 3. 构建宿主

```powershell
.\scripts\Build-Host.ps1
```

脚本从 `settings.json` 获取 Revit 和插件位置，并发现已安装 SDK 的 Roslyn 编译器。可用 `-CompilerPath`、`-FrameworkPath` 显式覆盖。输出：

```text
addin/1.1.0/RevitMcpAutomation.dll
addin/1.1.0/Newtonsoft.Json.dll
```

输出不纳入 Git。不要覆盖已被运行中 Revit 加载的 DLL；升级应使用新的版本目录，并在 Revit 正常关闭后切换 manifest。

## 4. 注册加载项和按需任务

先保存工作并正常关闭本机所有 Revit 实例，避免 Revit 在本次会话中热加载新增 manifest。确认进程为空后执行：

```powershell
Get-Process Revit -ErrorAction SilentlyContinue
.\scripts\Install-Addin.ps1
.\scripts\Install-DesktopLauncher.ps1
```

会新增或更新：

- `%APPDATA%\Autodesk\Revit\Addins\2020\zz.RevitMcpAutomation.addin`。
- 当前用户的 `RevitMcpAutomation-2020` 任务：InteractiveToken、最低权限、无定时触发器，仅按需启动。

PowerShell 启动器隐藏运行，Revit 显示正常窗口。这里使用桌面任务是因为历史环境中从客户端继承的命令行环境直接启动曾卡在许可初始化，交互式任务通过了冷启动验证。这不绕过 Revit 许可，也不保证解决所有许可问题。

此加载项注册适用于该用户后续打开的全部 Revit 2020 实例；建模命令只连接受管实例，选集读取还包括已加载此插件的普通实例，自动弹窗规则仅挂接受管实例。它不是对手动实例“完全不加载程序集”的承诺。

任务名和 manifest 名目前固定，同一 Windows 用户只部署一套本集成。不要从第二个 checkout 覆盖正在使用的安装。

## 5. 配置 MCP 客户端

Codex 示例见 [examples/codex.toml](../examples/codex.toml)，将两处安装路径替换为真实绝对路径。

若已有 `[mcp_servers.revit]`，可使用迁移脚本：

```powershell
python .\scripts\Configure-Codex.py stage
# 检查 evidence/codex-revit-section-candidate.toml
python .\scripts\Configure-Codex.py apply
```

脚本保留其他配置，原 Revit 段备份到 `backups/revit-section-before.toml`。它只处理已存在的顶层 `[mcp_servers.revit]`；没有该段时按示例手动添加。对于嵌套 `[mcp_servers.revit.env]` 等额外设置，需检查是否仍适用于新的 Node 服务。

其他支持 stdio MCP 的客户端使用相同 `command` 与 `args`，具体字段格式依客户端而定，尚未逐一实机验证。

重新连接 MCP 或新开聊天一次以刷新工具缓存。先调用 `get_revit_automation_status`，再调用 `get_current_view_info`。首次模型请求会创建并打开 `fixtures/Automation-Test.rvt`；应返回 `Automation-Test-3D` 视图。默认启动等待 300 秒、客户端工具超时 360 秒、单条命令默认 120 秒。

## 6. 回滚

在**实际注册的安装目录**执行，先检查脚本中的目标路径：

```powershell
.\scripts\Disable-Integration.ps1
```

Python 不在 PATH 时传 `-PythonExe`。脚本有原配置备份时恢复原 Revit MCP 段，并移除本集成 manifest 与任务。源码、模型和诊断记录保留；不终止运行中的 Revit，已加载程序集在正常退出后卸载。

没有通过迁移脚本安装、也没有备份时，回滚脚本不会删除手动添加的 MCP 配置；需手动移除或恢复对应配置段。不要从无关 checkout 调用回滚脚本。
