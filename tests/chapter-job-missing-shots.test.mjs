import test from 'node:test';
import assert from 'node:assert/strict';
import { missingShotsLine } from '../lib/agent/job-runner.js';

test('章出片完成时列出没有成片的镜', () => {
  const line = missingShotsLine([
    { idx: 3, status: 'pending', video_path: '' },
    { idx: 1, status: 'pending', video_path: '' },
    { idx: 2, status: 'failed', error: 'ComfyUI 断连', video_path: '' },
    { idx: 4, status: 'done', video_path: 'videos/a.mp4' },
  ]);
  assert.equal(line, '缺 3 镜没有成片：第1镜（未出）、第2镜（ComfyUI 断连）、第3镜（未出）');
});
test('全部有成片时不加说明', () => {
  assert.equal(missingShotsLine([{ idx: 1, status: 'done', video_path: 'v.mp4' }]), '');
});
