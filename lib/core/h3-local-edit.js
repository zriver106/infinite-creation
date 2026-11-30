// Explicit pixel-space editing. C is model context; only I is composited back.
// No image generation or file mutation here, and no latent-mask guarantee.
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys) => object(o) && Object.keys(o).every((k) => keys.includes(k));
const fail = (message) => { throw new Error('H3 localEdit：' + message); };
export function validateH3LocalEdit(input, size) {
  if (!only(input, ['context', 'inner', 'feather', 'workSize'])) fail('只接受 context/inner/feather/workSize');
  if (!size || ![size.width, size.height].every((n) => Number.isInteger(n) && n > 0)) fail('缺原图实际尺寸');
  const rect = (value, name) => {
    if (!only(value, ['x', 'y', 'width', 'height']) || !['x', 'y', 'width', 'height'].every((k) => Number.isInteger(value[k]))) fail(name + '必须为整数像素 x/y/width/height');
    const { x, y, width, height } = value;
    if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > size.width || y + height > size.height) fail(name + '为空或越出原图，不能静默裁短');
    return { x, y, width, height };
  };
  const context = rect(input.context, 'context'); const inner = rect(input.inner, 'inner');
  if (inner.x < context.x || inner.y < context.y || inner.x + inner.width > context.x + context.width || inner.y + inner.height > context.y + context.height) fail('inner（含软边）必须完全包含在context内');
  const f = input.feather;
  if (!only(f, ['left', 'top', 'right', 'bottom']) || !['left', 'top', 'right', 'bottom'].every((k) => Number.isInteger(f[k]) && f[k] >= 0)) fail('feather四边必须是非负整数像素');
  if (f.left + f.right >= inner.width || f.top + f.bottom >= inner.height) fail('羽化范围须在inner内并保留非空中心');
  const scale = Math.sqrt(1048576 / (context.width * context.height));
  const work = input.workSize === undefined ? { width: Math.max(32, Math.round(context.width * scale / 32) * 32), height: Math.max(32, Math.round(context.height * scale / 32) * 32) } : input.workSize;
  if (!only(work, ['width', 'height']) || ![work.width, work.height].every((n) => Number.isInteger(n) && n >= 32 && n <= 4096 && n % 32 === 0) || work.width * work.height > 4194304) fail('workSize须为32倍数、每边32–4096且不超过4MP');
  return { source_size: { width: size.width, height: size.height }, context, inner,
    feather: { left: f.left, top: f.top, right: f.right, bottom: f.bottom }, workSize: { width: work.width, height: work.height },
    restore_size: { width: context.width, height: context.height },
    mask: { type: 'inner-rectangle-inward-linear-feather', width: inner.width, height: inner.height, outside_inner: 0 },
    edit_scope: 'local-pixel-composite', pixel_preservation: 'original destination outside inner; verify decoded output pixels',
  };
}

/** Mutates only an explicitly requested local workflow, after normal H3 setup. */
export function applyH3LocalEdit(wf, spec) {
  for (const id of ['200', '201', '202', '203', '204', '205', '206']) if (wf[id]) fail('工作流节点ID冲突：' + id);
  if (wf['45']?.class_type !== 'LoadImage' || wf['32']?.class_type !== 'MiniMaxH3ImageConditioning' || wf['42']?.class_type !== 'VAEDecode' || wf['9']?.class_type !== 'SaveImage') fail('H3工作流结构与预期不符');
  if (Object.values(wf).filter((n) => n.class_type === 'SaveImage').length !== 1) fail('局部编辑只允许一个最终图片输出');
  const c = spec.context, i = spec.inner;
  wf['200'] = { class_type: 'ImageCrop', inputs: { image: ['45', 0], ...c } };
  wf['201'] = { class_type: 'ImageScale', inputs: { image: ['200', 0], upscale_method: 'lanczos', ...spec.workSize, crop: 'disabled' } };
  wf['32'].inputs['images.image_1'] = ['201', 0];
  wf['50'] = { class_type: 'GetImageSize', inputs: { image: ['201', 0] } };
  wf['32'].inputs.width = ['50', 0]; wf['32'].inputs.height = ['50', 1];
  delete wf['56']; delete wf['48'];
  wf['202'] = { class_type: 'ImageScale', inputs: { image: ['42', 0], upscale_method: 'lanczos', ...spec.restore_size, crop: 'disabled' } };
  wf['203'] = { class_type: 'ImageCrop', inputs: { image: ['202', 0], width: i.width, height: i.height, x: i.x - c.x, y: i.y - c.y } };
  wf['204'] = { class_type: 'SolidMask', inputs: { value: 1, width: i.width, height: i.height } };
  wf['205'] = { class_type: 'FeatherMask', inputs: { mask: ['204', 0], ...spec.feather } };
  wf['206'] = { class_type: 'ImageCompositeMasked', inputs: { destination: ['45', 0], source: ['203', 0], x: i.x, y: i.y, resize_source: false, mask: ['205', 0] } };
  wf['9'].inputs.images = ['206', 0];
  return wf;
}
