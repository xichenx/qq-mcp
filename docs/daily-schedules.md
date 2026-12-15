# 每日任务授权

WorkBuddy 使用 `node server.js private` 时提供 `qzone_scheduled_post`。创建任务时确认一次，授权保存到执行主机的 `~/.qq-mcp/schedules`，持续有效直到撤销。重启后复用，不依赖 `approve-post` 的十分钟单次授权。普通即时发布保留原确认方式。

## 创建

1. 选择 QQ 账号别名、每天时间和可见范围。时间使用北京时间，例如 09:00。调用 `qzone_schedule_authorize`，参数为 tool=qzone_post、description、dailyAt、visibility，多账号还需 profile。用户在 MCP 表单确认后保存返回的 scheduleId、grantRevision 和最终 visibility。
2. 让 WorkBuddy 创建每天同一时间执行的原生任务，执行设备选择配置了 qq-mcp 的电脑。任务指令调用本地 qq-mcp 的 `qzone_scheduled_post`，传 scheduleId、grantRevision、visibility、text、taskId 和 publish=true。taskId 可包含日期，服务端会对每日授权统一使用“授权 ID / 北京日期”的回执，避免改任务 ID 导致同一天重复发布。
3. 到时自动核验授权、账号及可见范围并发布，不再弹确认表单。缺少授权、授权版本过旧、账号不符或权限不符均拒绝执行。

执行主机需在线且 QQ 会话有效。每日任务只在当天授权时间后的十分钟内接受执行。这个时段用于容忍调度延迟，与授权有效期无关。错过时段返回 schedule_not_due，避免开机后补发过时内容。授权本身不会十分钟后失效。不要让 WorkBuddy 在失败后换任务或授权 ID 自动重发。

## WorkBuddy 表单兼容

部分 WorkBuddy 版本声明支持表单却无法显示。这时由执行机所有人在可信终端运行 `node server.js approve-schedule`，从标准输入提供已由本人确认的 JSON。

```json
{
  "account": "替换为绑定的QQ号",
  "profile": "default",
  "description": "每天09:00发布早安",
  "dailyAt": "09:00",
  "visibility": "private"
}
```

命令校验账号与别名是否匹配，返回与 MCP 表单相同的持久授权。它仅管理授权，不创建 WorkBuddy 计时器，不立即发布。不要把这个终端命令、执行机权限或授权文件交给远程 Agent。它没有对应的自动批准 MCP 工具。日常执行只交给调度器 scheduleId 和 grantRevision。

## 修改与撤销

修改可见范围或时间时，先暂停 WorkBuddy 任务，在普通入口传原 scheduleId 重新确认。可信终端也可向上述 JSON 追加 scheduleId 并确认新值。确认后生成新 grantRevision，旧任务立即被拒绝。更新 WorkBuddy 指令及运行时间后恢复任务。同日已发布过的任务，即使修改权限也不会再发一次。

修改 QQ 账号时，先暂停任务，在原账号调用 qzone_schedule_revoke 撤销旧授权，再为新账号选择范围并确认，获得新的 scheduleId 和 grantRevision。旧授权不能移植到其他账号。旧账号授权在撤销前仍可由原账号使用，因此切换账号应完成撤销步骤。

撤销调用 `qzone_schedule_revoke`。以后执行直接返回 schedule_unauthorized。授权变化会在发布前再次核验。进入发送阶段后遇到 unknown，先核对 QQ 空间，不自动重发。

qzone_schedule_grants 可查询当前账号的授权 ID、版本、范围和每天时间。旧的 scheduled 入口、schedule run 命令和未配置每日时间的历史授权继续保留。新增 dailyAt 的授权必须携带 grantRevision。
