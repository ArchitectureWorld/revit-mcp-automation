# 弹窗处理工作流

## 两层处理

第一层在 Revit 的 `DialogBoxShowing` 回调内处理经过匹配的提示：

| 条件 | 动作 | 影响 |
| --- | --- | --- |
| 缺失参照 ID + 对应消息文本，无破坏性关键词 | 返回 1002，忽略并继续打开 | 链接可能未加载，需继续核对模型完整性 |
| 最近未保存提醒 ID + 对应文本 | 返回 Cancel (2) | 暂缓提醒，不执行保存，不丢弃修改 |
| 只有 OK 的 MessageBox，文本未命中敏感规则 | 返回 OK (1) | 关闭普通通知 |

第二层由 Broker 独立探测原生窗口。只有一个可用确认/关闭按钮且文本无数据损失、共享或授权等敏感含义时，尝试自动确认；其他情况交由代理选择。

关键词和 ID 匹配是有限规则，不能替代对所有未来插件窗口的语义判断。若规则不匹配或按钮不可观察，保留窗口与错误信息。

## 多选弹窗的正确调用顺序

原工具可能以 `isError: true` 返回以下结构，表示流程等待选择，而不是要求重试原命令：

```json
{
  "status": "waiting_for_dialog",
  "operationId": "<returned-operation-id>",
  "method": "send_code_to_revit"
}
```

1. 调用 `get_revit_dialogs`，读取实际消息、`dialog_handle`、按钮列表和 `snapshot_hash`。
2. 根据用户已经授权的目标选择一个实际观察到的按钮。
3. 使用这次快照里的字段调用：

```json
{
  "name": "click_revit_dialog_button",
  "arguments": {
    "dialog_handle": "<observed-handle>",
    "button_id": "<observed-button-id>",
    "snapshot_hash": "<fresh-snapshot-hash>",
    "reason": "说明该按钮如何符合用户已授权的操作。"
  }
}
```

4. 调用 `get_revit_operation_result`，将原 `operationId` 传给参数 `operation_id`，可带 `wait_ms`（0–30000）。
5. `completed` / `failed` 后检查原生结果；`waiting_for_dialog` 时继续检查窗口；`outcome_unknown` 时核查模型，避免重复写入。

过期快照会被拒绝，应重新读取。不要自行猜测按钮编号、只凭窗口 ID 点击，或因为出现等待票据而重复提交原命令。手动选择超过命令超时时间也可能产生结果不明状态。

## 需要区分的情况

- “确定”不总是无害：其消息可能表示删除图元、覆盖文件或清空内容。
- `Dialog_Revit_DocWarnDialog` 在真实日志中既出现过普通确定，也出现过“删除图元 / IDRETRY”，因此没有整体白名单。
- 自动确认规则与代理的手动点击能力不同：代理应遵循任务授权，不能把 `reason` 当作权限凭证。按钮选择并没有对所有破坏性语义做完整机器判定。
- 认证、许可、安全界面有额外限制，不属于自动建模警告处理范围。
- Win32 点击可能需要激活窗口；工具会报告派发和关闭情况，应以实际窗口状态及原操作结果为准。

## C# 执行注意

执行模板中的活动文档变量是 `document`。默认 `transactionMode=auto` 包裹事务；保存、另存或自己管理事务时用 `none`，前提是原生命令插件支持该模式。

```json
{
  "name": "send_code_to_revit",
  "arguments": {
    "code": "return new { title = document.Title, modified = document.IsModified };",
    "transactionMode": "none"
  }
}
```

上游文本可能包含 “Code execution successful”，但原生 JSON 的 `success` 仍可能是 `false`。必须检查内部 `success`、`errorMessage` 和实际返回结果。
