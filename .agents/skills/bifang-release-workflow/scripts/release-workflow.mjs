import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDocument, parseDocumentBytes, renderDocument, validateDocument } from './release-notes.mjs';

const notesPath = 'release-notes.json';
const contextPath = '.harness/release-context.json';
const metadataPaths = [contextPath, notesPath];

function optionalFile(root, relative, ordinaryPath) {
  const file = ordinaryPath(root, relative);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error(relative + ' 应为普通文件');
  return { file, before: entry ? fs.readFileSync(file) : null };
}

function replace(file, payload) {
  const stage = fs.mkdtempSync(path.join(path.dirname(file), '.bifang-release-'));
  const candidate = path.join(stage, 'data');
  try {
    fs.writeFileSync(candidate, payload, { flag: 'wx' });
    fs.renameSync(candidate, file);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function saveMetadata(driver, edits, head, version, paths) {
  const written = [];
  let staged = false;
  try {
    for (const edit of edits) {
      const current = fs.lstatSync(edit.file, { throwIfNoEntry: false });
      if (current ? (!edit.before || !current.isFile() || !fs.readFileSync(edit.file).equals(edit.before)) : edit.before) {
        throw new Error('发布文件在准备后发生变化：' + edit.file);
      }
      replace(edit.file, edit.payload);
      written.push(edit);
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
    throw error;
  }
}

function executePackage(root, route, stage, { ordinaryPath, spawnStage }) {
  const directory = route.notesInputs ? fs.mkdtempSync(path.join(os.tmpdir(), 'bifang-release-notes-')) : null;
  try {
    const env = {};
    if (directory) {
      const notes = loadDocument(ordinaryPath(root, notesPath));
      for (const [locale, key] of Object.entries(route.notesInputs)) {
        const file = path.join(directory, locale + '.txt');
        fs.writeFileSync(file, renderDocument(notes, locale), { flag: 'wx' });
        env[key] = file;
      }
    }
    const result = spawnStage(route, route.cwd, stage, env, {
      timeout: 30 * 60_000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    });
    if (result.status !== 0) throw new Error('能力包打包失败：' + (result.error?.message ?? (result.stderr || result.stdout).slice(-6000)));
    return result;
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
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
    readReleaseRequest, releaseStages, workspaceChannels, releaseGateConfiguration, releaseGateResults,
    spawnStage, testProjectUnits, resolvePackageRoute, loadArtifactCollector,
  } = host;

  async function shippingRoute(catalog, root, state, { after, version, channel }) {
    if (after.action === 'none') return null;
    if (after.action === 'push') {
      state.driver.remoteKnown(after.remote);
      return { action: 'push', remote: after.remote };
    }
    const { capability, target } = after;
    const { route, skill, form } = await resolvePackageRoute(catalog, root, state.plan,
      { capability, target, version, stage: channel });
    return { ...route, action: 'package', capability, target, skill, ...(form ? { form } : {}) };
  }

  async function prepareRelease({ catalog, values }) {
    const root = projectRoot(values.root);
    const state = releaseProject(catalog, root);
    const choice = await readReleaseRequest(values.request, state.plan, catalog);
    if (state.workspace && workspaceChannels(state.workspace.manifest).includes(choice.branch)) {
      throw new Error('发布分支与 Workspace 渠道分支应使用不同名称');
    }
    const { layer, plan, member } = state;
    const paths = member ? metadataPaths.map(file => member.directory + '/' + file) : metadataPaths;
    const driver = await releaseGit(state, root, choice.channel);
    const framework = projectFramework(root);
    const checks = await projectChecks(root, plan, framework);
    const { version } = await readProjectVersion(root, plan, choice.channel);
    if (version !== choice.version) throw new Error('先更新项目版本和镜像，再发布');
    const versionPrefix = member ? member.id + '/v' : 'v';
    const betaPrefix = versionPrefix + choice.version + '-beta.';
    const prefix = choice.channel === 'beta' ? betaPrefix : versionPrefix + choice.version + '-';
    const tag = choice.tag ?? (prefix + choice.date.replaceAll('-', ''));
    const channelRef = choice.targetBranch ?? (member ? member.id + '/' + choice.channel : choice.channel);
    driver.checkRefFormat('refs/heads/' + channelRef);
    driver.checkRefFormat('refs/tags/' + tag);
    if (choice.after.action === 'push') {
      driver.assertPushAllowed(choice.after.remote, channelRef);
    }
    const shipping = await shippingRoute(catalog, root, { ...state, driver }, choice);
    const position = driver.inspect(choice.branch, tag);
    const alreadyUsed = choice.channel === 'release' && !choice.tag
      ? driver.versionTags(choice.version, versionPrefix).filter(name => name !== tag && !name.startsWith(betaPrefix)) : [];
    if (alreadyUsed.length) throw new Error('该版本已有发布标签：' + alreadyUsed.join('、'));

    const notes = optionalFile(root, notesPath, ordinaryPath);
    const context = optionalFile(root, contextPath, ordinaryPath);
    const previous = notes.before ? loadDocument(notes.file).releases : [];
    const document = validateDocument({ schemaVersion: 2, releases: [choice.entry, ...previous.filter(entry =>
      entry.version !== choice.entry.version)].slice(0, 10) });
    const notesBytes = jsonBytes(document);
    parseDocumentBytes(notesBytes);
    const body = { schemaVersion: 1, version: choice.version, date: choice.date, branch: choice.branch,
      channel: choice.channel, tag, selectionSha256: layer.sha256, notesSha256: sha256(notesBytes),
      gates: choice.gates, after: choice.after,
      ...(member ? { project: member.id, channelRef } : choice.targetBranch ? { channelRef } : {}),
      ...(framework.libraries.length ? { framework: framework.libraries } : {}) };
    const saved = context.before ? JSON.parse(context.before.toString('utf8')) : null;
    const resuming = saved && position.parent === saved.sourceHead &&
      digest({ ...body, sourceHead: position.parent }) === digest(saved) &&
      JSON.stringify(driver.commitFiles(position.head).sort()) === JSON.stringify([...paths].sort());
    if (position.tagged && (!resuming || position.tagged !== position.head)) throw new Error('同名标签已存在且与本次发布不匹配');
    const release = { ...body, sourceHead: resuming ? position.parent : position.head };
    const config = releaseGateConfiguration(root, checks, release);
    const fingerprint = digest(release);
    const preview = { root, release, sha256: fingerprint, checks, shipping };
    if (values.apply === undefined) return { status: position.tagged ? 'released' : 'preview', ...preview };
    if (values.apply !== fingerprint) throw new Error('发布预览摘要不匹配');
    return driver.withLock(() => {
      verifyFramework(root, release.framework);
      const verification = choice.after.action === 'none'
        ? releaseGateResults(root, config, release, testProjectUnits(root, checks, config)) : undefined;
      verifyFramework(root, release.framework);
      const now = driver.inspect(choice.branch, tag);
      if (JSON.stringify(now) !== JSON.stringify(position) || readLayer(root).sha256 !== layer.sha256) {
        throw new Error('源码或工程层在发布准备后发生变化');
      }
      const head = resuming ? now.head : saveMetadata(driver, [
        { ...notes, payload: notesBytes }, { ...context, payload: jsonBytes(release) },
      ], now.head, choice.version, paths);
      const committed = driver.inspect(choice.branch, tag);
      if (committed.head !== head || committed.parent !== release.sourceHead ||
          !fs.readFileSync(notes.file).equals(notesBytes) || !fs.readFileSync(context.file).equals(jsonBytes(release))) {
        throw new Error('发布元数据提交复核失败');
      }
      driver.tag(tag, head);
      return { status: 'released', head, ...preview,
        ...(verification ? { verification } : {}),
        ...(shipping?.action === 'package' ? { nextRole: 'operations' } : {}) };
    });
  }

  async function shipRelease({ catalog, values }) {
    const root = projectRoot(values.root);
    const release = readJson(ordinaryPath(root, contextPath));
    if (!releaseStages.includes(release.channel)) throw new Error('发布上下文需要 beta 或 release 阶段');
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
    if (routes?.action === 'push') driver.assertPushAllowed(routes.remote, checkoutChannel);
    const inspectSource = () => driver.inspectShip(release.branch, checkoutChannel, release.tag);
    const position = inspectSource();
    if (!routes || position.tagged !== position.head || position.parent !== release.sourceHead ||
        release.selectionSha256 !== layer.sha256 || release.version !== (await readProjectVersion(root, plan, release.channel)).version ||
        sha256(fs.readFileSync(ordinaryPath(root, notesPath))) !== release.notesSha256) {
      throw new Error('发布状态、标签、版本、发布后动作或更新日志无法复核');
    }
    const checks = await projectChecks(root, plan, framework);
    const config = releaseGateConfiguration(root, checks, release);
    const preview = { releaseHead: position.head, tag: release.tag, stage: release.channel, route: routes,
      gates: release.gates ?? null, ...(release.framework ? { framework: release.framework } : {}) };
    const expected = digest(preview);
    if (values.apply === undefined) return { status: 'preview', sha256: expected, ...preview };
    if (values.apply !== expected) throw new Error('交付预览摘要不匹配');
    const collectArtifacts = routes.action === 'package'
      ? await loadArtifactCollector(catalog, routes.capability) : undefined;
    return driver.withLock(async () => {
      const verifySource = () => {
        const now = inspectSource();
        if (now.head !== position.head || now.tagged !== position.head) throw new Error('发布引用发生变化');
        verifyFramework(root, release.framework);
      };
      verifySource();
      const unit = testProjectUnits(root, checks, config);
      verifySource();
      if (routes.action === 'push') {
        const verification = releaseGateResults(root, config, release, unit);
        verifySource();
        return { status: 'refs-verified', ...preview, verification,
          refs: driver.publish(routes.remote, release.branch, release.channelRef ?? release.channel, release.tag,
            position.head, { includeBranch: !state.member }) };
      }
      const { stdout, stderr } = executePackage(root, routes, release.channel, { ordinaryPath, spawnStage });
      verifySource();
      const artifact = routes.artifact ?? routes.output;
      const artifacts = collectArtifacts
        ? await collectArtifacts({ route: routes, stdout, stderr })
        : routes.artifacts ?? (typeof artifact === 'string' ? [artifact] : []);
      if (!Array.isArray(artifacts) || artifacts.some(file => typeof file !== 'string' || !file)) {
        throw new Error(routes.capability + ' 返回了无效的制品路径');
      }
      const verification = releaseGateResults(root, config, release, unit, artifacts);
      verifySource();
      const output = (stdout + stderr).trim().slice(-8000);
      return { status: 'package-command-completed', ...preview, output, artifacts, verification, nextRole: 'operations' };
    });
  }

  return { prepareRelease, shipRelease };
}
