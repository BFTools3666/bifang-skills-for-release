# 毕方发布流程 Skill

`release.workflow` 负责 beta、正式发布和后续交付。它校验发布请求，维护双语更新日志，核对发布标签与项目快照，并按当次选择调用 Git 推送或平台打包。Harness 提供项目范围、角色交接和通用门禁运行器。

从同级 Harness 目录加载 [发布与交付 Skill](.agents/skills/bifang-release-workflow/SKILL.md)。

```sh
node scripts/harness.mjs load --packs-dir .. --select release.workflow
node scripts/harness.mjs form release --packs-dir .. --root /path/to/workspace --project portal
```

旧版本的发布标签可从原检出继续交付。使用标签中的发布上下文和工程层，选择可用的发布能力包来源，再运行 `ship` 预览。已锁定的项目依赖按原锁定提交读取。
