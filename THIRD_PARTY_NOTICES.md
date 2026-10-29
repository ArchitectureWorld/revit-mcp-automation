# 第三方依赖与归属

本仓库的 MIT License 适用于本项目自研的自动化层和文档，不改变外部依赖、Autodesk 软件或其 SDK 的授权条件。

| 依赖 | 用途 | 来源 / 许可 |
| --- | --- | --- |
| `mcp-server-for-revit` 1.0.0 | 26 个原有工具和 JSON-RPC 命令适配 | [mcp-servers-for-revit](https://github.com/mcp-servers-for-revit/mcp-servers-for-revit)，npm 元数据声明 MIT |
| Revit MCP 原生插件 | 在 Revit 中实现模型命令 | [revit-mcp-plugin](https://github.com/mcp-servers-for-revit/revit-mcp-plugin)，上游 MIT；本仓库不分发原生 DLL，使用者须检查具体兼容构建的来源与许可 |
| `@modelcontextprotocol/sdk` | MCP stdio 服务及客户端测试 | [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)，MIT |
| `zod` | 工具输入 schema | [Zod](https://github.com/colinhacks/zod)，MIT |
| `better-sqlite3`（间接依赖） | 上游本地数据存储工具 | [better-sqlite3](https://github.com/WiseLibs/better-sqlite3)，MIT |
| Newtonsoft.Json | C# 宿主与插件 JSON 编解码 | [Json.NET](https://github.com/JamesNK/Newtonsoft.Json)，MIT；构建时引用本机副本 |
| Node.js | 本机服务运行时 | [Node.js](https://nodejs.org/)，其分发许可及第三方通知见官方发行包 |
| Autodesk Revit / Revit API | 建模宿主与 API | Autodesk 专有软件及适用 SDK 条款；不随本仓库提供 |

完整 npm 依赖版本、下载地址与完整性信息记录在 `package-lock.json`。依赖由使用者通过 npm 获取，仓库不打包 `node_modules` 或第三方二进制。`Prepare-Runtime.mjs` 在本地安装副本中适配连接管理器及 C# 工具参数，不主张原有工具为本项目原创。

若制作包含依赖或二进制的再分发包，需另外保留对应完整许可证和第三方通知；本源码仓库不是该类二进制发行包。
