# 原生单一 UI 母版与屏幕投影

本入口复用既有 `prop` 资产、缺图单、H3 制图、独立审图和首尾帧槽位。当前每个分镜端点仅支持一个 UI 母版。写了提示词、母版通过或静态投影通过，都不等于视频中文字与遮挡连续性已验收。

## 配置与采用

`POST /api/projects/:id/asset-images`：

```json
{
  "action": "configure_ui_master",
  "asset_id": "已有缺图单中的道具资产 UUID",
  "spec": {
    "kind": "screen-ui",
    "width": 768,
    "height": 1536,
    "literals": ["添加好友", "韩子骁", "添加到通讯录"],
    "state": "add_contact_pending",
    "basis": "按已核准缺图单记录的逐字内容和剧情状态",
    "targets": [{"shot_id": "已绑定此道具的分镜 UUID", "which": "last"}]
  }
}
```

尺寸是明确设计规格，不能作为手机实测视口。字样须已在缺图单中有依据；不按资产名字推断 UI，也不猜金额、姓名、账号或成功状态。配置后仍通过现有资产 allow/start 流程派单；H3 实际画布使用该规格。独立审图逐字回报实际读到的文字、平面性和剧情状态，通过后 `params.ui_master.adopted` 记录文件、尺寸、SHA、语义 SHA、轮次和原生审图 job。改规格会废止采用凭据，不能手动标通过代替逐字审图。

技术画布尺寸、设计比例和审计 `basis` 与画面语义分离：真实画布参数及完整来源保留在 `spec`/`receipt`，不把这些元数据直接当作可见文字或原样喂入视觉编码。H3 的改写输入和最终图片提示词清理技术尺寸声明，保留剧情状态与 `literals` 逐字清单；若清单明确要求画面显示分辨率或比例数字，则按原文保留。非 UI 资产不使用这项清理。

## 原生候选与标定

先使用已有 rig/run 流程取得本镜本端的真实候选。配置 UI 的端点保留候选但不自动挂槽；`keyframe_review[which].candidates[]` 提供来源指纹、完整 camera、源上下文 SHA 和整帧审图依据。没有真实候选或尚未实看标定时保持待核，不能从世界坐标推测像素四角。

`POST /api/projects/:id/shots/:sid/rig`，`action: "ui_preview"` 所需字段：

- `asset_id`、`which`：配置的资产及 first/last。
- `source: {file,size,sha256,width,height}`：该端原生候选的精确指纹。
- `camera: {pos,eye,yaw,pitch,roll,lens_mm}`：与候选及当前 rig 一致的完整机位。
- `master: {file,size,sha256}`：当前原生采用的 UI 母版。
- `quad`：经实看标定的屏幕内部 TL/TR/BR/BL 四角，原候选左上角为像素原点。只圈确实可见的屏幕区域，不包括边框和背景。
- `viewport: {aspect,basis}`：经核准的正视屏幕宽高比和依据；不能用透视四边形边长冒充正视比例。必须匹配母版比例，否则退回原生制备正确比例母版；不拉伸文字、不透明补边混入旧页面。
- `occlusion: {polygons}`：屏内手指等前景的像素多边形，IC 内部栅格化；多边形只能在屏幕内。无遮挡传空数组并提供 `none_reason`，不可默认无遮挡。
- `calibration_note`：实看候选后的标定说明。母版必须不透明，`opacity` 只允许 1，防止混入旧页面；反光自然度仍须整帧复审。

程序保存不可覆盖的原候选/母版副本、遮挡 mask、新投影、逆透视矩阵及 receipt。屏幕外和遮挡区域保持原像素。此手机局部入口仅支持面积不超过半帧的屏幕；不接受任意外部图片或任意本地 mask 路径。相同请求复用已有候选，不重投生成。

## 整帧复审与挂槽

对 preview 返回的 `receipt`，依次调用同一 rig API：

```json
{"action":"ui_review","receipt":"preview 返回的相对回执路径"}
```

```json
{"action":"ui_apply","receipt":"同一回执路径"}
```

复审沿用原生关键帧五项，同时看已采用母版和投影前候选，逐字核 UI、手机归属、剧情状态、透视、遮挡与可读性。失败保留候选进入 `needs_human`，不换种子、不重抽。通过后才允许挂指定端点；另一端不变。分镜、机位、站位、源文件或采用母版失配会拒绝，须按明确原因复核。

原生视频参考组装不把 UI 母版当普通道具多角度板裁切上传；通过整帧复审的投影经现有 `LoadImage → MiniMaxH3AddGuide` 首尾锚点传入。出片前核采用/投影/审图指纹与当前分镜；实际视频内的文字稳定性、屏幕归属、手指遮挡和阶段状态仍须声画验收。
