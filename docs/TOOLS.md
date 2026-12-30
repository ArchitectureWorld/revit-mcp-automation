# MCP 工具清单

当前注册 47 个工具，其中本项目提供 21 个，复用上游 `mcp-server-for-revit@1.0.0` 的 26 个。准确输入 schema 以客户端的 `tools/list` 响应为准。工具成功注册不等于每一类模型操作都已在所有原生插件上验收。

## 本项目新增

| 工具 | 主要输入 | 行为 |
| --- | --- | --- |
| `get_revit_automation_status` | 无 | 查询受管实例状态，不启动 Revit；可能返回当前模型、视图或弹窗阻塞状态 |
| `get_revit_work_selections` | 无 | 只读查询当前用户已运行的受管和交互实例，不启动 Revit。每项返回当前文件名、匿名来源、时间、序号及本机元素编号，无法确认整件。失败的来源不返回帧 |
| `open_revit_model` | `path`：本地 RVT/RFA 绝对路径 | 按需启动受管 Revit，打开并激活兼容模型 |
| `get_revit_dialogs` | 无 | 独立读取受管实例的模态窗口、消息、按钮、快照和近期处理历史；没有受管实例时返回错误 |
| `click_revit_dialog_button` | `dialog_handle`、`button_id`、`snapshot_hash`、`reason` | 校验当前身份和快照后点击实际观察到的按钮 |
| `get_revit_operation_result` | `operation_id`；可选 `wait_ms`：0–30000 | 读取原操作状态/结果，避免重新提交建模命令 |

## H-IFC 与受管文档（15 个）

先通过 `revit_list_sessions` 核实受管会话。受管实例状态包含当前及后台项目路径、项目 UID 和修改状态。用 `revit_bind_document` 的 pid、session、path、project_uid 绑定唯一业务 RVT，之后传返回的完整 binding。启动测试模型不能作为业务目标。人工窗口仅提供选择观察。

| 工具 | 用途 |
| --- | --- |
| `hifc_get_capabilities`、`hifc_get_contract` | 按 pid 与 session 查询加载版本、普通或工业项目规则及字段 |
| `hifc_scan_model`、`hifc_get_missing_fields` | 完整扫描后按 scan_id 分页读取覆盖情况、缺项和选项 |
| `hifc_preview_changes`、`hifc_apply_changes` | 分开执行分类和赋值。先预览后按一次性 preview_id 确认，保存需指定 save |
| `hifc_building_statistics`、`hifc_site_statistics` | 单体分层分项统计、总图指标与待核对项 |
| `hifc_export_workbook`、`hifc_import_workbook` | 空白表导出及导入预览，支持 building_uid、level_mappings 和 selected_cells |
| `hifc_export_ifc`、`hifc_verify_ifc` | 正式插件流程导出、当前文档及对应 IFC 回执核对 |
| `hifc_sync_status` | 当前文档的本地同步与归档状态 |

写入、IFC 导出和工作簿导出如超过约 15 秒，先返回运行状态和 operationId。用 `get_revit_operation_result` 传 operation_id 查询原操作。遇到 outcome_unknown 时需核对实际结果，避免重发命令。

## 上游模型查询与统计（8 个）

| 工具 | 用途 |
| --- | --- |
| `ai_element_filter` | 按类别、类型、可见性等条件查询元素 |
| `analyze_model_statistics` | 查询模型元素、族/类型、视图和标高分布等统计 |
| `get_available_family_types` | 查询可用族类型 |
| `get_current_view_elements` | 查询当前视图中的元素 |
| `get_current_view_info` | 查询当前视图信息；可用于触发首次自动启动 |
| `get_material_quantities` | 查询材料用量与统计 |
| `get_selected_elements` | 读取当前选择 |
| `export_room_data` | 提取房间属性数据 |

## 上游建模、显示和标注（13 个）

| 工具 | 用途 |
| --- | --- |
| `create_dimensions` | 创建尺寸标注 |
| `create_grid` | 创建轴网 |
| `create_level` | 创建标高 |
| `create_line_based_element` | 创建线型驱动构件 |
| `create_point_based_element` | 放置点位驱动构件 |
| `create_room` | 创建房间 |
| `create_structural_framing_system` | 创建梁系统 |
| `create_surface_based_element` | 创建面域驱动构件 |
| `delete_element` | 删除指定元素 |
| `operate_element` | 选择、显示/隐藏、隔离、着色、透明度或删除等操作 |
| `color_elements` | 根据参数值设置视图中的元素颜色 |
| `tag_all_rooms` | 为当前视图房间创建标记 |
| `tag_all_walls` | 为当前视图墙创建标记 |

具体构件支持范围由原生插件、项目族类型和 Revit API 限制决定。多数上游几何工具 schema 使用毫米；动态 C# 直接调用 Revit API 时仍应遵守 Revit 内部单位及转换规则。

## 上游代码与本地数据（5 个）

| 工具 | 用途 |
| --- | --- |
| `send_code_to_revit` | 在 Revit 执行 C#，本项目补齐 `transactionMode` 的传递 |
| `say_hello` | 显示连接提示对话框 |
| `store_project_data` | 在本地数据库写入/更新项目元数据 |
| `store_room_data` | 在本地数据库写入/更新房间元数据 |
| `query_stored_data` | 查询已存项目、房间或数据库统计 |

数据存储工具使用上游 SQLite 实现，不应理解为 Revit 模型内属性写入，也不保证写入数据库时自动重新读取模型。

## 返回值和调用纪律

- `running: false` 表示受管实例未就绪/未运行；状态查询本身不会启动它。
- `waiting_for_dialog` 表示原操作等待窗口处理，保留 `operationId`。
- `completed` / `failed` 表示原操作已结束，继续检查原生 `success` / `errorMessage`。
- `outcome_unknown` 表示无法确认最终结果，先核查模型，不自动重放写请求。

详细弹窗调用顺序和 C# 事务说明见[弹窗工作流](DIALOGS.md)。
