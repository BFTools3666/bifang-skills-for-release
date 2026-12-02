import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { describeReleaseFields, parseReleaseRequest } from '../.agents/skills/bifang-release-workflow/scripts/release-forms.mjs';
import { createReleaseWorkflow } from '../.agents/skills/bifang-release-workflow/scripts/release-workflow.mjs';

const releaseStages = ['test', 'beta', 'release'];
const request = { channel: 'test', date: '2026-12-02' };
const parse = (input, options) => parseReleaseRequest(input, {
  assertFields(value, allowed) {
    assert.equal(typeof value, 'object');
    for (const key of Object.keys(value)) assert.ok(allowed.includes(key), key);
  },
  readReleaseGates: gates => gates,
  verifyReleaseVersion: value => value,
  releaseStages, ...options,
});

test('release needs only a channel and keeps package selection outside its form and request', async () => {
  const fields = describeReleaseFields({ releaseStages });
  assert.deepEqual(fields.filter(field => field.required).map(field => field.id), ['channel']);
  assert.ok(!fields.some(field => ['after', 'notes', 'capability', 'target'].includes(field.id)));
  const choice = await parse({ channel: 'test' });
  assert.equal(choice.remote, undefined);
  assert.equal(choice.branch, undefined);
  assert.match(choice.date, /^\d{4}-\d{2}-\d{2}$/u);
  assert.deepEqual(choice.gates, { e2e: { enabled: false }, semanticReview: { enabled: false } });
  await assert.rejects(parse({ ...request, after: { action: 'package' } }), /单独请求 build/u);
  await assert.rejects(parse({ ...request, after: { action: 'none' } }), /同步远端/u);
  await assert.rejects(parse({ ...request, version: '0.9.0' }, { defaultVersion: '1.0.0' }), /源码版本 1\.0\.0/u);
  await assert.rejects(parse({ ...request, date: '2026-02-30' }), /YYYY-MM-DD/u);
  assert.equal((await parse({ ...request, after: { action: 'push', remote: 'upstream' } })).remote, 'upstream');
});

function harness({ checkout = 'local', fail } = {}) {
  const events = [];
  const source = { remote: 'origin', branch: 'master', head: 'remote-sha' };
  const layer = { sha256: 'inventory' };
  const repo = {
    releaseSource: () => source,
    planReleaseRefs: () => ({ localChannel: null, remoteChannel: null, localTag: null, remoteTag: null }),
    oid: () => checkout,
    inspectBranch: () => ({ branch: source.branch, head: checkout }),
    withLock: callback => callback(),
    syncReleaseSource(value) {
      assert.deepEqual(value, source);
      checkout = value.head;
      events.push('sync');
    },
    publishRelease(value, channel, tag) {
      assert.equal(value.head, checkout);
      assert.equal(channel, request.channel);
      events.push('publish');
      return { refs: [{ tag, head: checkout }], remoteSourceHead: checkout };
    },
  };
  const workflow = createReleaseWorkflow({
    digest: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    projectRoot: root => root,
    readJson: value => value,
    readLayer: () => layer,
    releaseProject: () => ({ layer, member: { id: 'portal' } }),
    releaseGit: () => repo,
    readReleaseRequest: (input, plan, catalog, options) => parse(input, options),
    projectFramework: () => ({ libraries: [] }),
    verifyFramework: () => {},
    async readProjectVersion() {
      assert.equal(checkout, source.head);
      events.push('version');
      return { version: '1.2.3' };
    },
    projectChecks: () => [],
    releaseGateConfiguration: () => ({}),
    testProjectUnits() {
      assert.equal(checkout, source.head);
      events.push('unit');
      if (fail) throw fail;
      return 'passed';
    },
    releaseGateResults: (root, config, prepared, unit) => ({ unit }),
    startReleaseFix(driver, value) {
      assert.equal(driver, repo);
      assert.deepEqual(value, source);
      events.push('fixed');
      return { branch: 'fixed-2026-12-02' };
    },
  });
  return { events, run: (apply, input = request) => workflow.prepareRelease({ values: { root: '/project', request: input, apply } }) };
}

test('stale checkout previews remote source without running its version reader, then checks and publishes the exact synced source', async () => {
  const { events, run } = harness();
  const preview = await run();
  assert.equal(preview.release.sourceHead, 'remote-sha');
  assert.equal(preview.release.tag, undefined);
  assert.deepEqual(events, []);
  const result = await run(preview.sha256);
  assert.deepEqual(events, ['sync', 'version', 'unit', 'publish']);
  assert.deepEqual(result.refs, [{ tag: 'portal/v1.2.3-test.20261202', head: 'remote-sha' }]);

  const current = await harness({ checkout: 'remote-sha' }).run();
  assert.equal(current.sha256, preview.sha256);
  assert.equal(current.release.tag, result.release.tag);
  assert.equal(current.release.version, '1.2.3');
});

test('only executed source-check failures start a fixed branch and they leave publication untouched', async () => {
  const sourceFailure = Object.assign(new Error('unit assertion failed'), { code: 'BIFANG_STAGE_CHECK_FAILED' });
  const failed = harness({ fail: sourceFailure });
  const result = await failed.run((await failed.run()).sha256);
  assert.deepEqual(failed.events, ['sync', 'version', 'unit', 'fixed']);
  assert.equal(result.status, 'needs-fix');
  assert.equal(result.fix.branch, 'fixed-2026-12-02');
  assert.equal(result.failure.message, sourceFailure.message);

  const missingTool = harness({ fail: new Error('tool missing') });
  const preview = await missingTool.run();
  await assert.rejects(missingTool.run(preview.sha256), /tool missing/u);
  assert.deepEqual(missingTool.events, ['sync', 'version', 'unit']);
});

test('a preview rejects semantic evidence for a different remote source before changing the checkout', async () => {
  const { events, run } = harness();
  await assert.rejects(run(undefined, { ...request,
    gates: { e2e: { enabled: false }, semanticReview: { enabled: true, evidence: { sourceHead: 'local' } } } }),
  /未绑定本次远端源码提交 remote-sha/u);
  assert.deepEqual(events, []);
});
