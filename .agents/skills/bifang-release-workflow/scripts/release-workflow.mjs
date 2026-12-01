import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { loadDocument, parseDocumentBytes, validateDocument } from './release-notes.mjs';
import { createReleaseRecordArchive } from './release-records.mjs';

const notesPath = 'release-notes.json';
const contextPath = '.harness/release-context.json';

function projectPath(member, file) {
  return member ? member.directory + '/' + file : file;
}

// Verify the blob at the tag as well as its checkout, including older autocrlf workspaces.
function archiveMatches(driver, head, member, file, archive, sha256) {
  const blob = driver.oid(head + ':' + projectPath(member, archive.path));
  if (!blob || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  let bytes = fs.readFileSync(file);
  if (sha256(bytes) !== archive.sha256) {
    bytes = Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
    if (sha256(bytes) !== archive.sha256) return false;
  }
  const hash = createHash(blob.length === 64 ? 'sha256' : 'sha1');
  return hash.update('blob ' + bytes.length + '\0').update(bytes).digest('hex') === blob;
}

function optionalFile(root, relative, ordinaryPath) {
  const file = ordinaryPath(root, relative);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error(relative + ' 应为普通文件');
  return { file, before: entry ? fs.readFileSync(file) : null };
}

function replace(file, payload, exclusive = false) {
  const stage = fs.mkdtempSync(path.join(path.dirname(file), '.bifang-release-'));
  const candidate = path.join(stage, 'data');
  try {
    fs.writeFileSync(candidate, payload, { flag: 'wx' });
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing?.isFile()) fs.chmodSync(candidate, existing.mode & 0o777);
    if (exclusive) fs.linkSync(candidate, file);
    else fs.renameSync(candidate, file);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function saveMetadata(driver, edits, head, version, paths, verify) {
  const written = [];
  const directories = [];
  let staged = false;
  try {
    for (const edit of edits) {
      const current = fs.lstatSync(edit.file, { throwIfNoEntry: false });
      if (current ? (!edit.before || !current.isFile() || !fs.readFileSync(edit.file).equals(edit.before)) : edit.before) {
        throw new Error('发布文件在准备后发生变化：' + edit.file);
      }
      const parent = path.dirname(edit.file);
      const firstCreated = fs.mkdirSync(parent, { recursive: true });
      if (firstCreated) {
        for (let dir = parent; ; dir = path.dirname(dir)) {
          directories.push(dir);
          if (dir === firstCreated) break;
        }
      }
      replace(edit.file, edit.payload, edit.exclusive);
      written.push(edit);
    }
    await verify();
    if (driver.oid('HEAD') !== head || edits.some(({ file, payload }) => !fs.readFileSync(file).equals(payload))) {
      throw new Error('源码或待发布文件在门禁执行后发生变化');
    }
    staged = true;
    return driver.commit(paths, 'chore(release): 发布 v' + version);
  } catch (error) {
    if (driver.oid('HEAD') !== head) throw error;
    if (staged) driver.unstage(paths);
    for (const { file, before, payload } of written.reverse()) {
      if (!fs.existsSync(file) || !fs.readFileSync(file).equals(payload)) continue;
      if (before) replace(file, before);
      else fs.unlinkSync(file);
    }
    for (const dir of directories) {
      try { fs.rmdirSync(dir); } catch (cleanup) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(cleanup.code)) throw cleanup;
      }
    }
    throw error;
  }
}

/**
 * Bind the release workflow to the host's selected and verified project layer.
 *
 * The host resolves project scope, Git/version/adapter capabilities, and the
 * stage runner. Its file helpers provide the same path checks and JSON digest
 * format as the managed layer. The workflow owns release state, the order of
 * the gates and release actions, and the bytes committed with the source tag.
 */
