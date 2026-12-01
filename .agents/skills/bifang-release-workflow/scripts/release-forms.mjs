import { validateReleaseEntry } from './release-notes.mjs';

const releaseActions = [
  { value: 'none', label: '仅完成本地源码发布', fields: [] },
  { value: 'package', label: '调用已登记的打包入口', fields: ['capability', 'target'] },
  { value: 'push', label: '推送到已配置且明确选择的远端', fields: ['remote'] },
];
const gateDecisionFields = [
  { id: 'enabled', type: 'boolean', required: true },
  { id: 'reason', type: 'string', required: false, help: '省略时不要传空字符串。' },
  { id: 'risk', type: 'string', required: false, help: '省略时不要传空字符串。' },
];
const bilingualNoteItemFields = [
  { id: 'zh-CN', label: '简体中文条目', type: 'string', required: true },
  { id: 'en-US', label: '英文条目', type: 'string', required: true },
];

export function describeReleaseFields({ releaseStages, hasPackageTargets = true }) {
  return [
    { id: 'branch', label: '源码发布分支', type: 'string', required: true,
      help: '须为干净的已提交源码分支，发布元数据与标签将绑定在此分支的提交上，且不能与 beta/release 渠道分支同名。' },
    { id: 'channel', label: '发布阶段', type: 'choice', options: releaseStages, required: true },
    { id: 'targetBranch', label: '目标发布分支', type: 'string', required: false,
      help: '可选，由开发人员决定将本次发布推送/落地的目标分支；省略时默认按渠道推导（Monorepo 为 <成员 ID>/<阶段>，单仓为 <阶段>）。非空远端禁止直接推送到 main/master。' },
    { id: 'tag', label: '发布标签（tag）', type: 'string', required: false,
      help: '可选，由开发人员决定如何打 tag，须为合法 Git 标签名且包含本次版本号；省略时默认按规范生成（<成员 ID>/v<版本>-<日期> 或 -beta.<日期>）。' },
    { id: 'version', label: '项目实际版本', type: 'string', required: true,
      help: '使用 x.y.z（minor/patch 为 0..99），须先与项目配置及版本镜像对齐。' },
    { id: 'date', label: '发布日期', type: 'date', required: true, help: '使用 YYYY-MM-DD 格式。' },
    { id: 'notes', label: '双语更新日志', type: 'object', required: true,
      help: 'featureOptimizations 与 bugFixes 合计至少 1 条、各自最多 10 条，每条包含 zh-CN 与 en-US。',
      fields: [
        { id: 'featureOptimizations', label: '功能与优化', type: 'list', required: false, itemFields: bilingualNoteItemFields },
        { id: 'bugFixes', label: '问题修复', type: 'list', required: false, itemFields: bilingualNoteItemFields },
      ] },
    { id: 'gates', label: '本次发布门禁', type: 'object', required: true,
      help: '一次选择本次启用的检查，可选 E2E、语义审查、两项或均不启用。沿用已确认的选择，只询问尚未回答的部分。每个所选成员按同一答案填写 e2e.enabled 与 semanticReview.enabled，仅在启用语义审查时附上该成员的 evidence。',
      choices: [
        { id: 'e2e', label: '端到端验收（E2E）', type: 'object', required: true, fields: gateDecisionFields },
        { id: 'semanticReview', label: '语义审查', type: 'object', required: true, fields: [...gateDecisionFields,
          { id: 'evidence', type: 'object', requiredWhen: { enabled: true }, fields: ['file', 'sha256', 'sourceHead', 'summary'],
            help: 'file 须为绝对路径，sha256 与文件内容一致，sourceHead 须匹配当前源码提交。' }] },
      ] },
    { id: 'after', label: '发布后动作', type: 'object', actionField: 'action',
      actions: hasPackageTargets ? releaseActions : releaseActions.filter(action => action.value !== 'package'),
      required: true, help: '以 action 指定动作值，并按所选动作附带对应的 fields。' },
  ];
}

export async function parseReleaseRequest(input, { assertFields, readReleaseGates, releaseStages, verifyReleaseVersion }) {
  assertFields(input, describeReleaseFields({ releaseStages }).map(field => field.id), 'release');
  const { branch, channel, targetBranch, tag, date, notes, after } = input;
  if (typeof branch !== 'string' || !branch || !releaseStages.includes(channel)) {
    throw new Error('发布须指定 Git 分支和 release/beta 渠道');
  }
  if (releaseStages.includes(branch)) throw new Error('发布分支与渠道分支应使用不同名称');
  if (targetBranch !== undefined && (typeof targetBranch !== 'string' || !targetBranch.trim() || targetBranch !== targetBranch.trim() || /[\s\u0000-\u001f\u007f]/u.test(targetBranch))) {
    throw new Error('无效的目标发布分支 targetBranch');
  }
  const version = await verifyReleaseVersion(input.version);
  if (tag !== undefined) {
    if (typeof tag !== 'string' || !tag.trim() || tag !== tag.trim() || /[\s\u0000-\u001f\u007f]/u.test(tag)) {
      throw new Error('无效的发布标签 tag');
    }
    if (!tag.includes(version)) {
      throw new Error('自定义发布标签 tag 须包含本次版本号 ' + version);
    }
  }
  assertFields(notes, ['featureOptimizations', 'bugFixes'], 'notes');
  const entry = validateReleaseEntry({
    releaseDate: date, version, featureOptimizations: notes.featureOptimizations ?? [], bugFixes: notes.bugFixes ?? [],
  });
  const action = releaseActions.find(item => item.value === after?.action);
  if (!action) throw new Error('after.action 请选择 none、package 或 push');
  assertFields(after, ['action', ...action.fields], 'after');
  for (const key of action.fields) if (typeof after[key] !== 'string' || !after[key]) throw new Error('after 缺少 ' + key);
  return { branch, channel, ...(targetBranch ? { targetBranch } : {}), ...(tag ? { tag } : {}),
    version, date: entry.releaseDate, entry, gates: readReleaseGates(input.gates),
    after: { action: action.value, ...Object.fromEntries(action.fields.map(key => [key, after[key]])) } };
}
