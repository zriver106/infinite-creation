---
name: h3-prompt-writing
description: Write MiniMax H3 video generation prompts for T2VA, I2VA, FL2VA, L2VA, and Ref2VA. Use when rewriting multimodal requests into H3 prompt structures, composing integrated_multimodal_description, overall_soundscape, and non_diegetic_music, aligning keyframes, or defining reference labels for images, videos, and audio. Also covers storyboard-contract driven multi-segment generation: drafting a storyboard.json from a novel/script with a local or remote LLM, then compiling it into consistent per-segment H3 prompts (Ref2VA/T2VA first segment + FL2VA continuations) with no repeated segments and no positional or identity drift.
compatibility: Portable to any agent that can read local files — no external API calls, MiniMax Hub tools, or proprietary runtime required. The agents/openai.yaml file only adds optional ChatGPT/Codex UI metadata; it does not restrict the skill to OpenAI agents.
---
<!-- rulebook:generated rules-4fa61d69d4 本文件由 M\工具\rulebook_build.py 从 src/ 生成，不要手改 -->

## 地图（写视频提示词）：使用方法

1. 先读本地图和下面的基础规则（到本文件「基础规则结束」那一行为止）。改编（剧本、分镜）规则在 adapt-rules，写提示词时不读。
2. 只读当前步骤要用的分册：按下表的行号，调用 `skill_lines(h3-prompt-writing, 起行, 止行)` 读那一段；用不到的分册不读。写提示词时，IC 在每镜 brief 的 `required_ranges` 里列出本镜要读的段，照单读。
3. 拿不准、遇到新情况、或觉得「应该这样写」时，先回本地图查；有规则一律以规则为准。
4. 查过确实没有规则，才凭判断做，并调用 `report_rule_gap` 登记（什么情况、怎么做的、为什么），不自己编一套固定写法。
5. 每段最后一行是「本段校验码」。保存时把读过各段的校验码放进 `ranges_ack`，IC 核对，对不上不收。
6. 一段要读的规则超预算（brief 里 `too_dense`）时，系统会自动在段内时刻之间拆成两段（brief 里有 `auto_split`），两段都照常写；拆不开时才不写，在总结里报回，不删规则。

| 段 | 内容 | 层级 | 行号 | 什么时候读 |
|---|---|---|---|---|
| A | A 铁律与流程 | 基础（已在上面，必读） | L50–L102 | 每次 |
| B | B 提示词格式与标签 | 基础（已在上面，必读） | L104–L175 | 每次 |
| G | G 规划与拆段（一场：时刻 → 生成段 → 逐段写） | 基础（已在上面，必读） | L177–L375 | 每次 |
| F | F 一致性（人物、服装、场景、道具、站位、人数） | 基础（已在上面，必读） | L377–L459 | 每次 |
| C | C 心声 | 分册 | L464–L515 | 有心声 |
| C2 | C2 心声闭嘴嘴形表 | 分册 | L517–L539 | 有心声 |
| D | D 系统声与光幕 | 分册 | L541–L561 | 每次 |
| E0 | E0 静默与人声背景（E-009、E-013） | 分册 | L563–L576 | 每次 |
| E | E 人声与台词 | 分册 | L578–L672 | 有台词 |
| E2 | E2 多人同镜（开口、视线） | 分册 | L674–L693 | 两人及以上、call |
| FX | F9 一致性细则（待测：前景半截头肩、机位景别、座位姿态、桌面道具、背景人群、视线、开场状态句、关键道具） | 分册 | L695–L836 | 两人及以上、有道具、桌面、车、绑了场景 |
| P | P 手机（FX-011、FX-012） | 分册 | L838–L887 | phone |
| PC | PC 通话声音（E-002、E-005） | 分册 | L889–L897 | call |
| F5V | F5 多人同场多视角定义图（_MV） | 分册 | L899–L921 | 两人及以上 |
| F6V | F6 场景多视角总图与机位场景图 | 分册 | L923–L937 | 本镜地点有过审的场景多视角总图 |
| H1 | H1 镜头、运镜与打戏节奏 | 分册 | L939–L993 | 有运镜、动作、打戏 |
| H1W | H1W 行进中的戏与静态对话（H1-005） | 分册 | L995–L1011 | walk |
| H2C | H2C 表现通用 | 分册 | L1013–L1022 | 有【表现】行 |
| H2 | H2 Q版与特效 | 分册 | L1024–L1088 | 【表现】Q版/特效 |
| H2L | H2L 流行语与谐音 | 分册 | L1090–L1102 | 【表现】流行语/谐音/段子 |
| H2G | H2G 开场画面与光幕位置（每镜必读） | 分册 | L1104–L1117 | 每次 |
| J | J 资产与绑定 | 分册 | L1119–L1167 | 绑定、参考图有疑问、绑了场景 |
| L | L 现实逻辑与剧情 | 分册 | L1169–L1205 | 有交易、冲突、回忆 |
| B2 | B2 生成模式、全参考与多段（冷门） | 分册 | L1207–L1248 | 用到时再查 |
| Q | Q 审片 | 分册 | L1250–L1377 | 用到时再查 |
| X | X 导出、合成与交付 | 分册 | L1379–L1563 | 用到时再查 |
| G9 | G9 样例：一场 → 时刻 → 生成段 → 一段完整提示词 | 分册 | L1565–L1646 | 规划一场时读一次 |

地图结束。下面是基础规则。
本段校验码：04D642BA

## A 铁律与流程

### 〔A-002〕 【通用】铁律：规则先进 IC，写稿、改稿、出片只走 IC 工作流

由来：Andy 11-23 20:20–20:27 原话：「要同步好才开工」「要走ic工作流.改东西也一样」「没走ic工作流出来的片子一律作废」「质量就算没问题可能风格也不对」「这个是铁律要写进手册」（会话做管理见第4条）。手册第0章 0.0 同文。本条优先于其他技能正文和任何会话派单。

1. **先同步、再开工。** 规则改了，先同步进 IC 技能并核对已经生效（在 IC 里拼出一条提示词，看得到新规则原文），才写稿、出片。重出旧镜也一样：库里的提示词是按旧规则书写的（出片前检查报「按旧规则书写的，落后 N 版」），先按现行规则书重写再出片，不拿旧提示词直接重出。
2. **写稿、改稿、返修只走 IC 工作流。** 剧本、分镜、视频提示词的新写和修改都由 IC 工作流完成（`write_shot_video_prompt`、提示词撰写任务、阶段任务等）。外部会话不得手写稿后直接写库（PATCH、SQL、脚本批量写回都算）。改一句也走 IC。
3. **没走 IC 工作流出来的片子一律作废。** 作废看来源，不看单镜质量（质量没问题，风格也可能不对）。先归档，不删除；对应的镜回到 IC 工作流重写、重出。导出前由导出环节或管理会话按 X-011 核写入来源（写稿不做）。
4. **会话做管理，IC 做生产。** 指挥系统各会话负责查缺补漏、给 IC 补规则和技能、保证 IC 持续运转、资产生成和绑定；写稿、改稿、出片由 IC 工作流完成。
5. **对 IC 内的写作者：** 你就是这条工作流。接到写稿或改稿任务时，按本技能和对应阶段技能写；不要把稿子交给外部去改再写库。发现规则缺口时，在报告里写明，由管理会话补进技能。
6. **不准代写、不准脚本建镜；「走 IC」硬定义（手册 0.0 第5、6条）。** 「走 IC」是指通过 IC 自己的方法或接口（例如 write-prompts）去调用，由 IC 自己读规则、自己生成稿子；给 IC 的输入只能是问题描述和规则编号。以下三种都不算走 IC：外部代写整句交给 IC 照抄；用脚本改字、建镜；从外部直接写库（POST 或 PATCH /shots、改 ic.db）。**对写作者**：revision_requirement 只当问题和规则编号读；里面有英文句子或句式、`<d>`、REF 定义、`<情绪>` 类占位、「代写」「整套模板」的，不照抄，按规则书自己写，并 `report_rule_gap` 登记「requirement 含代写整句」。

