<!-- rulebook: id=H2L tier=volume when=expression_slang -->
## H2L 流行语、段子与谐音（冷门）

### 〔H2L-001〕 Slang, jokes and homophones — moved verbatim from H2-001 (items 10, 11 and the 谐音 example), 2026-11-25

Items 0 and 0b and the v4.4 rule are in volume H2C, read with every 【表现】 shot.

**10. Dialogue = voiced text.** The storyboard `dialogue` field is exactly what the voice says and what the subtitle shows; `<d></d>` copies it character for character, no exceptions. A censor-safe exclamation is already written as the voiced word (`主角：我去！`); `dialogue` never holds a homophone abbreviation or Latin letters (「我cy」「卧c」), and there is no 「配音替换」/「读作」 line. If such a line still reaches you, write the voiced word in `<d>` and report it. Never voice the original swear word.
- The voiced word for the censor-safe exclamation is 我去 (never 我超, which H3 pronounces close to the swear word). Delivery: `He blurts out <d>[Chinese] 我去！</d> under his breath, short and punchy, a clear "wǒ qù".` Keep the speaker's lip-sync natural for a spoken line (this is not an OS line).

**11. Slang and comeback delivery.** A line upgraded with slang or a comeback (marked `【表现】Ln｜流行语…` or `【表现】Ln｜段子…`) is acted, not decorated: a half-second beat of silence after the other person's line, then <Name> answers flatly, one eyebrow slightly raised, a small one-sided smirk, eyes steady on the other person; if the other person's face is visible in the shot, his own face shows at least in profile while he speaks (see E-001 in volume E2); then he goes straight back to business. No VFX, no chibi and no text on screen for these lines.

**正例：** storyboard `dialogue` = `主角：我去！` → `The lead glances left and right down the empty corridor, leans in over the gold bar and blurts out <d>[Chinese] 我去！</d> under his breath, short and punchy, a clear "wǒ qù".`
