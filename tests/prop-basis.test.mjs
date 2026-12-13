// 12-12 跟进2：自动建的道具槽描述要有原著依据；没有依据就写明，审图不再要不存在的依据。
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('propBasis：只取写到这件东西外观、且关物主的句子；propRequirement 有依据照抄、没依据写明', async () => {
  const P = await import('../lib/core/prop-autoslot.js');
  const novel = '唐知夏掏出她那部粉色壳的旧手机。江澈的手机响了。她把手机放进包里。';
  const b = P.propBasis('手机', '唐知夏', [novel]);
  assert.deepEqual(b, ['唐知夏掏出她那部粉色壳的旧手机']);
  assert.deepEqual(P.propBasis('手机', '顾闻山', [novel]), []);
  assert.match(P.propRequirement({ name: '唐知夏的手机', owner: '唐知夏' }, b), /外观照原著.*粉色壳/);
  const none = P.propRequirement({ name: '顾闻山的手机', owner: '顾闻山' }, []);
  assert.match(none, /都没写它的外观/); assert.doesNotMatch(none, /按剧本和原著写外观/);
});

test('propBasis 不误抓：涨红、发白、小青龙、白色奥迪、道具清单行都不算手机外观', async () => {
  const P = await import('../lib/core/prop-autoslot.js');
  const t = ['道具：小青龙、唐知夏的手机', '赵景程的脸一下涨红，看看邻桌那部手机', '江澈攥手机的指节发白', '道具：顾闻山的手机、白色奥迪A6', '唐知夏的手机壳是蓝色的'];
  assert.deepEqual(P.propBasis('手机', '唐知夏', t), ['唐知夏的手机壳是蓝色的']);
  assert.deepEqual(P.propBasis('手机', '江澈', t), []);
});
