# 毕方发布流程 Skill

`release.workflow` 供 Harness 开发人员将远端 `main` 或 `master` 的最新提交打标签并发布到用户指定的 `test`、`beta` 或 `release` 分支。渠道分支和标签在本地与远端均指向通过检查的同一源码提交。

从同级 Harness 运行 `node scripts/harness.mjs load --select release.workflow` 加载能力。用 `form release --root <Workspace>` 读取表单。已有选择时为每个成员添加一个 `--project <ID>`。逐成员运行 `release --root <Workspace> --project <ID> --request <文件>`，取得摘要后应用。最简请求为 `{"channel":"test"}`。

发布检查发现需要代码修复时，沿用返回的 `fixed` 分支，完成修复、复测、提交和推送建 PR 后结束本次发布。用户合并后从最新远端主分支重新运行发布。

显式打包使用 `build --tag <标签> --stage <渠道> --capability <能力 ID> --target <目标>`。完整步骤见[发布与交付 Skill](.agents/skills/bifang-release-workflow/SKILL.md)。
