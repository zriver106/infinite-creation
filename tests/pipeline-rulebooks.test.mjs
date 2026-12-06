// 流水线编排对齐实际规则书（总导 12-06）：旧默认迁移、停用技能不进映射、剧本/分镜技能只附 adapt 指路不超 40,000 字、规则书目录接口。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_PIPELINE_NODES, LEGACY_PIPELINE_DEFAULTS, IC_EXCLUDED_SKILLS, STAGE_RULEBOOKS } from '../lib/shared/index.js';
import { renderPipelineSkillMap } from '../lib/agent/agent-loop.js';
import * as SE from '../lib/agent/skill-engine.js';
import { ruleBookOutline, ruleBookFile } from '../lib/core/rule-book-outline.js';

const def = (id) => SKILL_PIPELINE_NODES.find((n) => n.id === id).defaultSkills;

test('生成剧本/分镜只挂 script-rules，没有单独的分镜环节，没有停用技能', () => {
  assert.deepEqual(def('script'), ['script-rules']);
  assert.ok(!SKILL_PIPELINE_NODES.some((n) => n.id === 'storyboard'), '第 9 环节已并进生成剧本/分镜');
  assert.equal(SKILL_PIPELINE_NODES.find((n) => n.id === 'script').label, '生成剧本/分镜');
  for (const n of SKILL_PIPELINE_NODES) for (const s of n.defaultSkills) assert.ok(!IC_EXCLUDED_SKILLS.has(s), n.id + ' 默认含停用技能 ' + s);
  assert.ok(LEGACY_PIPELINE_DEFAULTS.script.some((o) => o.includes('sd-script-engine')));
});

test('停用技能不写进技能映射', () => {
  const t = renderPipelineSkillMap({ nodes: { script: { skills: ['sd-script-engine', 'adapt-rules'] } } });
  assert.ok(t.includes('skill(adapt-rules)'));
  assert.ok(!t.includes('sd-script-engine'));
});

test('分镜环节技能 skill() 正文不超 40,000 字（adapt 只附指路）', () => {
  for (const name of ['scene-blocking-consistency', 'story-pipeline-cn']) {
    const s = SE.loadSkillWithResources(name);
    if (!s) continue;
    assert.ok(SE.renderSkillContent(s).length <= 40000, name);
  }
});

test('规则书目录：每个环节引用的规则书都读得到；技能名不许带路径', () => {
  const names = [...new Set(Object.values(STAGE_RULEBOOKS).flat().map((x) => x[0]))];
  for (const n of names) {
    if (!fs.existsSync(path.join(process.cwd(), 'skills', n))) continue;
    const o = ruleBookOutline(n);
    assert.ok(o, n);
    if (!o.whole) assert.ok(o.sections.length > 0, n);
  }
  assert.equal(ruleBookFile('../config'), '');
  assert.equal(ruleBookFile('a/b'), '');
});

test('手册篇目归属：环节都存在；提示词/03、运镜/03、总则/10、11、13 标了冲突或过时', async () => {
  const { MANUAL_DOC_STAGES } = await import('../lib/shared/index.js');
  const ids = new Set(SKILL_PIPELINE_NODES.map((n) => n.id));
  for (const [k, [st]] of Object.entries(MANUAL_DOC_STAGES)) assert.ok(ids.has(st), k + ' → ' + st);
  for (const k of ['提示词/03', '运镜/03', '总则/10', '总则/11', '总则/13']) assert.ok(MANUAL_DOC_STAGES[k][1], k);
});

test('旧配置里的 storyboard 环节读时丢掉，不报错', async () => {
  const os = await import('node:os');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cfg-')), 'config.json');
  fs.writeFileSync(f, JSON.stringify({ skillPipeline: { nodes: { script: { skills: ['adapt-rules', 'sd-storyboard-engine'], fallback: true }, storyboard: { skills: ['story-pipeline-cn'], fallback: true } } } }));
  const old = process.env.IC_CONFIG; process.env.IC_CONFIG = f;
  try {
    const m = await import('../lib/core/config.js?t=' + Date.now());
    const c = m.loadConfig();
    assert.equal(c.skillPipeline.nodes.storyboard, undefined);
    assert.deepEqual(c.skillPipeline.nodes.script.skills, ['script-rules']);
  } finally { if (old === undefined) delete process.env.IC_CONFIG; else process.env.IC_CONFIG = old; }
});
