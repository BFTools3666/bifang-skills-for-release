---
name: bifang-release-workflow
description: 内置发布流程能力，由开发人员调用并联动发布动作，从主分支发布到 test、beta、release 渠道，归档工程记录并维护双语更新日志，核对版本、门禁及推送和制品交付。
---

# 发布与交付

本能力为项目内置默认能力，由 Harness 中的**开发人员（`developer`）**调用，在已合并的主分支上为所选成员生成发布归档并打标签。

1. 从 Workspace 根运行 `form release`。用户已指定成员时，每个成员传一个 `--project <ID>`；用户明确选择全部时传入全部成员。范围未指定时，先用表单展示已有成员，等用户一次多选。用一个问题让用户选择本次启用哪些检查（E2E、语义审查、两项或均不启用），已有答案直接沿用，只收集尚未回答的选择。把这次选择写入每个所选成员的发布请求，启用语义审查的成员各自提供匹配其源码提交的证据。逐成员运行 `version --stage <test|beta|release> --next` 查看基准标签、成员差异与预期版本。只有重构时本次结束，`release` 返回 `unchanged`。首发使用实际配置中的版本。
2. 开发人员结合本次发布动作（`none` / `push` / `package`）在发布请求中明确：
   - **源码发布分支（`branch`）**：当前实际检出的 `main` 或 `master`，源码须已提交且工作区干净。
   - **目标发布分支（`targetBranch`，可选）**：随 `channel` 确定，只能是 `test`、`beta` 或 `release`。显式填写时须与渠道相同。Workspace 各成员共用这三个分支。
   - **产品版本（`version`，可选）** 省略时由已合入的需求计算。有 feature 时 minor 加一且 patch 归零，无 feature 且有 fixed 时 patch 加一。多个同类需求只推进一次。
   - **标签策略（`tag`，可选）**：决定本次如何打 tag（须合法且包含版本号，Monorepo 自定义标签也须以本成员的 `<成员 ID>/` 开头；省略时默认按规范生成 `<成员 ID>/v<版本>-<日期>`、`-test.<日期>` 或 `-beta.<日期>`）。
3. 逐成员编写双语更新日志，在干净的源码分支上用 `release --root <Workspace> --project <ID> --request <发布.json>` 预览。核对该成员的源码提交、计算结果（`versionPlan`）、将同步的版本文件（`release.versionFiles`）、标签、日志、共享库和后续动作，再用同一请求追加 `--apply <该成员的摘要>`。预览的 `release.recordsArchive` 给出归档路径、条数和 SHA-256。应用后在成员的 `docs/releases/` 生成一份包含本成员 Work Plan、ADR 和 ChangeLog 的完整 Markdown 快照。版本配置、镜像、日志、归档与上下文进入同一提交，其父提交是 `sourceHead`。渠道分支和本次标签同时指向该发布提交。同一分支上前一成员发布后，下一成员以当时的源码提交重新预览；开启语义审查时核对该成员证据的 `sourceHead`、文件 SHA-256 和审查摘要。
4. 发布后动作联动：
   - `after.action === "none"`：在打标签前完成单元测试和已选门禁；
   - `after.action === "push"`：由开发人员用 `ship` 预览和应用，将目标发布分支与标签推送到已确认远端并复读引用；
   - `after.action === "package"` 适用于发布表单列出的 `packageTargets`。源码发布后，运维人员（`operations`）预览该成员的 `build`，按摘要执行 `--apply`。已有发布打包流程可沿用 `ship` 及相同摘要。Harness 运行所选端的打包命令，收集实际生成的文件或目录并对副本执行已选 E2E。通过后从 `artifacts`、`manifest` 取回最终制品与清单。
5. 恢复交付时，先解析该成员发布标签指向的完整提交，按该提交中的目录布局恢复受管清单、发布上下文、日志与所用共享库。逐成员用 `build --root <Workspace> --project <ID>` 恢复打包，推送动作使用 `ship --root <Workspace> --project <ID>`。复核版本和提交，取得本次交付摘要后应用。若待发布成员仍锁定将可构建目标标为 `project` 的旧版能力，先在源码分支预览 `upgrade`，经确认后升级，再在本轮发布请求中选择受管打包目标。旧版发布与 Git 能力需先升级才能创建新发布。检出历史标签恢复本地构建时，仍按其原发布记录核验。

多人轮流发布同一渠道时，下一位发布者使用的主分支须包含上次渠道提交。如果远端主分支尚未包含它，先通过保留提交历史的 PR 合入该渠道，再更新本地主分支并预览发布。

Harness 按已选能力加载 [发布与交付编排](scripts/release-workflow.mjs)、[发布请求](scripts/release-forms.mjs)、[双语更新日志](scripts/release-notes.mjs) 和 [工程记录归档](scripts/release-records.mjs)。归档由本能力生成，Harness 只提供路径校验、SHA-256 与 Workspace 读取。
