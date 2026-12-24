// 总导 12-12：12-28 直接起重出第五次撞「绑定改过」。所有出片入口先重写再出；按意见重出还有等图 / 没片的镜不导出。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('rewriteStaleShots：起重写、等它结束、回报仍过期的镜', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const shots = { a: { id: 'a', idx: 28, plan_stale: JSON.stringify({ at: 1, what: ['绑定'] }) } };
  let n = 0; const sub = [];
  const r = await S.rewriteStaleShots('p', '第12章', ['a'], { deps: {
    submit: async (x) => { sub.push(x); return { job: { id: 'j' } }; },
    getJob: () => (++n < 3 ? { status: 'running' } : (shots.a.plan_stale = '', { status: 'done' })),
    getShot: (id) => shots[id], sleep: async () => {},
  } });
  assert.deepEqual(sub[0].shotIds, ['a']); assert.equal(sub[0].chapter.title, '第12章');
  assert.deepEqual(r.rewritten, ['a']); assert.deepEqual(r.still, []);
  assert.ok(S.isPlanStaleError({ code: 'PLAN_STALE' }));
  assert.ok(S.isPlanStaleError(new Error('第28镜的绑定改过，提示词和首尾帧要按新的重出（重写提示词后才能出片）')));
});

test('unfinishedShots：等图、等母版、没片的现役镜算没好', async () => {
  const R = await import('../lib/agent/review-fix.js');
  const u = R.unfinishedShots([
    { idx: 1, status: 'done', video_path: 'a.mp4', error: '' },
    { idx: 2, status: 'done', video_path: 'b.mp4', error: '待审图：UI 母版…' },
    { idx: 3, status: 'pending', video_path: '', error: '' },
    { idx: 4, status: 'obsolete', video_path: '', error: '' },
  ]);
  assert.deepEqual(u.map((s) => s.idx), [2, 3]);
});

test('subShotTimeError / isPlanStale / isPlanStaleError：纳入 sub_shots 越界检测（fix-1224-subshots-autorewrite）', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const bad = { id: 's2', idx: 12, duration: 3, sub_shots: '0-1.5s：抬头\n1.5-4.5s：开口', plan_stale: '' };
  const ok = { id: 's3', idx: 13, duration: 5, sub_shots: '0-1.5s：抬头\n1.5-4.5s：开口', plan_stale: '' };
  const ins = { id: 's4', idx: 14, mode: 'ui_insert', duration: 3, sub_shots: '0-4.5s：插入', plan_stale: '' };
  assert.match(S.subShotTimeError(bad) || '', /超过了总时长（3 秒）/);
  assert.equal(S.subShotTimeError(ok), null);
  assert.equal(S.subShotTimeError(ins), null);
  assert.equal(S.isPlanStale(bad, { staleFields: () => [] }), true);
  assert.equal(S.isPlanStale(ok, { staleFields: () => [] }), false);
  assert.equal(S.isPlanStale(ins, { staleFields: () => [] }), false);
  assert.equal(S.isPlanStaleError({ code: 'SUBSHOT_TIME_INVALID' }), true);
  assert.equal(S.isPlanStaleError(new Error('子分镜提示词的时间（4.5 秒）超过了总时长（3 秒）')), true);
});

test('rewriteStaleShots：含 sub_shots 越界镜时先走 target=visual 收敛 sub_shots 再写 video_prompt（fix-1224-subshots-autorewrite）', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const shots = {
    badSub: { id: 'badSub', idx: 12, duration: 3, sub_shots: '0-1.5s：抬头\n1.5-4.5s：开口', plan_stale: '' },
    staleOnly: { id: 'staleOnly', idx: 15, duration: 5, sub_shots: '0-5s：说话', plan_stale: JSON.stringify({ at: 1, what: ['绑定'] }) },
  };
  const calls = [];
  const logs = [];
  const r = await S.rewriteStaleShots('p', '第2章', ['badSub', 'staleOnly'], {
    report: (m) => logs.push(m),
    deps: {
      submit: async (x) => {
        calls.push(x);
        if (x.target === 'visual') {
          shots.badSub.sub_shots = '0-1.2s：抬头\n1.2-3s：开口';
          return { job: { id: 'j-vis' } };
        }
        shots.staleOnly.plan_stale = '';
        return { job: { id: 'j-prompt' } };
      },
      getJob: () => ({ status: 'done' }),
      getShot: (id) => shots[id],
      sleep: async () => {},
      loadNotes: () => [],
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].target, 'visual');
  assert.deepEqual(calls[0].shotIds, ['badSub']);
  assert.match(calls[0].requirements.badSub, /超过了总时长（3 秒）/);
  assert.match(calls[0].requirements.badSub, /0–3 秒/);
  assert.equal(calls[1].target, undefined);
  assert.deepEqual(calls[1].shotIds, ['badSub', 'staleOnly']);
  assert.deepEqual(r.rewritten, ['badSub', 'staleOnly']);
  assert.deepEqual(r.still, []);
  assert.equal(r.visualJob, 'j-vis');
  assert.equal(r.job, 'j-prompt');
  assert.ok(logs.some((m) => m.includes('sub_shots 时间越界：先收敛 sub_shots')));
});

test('rewriteStaleShots：Phase 1 未收敛成功时跳过该镜 Phase 2 并准确记入 still（不触发 BAD_REQUIREMENTS）', async () => {
  const S = await import('../lib/agent/stale-rewrite.js');
  const shots = {
    badSub: { id: 'badSub', idx: 12, duration: 3, sub_shots: '0-4.5s：超长', plan_stale: '' },
    staleOnly: { id: 'staleOnly', idx: 15, duration: 5, sub_shots: '0-5s：正常', plan_stale: JSON.stringify({ at: 1, what: ['绑定'] }) },
  };
  const calls = [];
  const r = await S.rewriteStaleShots('p', '第2章', ['badSub', 'staleOnly'], {
    deps: {
      submit: async (x) => {
        calls.push(x);
        if (x.target === 'visual') return { job: { id: 'j-vis-fail' } }; // 未修复 badSub.sub_shots
        shots.staleOnly.plan_stale = '';
        return { job: { id: 'j-prompt' } };
      },
      getJob: () => ({ status: 'done' }),
      getShot: (id) => shots[id],
      sleep: async () => {},
      requirements: { badSub: '旧意见A', staleOnly: '旧意见B' },
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].target, 'visual');
  assert.deepEqual(calls[0].shotIds, ['badSub']);
  assert.deepEqual(calls[1].shotIds, ['staleOnly'], '未收敛的越界镜跳过 Phase 2 写 video_prompt');
  assert.deepEqual(calls[1].requirements, { staleOnly: '旧意见B' }, 'Phase 2 requirements 同步过滤掉被跳过的镜');
  assert.deepEqual(r.rewritten, ['staleOnly']);
  assert.deepEqual(r.still, ['badSub']);
});