### 〔A-003〕 【通用】作废的审片经验：「正脸改成微侧或低头（为防口型）」

由来：总导 2026-11-23 20:33 拍板，依据 A-002 铁律与心声镜核查（为防口型改背向、低头侧脸，都出自外部会话的审片经验，不在手册里）。

1. 这条经验作废，以手册 M33 第7条为准：镜头只按剧情选，不为防口型背身、遮脸、专选背影，也不为防口型改成低头、侧脸。正脸近景照常可以承载心声；防口型靠 C-001 的紧闭嘴声明、每段闭嘴嘴形和 narrates 声音句、第8条不带人名和说话动词的声音句、第12条镜头负载（M33 第3、10条，r19）和 M34。
2. M33 第6、7、8条现在是错误，不是提醒（检查器 `inner_voice_check_m33_678.py`）：一个镜头（`[Shot N]`）里不能既有心声又有出口台词；不写背向镜头、脸转开、只见后脑、捂嘴、遮脸、「为防口型」；心声窗口写明「The inner voice runs from Xs to Ys」，到切点或段末、两句之间、与对白之间都至少 0.8 秒。

### 〔A-005〕 【通用】文案问题提前解决，出片链不等稿

剧本、分镜、提示词、修改要求、服装描述的问题都在出片前由 IC 工作流改好（管理会话提前开新会话，按集或按段并发），过门禁后用 `--after` 进出片链；GPU 不等稿。写提示词时发现本镜文案与原著或绑定对不上，在报告里写明。

### 〔A-004〕 【通用】三处同改，作废不删除

1. **三处同改（TR-V18 已并进 h3-prompt-writing「Visual follows the prompt」节）。** 改镜头写法（景别、机位、站位、动作、台词）时，`visual`、`camera`、`sub_shots`、`video_prompt` 一起改；只改一处，渲染出来的还是旧的。台词改动同时改 `dialogue`、`<d>`、`sub_shots`。
2. **看不懂的镜作废，不删除（TR-V11）。** 观众看不懂的镜（没交代的回忆、莫名其妙的一拍）标作废（retire），不删；作废后，下一镜按「相邻镜站位」（TR-V10；提示词套见 F 段，改编套见 S 段）重新接上上一镜的结尾站位。

### 〔A-006〕 【待测】【通用】改稿只增不删锁

- 目的：重写时不丢已有的锁。
- 做法：改一镜前先列旧稿的锁句（服装 ID、人数、防重复、场景、背景人群、视线、闭嘴、身份、道具数量）；新稿逐项保留，措辞可改，内容不减。
- 要求：缺了就补回再存。只有三种情况可删：修改要求明说删；剧情变了（离场、换装那一拍）；旧锁违反现行规则（如 R22 已废的外貌描述）。报告写明删了哪条、依据。旧写法按现行口径重写并写明规则号；全剧存量扫描由管理会话按 X-010 做。
- 校验：报告写「旧锁 N 条，保留 N 条，删 0 条」；写库前比对新旧锁标签，丢锁退回（钩子待加）。
- 正例：只改语气的重写，服装 ID、人数句、场景锁都在。
- 反例：重写心声窗口时服装 ID 丢了，成片换了衣服。

### 〔A-007〕 【待测】【通用】写提示词前读本章剧本和原著：演什么以剧本和分镜为准

- 做法：写或重写一镜前，读 brief 里的 `chapter_script`、`chapter_novel`（每章第一镜带上）和本镜的 `source_rule`。分三层写：①这一镜演什么以剧本和分镜为准：谁在场、做什么动作、有什么反应；原著只用来理解人物、补剧本没写的细节（长相、天气）；②镜头设计照分镜：景别、机位、时长、切点；③台词照剧本（`dialogue`，E-004）。
- 要求：剧本没写到的感受，在不改镜头设计的前提下，用表情、动作和环境补上，不只把剧本一句翻成英文。剧本、分镜里的比喻和夸张说法（眼睛亮起来、眼冒金光、脸都绿了）翻成具体表演（pupils widen, brows lift, leans in），不写成 glow / light up / shine；只有本镜【表现】标了特效才写光效（存盘会提醒）。
- 校验：剧本和分镜有看不懂、接不上的地方，退回分镜环节，不自己按原著改。
- 正例：剧本写他站到队尾跟着打太极，就照这个写；剧本写他跑完调匀呼吸、低头看手、嘴角带笑，就写这几个动作。反例：只看分镜一句写成边跑边看；只写「他在跑步，心声：……」；剧本没写的事按原著加进来。

### 〔L-009〕 【待测】日常动作按现实常识写，能力提升不改日常行为（2026-11-26 用户点出）

- 目的：用户原话：「一定要符合常识，除非特殊能力赋予的东西可以表现不一样」「主角能力提升了，手机使用姿势也不会变」。
- 做法：用手机、开车、吃饭、走路、开门，照现实里普通人的做法写（手机见 FX-012）。
- 要求：只有剧情明确交代的特殊能力或系统效果才可不同；能力提升不改日常行为。
- 校验：自问现实里有人这样做吗。
- 正例：升级后照常低头看手机、开门上车。反例：手机举到脸前屏幕朝外；车无故倒着进来。
本段校验码：EF5FBE16

## B 提示词格式与标签

# H3 Prompt Writing

### 〔B-001〕 Project rule: no in-shot score — `non_diegetic_music: N/A`

Every shot's video prompt in this project writes the music section as exactly `non_diegetic_music: N/A`, in the base modes and in Ref2VA alike. No music is generated inside a shot.

- Why: all scoring is laid in post when the chapter is assembled, from the chapter BGM and its cue table (`set_chapter_music` / `set_chapter_music_cues`). Music generated inside a shot clashes with the chapter BGM and breaks the main track's resume-from-breakpoint after a silent or inserted segment.
- This overrides the music examples in `references/base-en.txt` §4.7 and `references/ref-en.txt` §6; they remain a format reference only.
- Do not describe background music, score, BGM or a soundtrack anywhere else in the prompt either (not in `overall_soundscape`, not in the body). Sound the characters can hear in the scene (a radio, a ringtone, a street musician) is ambience: write it in `overall_soundscape` only when the story needs it.
- Free-text prompts (the `Sound: … Background music: …` style) write no music sentence at all; if a music slot must be filled, write `Background music: none.` The `Sound:` sentence carries only sound heard in the scene. When rewriting an existing prompt that has a `Background music:` sentence, delete it.
- Do not bind `music` assets as a shot's audio reference (`audios`); only voice and sfx assets go there.
- The render-time music check (`lib/core/music-check.js`) warns when `non_diegetic_music` is not N/A, when an H3-sectioned prompt has no `non_diegetic_music` section, or when a shot binds a `music` asset.

### 〔B-002〕 Output Rules

