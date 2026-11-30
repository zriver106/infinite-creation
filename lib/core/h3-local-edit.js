// Explicit pixel-space editing. C is model context; only I is composited back.
// No image generation or file mutation here, and no latent-mask guarantee.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './config.js';
import { uiImageInfo } from './ui-master.js';

const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys) => object(o) && Object.keys(o).every((k) => keys.includes(k));
const fail = (message) => { throw new Error('H3 localEdit：' + message); };
export function validateH3LocalEdit(input, size) {
  if (!only(input, ['context', 'inner', 'feather', 'workSize', 'protection'])) fail('只接受 context/inner/feather/workSize/protection');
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
  const protection = input.protection === undefined ? null : validateProtection(input.protection, size, inner);
  return { source_size: { width: size.width, height: size.height }, context, inner,
    ...(protection ? { protection } : {}),
    feather: { left: f.left, top: f.top, right: f.right, bottom: f.bottom }, workSize: { width: work.width, height: work.height },
    restore_size: { width: context.width, height: context.height },
    mask: { type: 'inner-rectangle-inward-linear-feather', width: inner.width, height: inner.height, outside_inner: 0 },
    edit_scope: 'local-pixel-composite', pixel_preservation: protection ? 'original destination throughout protected polygons and outside inner; verify decoded output pixels' : 'original destination outside inner; verify decoded output pixels',
  };
}

/** Mutates only an explicitly requested local workflow, after normal H3 setup. */
export function applyH3LocalEdit(wf, spec, { protectionImage } = {}) {
  for (const id of ['200', '201', '202', '203', '204', '205', '206', '207', '208']) if (wf[id]) fail('工作流节点ID冲突：' + id);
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
  if (spec.protection) {
    if (typeof protectionImage !== 'string' || !protectionImage) fail('保护mask尚未冻结上传，不能忽略保护区');
    wf['207'] = { class_type: 'LoadImageMask', inputs: { image: protectionImage, channel: 'red' } };
    wf['208'] = { class_type: 'MaskComposite', inputs: { destination: ['205', 0], source: ['207', 0], x: 0, y: 0, operation: 'subtract' } };
    wf['206'].inputs.mask = ['208', 0];
  }
  wf['9'].inputs.images = ['206', 0];
  return wf;
}

// Explicit authored source-pixel polygons, not inferred segmentation or proxy boxes.
function validateProtection(value, size, inner) {
  if (!only(value, ['source_sha256', 'polygons']) || !/^[a-f0-9]{64}$/.test(value.source_sha256 || '') || value.source_sha256 !== size.sha256) fail('protection必须绑定作者所看原图的实际source_sha256');
  const ps = value.polygons;
  if (!Array.isArray(ps) || !ps.length || ps.length > 20) fail('保护区须为1–20个明确非空多边形');
  const cross = (a, b, c) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const on = (a, b, c) => cross(a,b,c) === 0 && c[0] >= Math.min(a[0],b[0]) && c[0] <= Math.max(a[0],b[0]) && c[1] >= Math.min(a[1],b[1]) && c[1] <= Math.max(a[1],b[1]);
  const intersects = (a,b,c,d) => (cross(a,b,c)*cross(a,b,d)<0 && cross(c,d,a)*cross(c,d,b)<0) || on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b);
  for (const p of ps) {
    if (!Array.isArray(p) || p.length < 3 || p.length > 256 || p.some(q => !Array.isArray(q) || q.length !== 2 || !q.every(Number.isInteger) || q[0]<0 || q[1]<0 || q[0]>=size.width || q[1]>=size.height)) fail('保护多边形须有3–256个原图内整数像素点');
    if (new Set(p.map(q => q.join(','))).size !== p.length) fail('保护多边形点不能重复（末点不重复首点）');
    const area2 = p.reduce((s,a,i) => {const b=p[(i+1)%p.length]; return s+a[0]*b[1]-b[0]*a[1];},0);
    if (Math.abs(area2) < 2) fail('保护多边形退化或为空');
    for (let i=0;i<p.length;i++) {
      const prev=p[(i+p.length-1)%p.length], a=p[i], b=p[(i+1)%p.length];
      if (cross(prev,a,b)===0 && (on(prev,a,b)||on(a,b,prev))) fail('保护多边形边重叠回折');
      for (let j=i+1;j<p.length;j++) {
        if (j===i+1 || (i===0 && j===p.length-1)) continue;
        if (intersects(a,b,p[j],p[(j+1)%p.length])) fail('保护多边形不能自交或自接触');
      }
    }
    const xs=p.map(q=>q[0]),ys=p.map(q=>q[1]);
    if (Math.max(...xs)<inner.x || Math.min(...xs)>=inner.x+inner.width || Math.max(...ys)<inner.y || Math.min(...ys)>=inner.y+inner.height) fail('保护多边形与实际inner没有交集');
  }
  return { source_sha256: value.source_sha256, polygons: ps.map(p => p.map(q => [...q])), origin: 'integer pixels of SHA-bound original; top-left', raster: 'PIL binary inclusive polygon union; subtract after feather' };
}

// Server bundles may rewrite new URL(..., import.meta.url) as a static asset.
// Like other runtime tools, resolve from the configured production repository.
const pixelTool = path.join(ROOT, 'tools', 'h3_local_mask.py');
function pixels(request) {
  if (!fs.existsSync(pixelTool) || !fs.statSync(pixelTool).isFile()) fail('生产运行工具缺失：' + pixelTool);
  return JSON.parse(execFileSync('python', [pixelTool], { input: JSON.stringify(request), encoding: 'utf8', timeout: 60000 }));
}
export function createH3ProtectionMask(spec, file) {
  if (!spec.protection) fail('缺显式保护多边形');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stats = pixels({ action: 'mask', spec, output: file });
  return { file, ...uiImageInfo(file), ...stats };
}
export function verifyH3LocalPixels(spec, source, output) {
  return pixels({ action: 'verify', spec, source, output });
}
