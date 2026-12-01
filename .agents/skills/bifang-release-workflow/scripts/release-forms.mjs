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
    { id: 'branch', label: '源码发布分支', type: 'choice', options: ['main', 'master'], required: true,
      help: '使用当前检出的 main 或 master，须已提交源码并保持工作区干净。' },
    { id: 'channel', label: '发布阶段', type: 'choice', options: releaseStages, required: true },
    { id: 'targetBranch', label: '目标发布分支', type: 'string', required: false, derived: true,
      help: '由 channel 确定，显式填写时须与 channel 完全相同。Workspace 各成员共享同名渠道分支。' },
    { id: 'tag', label: '发布标签（tag）', type: 'string', required: false,
      help: '可选。自定义标签须是合法 Git 标签名，包含版本号，Monorepo 中须以该成员 ID 和斜杠开头。默认按版本、渠道和日期生成。' },
    { id: 'version', label: '发布版本', type: 'string', required: false, derived: true,
      help: '按上一版本以来的需求分类自动计算，显式填写时须与计算结果一致。' },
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

export async function parseReleaseRequest(input, { assertFields, readReleaseGates, releaseStages, verifyReleaseVersion, defaultVersion, unchanged }) {
  assertFields(input, describeReleaseFields({ releaseStages }).map(field => field.id), 'release');
  const { branch, channel, targetBranch, tag, date, notes, after } = input;
  if (!['main', 'master'].includes(branch)) throw new Error('发布来源必须是当前检出的 main 或 master 分支');
  if (!releaseStages.includes(channel)) throw new Error('发布渠道必须是 test、beta 或 release');
  if (targetBranch !== undefined && targetBranch !== channel) throw new Error('targetBranch 必须等于发布渠道 ' + channel);
  const version = await verifyReleaseVersion(input.version === undefined ? defaultVersion : input.version);
  if (defaultVersion !== undefined && version !== defaultVersion) {
    throw new Error('按已合入的需求计算，本次版本应为 ' + defaultVersion + '；请先更新项目版本请求');
  }
  if (tag !== undefined) {
    if (typeof tag !== 'string' || !tag.trim() || tag !== tag.trim() || /[\s\u0000-\u001f\u007f]/u.test(tag)) {
      throw new Error('无效的发布标签 tag');
    }
    if (!tag.includes(version)) {
      throw new Error('自定义发布标签 tag 须包含本次版本号 ' + version);
    }
  }
  if (unchanged) return { branch, channel, targetBranch, tag, version, date };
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