- Write rewrite sections in English; preserve dialogue, lyrics, and visible scene text in their original language.
- Describe each shot by composition, subjects, environment, actions, camera, sound, and the exact point where referenced content appears.
- **Character appearance: write only the clothing ID, never a look description (R22, rewritten 2026-11-23 rulepack-lock-20261123; 总导 2026-11-23 03:36 批准)**: a character's image reference carries the face, age, hair texture, skin, build, fabric, materials, shoes, accessories and trims, so the prompt never describes them. (1) **Reference line = who, not what they look like:** write character name + role/identity, e.g. `__MINIMAX_H3_REF_1__ is Ye Xueji's spirit body`; never add age, facial features, face shape, skin, build, materials, shoes, accessories or trims. (2) **When to write the clothing ID:** write one short clothing ID — colour + main garment + hair, e.g. `grey-blue short-sleeved T-shirt, dark grey trousers, short black hair` — for each bound character (a) in every shot with two or more people on screen, (b) in every shot, solo shots included, of a scene where any shot has two or more people on screen, and (c) whenever the story puts the character in a state the bound image does not show (injury, dirt, wet, exhaustion): add that state as words after the clothing ID, at the degree the novel gives, e.g. `a small scrape on the right cheekbone`. A solo shot in a scene that only ever has one person writes no clothing ID. A garment told apart by its length may add the bare body part (`bare lower legs visible`, F-001 item 2): the part only, never skin tone or texture. (3) **Where the words come from:** copy the clothing ID from the bound costume asset (or the character asset when no costume is bound) and from the costume-state trajectory table when one exists; keep it word-for-word identical in every shot of the scene until the story changes the costume (see *Same-scene presence and costume lock* items 2, 4 and 11). Write it in the reference line or the headcount lock sentence, never as a separate appearance paragraph. (4) **Never** write `keep the look of __MINIMAX_H3_REF_N__`, `keep the look of each reference`, `stay faithful to the reference image` or any similar sentence (these make the shot drift into the reference image at its end); end the prompt with the live-scene lock instead, e.g. `The last frame is still the live <scene> scene.` (5) If the task input supplies a character's look (asset description, character bible, continuity notes, 「角色一致性」 line), take only the clothing ID out of it under (2)–(3); do not copy anything else. This rule overrides the `keeps the look of <Picture N>` advice in references/ref-en.txt. Scenes, props and environments are not covered by this rule — describe them normally.
- **Make every character action emotion-driven and physically specific**: never write only inert/still verbs (stands / sits / walks / looks) with no force. State the action's intensity, speed, and body language so the motion has visible energy (e.g. `slams the table`, `paces frantically`, `clenches his fists`, `leans in intensely`, `snatches the letter`, `stumbles back breathless`) — and keep the action consistent with that line's emotion. Static characters plus a monotonous read come across as lazy; give each beat visible, purposeful movement. **Inner-monologue exception:** in an OS block the force goes into the eyes, brows, head, hands and body only — never into the mouth (see “Inner-Monologue (OS / 心声) Shots”).
- Avoid plot summaries, unresolved reference labels, and timing that does not match the requested duration.
- **Speaker IDs follow the speaking order inside this shot**: each IC shot is its own video, and H3 gives `(S1)` to the first voice heard in it and `(S2)` to the next new voice (`references/ref-en.txt` §5.4). So the first voice in this shot, OS included, is `(S1)`; never fix an ID for the whole chapter. The voice-reference line uses the same ID as that character's lines, whatever its REF number (`__MINIMAX_H3_REF_4__ is the lead's voice (S2)` is fine); in the OS fixed sentences `(S1)` means the OS speaker's ID in this shot. Jobs 70f12d2f shot 17 and 231e6bc2 shots 1–2 tagged the shop owner, who spoke first, `(S2)`: both voices came out swapped.

### 〔B-VIS〕 总规则：只写看得见的
All fields: write what the frame shows, never `no tie / no redness`: `collar open, throat bare`, `even skin tone`; else drop it. Exception: F-007 `no glasses`.

### 〔B-003〕 不写画风锁定句，改写实景锁

H3 reads any sentence that ties the shot's look to a reference image as "show the reference image". The end of the shot, or the whole shot, then turns into the reference picture, a character sheet or a grey backdrop, and the reference's rendering style is locked in.

1. **Applies to:** every shot and every field that reaches H3 (`subject_definitions`, `summary`, `detailed_description`, `retention_analysis`, sub_shots).
2. **Never write:** `keep the look of __MINIMAX_H3_REF_n__`, `keeps the rendering style of the reference images`, `stay faithful to the reference image`, `same as (the) reference`, or any paraphrase that asks the shot to look like a reference. Identity already comes from the definition line (`__MINIMAX_H3_REF_k__ is <name>: <clothing ID>`); no extra "keep the look" wording is needed.
3. **Write instead (when the bound image is a sheet, a multi-view board or has a grey background, or the shot ends on a still beat):** at the start `From the first frame to the last frame this is the live-action <location>; it never turns into a reference image, a blank background or a grey studio backdrop.` and at the end `The last frame is still the same live-action <location>.`
3a. 【待测】**Style anchor:** if the brief has `project_style_anchor`, write `<anchor> <location>` wherever these rules say `live-action <location>` (here, H2G and elsewhere), e.g. `the semi-realistic 3D animated hospital ward`; never write live-action or photorealistic for that project. No anchor = keep live-action. (2026-11-26)
4. **Wrong:** `... she turns back to the window, keeping the look of __MINIMAX_H3_REF_1__.` **Right:** `... she turns back to the window. The last frame is still the same live-action seafood buffet restaurant.`
5. **Check:** h3_prompt_lint ERROR `STYLE_REF_KEEP` (r66, extended r85) already blocks these phrases before rendering. When you rewrite a shot, delete the sentence from that shot. Do not widen a fix to other shots only for this sentence; how existing hits in untouched shots are cleared is decided by 总导.

### 〔B-004〕 改提示词就同步重写 visual

`video_prompt` is what renders. Whenever you write or change a shot's `video_prompt`, rewrite these parts of that shot's `visual` from the new prompt in the same PATCH, then read the two back together:
- who is in frame, who enters or exits, and who is only a voice;
- whether each person stands, sits or walks, and where each one is;
- movement direction and camera direction;
- what each hand holds and where the props sit;
- what any system UI or screen shows;
- the end-frame state.

When `visual` and the prompt disagree, the prompt wins and `visual` is rewritten to match.
- **Never edit only `visual` to get past a lint check if that makes it contradict the prompt.** Example: writing "the panel has not appeared yet" when the prompt opens the panel at 1 s. Fix the prompt or the binding instead, or report the lint item and ask for a waiver.
- Before handing a batch in, compare each changed shot's `visual` with its prompt on the items above. List every contradiction in the report.

#### 〔B-005〕 B-005【待测】IC 提示词的时间段只用整秒（TR-V13）

`N-Ms:` 时间段、`runs from` 句里的秒数一律写整数；不写 0.5s 这类小数。

#### 〔B-006〕 【待定】画风基线

风格句定稿后写入本条；之前不改各镜现有风格句，不写把画面锁到参考图的句子（见 B-003）。

### 〔B-007〕 每段必写七项（照剧本拍到可以出片的细度）

1. 开头画面：每个人在画面左还是右、朝哪、什么姿势、手里拿什么；桌上东西放在哪；光从哪边来。接上一段的和它最后一帧一致。
2. 时间轴整秒：动作、表情、台词在同一条轴上，写到「说到哪个字时做什么动作」。衔接首帧的镜 `0-1s` 段不放 `<d>`（导出剪），台词从 1s 起。
3. 每一小段的情绪；心声、画外声写清嘴型（闭着、抿着）。
4. 景别和运镜：从什么画面开始、往哪走、多快、停在什么画面。
5. 表现手法（Q 版、特效）写触发点和秒数。
6. 最后一帧：每个人停在哪、什么姿势，给下一段接。
7. 空间：有系统算好的空间段就照抄；没有就按站位和场景写清，不留空。

