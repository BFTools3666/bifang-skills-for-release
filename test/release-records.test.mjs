import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createReleaseRecordArchive as archive } from '../.agents/skills/bifang-release-workflow/scripts/release-records.mjs';

// Mirrors the Harness helpers the release workflow injects: guarded paths, SHA-256 and the parent Workspace lookup.
const sha256 = value => createHash('sha256').update(value).digest('hex');
function ordinaryPath(root, relative) {
  const file = path.resolve(root, relative);
  const inside = path.relative(root, file);
  if (inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) throw new Error('超出项目根目录：' + relative);
  return file;
}
function parentWorkspace(project) {
  const root = path.dirname(project);
  if (!fs.existsSync(path.join(root, 'workspace.json')) || !fs.existsSync(path.join(root, '.harness/run-workspace.mjs'))) return null;
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'workspace.json'), 'utf8'));
  return { root, manifest, member: manifest.projects.find(item => item.directory === path.basename(project)) };
}
const createReleaseRecordArchive = input => archive(input, { ordinaryPath, sha256, parentWorkspace });

const member = { id: 'web', directory: 'Web Client (old)', name: 'Web', purpose: 'Test', technologies: [], development: [] };
const release = { channel: 'test', version: '1.2.0', date: '2026-12-01', tag: 'web/custom-v1.2.0' };
const write = (root, file, data) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), data);
};
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
function repo(root) {
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '--initial-branch=main', '--template=');
  git(root, 'config', 'user.name', 'Archive Fixture');
  git(root, 'config', 'user.email', 'archive@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'core.autocrlf', 'false');
  git(root, 'config', 'core.hooksPath', path.join(root, '.git', 'no-hooks'));
}
function commit(root, ...files) {
  git(root, 'add', '--', ...files);
  git(root, 'commit', '-qm', 'Add records');
  return git(root, 'rev-parse', 'HEAD');
}
function scratch(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-release-records-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('a member archive reads the selected commit, includes scoped, shared, flat and member-owned records and resolves their links', t => {
  const workspace = scratch(t);
  repo(workspace);
  const root = path.join(workspace, member.directory);
  const shared = 'docs/adr/_shared/api-contract.md';
  const adr = '# 接口合同\n\n## 项目范围\n\n- [web](../../../Web%20Client%20%28old%29/)\n- [api](../../../API/)\n\n## 决策\n\n稳定的合同。\n';
  write(workspace, shared, adr);
  write(workspace, 'docs/work_plan/web/refactor.md',
    '# 重构\n\n作者 张三\n\n## 关联记录\n\n- [合同](../../adr/_shared/api-contract.md)\n\n## 实施步骤\n\n准备迁移。\n');
  write(workspace, 'docs/changelog/old.md', '# 变更\r\n\r\n## 项目范围\r\n\r\n- [web](../../Web/)\r\n\r\n## 变更\r\n\r\n导出文件。\r\n');
  write(root, 'docs/adr/local.md', '# 私有记录\n\n兼容旧接口。\n');
  write(workspace, 'docs/changelog/other.md', '# 另一个版本\n\n## 项目范围\n\n- [other](../../other/)\n');
  write(workspace, 'docs/adr/api/other-only.md', '仅限 API');
  write(workspace, 'docs/adr/_shared/not-web.md', '## 项目范围\n\n- [api](../../../API/)\n- [ios](../../../ios/)\n\n仅其他两端');
  write(workspace, 'docs/adr/README.md', '目录使用指南');
  const sourceHead = commit(workspace, '.');
  const input = { root, state: { member, workspace: { root: workspace, member } }, sourceHead, release };
  const snapshot = createReleaseRecordArchive(input);
  const markdown = snapshot.bytes.toString();
  assert.equal(snapshot.count, 4);
  assert.equal(snapshot.sha256, sha256(snapshot.bytes));
  assert.match(snapshot.path, /^docs\/releases\/test-v1\.2\.0-2026-12-01-[a-f0-9]{16}\.md$/u);
  for (const expected of ['稳定的合同。', '作者 张三', '兼容旧接口。', '导出文件。', sha256(adr), sourceHead]) assert.ok(markdown.includes(expected));
  for (const exclude of ['另一个版本', '仅限 API', '仅其他两端', '目录使用指南']) assert.ok(!markdown.includes(exclude));
  const anchor = 'record-' + sha256(shared).slice(0, 16);
  assert.ok(markdown.includes('id="' + anchor + '"') && markdown.includes('[合同](#' + anchor + ')'));
  assert.ok(markdown.includes('[web](../../)'));
  write(workspace, shared, '工作区的未提交变动');
  write(workspace, 'docs/changelog/web/untracked.md', '工作区的新文件');
  assert.deepEqual(createReleaseRecordArchive(input), snapshot);
  commit(workspace, '.');
  assert.deepEqual(createReleaseRecordArchive(input), snapshot);
  assert.notEqual(createReleaseRecordArchive({ ...input, release: { ...release, tag: release.tag + '-2' } }).path, snapshot.path);
});

test('standalone archives cover a project without records as well as local Markdown', t => {
  const root = scratch(t);
  repo(root);
  write(root, 'package.json', '{}');
  const input = { root, state: {}, release, sourceHead: commit(root, '.') };
  const snapshot = createReleaseRecordArchive(input);
  assert.equal(snapshot.count, 0);
  assert.match(snapshot.bytes.toString(), /共 0 份工程记录。/u);
  const file = 'docs/work_plan/feature.md';
  write(root, file, '# 实施计划\n\n步骤说明。\n');
  const actual = createReleaseRecordArchive({ ...input, sourceHead: commit(root, file) });
  assert.equal(actual.count, 1);
  assert.match(actual.bytes.toString(), /步骤说明。/u);
});

test('an independent member pins the separate Workspace commit and refuses relevant uncommitted records', t => {
  const workspace = scratch(t);
  const root = path.join(workspace, member.directory);
  repo(root);
  write(workspace, 'workspace.json', JSON.stringify({ schemaVersion: 1, name: 'Workspace', projects: [member] }));
  write(workspace, '.harness/run-workspace.mjs', '');
  write(root, 'docs/changelog/user.md', '界面新增编辑入口。');
  const input = { root, state: {}, release, sourceHead: commit(root, '.') };
  const original = createReleaseRecordArchive(input);
  assert.equal(original.workspaceHead, null);
  assert.equal(original.count, 1);
  const file = 'docs/adr/web/decision.md';
  write(workspace, file, '采用分页。');
  assert.throws(() => createReleaseRecordArchive(input), /先将工程记录提交到 Workspace/u);
  assert.deepEqual(createReleaseRecordArchive({ ...input, workspaceHead: null }), original);
  repo(workspace);
  const workspaceHead = commit(workspace, 'docs', 'workspace.json', '.harness');
  const snapshot = createReleaseRecordArchive(input);
  assert.equal(snapshot.workspaceHead, workspaceHead);
  assert.equal(snapshot.count, 2);
  assert.match(snapshot.bytes.toString(), /采用分页。/u);
  write(workspace, 'docs/adr/api/other.md', '其他人的工作');
  assert.deepEqual(createReleaseRecordArchive(input), snapshot);
  write(workspace, file, '改为缓存。');
  assert.throws(() => createReleaseRecordArchive(input), /先将工程记录提交到 Workspace/u);
  assert.deepEqual(createReleaseRecordArchive({ ...input, workspaceHead }), snapshot);
  commit(workspace, file);
  assert.deepEqual(createReleaseRecordArchive({ ...input, workspaceHead }), snapshot);
  const updated = createReleaseRecordArchive(input);
  assert.notEqual(updated.sha256, snapshot.sha256);
  assert.match(updated.bytes.toString(), /改为缓存。/u);
  write(workspace, '.gitignore', 'docs/work_plan/web/ignored.md\n');
  write(workspace, 'docs/work_plan/web/ignored.md', '尚未纳入版本控制的计划');
  assert.throws(() => createReleaseRecordArchive(input), /ignored\.md/u);
});

test('an outdated host without the Workspace lookup is asked to update Harness', () => {
  assert.throws(() => archive({ root: '.', state: {}, sourceHead: '0'.repeat(40), release }, { ordinaryPath, sha256 }),
    /请更新 Harness/u);
});
