// Optional native CPU evidence only. Never infer a pose from the photograph.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Assets, projectDir } from '../core/index.js';
import { uiHash, uiImageInfo } from '../core/ui-master.js';
import { renderRig, rigPython } from '../core/scene-render.js';
import { orientationShapeErrors } from '../core/actor-orientation.js';

export function prepareLocalPoseGuide(projectId, sc, which, role, image) {
  if (typeof role !== 'string' || !role.trim() || role !== role.trim()) throw new Error('pose_guide_role必须为本镜唯一绑定人物的完整名称');
  const bound = Assets.list(projectId).filter(a => a.category === 'character' && a.name === role && (sc.shot.character_ids || []).includes(a.id));
  if (bound.length !== 1) throw new Error('pose_guide_role未唯一绑定到本镜人物');
  const matches = (sc.rig.people || []).filter(p => p.role === role && (!p.only || p.only === which));
  if (matches.length !== 1) throw new Error('pose_guide_role必须对应当前端点唯一人物');
  const actor = structuredClone(matches[0]), o = actor.orientation;
  if (!o || orientationShapeErrors(o).length || !['torso_yaw', 'head_yaw'].some(k => Object.hasOwn(o, k))) throw new Error('pose guide需要当前端点有效的显式上身或头部方向及basis，不能从gaze或照片推断');
  const active = (sc.rig.people || []).filter(p => !p.only || p.only === which);
  if (Object.keys(actor.arm_contacts || {}).length || active.some(p => Object.values(p.arm_contacts || {}).some(a => a?.target?.role === role))) throw new Error('单人pose guide不支持作为手臂接触主体或目标，不能隔离后丢失接触依据');
  // Gaze is semantic, not a head solver. Its target is deliberately not drawn
  // in this one-actor explanatory image; the complete source is retained below.
  delete actor.only; delete actor.ref; delete actor.orientation.gaze;
  const rig = { scene_id: sc.rig.scene_id, first: structuredClone(sc.rig[which]), last: null,
    W: image.width, H: image.height, bg_from_master: false, people: [actor] };
  return { role, character_id: bound[0].id, which, source_rig_sha256: uiHash(sc.rig),
    source_context_sha256: sc.signature, source_actor: structuredClone(matches[0]), rig,
    scope: 'isolated coarse torso/head orientation; no gaze, contacts, identity or real occlusion proof' };
}

const cropProgram = `from PIL import Image,ImageDraw
import sys,json,math
c=json.loads(sys.argv[3]); expected=json.loads(sys.argv[4]); arrow=json.loads(sys.argv[5])
with Image.open(sys.argv[1]) as im:
 if list(im.size)!=expected: raise ValueError('Pose guide full-frame dimensions changed')
 box=(c['x'],c['y'],c['x']+c['width'],c['y']+c['height'])
 if not (0<=box[0]<box[2]<=im.width and 0<=box[1]<box[3]<=im.height): raise ValueError('Pose guide crop out of bounds')
 crop=im.crop(box).convert('RGB'); draw=ImageDraw.Draw(crop)
 a,b=arrow; dx,dy=b[0]-a[0],b[1]-a[1]; length=math.hypot(dx,dy); ux,uy=dx/length,dy/length
 head=min(8,length*.4); color=(0,220,255)
 draw.line([tuple(a),tuple(b)],fill=(0,0,0),width=5)
 draw.line([tuple(a),tuple(b)],fill=color,width=3)
 draw.polygon([tuple(b),(b[0]-head*ux+head*.5*uy,b[1]-head*uy-head*.5*ux),(b[0]-head*ux-head*.5*uy,b[1]-head*uy+head*.5*ux)],fill=color,outline=(0,0,0),width=1)
 draw.text((2,2),'TORSO FRONT',fill=color,stroke_width=1,stroke_fill=(255,255,255))
 with open(sys.argv[2],'xb') as out: crop.save(out,format='PNG')
`;

