import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { installGpuGuard, writeTempIcConfig } from './helpers/gpu-guard.mjs';
installGpuGuard();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-kf-brief-'));
writeTempIcConfig(tmp);
globalThis.fetch = async () => { throw new Error('Unexpected network in brief tests'); };
const { compileKeyframeBrief } = await import('../lib/agent/keyframe-brief.js');

const args = {
  stage: 'scene', which: 'first', sourceContext: '完整单帧证据：江坐在画面右侧，右手落桌；何站着。镜尾何才坐下。对白：别动。世界坐标[2,3]。',
  sourcePrompt: '旧长指令，yaw=180，必须按完整证据编译。', imageRoles: [{ slot: 'image1', role: 'layout' }],
};
const valid = (extra = {}) => ({ stage: 'scene', which: 'first', moment: '何仍站着，尚未坐下。',
  spatial: '江坐在画面右侧，何在其后方，保留前景椅背遮挡。',
  appearance: '江穿白色短袖和短裤；何穿浅色衬衫。墙面软包，桌面铺白色台布。',
  action: '江的本人右手落在桌沿，神态平静；何肩膀紧绷，嘴唇微张。',
  props: '桌上餐盘保持原位，不提前出现尚未分发的纸张。', visible_text: [], ...extra });
const stub = (obj, extra = {}) => ({ brainChat: async () => ({ content: JSON.stringify(obj), via: 'test-brain', ...extra }) });

const orientedArgs = (ownership) => ({ ...args, bodyFrameEvidence: [
  { role:'A',zh:'下身基准不动；上身自然侧向；' + (ownership.head ? '头部偏画面左；' : '头部未另行核定；') + (ownership.gaze ? '目光目标为B的脸。' : '目光目标未指定。'),placementUnknown:false,orientationExplicit:true,orientationOwnership:ownership },
  { role:'B',zh:'身体侧面对镜头',placementUnknown:false },
] });

test('explicit head and gaze cannot be redeclared in compiled prose, including the actual opposite-direction counterexample', async () => {
  const input=orientedArgs({head:true,gaze:true});
  for(const action of ['A把头转向画面右侧，目光看着镜头。','A头部朝向画面右。','A脸朝画面右侧。','A目光看着镜头。','A looks at the camera.','A turns his head right.','头部转向右侧。']) {
    await assert.rejects(compileKeyframeBrief({},input,stub(valid({action}))),/头向|目光目标/);
  }
  const output=await compileKeyframeBrief({},input,{brainChat:async(_cfg,messages)=>{
    assert.deepEqual(JSON.parse(messages[1].content).bodyFrameEvidence[0].orientationOwnership,{head:true,gaze:true});
    assert.match(messages[0].content,/不能仅凭|不要仅凭orientationExplicit/);
    return {content:JSON.stringify(valid({action:'A本人右手停在桌沿，B肩膀放松。'}))};
  }});
  assert.match(output.prompt,/头部偏画面左.*目光目标为B/);
  assert.deepEqual(output.evidence.bodyFrameEvidence[0].orientationOwnership,{head:true,gaze:true});
});

test('head and gaze ownership are independent; unowned source actions and other actors remain legal', async () => {
  await compileKeyframeBrief({},orientedArgs({head:true,gaze:false}),stub(valid({action:'A目光看着镜头。'})));
  await compileKeyframeBrief({},orientedArgs({head:false,gaze:true}),stub(valid({action:'A把头转向画面右侧。'})));
  await compileKeyframeBrief({},orientedArgs({head:false,gaze:false}),stub(valid({action:'A把头转向右侧，目光看着镜头。'})));
  await compileKeyframeBrief({},orientedArgs({head:true,gaze:true}),stub(valid({action:'A本人右手停在桌沿，B把头转向画面右侧，目光看着镜头。'})));
  const legacy={...args,bodyFrameEvidence:orientedArgs({head:false,gaze:false}).bodyFrameEvidence.map(({orientationOwnership,...p})=>p)};
  await compileKeyframeBrief({},legacy,stub(valid({action:'A把头转向右侧，目光看着镜头。'})));
  await assert.rejects(compileKeyframeBrief({},orientedArgs({head:'true',gaze:false}),stub(valid())),/所有权无效/);
});

