import test from 'node:test';
import assert from 'node:assert/strict';
import { camDirectionMissing } from '../lib/core/cam-direction.js';

test('分时段机位要写朝向，接上段、黑场、物件特写免写（12-15 第1集座位跳）', () => {
  const ok = ['0-3s：x｜近景，江澈工位前方，朝南对着江澈，平视', '3-5s：x｜同一机位，缓推', '5-6s：x｜黑场，固定', '6-8s：x｜特写，茶几上合同，俯拍，固定', '8-9s：x｜全景，车内过道中部，朝车尾方向，平视', '9-10s：x｜同一近景，固定'].join('\n');
  assert.deepEqual(camDirectionMissing(ok), []);
  const bad = ['0-3s：x｜中近景，江澈这边，朝唐知夏，平视', '3-5s：x｜中景，朝东北，平视', '5-7s：x｜近景，接待台外朝物业经理，平视'].join('\n');
  assert.deepEqual(camDirectionMissing(bad), [1, 3]);
});

test('手和桌上物件的特写免写方位；机位格空着或不像机位报「机位没写」（12-15 空跑误判）', async () => {
  const { camCellIssues, camIssueText } = await import('../lib/core/cam-direction.js');
  const s = ['0-2s：x｜特写，江澈身前，略俯，对着他胸前的双手，画里一双手，固定', '2-3s：x｜特写，桌角空盘摞，平视，固定', '3-5s：x｜谐音', '5-6s：x｜', '6-8s：x｜特写，主桌上方，朝韩子骁，平视，画里一人，固定'].join('\n');
  const r = camCellIssues(s);
  assert.deepEqual(r, { noDir: [5], noCam: [3, 4] });
  assert.equal(camIssueText(r), '第5段没写方位；第3、4段机位没写');
});
