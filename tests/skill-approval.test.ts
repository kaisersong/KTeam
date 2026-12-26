import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TeamStore } from '../src/service/team-store.js';
import { ToolApprovals } from '../src/service/tool-approvals.js';
import { sharedRuntime } from '../src/runtime/native.js';
import { approvalChangeText, toolApprovalSummary } from '../src/protocol/tool-approval-summary.js';

function makeScope(cwd: string) {
  return {
    roomId: 'room-skill',
    botId: 'bot-skill',
    jobId: 'job-skill',
    cwd,
    bindingRevision: 1,
    profileRevision: 1,
    permissionEpoch: 1,
  };
}

test('PermissionManager requires prompt for install_skill and uninstall_skill in default mode', async () => {
  const core = await sharedRuntime();
  const pm = new core.PermissionManager({ mode: 'default' });

  assert.equal(await pm.check('install_skill', { source: 'owner/repo', scope: 'project' }), 'prompt');
  assert.equal(await pm.check('uninstall_skill', { name: 'demo-skill', scope: 'project' }), 'prompt');

  // Read-only tools remain auto-allowed
  assert.equal(await pm.check('read', { file_path: 'README.md' }), 'allow');
  assert.equal(await pm.check('skill', { name: 'demo-skill' }), 'allow');
  assert.equal(await pm.check('tool_search', { query: 'skill' }), 'allow');
});

test('toolApprovalSummary and approvalChangeText format skill install/uninstall details without leaking URL secrets', () => {
  const summary = toolApprovalSummary(
    'install_skill',
    JSON.stringify({ source: 'https://user:secret@example.com/skills/demo.md?token=abc#top', scope: 'global' }),
  );
  assert.equal(summary.summary, '安装技能（global 全局）');
  assert.equal(summary.target, 'https://example.com/skills/demo.md');

  const uninstallSummary = toolApprovalSummary(
    'uninstall_skill',
    JSON.stringify({ name: 'demo-skill', scope: 'project' }),
  );
  assert.equal(uninstallSummary.summary, '卸载技能（project 项目）');
  assert.equal(uninstallSummary.target, 'demo-skill');

  assert.equal(
    approvalChangeText({
      kind: 'skill_install',
      sourceKind: 'github',
      source: 'acme/skills-pack',
      scope: 'project',
      overwrite: 'yes',
    }),
    '来源：GitHub 仓库（acme/skills-pack）｜落盘范围：project（项目）｜是否覆盖已有同名技能：是（将覆盖已有同名技能）',
  );

  assert.equal(
    approvalChangeText({
      kind: 'skill_install',
      sourceKind: 'url',
      source: 'https://example.com/demo.md',
      scope: 'global',
      overwrite: 'unknown',
    }),
    '来源：URL（https://example.com/demo.md）｜落盘范围：global（全局）｜是否覆盖已有同名技能：待下载后确认',
  );

  assert.equal(
    approvalChangeText({
      kind: 'skill_uninstall',
      skillName: 'demo-skill',
      scope: 'auto',
    }),
    '卸载技能：demo-skill｜范围：project → global',
  );
});

test('ToolApprovals records skill source, scope, and overwrite detection on approval cards', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-skill-approval-')));
  const workspace = join(root, 'work');
  const skillsDir = join(workspace, '.kteam', 'skills');
  mkdirSync(skillsDir, { recursive: true });
  const localSkill = join(root, 'my-local-skill.md');
  writeFileSync(localSkill, '---\nname: custom-skill\ndescription: demo\n---\n# Demo\n');

  const store = new TeamStore(root);
  const approvals = new ToolApprovals(store);

  const askAndRead = async (toolName: string, input: Record<string, unknown>) => {
    const controller = new AbortController();
    const pending = approvals.ask(makeScope(workspace), toolName, input, controller.signal, async () => {});
    const until = Date.now() + 3000;
    let row: any;
    while (!row && Date.now() < until) {
      row = approvals.list().find((item) => item.toolName === toolName);
      if (!row) await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(row, `expected pending approval for ${toolName}`);
    controller.abort();
    await pending;
    return row;
  };

  try {
    // 1. Local skill: new install (overwrite = no)
    const localNew = await askAndRead('install_skill', { source: localSkill, scope: 'project' });
    assert.deepEqual(localNew.change, {
      kind: 'skill_install',
      sourceKind: 'local',
      source: localSkill,
      scope: 'project',
      overwrite: 'no',
    });

    // 2. Local skill: existing file with same frontmatter name (overwrite = yes)
    writeFileSync(join(skillsDir, 'custom-skill.md'), '# Existing\n');
    const localOverwrite = await askAndRead('install_skill', { source: localSkill, scope: 'project' });
    assert.deepEqual(localOverwrite.change, {
      kind: 'skill_install',
      sourceKind: 'local',
      source: localSkill,
      scope: 'project',
      overwrite: 'yes',
    });

    // 3. GitHub repo shorthand: new install vs existing directory
    const ghNew = await askAndRead('install_skill', { source: 'acme/cool-skills', scope: 'project' });
    assert.deepEqual(ghNew.change, {
      kind: 'skill_install',
      sourceKind: 'github',
      source: 'acme/cool-skills',
      scope: 'project',
      overwrite: 'no',
    });

    mkdirSync(join(skillsDir, 'cool-skills'), { recursive: true });
    const ghOverwrite = await askAndRead('install_skill', { source: 'acme/cool-skills', scope: 'project' });
    assert.deepEqual(ghOverwrite.change, {
      kind: 'skill_install',
      sourceKind: 'github',
      source: 'acme/cool-skills',
      scope: 'project',
      overwrite: 'yes',
    });

    // 4. Remote URL: strips credentials & query, overwrite unknown when absent
    const urlNew = await askAndRead('install_skill', {
      source: 'https://user:pass@example.com/skills/remote-one.md?sig=123',
      scope: 'project',
    });
    assert.deepEqual(urlNew.change, {
      kind: 'skill_install',
      sourceKind: 'url',
      source: 'https://example.com/skills/remote-one.md',
      scope: 'project',
      overwrite: 'unknown',
    });

    // 5. Uninstall skill
    const uninstallRow = await askAndRead('uninstall_skill', { name: 'custom-skill', scope: 'project' });
    assert.deepEqual(uninstallRow.change, {
      kind: 'skill_uninstall',
      skillName: 'custom-skill',
      scope: 'project',
    });
  } finally {
    approvals.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