存盘会查开头画面和最后一帧，缺了提示。
本段校验码：1573A71C

## G 规划与拆段（一场：时刻 → 系统装生成段 → 逐段写提示词）

### 〔G-001〕 三层和顺序

| 层 | 是什么 | 谁写 |
|---|---|---|
| 章节 | 一章一集 | 剧本 |
| 场 | 同一章里同一地点的连续戏，对应剧本一场【第N场｜时段｜地点】 | 写手，按剧本规划，不考虑技术限制 |
| 时刻 | 场里的一个镜头，或长镜头里的一段，1–6 秒 | 写手 |
| 生成段 | 模型一次生成的一段，最长 15 秒 | 系统把相邻时刻装成生成段 |

- 顺序：读完整场剧本 → 定重点、节奏、关系（G-002）→ 按时间顺序写时刻 → 标连续和衔接 → 交系统装生成段。
- 规划只依据剧本。剧本没有的人、物、事、台词不加。剧本缺了拍不出来的（比如场头漏写换装），先回去把剧本补上、存盘，再接着规划，不在提示词里自己编。
- 一句台词一个时刻，一个动作一个时刻。一个时刻一个镜头：一种景别、一个机位、最多一种运镜。剪切只在时刻之间，剪切处另起生成段，段内变景别只用推拉摇。
- 剧本两地对切，写成两个场。

### 〔G-002〕 规划：重点、节奏、景别、机位、运镜

**先定三件事。**
- 重点：这场最重要的变化，观众必须看清的那条证据、那个表情、那个完整动作。秒数向它倾斜，给它特写或停留。
- 节奏：证据 → 人物看到或听到 → 消化 → 反应 → 行动，顺序不倒。例：短信特写 2 秒 → 眼睛定住 1 秒 → 手机扣在桌上。
- 关系：谁看谁、谁站哪、隔着什么、谁听得见、谁知道得多。

**景别。**

| 景别 | 用在 | 例 |
|---|---|---|
| 远景、大全景 | 同一地点第一次出现，用一次，3 秒，镜里有人在动；之后这个地点开场用全景或更近 | 夜市长街，林远从画面左走进来 |
| 全景 | 人在空间里的位置、奇观的大小、多人关系 | 三人围着车，全身入画 |
| 中景、侧面双人中景 | 对话的基础，两人关系 | 两人隔着柜台，一左一右，侧脸都在 |
| 中近景、近景 | 台词、情绪 | 胸口以上，脸清楚 |
| 特写 | 重音那句、关键小动作、证据、愣住的脸 | 手指停在确认键上 |

**机位。** 默认平视。仰拍给气场和压迫（训人的人、强者登场）；俯拍给弱势或全局（被围住的人、满地狼藉）；侧面给对峙和疏离。仰俯每次都要能说出情绪理由。

**运镜。** 默认带运镜和走位，固定只用于停顿、凝视。每个时刻在 camera 里写一种，写全：起幅 → 方向和速度 → 对着谁 → 落幅和第几秒停稳。

| 运镜 | 用在 | 例 |
|---|---|---|
| 固定 | 停顿、凝视、愣住的脸、系统光幕、特效、1–2 秒的快切 | 近景，固定 |
| 推 | 情绪加重、一个人说长句、注意力集中 | 中近景缓推到近景，第 3 秒停稳 |
| 拉 | 冲突收尾、揭示周围、人离开 | 台词说完后缓拉，露出走远的周经理和留下的林远 |
| 摇 | 注意力从 A 转到 B，机位不动 | 从林远摇到门口进来的人，停在他的中景 |
| 横移 | 安静过场、有人在前景人物身后走动 | 平移跟着身后绕桌的人，前景的人脸一直清楚 |
| 跟 | 走、跑、赶路、进入新地方 | 在他身后一米、腰高跟拍，到门口减速停住 |
| 升降 | 起身、俯瞰全局 | 随他站起升到平视 |
| 小弧环绕 | 关系揭示、高光一刻，单人站定、不说话 | 从他左前方绕到正前方，四分之一圈，不越轴 |
| 轻微手持 | 车厢里、对峙前的紧张 | 轻微晃动，不叠推拉 |

- 行进中的戏（走、跑、开车、边做事边说）在行进中拍，镜头跟或移，人不停下来；跑过路边的人时镜头和他同速平行，路人落到他身后越来越小。坐着站着的对话也让人边说边做事、换位置（照剧本走位，或倒水、走到窗边、递东西），镜头缓推、横移或跟；一场里固定的时刻不过半。正例：两人边说边走向门口，镜头侧前方后退跟拍。反例：站着对话 70 秒，时刻全写「中景，固定」。
- 静止的时刻写一个可见小动作（眨眼、手指收紧、视线移动），人不僵。
- 有系统光幕的时刻固定机位；特效在当前景别里出，不为特效切近景。
- 不写「动感镜头」「丝滑」「电影感」，不做没理由的环绕和甩镜。

**爽点和情绪的拍法。**
- 开场：场第一个时刻就是冲突、声音或奇观。例：第一个时刻是油锅「滋啦」爆响的特写，不是后厨全景。
- 进场：剧本写了进来、相遇、打招呼的，先拍出来再对话；没写的，从人正在做事开场，不两人面对面零帧开口。
- 受气：主角挨骂、被羞辱后，接一个 1 秒的旁观者反应时刻（憋笑、躲开视线、摇头），再回主角。
- 打脸四拍，四个时刻（剧本标【打脸】的拍必用，不只给一个反应）：
  1. 轻视：对手中近景，微仰，说完轻视的那句，2–3 秒；
  2. 揭示：证据或主角的动作，特写或中景，停够看清，2–3 秒；
  3. 众人反应：快切 2–4 个旁观者，每人 1 秒，近景，各一个不同反应（张嘴、后退半步、交头接耳）；
  4. 对手愣住：近景，固定或极慢推，2 秒，不说话，停在这张脸上。
- 奇观：先全景把它的大小和分量给出来，停 2–3 秒，再切人的反应近景。例：金条全景 3 秒，再切他瞪眼 1 秒。
- 钩子：集尾最后一个时刻停在悬念那一拍的脸或物上，近景缓推或固定，2 秒，不再说话。
- 长对话：一个人连续说超过 10 秒，中间切一次听者反应（1–2 秒）或从中景推到近景；多人轮流说，每两三句给一次反应；单人正反打来回三四次后，用一个侧面双人中景交代两人位置。
- 反应时刻：反应的人正面或斜正面近景，1–2 秒，写一个具体动作（眉头一跳、喉结一动、手停在半空），不写「震惊」「愤怒」这类词。
- 特写时刻：关键小动作和证据给特写，至少 1 秒，然后切回人。例：手松开、刀落地、到账数字。
- 动作有原因：起身、走开、推打要有剧本依据或画面里看得见的原因。回应某事的台词，前面先让观众看到或听到那件事。
- 打斗：一个回合拆成四个时刻：出手者蓄力和出手（中景，出手者认得出）→ 打中哪、一声响（同一时刻或特写 1 秒）→ 被打者反应（全身入画，倒地写清倒向哪侧）→ 回合后两人各在哪、朝哪。挨打到倒地不超过 1 秒，旁观者同一秒反应。一下只演一次：下一时刻从结果状态开始，不再出现出手动作。出手者之后每个时刻都有动作（收手、攥拳、喘、俯视）。伤只在打中之后出现，程度照剧本。
- 【表现】（Q 版、特效、段子）照剧本写在对应时刻和秒数。

