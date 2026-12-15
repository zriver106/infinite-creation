import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectiveMentions, presencePlan } from '../lib/agent/presence-autobind.js';
import { mvSingleView } from '../lib/core/asset-image-work.js';

test('带方位的统称补绑邻座；不带方位的邻座、邻桌、同学们不补（12-15 第 1 章 27 镜）', () => {
  const names = ['江澈', '男同事', '女同事'];
  assert.ok(collectiveMentions('江澈居中，左右两侧邻座各有一名同事，露脸对着电脑', names).has('*邻座'));
  assert.ok(collectiveMentions('左边的同事抬头看他', names).has('同事'));
  assert.equal(collectiveMentions('邻桌一个带孩子的家长一惊', names).size, 0);
  assert.equal(collectiveMentions('同学们围过来起哄', names).size, 0);
  assert.equal(collectiveMentions('女同事站起来', names).size, 0, '具体名字里的「同事」不算统称');
  assert.equal(collectiveMentions('近景，左右邻座裁出画', names).size, 0, '裁出画的不补');
  const A = [{ id: 'j', name: '江澈' }, { id: 'm', name: '男同事' }, { id: 'f', name: '女同事' }];
  const s1 = { id: 's1', idx: 1, scene_name: '第1场 工位', character_ids: '["j","m","f"]', visual: '三人在工位', dialogue: '' };
  const s2 = { id: 's2', idx: 2, scene_name: '第1场 工位', character_ids: '["j"]', visual: '江澈居中，左右两侧邻座各有一名同事，露脸对着电脑打字', dialogue: '' };
  const plan = presencePlan([s1, s2], A, ['s2']);
  assert.deepEqual(plan[0].add.map((a) => a.name).sort(), ['女同事', '男同事']);
});

test('单张 _MV 判出来；2×2 带白底平面 D 格的不判', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mvgrid-'));
  const single = path.join(d, 's.png'); const grid = path.join(d, 'g.png');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360', '-frames:v', '1', single]);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180', '-f', 'lavfi', '-i', 'color=c=white:s=320x180', '-filter_complex', '[0][0][0][1]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0', '-frames:v', '1', grid]);
  assert.equal(mvSingleView(single), true);
  assert.equal(mvSingleView(grid), false);
  assert.equal(mvSingleView(path.join(d, 'missing.png')), false, '读不出不误报');
});
