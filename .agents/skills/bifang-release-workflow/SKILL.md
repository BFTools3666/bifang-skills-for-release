---
name: bifang-release-workflow
description: 内置发布流程能力，由开发人员调用并联动发布动作，决定代码提交的目标分支与打 tag 策略，维护双语更新日志，核对版本、门禁及推送和制品交付。
---

# 发布与交付

本能力为项目内置默认能力，由 Harness 中的**开发人员（`developer`）**调用，负责配合发布动作统一决定将代码提交到哪个分支以及如何打 tag。

1. 开发人员从 Workspace 根用 `--project <ID>` 确定成员，通过 `form release` 读取发布字段和适用的后续动作；分别确认当次 E2E 与语义审查，并结合 `version.project`（`version --stage <beta|release> --expect <x.y.z>`）核对实际产品版本。
2. 开发人员结合本次发布动作（`none` / `push` / `package`）在发布请求中明确：
   - **源码发布分支（`branch`）**：承载发布元数据提交的干净分支；
   - **目标发布分支（`targetBranch`，可选）**：决定本次发布落地的目标/渠道分支（省略时默认按渠道推导：Monorepo 为 `<成员 ID>/<阶段>`，单仓为 `<阶段>`；非空远端禁止直接推送到 `main`/`master`）；
   - **标签策略（`tag`，可选）**：决定本次如何打 tag（须合法且包含版本号；省略时默认按规范生成 `<成员 ID>/v<版本>-<日期>` 或 `-beta.<日期>`）。
3. 编写双语更新日志，在干净的已提交分支上用 `release --request <发布.json>` 预览，核对源码提交、目标分支、版本、标签、日志和后续动作。获得确认后由开发人员运行 `release --apply <摘要>` 提交发布上下文与更新日志，并打上同一提交的标签。
4. 发布后动作联动：
   - `after.action === "none"`：在打标签前完成单元测试和已选门禁；
   - `after.action === "push"`：由开发人员用 `ship` 预览和应用，将目标发布分支与标签推送到已确认远端并复读引用；
   - `after.action === "package"`：源码发布（分支与标签就绪）后交接运维人员（`operations`），按端包目标执行 `ship` 或项目打包入口，核对并收集成功生成的制品。
5. 恢复交付时，按发布标签检出原有源码和受管清单，用 `ship` 复核标签、版本、日志、共享库和发布上下文后沿原发布上下文重试。

Harness 按已选能力加载 [发布与交付编排](scripts/release-workflow.mjs)、[发布请求](scripts/release-forms.mjs) 和 [双语更新日志](scripts/release-notes.mjs)。