### 〔G-003〕 时刻之间怎么接

两个时刻之间没标 continuous 就是剪切。每次剪切在 visual 里写清：在哪个动作、目光或声音完成后切；切后人物在画面哪侧、朝哪、手里拿着什么；声音哪个延续、哪个停、哪个新起。

| 接法 | 怎么做 | 例 |
|---|---|---|
| 连续 | 机位、朝向、景别和前一刻结尾相同才用：标 continuous，同一个镜头继续，运镜方向速度接着走 | 前一刻跟拍到门口，下一刻同一镜头继续推进屋里 |
| 直接切 | 机位、朝向或景别一变就用；放在拍桌、打断、惊吓处 | 周经理「那是你手慢！」直接切他的近景 |
| 动作匹配切 | 切在动作中段，后一时刻接剩下的动作，不重做 | 前一刻掀起菜筐，后一刻特写菜筐落地 |
| 视线切 | 前一刻写清他看向画面哪侧，后一刻给被看的东西，停够读清，再切反应 | 他看向画面右 → 桌上手机特写 2 秒 → 他皱眉 |
| 跳时 | 后一时刻写新时间、地点特征、东西在谁手里 | 「当晚，出租屋，背包已在床上」 |
| 声音先行 | 铃声、门响先在画外响，人先反应，再切声源 | 第 3 秒门外敲门声，他抬头看画面右 → 切门 |
| 声音延续 | 环境声、铃声跨过剪切继续 | 铃声一直响到切过去的特写里 |
| 快切 | 每格一个时刻，1–2 秒，一组 2–4 格 | 打脸第三拍的众人反应 |

- 正反打左右不变；要越轴，用连续时刻写镜头从谁身后绕到哪侧。
- 遮挡、甩镜、叠化只在两边画面对得上时用，不遮错位。
- 人声台词不跨剪切。一个时刻只有一种人声：出口台词，或画外声（电话那头、系统声、旁白）。
- 同场相邻两次剪切，景别差一级以上或换一侧机位，不连续三个时刻同景别同机位。

### 〔G-004〕 一镜到底和长戏

- 适合：同一空间里的连续走位、逼近、追逐；注意力从人移到物再移到另一人；情绪一路积累的对话；打完后从倒地的人移到站着的人。不用于：打中那一下、倒地起身、递钱数钱这类精细手部动作。
- 写法：多个时刻依次标 continuous，长度不限，十分钟也规划成一个连续镜头。
  - 第一个时刻：触发（哪个动作、目光、声音让镜头开始动）和起幅（镜头在谁哪一侧、多高、多远，谁在左谁在右）。
  - 中间时刻：镜头经过哪个地标、速度怎么变，旧重点怎么退出、新重点怎么进来，人在做什么动作。
  - 最后一个时刻：落幅景别、第几秒停稳，停稳后留 1–2 秒给表情或台词。
  - 例：「1｜3秒｜林远在坡道底，镜头在他身后三米胸口高，远处车旁两人说笑 → 2｜4秒｜他大步走过去，同一镜头继续跟着推进，经过一根水泥柱 → 3｜4秒｜镜头绕到他右前侧减速停稳，三人中近景，他盯着对方。」
- 镜头不穿墙、人、桌、玻璃；整段一种运动，可以加减速，不中途换成另一种运动。
- 系统会把长镜头切成几个生成段，接缝要看不出来。写手在每 15 秒以内留一个接缝点：
  1. 接缝前后时刻的机位、景别、运镜方向和速度接得上，接缝处不变速；
  2. 接缝落在运镜平稳、一句话说完、一个动作做完的地方；
  3. 接缝前约 1 秒不说话、不开新动作，接缝后约 1 秒不开口；
  4. 接缝后那个时刻的 visual 开头写开场状态（镜头位置、每人位置和朝向、手里的东西），和前一时刻结尾一致。
- 系统在接缝处把前一段最后 22 帧连同声音钉在后一段开头，提示词照前一段结尾写开场。

### 〔G-005〕 划时刻：写时刻时要知道的边界

| 项 | 边界 |
|---|---|
| 时刻长度 | 整数秒，1–6 |
| 装段 | 系统按总秒数 ÷ 15 进一位平均分段，只在时刻之间切 |
| 台词速度 | 每秒不超过 5.5 字；一句放在一个时刻里，长句在句读处分到相邻的连续时刻 |
| 说话人 | 相邻约 15 秒内最多 2 个说话人（系统声、电话那头都算），音色最多 3 段 |
| 画里的人 | 有台词的时刻画里有名人物最多 3 个；多于 3 人只用于没人开口的全景 |
| 参考图 | 相邻约 15 秒内人物、服装、场景、道具合计最多 9 张 |
| 服装和年龄 | 同一个人在相邻约 15 秒内只有一套服装、一种年龄、一种伤情状态 |
| 承接 | 生成段开头约 1 秒是上一段的结尾，不开口、不开新动作 |
| 被接段 | 生成段最后 1 秒不说话、不剪切、不开新动作 |

怎么划才装得好：
- 时刻秒数按内容定：说完、做完就切，不为凑满 15 秒拉长停顿、加反应或放慢动作；系统按总秒数平均分段，总长不必是 15 的倍数。
- 每 15 秒以内留一个可切点：时刻边界前后各约 1 秒没台词、动作做完、镜头静止或匀速。例：一句台词说完后留一个 1–2 秒的反应时刻，它前后就是好切点。
- 说话人组合换了（第三个人开口）、有人换装、伤情出现、人群进出，都放在可切点上。
- 快切、反应、特写照常写成时刻，系统装进生成段内部，不单独生成。
- 两拨人在两处说话、一个画面放不下，按站位分成不同时刻，不把两桌压成一桌。
- 渐进的身体变化（冒汗、渗出杂质、伤口泛红）排在相邻时刻，每个时刻写到哪一步，后一刻从前一刻的程度接着走。
- 剧本【必见】写进 must_see，并标 must_see_kind：屏幕、手机、光幕上的字标 screen。不单独拆插入镜、不切全屏界面：写进人物的时刻里，人物拿着手机看、或侧头看身边的光幕（光幕由后期合成），字的内容靠台词或系统声说出来（FX-025、〔D-001〕）。

### 〔G-006〕 站位和机位意图

**站位（blocking）**：规划站位前，先读这一场场景资产的布局描述和母本（谁的工位在哪、门在哪一侧），站位照它写，不自己摆。每个有人的时刻写每人 at（对着地标：灶台前、门边、桌子左端；有固定座位的地方写成「第三排靠过道」这样的说法，不写座位编号）、facing（朝谁或朝什么）、pose（站、坐、蹲、躺）、move（这一刻里从哪到哪、经过什么）。左右写画面左右。
- 时刻开头的站位和上一时刻结尾一致；坐站变化写出起身、坐下的动作。
- 路线走得通，不穿栏杆、墙、柜台、家具、车身和人。楼梯、扶梯、旋转门、窄过道剧情不用就不让人走；要走就写清脚踩台阶、扶手在身体外侧。
- 人、车、物移动写方向和起止，不倒退（剧情要求除外）。车只在路面、车位上；国内左舵；写清谁坐哪个座位，手和头只从自己座位旁的窗出；前排没对话时面朝前。