export function createReleaseWorkflow(host) {
  const {
    digest, jsonBytes, ordinaryPath, projectRoot, readJson, sha256,
    readLayer, releaseProject, releaseGit, projectFramework, verifyFramework, projectChecks, readProjectVersion,
    readReleaseRequest, readNextVersion, planVersionEdits, releaseStages, releaseGateConfiguration, releaseGateResults,
    testProjectUnits, resolvePackageRoute, applyPackage, parentWorkspace,
  } = host;
  const archiveRecords = input => createReleaseRecordArchive(input, { ordinaryPath, sha256, parentWorkspace });

  async function shippingRoute(catalog, root, state, { after, version, channel }) {
    if (after.action === 'none') return null;
    if (after.action === 'push') {
      state.driver.remoteKnown(after.remote);
      return { action: 'push', remote: after.remote };
    }
    if (typeof applyPackage !== 'function') throw new Error('请更新 Harness 以执行本次统一构建和产物收集');
    const { capability, target } = after;
    const { route, skill, form } = await resolvePackageRoute(catalog, root, state.plan,
      { capability, target, version, stage: channel });
    return { ...route, action: 'package', capability, target, skill, ...(form ? { form } : {}) };
  }

  async function prepareRelease({ catalog, values }) {
    if (typeof parentWorkspace !== 'function') throw new Error('请更新 Harness 以生成发布工程记录归档');
    const root = projectRoot(values.root);
    const state = releaseProject(catalog, root);
    if (typeof readNextVersion !== 'function' || typeof planVersionEdits !== 'function') {
      throw new Error('请更新 Harness 以按已合入的需求计算发布版本');
    }
    if (!values.request) throw new Error('需要 --request <发布 JSON>');
    const input = readJson(values.request);
    if (!['main', 'master'].includes(input.branch)) throw new Error('发布来源必须是当前检出的 main 或 master 分支');
    if (!releaseStages.includes(input.channel)) throw new Error('发布渠道必须是 test、beta 或 release');
    const { layer, plan, member } = state;
    const initialFramework = projectFramework(root);
    const driver = await releaseGit(state, root, input.channel);
    const initial = driver.inspectBranch(input.branch);
    const context = optionalFile(root, contextPath, ordinaryPath);
    const saved = context.before ? JSON.parse(context.before.toString('utf8')) : null;
    // Retry the same release from its original source, even if only the metadata commit succeeded.
    const retry = Boolean(saved?.versionPlan && saved.recordsArchive && driver.oid('HEAD^') === saved.sourceHead &&
      saved.branch === input.branch && saved.channel === input.channel && saved.date === input.date &&
      (input.tag === undefined || input.tag === saved.tag));
    const sourceHead = retry ? saved.sourceHead : initial.head;
    const versionPlan = await readNextVersion(root, plan, input.channel, sourceHead);
    const choice = await readReleaseRequest(input, plan, catalog,
      { defaultVersion: versionPlan.expectedVersion, unchanged: versionPlan.action === 'unchanged' });
    if (versionPlan.action === 'unchanged') {
      if (values.apply !== undefined) throw new Error('本次版本无变化，发布预览已失效');
      return { root, status: 'unchanged', versionPlan, sourceHead };
    }
    const { version } = await readProjectVersion(root, plan, choice.channel);
    const edits = version === choice.version ? [] : await planVersionEdits(root, plan, choice.channel, version, choice.version);
    const repositoryRoot = state.workspace?.root ?? root;
    const versionDigest = bytes => sha256(Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n')));
    const versionFiles = retry ? saved.versionFiles : edits.map(({ file, payload }) => {
      const relative = path.relative(repositoryRoot, file).split(path.sep).join('/');
      ordinaryPath(repositoryRoot, relative);
      return { path: relative, sha256: versionDigest(payload) };
    });
    const framework = edits.length ? projectFramework(root, edits) : initialFramework;
    const versionPrefix = member ? member.id + '/v' : 'v';
    const versionStem = versionPrefix + choice.version + '-';
    const prefix = choice.channel === 'release' ? versionStem : versionStem + choice.channel + '.';
    const tag = choice.tag ?? (prefix + choice.date.replaceAll('-', ''));
    if (member && !tag.startsWith(member.id + '/')) throw new Error('Workspace 发布标签须使用成员前缀 ' + member.id + '/');
    const channelRef = choice.channel;
    driver.checkRefFormat('refs/heads/' + channelRef);
    driver.checkRefFormat('refs/tags/' + tag);
    const position = driver.inspect(choice.branch, tag);
    if (position.head !== initial.head) throw new Error('源码在版本计算后发生变化，请重新预览');
    if (typeof driver.releaseChannelHead !== 'function' || typeof driver.finishRelease !== 'function') {
      throw new Error('请升级 git.release 能力以在本地快进渠道分支并绑定发布标签');
    }
    const previousChannel = driver.releaseChannelHead(channelRef, position.head);
    const checks = await projectChecks(root, plan, framework);
    if (choice.after.action === 'push') {
      driver.assertPushAllowed(choice.after.remote, channelRef);
    }
    const shipping = await shippingRoute(catalog, root, { ...state, driver }, choice);
    const alreadyUsed = choice.channel === 'release' && !choice.tag
      ? driver.versionTags(choice.version, versionPrefix).filter(name =>
        name !== tag && !name.startsWith(versionStem + 'test.') && !name.startsWith(versionStem + 'beta.'))
      : [];
    if (alreadyUsed.length) throw new Error('该版本已有发布标签：' + alreadyUsed.join('、'));

    const notes = optionalFile(root, notesPath, ordinaryPath);
    const previous = notes.before ? loadDocument(notes.file).releases : [];
    const document = validateDocument({ schemaVersion: 2, releases: [choice.entry, ...previous.filter(entry =>
      entry.version !== choice.entry.version)].slice(0, 10) });
    const notesBytes = jsonBytes(document);
    parseDocumentBytes(notesBytes);
    const body = { schemaVersion: 2, version: choice.version, date: choice.date, branch: choice.branch,
      channel: choice.channel, tag, selectionSha256: layer.sha256, notesSha256: sha256(notesBytes),
      gates: choice.gates, after: choice.after, versionPlan, versionFiles,
      channelRef, ...(member ? { project: member.id } : {}),
      ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
    const resuming = retry && digest({ ...body, sourceHead, channelBase: saved.channelBase, recordsArchive: saved.recordsArchive }) === digest(saved);
    if ((retry && !resuming) || (position.tagged && (!resuming || position.tagged !== position.head))) {
      throw new Error('同名标签或发布提交已存在且与本次发布不匹配');
    }
    const { bytes, ...recordsArchive } = archiveRecords({ root, state, sourceHead, release: body,
      workspaceHead: resuming ? saved.recordsArchive.workspaceHead : undefined });
    const archive = optionalFile(root, recordsArchive.path, ordinaryPath);
    const paths = [contextPath, notesPath, recordsArchive.path].map(file => projectPath(member, file)).concat(versionFiles.map(item => item.path));
    if (resuming) {
      const changed = driver.commitFiles(position.head);
      // Publishing the same version to another channel can leave release-notes.json byte-identical.
      if (digest(recordsArchive) !== digest(saved.recordsArchive) || !changed.includes(paths[0]) ||
          !changed.includes(paths[2]) || changed.some(file => !paths.includes(file)) ||
          versionFiles.some(item => !changed.includes(item.path) ||
            versionDigest(fs.readFileSync(ordinaryPath(repositoryRoot, item.path))) !== item.sha256) ||
          !archiveMatches(driver, position.head, member, archive.file, recordsArchive, sha256)) {
        throw new Error('发布提交与工程记录归档不匹配');
      }
    } else if (archive.before) {
      throw new Error('工程记录归档已存在，请核对标签与发布记录：' + recordsArchive.path);
    }
    const release = { ...body, sourceHead, channelBase: resuming ? saved.channelBase : previousChannel, recordsArchive };
    const config = releaseGateConfiguration(root, checks, release);
    const fingerprint = digest(release);
    const preview = { root, release, versionPlan, sha256: fingerprint, checks, shipping };
    if (values.apply === undefined) return { status: position.tagged && previousChannel === position.head ? 'released' : 'preview', ...preview };
    if (values.apply !== fingerprint) throw new Error('发布预览摘要不匹配');
    return driver.withLock(async () => {
      verifyFramework(root, initialFramework.libraries);
      if (digest(await readNextVersion(root, plan, choice.channel, sourceHead)) !== digest(versionPlan)) {
        throw new Error('版本基准已变化，请重新预览');
      }
      const now = driver.inspect(choice.branch, tag);
      if (JSON.stringify(now) !== JSON.stringify(position) || readLayer(root).sha256 !== layer.sha256) {
        throw new Error('源码或工程层在发布准备后发生变化');
      }
      if (!resuming && Object.hasOwn(recordsArchive, 'workspaceHead')) {
        const latest = archiveRecords({ root, state, sourceHead, release: body });
        if (latest.workspaceHead !== recordsArchive.workspaceHead || latest.sha256 !== recordsArchive.sha256) {
          throw new Error('Workspace 工程记录在发布准备后发生变化，请重新预览');
        }
      }
      if (driver.releaseChannelHead(channelRef, now.head) !== previousChannel) throw new Error('本地发布渠道已变化，请重新预览');
      let verification;
      const verifyPreparedVersion = async () => {
        verifyFramework(root, release.framework);
        if ((await readProjectVersion(root, plan, choice.channel)).version !== choice.version) {
          throw new Error('项目版本或镜像与本次发布不匹配');
        }
        if (choice.after.action === 'none') verification = releaseGateResults(root, config, release, testProjectUnits(root, checks, config));
        verifyFramework(root, release.framework);
      };
      if (resuming) await verifyPreparedVersion();
      const head = resuming ? now.head : await saveMetadata(driver, [
        ...edits, { ...notes, payload: notesBytes }, { ...context, payload: jsonBytes(release) }, { ...archive, payload: bytes, exclusive: true },
      ], now.head, choice.version, paths, verifyPreparedVersion);
      const committed = driver.inspect(choice.branch, tag);
      if (committed.head !== head || committed.parent !== release.sourceHead ||
          !archiveMatches(driver, head, member, archive.file, recordsArchive, sha256) ||
          !fs.readFileSync(notes.file).equals(notesBytes) || !fs.readFileSync(context.file).equals(jsonBytes(release))) {
        throw new Error('发布元数据提交复核失败');
      }
      driver.finishRelease(choice.branch, channelRef, tag, head, previousChannel);
      return { status: 'released', head, ...preview,
        ...(verification ? { verification } : {}),
        ...(shipping?.action === 'package' ? { nextRole: 'operations' } : {}) };
    });
  }

  async function shipRelease({ catalog, values, packageOnly = false }) {
    const root = projectRoot(values.root);
    const release = readJson(ordinaryPath(root, contextPath));
    if (packageOnly && release.after?.action !== 'package') throw new Error('build 需要已登记的 package 构建动作');
    if (!releaseStages.includes(release.channel)) throw new Error('发布上下文需要 test、beta 或 release 阶段');
    const state = releaseProject(catalog, root);
    if (state.member && (release.project !== state.member.id || !release.channelRef || !release.tag)) {
      throw new Error('发布上下文与 Workspace 子项目不匹配');
    }
    const framework = projectFramework(root);
    if (digest(framework.libraries) !== digest(release.framework ?? [])) {
      throw new Error('Workspace 的 framework 源码与发布版本不一致');
    }
    const driver = await releaseGit(state, root, release.channel);
    const routes = await shippingRoute(catalog, root, { ...state, driver }, release);
    const { layer, plan } = state;
    const checkoutChannel = release.channelRef ?? (state.member ? state.member.id + '/' + release.channel : release.channel);
    if (routes?.action === 'push') {
      if (!['main', 'master'].includes(release.branch) || checkoutChannel !== release.channel) {
        throw new Error('发布推送必须从 main 或 master 到与渠道同名的分支');
      }
      driver.assertPushAllowed(routes.remote, checkoutChannel);
    }
    const inspectSource = () => driver.inspectShip(release.branch, checkoutChannel, release.tag);
    const position = inspectSource();
    const archive = release.recordsArchive;
    if ((release.schemaVersion >= 2 || archive) &&
        (!archive || typeof archive.path !== 'string' || !/^docs\/releases\/[a-zA-Z0-9._-]+\.md$/u.test(archive.path) ||
         !archiveMatches(driver, position.head, state.member, ordinaryPath(root, archive.path), archive, sha256))) {
      throw new Error('无法复核发布标签中的工程记录归档');
    }
    if (!routes || position.tagged !== position.head || position.parent !== release.sourceHead ||
        release.selectionSha256 !== layer.sha256 || release.version !== (await readProjectVersion(root, plan, release.channel)).version ||
        sha256(fs.readFileSync(ordinaryPath(root, notesPath))) !== release.notesSha256) {
      throw new Error('发布状态、标签、版本、发布后动作或更新日志无法复核');
    }
    const checks = await projectChecks(root, plan, framework);
    const config = releaseGateConfiguration(root, checks, release);
    const preview = { releaseHead: position.head, tag: release.tag, stage: release.channel, route: routes,
      ...(archive ? { recordsArchive: archive } : {}),
      gates: release.gates ?? null, ...(release.framework ? { framework: release.framework } : {}) };
    const expected = digest(preview);
    if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
    if (values.apply !== expected) throw new Error('交付预览摘要不匹配');
    if (routes.action === 'package') {
      return applyPackage({ catalog, root, release, preview, checks, config, driver });
    }
    return driver.withLock(async () => {
      const verifySource = () => {
        const now = inspectSource();
        if (now.head !== position.head || now.tagged !== position.head) throw new Error('发布引用发生变化');
        verifyFramework(root, release.framework);
      };
      verifySource();
      const unit = testProjectUnits(root, checks, config);
      verifySource();
      const verification = releaseGateResults(root, config, release, unit);
      verifySource();
      return { status: 'refs-verified', ...preview, verification,
        refs: driver.publish(routes.remote, release.branch, release.channelRef ?? release.channel, release.tag,
          position.head, { includeBranch: false }) };
    });
  }

  return { prepareRelease, shipRelease, buildsWithHarness: true, archivesRecords: true, ownsRecordArchive: true, derivesVersion: true };
}