export async function createLocalPoseGuide(ctx, p, directory, deps = {}) {
  const plan = p.pose_guide;
  const cancelled = () => { if (ctx.isAborted?.()) throw new Error('姿态图任务已取消'); };
  cancelled();
  const rendered = await (deps.renderRig || renderRig)(p.project_id, p.shot_id, plan.rig, { cfg: ctx.cfg });
  cancelled();
  const root = fs.realpathSync(projectDir(p.project_id));
  const gray = path.resolve(root, rendered.first.gray), relative = path.relative(root, gray);
  const real = fs.realpathSync(gray), same = process.platform === 'win32' ? real.toLowerCase() === gray.toLowerCase() : real === gray;
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !same) throw new Error('CPU pose guide路径不属于本项目');
  const source = uiImageInfo(gray);
  if (source.width !== p.source.width || source.height !== p.source.height) throw new Error('CPU pose guide尺寸与当前原图不一致');
  const full = path.join(directory, 'pose-guide-full.png');
  fs.copyFileSync(gray, full, fs.constants.COPYFILE_EXCL);
  if (uiImageInfo(full).sha256 !== source.sha256) throw new Error('CPU pose guide冻结失败');
  const file = path.join(directory, 'pose-guide-context.png'), context = p.local_spec.context;
  const orientations = (rendered.meta?.first?.orientations || []).filter(o => o.role === plan.role);
  const uv = orientations.length === 1 ? orientations[0].screen?.torso?.uv : null;
  if (!Array.isArray(uv) || uv.length !== 2 || uv.some(v => !Array.isArray(v) || v.length !== 2 || v.some(n => !Number.isFinite(n)))) throw new Error('CPU pose guide缺唯一有效的躯干投影，不能猜胸前面');
  const arrow = uv.map(v => [v[0] * p.source.width - context.x, v[1] * p.source.height - context.y]);
  if (arrow.some(v => v[0] < 0 || v[0] >= context.width || v[1] < 0 || v[1] >= context.height)
    || Math.hypot(arrow[1][0] - arrow[0][0], arrow[1][1] - arrow[0][1]) < .5) throw new Error('CPU躯干方向投影不在context内或过短，不能用含糊粗模解释朝向');
  const arrowEvidence = { label: 'TORSO FRONT', from: 'rendered.meta.first.orientations.screen.torso.uv',
    original_uv: uv, context_pixels: arrow, source_which: p.which, annotation_only: true };
  execFileSync(rigPython(ctx.cfg), ['-c', cropProgram, full, file, JSON.stringify(context), JSON.stringify([p.source.width, p.source.height]), JSON.stringify(arrow)], { timeout: 60000, windowsHide: true });
  const cropped = uiImageInfo(file);
  if (cropped.width !== context.width || cropped.height !== context.height) throw new Error('CPU pose guide裁剪尺寸不一致');
  const guide = { file, sha256: cropped.sha256, project_id: p.project_id, shot_id: p.shot_id, which: p.which,
    source_rig_sha256: plan.source_rig_sha256,
    basis: '原生当前端点已锁机位的单人CPU粗模；角色' + plan.role + '。保持原脚位/座位和分部世界方向，仅解释粗上身/头向，不证明目光、手势、人体自然度或最终遮挡。源依据：' + plan.source_actor.orientation.basis };
  const instruction = '附加pose参考图仅对应' + plan.role + '：TORSO FRONT箭头由该端点躯干世界向量的实际相机投影绘制，箭头从躯干中心指向胸前方向；盒体与鼻子不能代替这个胸向依据。只执行原指令要求的姿态修正，不移动原座/脚位、不改机位或其他人物，不从头向推眼神。箭头、TORSO FRONT文字、代理颜色和方块仅是解释标记，绝不能复制到照片；不是身份参考或硬控制。';
  const evidence = { ...plan, source_context_sha256: p.source_context_sha256, rendered, full: { file: full, ...source },
    render_meta_sha256: uiHash(rendered.meta), context, torso_arrow: arrowEvidence, cropped: { file, ...cropped }, localPoseGuide: guide, instruction };
  fs.writeFileSync(path.join(directory, 'pose-guide.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
  cancelled();
  return { guide, instruction };
}