**机位（camera）**：景别、机位在哪个空间（车里外、柜台里外）、在谁哪侧、朝向、俯仰、画里几个人（「画里一人」＝只一人露脸；要空写「背景无人」）、运镜。不写坐标（系统换算）。例：「近景，后厨内案板右侧，朝林远，微仰，画里一人，固定。」
- 机位远近拍得出要求的景别：要近景就在被拍的人跟前，中间没有别人。同一镜头从多人推近，要「画里一人」就切镜或推到近景、写旁人从哪边出画。
- 不用过肩、越肩构图，看手机也不用。对话用单人正反打加侧面双人中景。
- 说台词的人不背对镜头。看不见脸的人只在画里没有别人露脸时开口；否则给他一个看得见脸的机位，或让这句单独一个时刻、画里只有他。
- 写某人在画外，机位朝向避开他所在的位置；有名人物要么整个在画里，要么完全不在，不留半个肩膀、半个后脑。
- 对某人某物做反应、评论时，对象在他视线前方，不在他身后。远处一桌的人要说话，给他单独一个时刻。
- 手机：屏幕朝持机人自己，正面拍他时只看到手机背面。要让观众看屏幕上的事，机位在他身后略高处，只用于他一个人看、这一刻不说话。给别人看手机，机位在持机人身后或接收人身后。打电话从拨打或接听开始，视频通话不分格。

### 〔G-007〕 衔接

- 每个场写 link_state：衔接首帧或无需衔接，加一句理由。
  - 换了地点、跳了时间，写无需衔接；
  - 剧本上一场末尾【衔接】写了承接（比如人从办公室直接走到走廊，中间没断），写衔接首帧；
  - 本章第一场和上一章怎么接，见 G-008。
- 场内部的生成段系统默认衔接首帧，写手不标；但画面以「直接切」「快切」「切回」等开头的段不接上一镜尾帧。
  - 不接的段，开头画面没有上一镜可接：第一个时刻自己写清机位、画里有谁、每人在哪、什么姿势和状态，不写「接上一镜」这类话。
  - 开头画里只出现本段绑定的人物。
  - 正例：「直接切。近景，餐桌右侧朝男人，画里一人：他坐着，右手捏一支牙签，盯着桌上的西瓜。」
  - 反例：「直接切。上一镜的定格松开，他长出一口气。」（模型会乱补人和背景）
- 插入镜（must_see 屏幕插入、插在中间的闪回）系统处理成无需衔接，它后面的时刻接它前面的时刻。
- 写衔接首帧的场，第一个时刻开头约 1 秒不开口，开场状态照上一场结尾；上一场最后一个时刻结尾约 1 秒不说话、不开新动作。

### 〔G-008〕 和上一集接上

很多章的开头，就是上一章最后那场戏接着往下演。规划第一场前，先读上一章最后一个生成段（地点、在场的人、服装、道具、每人站位和朝向、最后一个时刻的画面和机位）和剧本里上一章末场的【衔接→下一集】。

- **判断接不接**：本章第一场和上一章末场是同一个地点、时间连着、中间没切走，就是同一场戏的延续，写衔接首帧；换了地点或跳了时间，写无需衔接。剧本上一章末尾写了承接的，照写。
- **接上的时候**：
  - scene 用上一章那个场景名，状态一样；
  - 在场的人、服装、伤情、手里和桌上的东西，照上一章结尾，没换装就不写新的；
  - 第一个时刻的 visual 开头写开场状态：机位在哪、每人在哪朝哪、手里拿着什么，和上一章最后一个时刻结尾一致；
  - 第一个时刻的机位、景别、运镜接着上一章最后一个时刻，开头约 1 秒不开口、不开新动作。
- **每章最后一个时刻**：不管下一章接不接，结尾约 1 秒都不说话、不开新动作，给下一章留接缝。
- 上一章还没出生成段的，先按剧本上一章末场写开场状态，在 link_state 的 reason 里注明「上一章生成段待出」。

### 〔G-009〕 字段怎么填

一场用 plan_scene 交：场号、scene_name（照剧本场头逐字）、scene（场景资产名，状态写进名字）、link_state（本场第一段和上一场或上一集的关系，见 G-007、G-008）、moments（时刻列表）。系统装成生成段后，逐段写提示词。

时刻（moments 里每一项）：

| 字段 | 怎么填 |
|---|---|
| seconds | 整数 1–6 |
| visual | 中文画面摘要：这一刻谁做什么、什么反应、什么声音；剪切方式写在开头 |
| camera | 景别、在哪、朝哪、俯仰、几个人、运镜（G-002、G-006） |
| characters | 画里有名人物；没人写 [] |
| offscreen | 画外出声的有名人物（电话那头、门外），一样要绑 |
| costumes | 第一次出现和换装那一刻写 {人物: 服装名} |
| ages | 回忆、跳时才写 |
| props | 这一刻画里的道具名 |
| dialogue | 每行「说话人：台词」，逐字照剧本 |
| narration | 照剧本，没有不写 |
| blocking | 每人 who、at、facing、pose，有移动写 move；不写坐标和座位编号 |
| must_see / must_see_kind | 剧本【必见】原文；screen（屏幕字，系统做插入镜）或 object（实物，原时刻拍特写） |
| continuous | 和下一时刻之间不剪写 true |

名字都写资产名，系统换成资产；资产库还没有的照写，系统记下交资产线。

整章一次写完：segments 从第 1 个分镜写到最后一个，每次写入都以本次为准。被拒时按报错把整批改好，再整批重交；不分批交，不单交一段试写。
本段校验码：26FEA8BF

## F 一致性（人物、服装、场景、道具、站位、人数）

### 〔F-001〕 同场在场人物入画 + 服装锁

H3 only draws people who have a reference and are named in the prompt, and it freely swaps faces and clothes between references. For every shot with two or more people:

1. **Everyone the storyboard places in frame is a reference and is named** (edge of frame, soft-focus foreground, back view, the seat beside the subject included), written into the 0s opening with screen side, facing and state (`lips closed` if silent; in an inner-voice window keep their lips closed as in C-001 rule 7). Never drop a present character because he has no line. **Off screen is real only when the framing excludes him** (a single close-up, or he is behind the camera). Never write an unbound named person as just off screen beside the subject (`<B> stands just off screen-right`, `the seat where <B> sits off screen`): H3 draws someone on that side, usually a copy of a bound person (案-F-F001-OFF-01). If he would be in frame, bind him; otherwise leave him out of the prompt and say what fills that side (`behind her right shoulder only the blurred wall panelling`). For a gaze, write the direction (`looks toward screen-right`), not where he sits. Pre-render check flags both cases.
2. **Clothing ID for each person (R22 (2))**, also for minor parts, back views and blurred figures, with a gender word (`a man` / `a woman`), in `subject_definitions` and again in the 0s opening: colour + garment + shoes + hair, plus the small pieces the asset names (badge, belt, wristband), copied from the bound costume asset (`__MINIMAX_H3_REF_2__ is <A>, a man: dark green long-sleeve shirt, slicked-back black hair`). No faces, ages or materials; `fully_preserved` alone is not enough. **Asset match (待测):** keep the asset's garment type and main colour (asset knee-length shorts → `knee-length shorts`, never `trousers`; a garment told apart by length or absence also names the bare body part in frame, e.g. `bare lower legs visible`); never add a garment the asset lacks. If `visual` disagrees with the asset, write the asset and report it; gate COSTUME_ASSET_MISMATCH_PROMPT. **Colour words (待测):** copy them from the costume asset text, keep a muted colour muted with its tone (`greyish olive`, never `wine-red`); if the bound image clearly disagrees with the text, the image wins and the mismatch is reported (adapt-rules J-005). Same colour words, word for word, in every shot of the scene.
3. **Same uniform or similar clothes:** when two or more people wear the same uniform or near-identical clothes, the clothing ID cannot tell them apart: add each one's hair and build (`<A>: short black hair parted on the left, slim; <B>: shaved sides, heavier build`) in the lock sentence, also in shots that bind only one of them.
   **Lock sentence** whenever two people could be confused: `Each person's face and clothing come only from his or her own reference; never move one person's clothing onto another person. Exactly one person in the frame wears <garment>.`