test('ambiguous listener/speaker context cannot transfer owned head or gaze to the last mentioned person', async () => {
  const input=orientedArgs({head:true,gaze:true});
  for (const action of ['A听着B说话，随后把头转向画面右侧，目光看着镜头。',
    'A听着B说话，随后目光看着镜头。', '听着B说话，随后把头转向画面右侧。',
    'A听着B说话随后把头转向画面右侧。']) {
    await assert.rejects(compileKeyframeBrief({},input,stub(valid({action}))),/未明确归属|头向|目光目标/);
  }
  await compileKeyframeBrief({},input,stub(valid({action:'A听着B说话，B把头转向画面右侧，B目光看着镜头。'})));
  await compileKeyframeBrief({},orientedArgs({head:false,gaze:false}),stub(valid({action:'A听着B说话，随后把头转向右侧，目光看着镜头。'})));
});

test('native compiler sends full evidence to brain and assembles a bounded single still, not old prompt', async () => {
  const cfg = { agent: { runtime: 'test' } }; let calls = 0;
  const out = await compileKeyframeBrief({ cfg }, args, { brainChat: async (actualCfg, messages, options) => {
    calls++;
    assert.equal(actualCfg, cfg);
    assert.equal(options.json, true);
    assert.deepEqual(JSON.parse(messages[1].content), { ...args, subject: '', visibleLiterals: [] });
    assert.match(messages[0].content, /本人左\/右手/);
    assert.match(messages[0].content, /CUT的末帧是整镜结束/);
    return { content: JSON.stringify(valid()), via: 'test-brain' };
  } });
  assert.equal(calls, 1);
  assert.match(out.prompt, /^将粗模布局转换成自然真实人物/);
  assert.match(out.prompt, /本人右手落在桌沿/);
  assert.doesNotMatch(out.prompt, /旧长指令|yaw|别动|\[2,3\]/);
  assert.equal(out.compiler.via, 'test-brain');
  assert.match(out.prompt, /保留源文明确的物理文字与标志外观/);
  assert.ok(out.compiler.chars <= 2000);
  assert.match(out.source_hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(out.brief, valid());
  const changed = await compileKeyframeBrief({}, { ...args, sourceContext: args.sourceContext + '另一条完整事实' }, stub(valid()));
  assert.notEqual(changed.source_hash, out.source_hash);
});

test('person last endpoint targets only named subject and retains authorized visible numeric text', async () => {
  const literals = ['交易成功', '768×1536', '¥12.50'];
  const out = await compileKeyframeBrief({}, { ...args, stage: 'person', which: 'last', subject: '江澈', visibleLiterals: literals },
    stub(valid({ stage: 'person', which: 'last', moment: '江已经坐稳，何仍在前景站立。', visible_text: literals })));
  assert.match(out.prompt, /^仅将江澈编辑为身份参考中的真实人物/);
  assert.match(out.prompt, /只画整镜结束时的末态/);
  for (const literal of literals) assert.ok(out.prompt.includes(literal));
  assert.doesNotMatch(out.prompt, /世界坐标/);
});

test('invalid compilation fails closed without returning or truncating old prompt', async (t) => {
  const cases = [
    ['wrong stage', valid({ stage: 'person' })], ['wrong endpoint', valid({ which: 'last' })],
    ['missing action', valid({ action: '' })], ['wrong shape', []],
    ['invented field', valid({ dialogue: '别动' })], ['unresolved', { error: '源文冲突' }],
    ['technical coordinates', valid({ spatial: '人物坐标[2,3]，yaw180。' })],
    ['dialogue quotation', valid({ action: '江说：“别动。”' })],
    ['invented visible text', valid({ visible_text: ['广告'] })],
    ['overlong', valid({ appearance: '浅色衬衫。'.repeat(500) })],
  ];
  for (const [name, value] of cases) await t.test(name, async () => {
    await assert.rejects(compileKeyframeBrief({}, args, stub(value)), /关键帧视觉指令编译失败/);
  });
  await assert.rejects(compileKeyframeBrief({}, args, { brainChat: async () => ({ content: '```json\n{}\n```' }) }), /合法JSON/);
  await assert.rejects(compileKeyframeBrief({}, args, stub(valid(), { finishReason: 'length' })), /截断/);
  await assert.rejects(compileKeyframeBrief({}, args, stub(valid(), { isError: true })), /失败状态/);
  await assert.rejects(compileKeyframeBrief({}, args, { brainChat: async () => { throw new Error('offline'); } }), /offline/);
  await assert.rejects(compileKeyframeBrief({}, { ...args, visibleLiterals: ['必须显示'] }, stub(valid())), /可见文字/);
});

test('invalid inputs reject before brain; no guessed subject or endpoint', async () => {
  const deps = { brainChat: async () => assert.fail('must reject before brain') };
  for (const change of [{ stage: 'other' }, { which: 'cut-entry' }, { sourceContext: '' }, { sourcePrompt: '' }, { stage: 'person' }, { visibleLiterals: [123] }]) {
    await assert.rejects(compileKeyframeBrief({}, { ...args, ...change }, deps), /关键帧视觉指令编译失败/);
  }
});

test('compiler actually receives endpoint whitebox bytes, separate from downstream image roles', async () => {
  const layoutAbs = path.join(tmp, 'layout.png');
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVuoAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(layoutAbs, bytes);
  let input;
  const options = { ...args, layoutAbs, imageRoles: { image1: 'identity', image2: 'layout', image3: 'current' } };
  const out = await compileKeyframeBrief({}, options, {
    brainChat: async (_cfg, messages) => {
      assert.match(messages[0].content, /不是本次编译器附图序号/);
      const blocks = messages[1].content;
      assert.equal(blocks.length, 2);
      input = JSON.parse(blocks[0].text);
      assert.equal(input.imageRoles.image1, 'identity');
      assert.equal(input.layout.role, 'compiler-layout');
      assert.equal(blocks[1].image_url.url, 'data:image/png;base64,' + bytes.toString('base64'));
      return { content: JSON.stringify(valid()) };
    },
  });
  assert.deepEqual(out.evidence.layout, input.layout);
  assert.equal(input.layout.file, path.resolve(layoutAbs));
  assert.equal(input.layout.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.equal(input.layout.size, bytes.length);
  const textOnly = await compileKeyframeBrief({}, args, stub(valid()));
  assert.notEqual(out.source_hash, textOnly.source_hash);
  assert.deepEqual(textOnly.evidence, {});
  fs.appendFileSync(layoutAbs, 'new image bytes');
  const changed = await compileKeyframeBrief({}, options, stub(valid()));
  assert.notEqual(out.evidence.layout.sha256, changed.evidence.layout.sha256);
  assert.notEqual(out.source_hash, changed.source_hash);
});

test('unreadable or relative layout rejects before brain instead of silently switching to text', async () => {
  const deps = { brainChat: async () => assert.fail('missing evidence must reject') };
  for (const layoutAbs of ['layout.png', path.join(tmp, 'missing.png')]) {
    await assert.rejects(compileKeyframeBrief({}, { ...args, layoutAbs }, deps), /白模证据/);
  }
});

test('compiler error keeps bounded concrete evidence reason and cannot accompany a pass', async () => {
  const error = '首帧机位描述西南角与人物北侧含义不明，需核白模门状态';
  for (const response of [{ error }, valid({ error })]) {
    await assert.rejects(compileKeyframeBrief({}, args, stub(response)), (e) => e.message.includes(error));
  }
  await assert.rejects(compileKeyframeBrief({}, args, stub({ error: '证'.repeat(3000) })), (e) => e.message.length < 1100);
});
