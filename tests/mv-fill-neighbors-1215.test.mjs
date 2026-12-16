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
  // 总导 12-15 改：固定座位的邻座写了裁出画仍补绑（近景画边照样露出邻座工位，没绑就画成别人）
  assert.ok(collectiveMentions('近景，左右邻座裁出画', names).has('*邻座'), '带方位的邻座裁出画也补');
  assert.ok(collectiveMentions('近景，只取江澈胸口以上，左右邻座裁在画外，固定', names).has('*邻座'));
  assert.equal(collectiveMentions('赵景程在画框左侧外，这一镜不入画', ['赵景程']).size, 0, '不是邻座的写明不入画照旧不补');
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

test('近景机位写「左右邻座裁在画外」：本场前面绑过的两位邻座照样补绑（12-15 第 1 章 7、13、22、36 镜邻座换人）', () => {
  const A = [{ id: 'j', name: '江澈' }, { id: 'm', name: '男同事' }, { id: 'f', name: '女同事' }];
  const s1 = { id: 's1', idx: 1, scene_name: '第3场 工位区', character_ids: '["j","m","f"]', visual: '三人在工位', dialogue: '' };
  const s2 = { id: 's2', idx: 2, scene_name: '第3场 工位区', character_ids: '["j"]', camera: '近景，江澈工位前方，朝南对着江澈，平视，只取江澈胸口以上，左右邻座裁在画外，固定', visual: '江澈抬手又停住', dialogue: '' };
  assert.deepEqual(presencePlan([s1, s2], A, ['s2'])[0].add.map((a) => a.name).sort(), ['女同事', '男同事']);
});
