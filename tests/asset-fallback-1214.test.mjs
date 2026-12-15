import test from 'node:test';
import assert from 'node:assert/strict';
import { pointKind, gradeRound, pickFallback } from '../lib/core/asset-fallback.js';

const res = (note, verdict = 'return') => ({ verdict, checks: { appearance_vs_desc: { ok: false, note } } });

test('身材、肌肉、肤色深浅、油光是软项；泥膜、眼镜、红块、浴巾、头发、脸是硬项；夸「一致」的小句不算', () => {
  assert.equal(pointKind('图上上腹腹肌分块清楚、胸大肌和肩臂线条明显，身材不符'), 'soft');
  assert.equal(pointKind('图上脸和身上底色偏深棕褐，接近深肤色观感，不过'), 'soft');
  assert.equal(pointKind('胸、肩、腹有明显油亮高光，像打了油'), 'soft');
  assert.equal(pointKind('本图肩背、胸肌、上臂明显更壮，长相和脸部与底图一致，身形不一致'), 'soft');
  assert.equal(pointKind('头发干爽蓬松，与描述要的泥膜黏成一绺一绺不符'), 'hard');
  assert.equal(pointKind('双颊两块平涂红色色块'), 'hard');
  assert.equal(pointKind('脸上戴了细金属框眼镜，底图没有'), 'hard');
  assert.equal(pointKind('画面左下多出一个人'), 'hard');
});

test('挑最轻的一轮：硬项全过、分最低；同分取后面的轮；都有硬项就没有', () => {
  const rounds = [
    { round: 1, file: 'a', grade: gradeRound(res('头发干爽蓬松，没有泥膜，不符；图上腹肌分块清楚，身材不符')) },
    { round: 2, file: 'b', grade: gradeRound(res('图上腹肌分块清楚、胸大肌明显、肩臂突出，身材不符')) },
    { round: 3, file: 'c', grade: gradeRound(res('腹肌隐约可见、略偏壮，身材不符')) },
  ];
  assert.equal(pickFallback(rounds).round, 3);
  assert.equal(pickFallback(rounds.slice(0, 1)), null);
  assert.equal(pickFallback([{ round: 1, file: 'x', grade: gradeRound(res('', 'pass')) }]), null);
});