4. **Costume inheritance:** inside one scene and continuous time a character keeps the same `costume_ids` and the same clothing ID, word for word, until the story shows a change (item 11).
5. **The speaker is already in place at 0s**, never "enters / squeezes in" to his speaking spot: `only <clothing ID> moves his mouth; <others> keep their lips closed`.
6. **Background per segment.** In a prompt with several `[Shot n]` segments, every segment repeats the same background sentence for its framing: two landmarks plus the crowd (`about thirty guests at eight round tables, most seated, talking quietly, soft focus`). The total number of people and the 3–5 example outfits are two separate sentences: the example outfits are not the headcount. Write the same sentence word for word in every segment of the same place and story stage; jumps between segments come from segments that leave it out.
   **Wide and crowd shots:** named leads are at least medium size or in the foreground with their clothing IDs. **Write the unnamed people's own clothes, positively:** 3–5 of them one by one (all of them when fewer are visible) with garment and colour (`a middle-aged man in a pale yellow short-sleeved shirt, a woman in a wine-red top`), every colour and garment clearly different from the named people in the scene; they stay in the background, softly blurred, not looking at the camera. Also write where they sit or stand, what they are doing and which way they face, as fits the place (`at two or three round tables behind, eating and chatting around each table, side-on or with their backs to the camera`). Keep them off the leads' own table: write that they sit at separate tables several metres behind it; in a reaction shot of the room, put the camera's back to the leads' table and leave that table and every named person out of the frame. Generic wording (`assorted casual clothes`) or a negation alone (`none of them wears a white T-shirt`) is not enough. Same people, same words in every shot of the scene. People at the leads' own table and in the next seat count too; otherwise say the seat is empty.
7. **Who does the action comes from the novel/script**, not from a similar-looking extra; flag a binding that names someone else.
8. **Headcount lock in every multi-person shot:** `Exactly <N> named people are in the foreground, each only once: <A> (__MINIMAX_H3_REF_a__) in <clothing ID>; <B> (__MINIMAX_H3_REF_b__), a different man with a different face, <clothing ID>, never in <A's garment>. There is never a second <A> or any look-alike of him in the frame.` N counts only named, bound people; a background crowd stays in every segment (F5V-002 item 2). Leads and recurring characters also get `the same face in every shot, same hair, no glasses` unless designed otherwise.
9. **No limb without an owner, no second copy of anyone:** every body part at the frame edge belongs to a named, bound person on screen (`<A>'s half-cropped head and right shoulder at the screen-left edge`; never an over-the-shoulder phrase, which E-001 item 3 and gate OFF_OTS_BANNED reject; never the lead as that edge figure while he is also elsewhere in frame). Add `No stray shoulder, hand or arm without an owner enters the frame, and nobody appears twice.`
10. **Per-shot lock inside a scene:** items 2, 8 and 9 apply to every shot that binds the character, solo, reaction and closing shots included (gate COSTUME_LOCK_MISSING_SOLO, pending).
11. **Costume change vs. story state:** a costume change switches `costume_ids` only from the first shot where the novel or script shows it (or the costume track logs it, adapt S-023). A story state (injured, dirty, wet, exhausted) keeps the current `costume_ids` and is written as words after the clothing ID in **every** shot until the story ends it, wide shots included (F-002); bind a state image only when an approved one matching the novel exists. A prop-holding variant is not a costume change: bind the prop. Read the costume-state trajectory table when one exists.
12. **Gaze lock when three or more people are on screen and someone speaks to a person who is not the lead:** `Gaze lock: whenever <A> speaks to <B> or listens to him, her eyes stay on <B>'s face and her upper body is turned toward him; she never looks at <C> and never looks into the camera lens.` Two people: FX-006.
13. **Voice references:** every voice IC attaches gets its own line, `__MINIMAX_H3_REF_k__ is <name>'s voice (Sx)`, Sx in speaking order.
14. **Scene lock:** the first body sentence names the location and two or more visible landmarks; a close-up still names one or two that stay recognisable in the blur. One negation only: `never a plain grey wall or a photo-studio backdrop`. References go characters, scenes, props; do not bind unneeded extras, crop prop images, never swap a detailed scene image for a rougher one. **Same place, same wall, same words:** every shot of one location whose camera faces the same wall copies the same landmark sentence word for word (from the scene-master facing, or the first approved shot there); an effect shot does not rewrite the wall (案-F-F001-WALL-01). **One seat per person, written once:** the seating line, the opening frame and the shot blocks give the same place for the same person (not `on the door side of the table` in one and `behind the table, straight in front of the camera` in another). In a close-up or medium shot describe only what is in frame (`a short stretch of the table edge in front of him`), not the whole table and its dishes; otherwise the model draws the full table and the same person twice.
15. **One depth band for bound people.** H3 pulls every bound face toward the foreground group. A named person who must stay at a far table while others are in the foreground ends up at their table. Give him his own shot (cut to him), or bring him into the same plane; a far figure with no line may stay unbound as a costume description only (`a man in a dark green shirt at the far table, his face too small to read`) (案-F-F001-DEPTH-01).
- 案例（项目规则案例库，待建）：案-F-F001-E19S24-01、案-F-F001-E22S12-01、案-F-F001-E17S01-01

#### 〔F-002〕 第2、3集通过后转正：**Face-state lock follows the story (TR-V01).** A visible state on the face or body (tiredness, puffy eyelids, an injury, a scrape, a bandage) has a start beat and an end beat from the novel. Before the end beat every shot of that character writes it, wide shots included; from the end beat every shot writes the new state. Never only some shots. Write it by shape, place and degree (`a light scrape on the right cheekbone`), never by colour or darkness words around the eyes (manual M50 item 2). Wrong: the injury written in #9 and dropped in #11. The pre-render check flags a bound state costume whose injury is missing from the prompt.

#### 〔F-003〕 第2、3集通过后转正：**Prop size lock (TR-V03).** A prop whose reference is a multi-view or a sized sheet gets one fixed size sentence in every shot: `The <prop> is <real-world size from the prop sheet> and it never grows or shrinks.`

#### 〔F-004〕 第2、3集通过后转正：**Adjacent-shot position lock (TR-V10), screen sides only.** Every shot of a scene states who is on which side of whom, as **screen-left / screen-right** only. Never a person's own side (`on his right`, `at <B>'s left`, `right-hand side`): H3 reads it as a screen side and the seating flips (案-F-F004-SIDE-01). Convert with the facing: a person facing the camera has his own right on screen-left. Body parts keep their own side (`his right cheek`). Only for two shots with continuous action does the next shot open with `The characters keep the same left-right positions as in the previous shot: <A> stays on screen-left of <B>.` After a camera change, jump cut or time skip, write only who is on which screen side in the new framing; never tie the camera or frame to the previous shot. The same for place and objects: never `the same spot as before`, `as in the previous shot`, `the same desk as before`; each shot writes its own camera direction and the landmarks in view, because the model never sees the previous prompt (it invents a new face and background). With a blocking table and a camera rig the sides are computed (F6V); the pre-render check flags own-side words.

