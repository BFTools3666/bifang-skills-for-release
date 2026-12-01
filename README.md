# 毕方发布流程 Skill

`release.workflow` 为项目内置默认能力，由 Harness 中的开发人员调用并联动发布动作，决定代码提交的目标分支与打 tag 策略，维护双语更新日志，核对版本与项目快照，并按当次选择调用 Git 推送或交接运维执行平台打包。

从同级 Harness 目录加载 [发布与交付 Skill](.agents/skills/bifang-release-workflow/SKILL.md)。

```sh
node scripts/harness.mjs load --select release.workflow
node scripts/harness.mjs form release --root /path/to/workspace
node scripts/harness.mjs form release --root /path/to/workspace --project portal --project api
```

第一条表单命令列出已登记成员供用户多选。已有选择时，像第二条命令那样为每个选定成员重复传入 `--project`。一次确认本批启用的 E2E 和语义审查后，逐成员准备请求，运行 `release --root <Workspace> --project <ID> --request <文件>` 取得该成员的预览摘要。
