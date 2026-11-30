---
name: bifang-release-workflow
description: 预览、执行或续接毕方项目的 beta 与正式源码发布，维护双语更新日志，核对版本、门禁、发布标签及推送和制品交付。
---

# 发布与交付

1. 从 Workspace 根用 `--project <ID>` 确定成员。用 `form release` 读取发布字段和适用的后续动作。分别确认当次 E2E 与语义审查，并让 `version --stage <beta|release> --expect <x.y.z>` 核对实际产品版本。
2. 编写双语更新日志，在干净的已提交分支上用 `release --request <发布.json>` 预览。核对源码提交、渠道、版本、标签、日志和后续动作。获得确认后用 `release --apply <摘要>` 提交发布上下文与更新日志，并标记同一提交。
3. `after.action` 为 `none` 时，在打标签前完成单元测试和已选门禁。为 `push` 时，用 `ship` 预览和应用，将发布引用推送到已确认的远端，并复读引用。为 `package` 时，在源码发布后交运维，按端包目标执行 `ship` 或其项目打包入口，核对并收集成功生成的制品。选择制品 E2E 时，传入本次生成的制品路径。
4. 恢复交付时，按发布标签检出原有源码和受管清单。用 `ship` 复核标签、版本、日志、共享库和发布上下文。沿同一已确认的发布上下文重试。

Harness 按已选能力加载 [发布与交付编排](scripts/release-workflow.mjs)、[发布请求](scripts/release-forms.mjs) 和 [双语更新日志](scripts/release-notes.mjs)。