#### 〔F-005〕 第2、3集通过后转正：**Every shot binds a scene (TR-V12).** `scene_ids` is never empty (gate SCENE_UNBOUND); same-scene shots share one scene sentence (F-001 item 14).

#### 〔F-006〕 **Hand props: write where the prop stays and where it never goes.** Anything that could go to the face (cup, glass, bottle, phone, cigarette, food, chopsticks) gets its position for the whole shot (`she holds the cup at chest level the whole time; it never goes to her mouth`); a sip or call gets the exact seconds, and the mouth stays clear during any `<d>` line.

#### 〔F-011〕 **No skin-colour words for emotion.** Embarrassment, anger, holding breath or heat are shown by expression and action (eyes drop, jaw tightens, he pulls at his collar, a reaction shot of the others), never by colour: no `flush`, `blush`, `red`, `pink`, `turns red` on the face, ears or neck. H3 paints even a faint pink as a flat colour patch and carries it into the next shot. Real marks from the story (a slap mark, a scrape) follow F-002.

#### 〔F-007〕 **No glasses unless the story gives a reason.** Write `no glasses` into each lock sentence; a character with glasses by design keeps the same pair in every shot.

### 〔F-008〕 【待测】人物身份：小角色也写服装 ID 和性别（G01、G02）

已并入 F-001 第2条（服装 ID＋性别词，小角色、背影、虚焦都写）和第8条（主角、常驻角色每镜身份锁）。不写会改脸的特写（青筋暴起、疤），除非剧情要、而且有状态图。

### 〔F-009〕 【待测】【提示词】正式场合不改服装

- 目的：宴会、酒店、门店、办公室这类场合（adapt-rules S-001 第3条），模型会自己加西装、领带、胸牌、工牌。
- 做法：每个具名人物的服装 ID 后用正面写法：`<Name> wears exactly the outfit of the reference for the whole shot, with nothing added.` 不写否定列举（B-VIS；出片前检查会自动换成正面写法）。
- 要求：只从剧本写明换装那一拍起换（F-001 第11条）；资产没有的衣物、配饰不写。
- 校验：这类场合缺这句，或写了 suit / tie / badge 而资产没有，门禁报警告（只报不拦）。
- 正例：售车店里主角照资产穿灰 T 恤，加上面那句。
- 反例：写 `no added jacket, tie, name badge or work badge`，成片胸前多了胸牌。

### 〔F-010〕 【待测】【提示词】场景状态按剧情时间轴：菜、道具、陈设

- 目的：同一地点切回来时，菜、道具、陈设前后不一样，或者剧情还没到就先出现了。
- 做法：每个地点有一份状态时间轴（分镜层 adapt-rules S-023 的服装轨迹同一张表，加「陈设与道具」列）。桌上有什么、手里拿什么、墙上挂什么，按镜号区间取；状态场景图（如「宴中满座」）只从剧情那一拍起绑。同一地点前后两镜之间状态没变，就逐字复用上一镜的陈设句。
- 要求：在两镜以上出现的道具要有道具资产并绑定，不每镜各自生成。印刷品、招牌、屏幕上的字由模型生成就是乱码：写 `the printed page shows only colour blocks and photos, no legible text`，要看清的字走后期贴图。
- 要求（衣服上的小字）：制服、胸牌、工牌、警号、袖标这类小字，模型画出来也是乱码，和屏幕、印刷品的乱码是同一类。剧情不要求认出字时，写成无字的样式：`a plain metal badge with no numbers or letters on it`，近景再把胸前写成浅景深虚掉；不写「no readable badge number」——否定句里的号码会被画出来（同 F-009）。剧情要求看清的字走插入镜母版或后期贴图。
- 校验：出片后抽帧验收的「切回同地点」项拿本章前面同一地点的上一镜中帧对比墙面、灯、菜、道具，有剧情没交代的变化就报。
- 正例：上菜那一拍之前各镜写 `the table holds only empty plates and a fruit platter`，那一拍起绑「宴中满座」并写菜。
- 反例：整场用同一张「锁定表」，第一镜就把整桌菜写上，几镜后剧情才说上菜。

### 〔F-030〕 衔接状态与 22 帧接链（Andy 12-05，取代单帧接链）

- brief 的 `link_state` 写本镜两个状态：首帧（本镜开头是否接上一镜，含上一集末镜）、尾帧（下一镜是否接本镜）。
- **衔接首帧（接链段）**：开头 0.92 秒（22 帧）是上一镜最后的画面和声音，成片里剪掉。第一句台词从 0.92 秒之后开始，开头 22 帧内不切机位；人物外貌、服装、站位接着上一镜，不另编。机位、背景、客人、座椅照上一镜最后一段写，不另写一套：写得和开头钉的画面不一样，片子会中途化成另一个背景。
- **衔接尾帧（被接段，brief 有 `link_tail_rule`）**：最后约 0.92 秒会钉到下一镜开头。最后一句台词在结尾前 1.0 秒说完，最后 22 帧里不切机位、不开新动作，动作可以延续。旧规则「末 2 秒静止、只留一人、尾帧状态句」是单帧接链用的，22 帧带着动作和声音过去，不再要求。
- 没有切换依据（原著或分镜写了换装、换发、受伤）就不写换装、换发；切换点那一镜照新状态的参考图写。
- 预检报「被接段最后 1 秒有台词」「接链段 0.92 秒内开口」就重写。
- 承接段出毛病：上一镜本就要重做才等它；已是终版就不追，本镜改「无需衔接」，直接切，按自己首帧写。

### 〔F-031〕 一致性（规划一场时）

- 场景：每个场一个 scene，写场景资产名，状态写进名字（饭馆·后厨·夜）。同一地点同一状态全剧用同一个名字，同一辆车全剧一个道具名，跨集照用同一资产；状态在戏里变了（灯灭、客人坐满），在那个时刻写出变化，并从这里起分成新的场。
- 在场都写：画里看得见的有名人物都进 characters，画面边缘、前景、背影、虚焦、镜子倒影、车里、视频通话里的都算；电话那头、门外出声的有名人物进 offscreen。没名字的群演不写名，在 visual 写一句背景人群：几个人、在做什么、便装、不说话，同一场逐字一致。
- 服装：照剧本场头的服装名。每人第一次出现写 costumes，之后沿用；换装那一刻必须写新的，换装只在剧本写明的那一拍。同一剧情日没换装就一直是这一身，跨场、跨集照接。伤做成服装变体，写清哪一侧、什么样，持续到剧本写好了为止；脏、湿、累写进 visual，不换服装。回忆、跳时写 ages 和那个时期的服装。
- visual 里写到谁的衣服，照抄他服装资产的描述。
- 道具：会被看清、拿起、有字或品牌的东西进 props；同一个东西全剧一个名字。能数的写数量和位置；离手写去了谁手里或放在哪；自己的东西写物主和位置（他面前键盘旁、他自己的手机）。
- 系统是角色：说话写「系统」。光幕不画进视频（后期合成），characters 里不写光幕版，画面只写人物看向身边。
- dialogue 的说话人必须在这一刻的 characters 或 offscreen 里，名字和资产名一致；旁白除外。
- 每个场第一个时刻的 visual 开头写开场状态（每人位置和姿势、手里和桌上的东西）；衔接上一场的，和上一场结尾一致，跨集也一样。
- 资产写名字，系统换成 id。库里没有的起一个名字照写，系统标待建；不借别人的服装、别处的场景顶替。
本段校验码：441DD969

