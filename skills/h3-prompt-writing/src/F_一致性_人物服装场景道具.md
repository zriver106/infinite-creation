<!-- rulebook: id=F tier=base when=always -->
## F 一致性（人物、服装、场景、道具、站位、人数）

### 〔F-001〕 Same-scene presence and costume lock — 同场在场人物入画 + 服装锁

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
8. **Headcount lock in every multi-person shot:** `Exactly <N> people are in this shot and each of them appears only once: <A> (__MINIMAX_H3_REF_a__) in <clothing ID>; <B> (__MINIMAX_H3_REF_b__), a different man with a different face, <clothing ID>, never in <A's garment>. There is never a second <A> or any look-alike of him in the frame.` N counts only named, bound people on screen; unnamed extras stay in the background (F5V-002). Leads and recurring characters also get `the same face in every shot, same hair, no glasses` unless designed otherwise.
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

- **Inside one shot, restate the sides whenever the camera moves or someone turns (12-13, 9-22 axis flip at a push-in plus a turn).** In every time window that has a push-in, pan, arc or a person turning, stepping or standing up, add `<A> stays on screen-left and <B> on screen-right` in that same window; the opening sentence alone is not enough.
- **The person who does the key gesture faces the camera (12-13, 9-6: the pointing went to the man facing the camera while she sat in profile in the foreground).** A pointing, handing, tapping or signing gesture that matters to the story is done by someone at front or three-quarter to the camera, never by a foreground profile or back; if the storyboard puts that person in profile or from behind, change the framing for that window so her face and the gesturing hand are both in view, and add `<B> keeps his hands still on the table; only <A> points`.

#### 〔F-005〕 第2、3集通过后转正：**Every shot binds a scene (TR-V12).** `scene_ids` is never empty (gate SCENE_UNBOUND); same-scene shots share one scene sentence (F-001 item 14).

#### 〔F-006〕 **Hand props: write where the prop stays and where it never goes.** Anything that could go to the face (cup, glass, bottle, phone, cigarette, food, chopsticks) gets its position for the whole shot (`she holds the cup at chest level the whole time; it never goes to her mouth`); a sip or call gets the exact seconds, and the mouth stays clear during any `<d>` line.

#### 〔F-011〕 **No skin-colour words for emotion.** Embarrassment, anger, holding breath or heat are shown by expression and action (eyes drop, jaw tightens, he pulls at his collar, a reaction shot of the others), never by colour: no `flush`, `blush`, `red`, `pink`, `turns red` on the face, ears or neck. H3 paints even a faint pink as a flat colour patch and carries it into the next shot. Real marks from the story (a slap mark, a scrape) follow F-002.

#### 〔F-007〕 **No glasses unless the story gives a reason.** Write `no glasses` into each lock sentence; a character with glasses by design keeps the same pair in every shot.

### 〔F-008〕 【待测】人物身份：小角色也写服装 ID 和性别（G01、G02）

已并入 F-001 第2条（服装 ID＋性别词，小角色、背影、虚焦都写）和第8条（主角、常驻角色每镜身份锁）。不写会改脸的特写（青筋暴起、疤），除非剧情要、而且有状态图。

### 〔F-009〕 【待测】【提示词】正式场合不改服装

- 目的：宴会、酒店、门店、办公室这类场合（adapt-rules S-001 第3条），模型会自己加西装、领带、胸牌、工牌。
- 做法：每个具名人物的服装 ID 后用正面写法：`<Name> wears exactly the outfit of the reference for the whole shot, with nothing added.` 不列举「no … name badge」：否定列举里的胸牌被画出来了（案-F-F009-BADGE-01，出片前检查会自动换成正面写法）。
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
