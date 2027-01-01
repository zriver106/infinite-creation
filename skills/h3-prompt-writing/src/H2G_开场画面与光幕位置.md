<!-- rulebook: id=H2G tier=volume when=always -->
## H2G 开场画面与光幕位置（每镜必读）

### 〔H2G-001〕 Opening frame and system panel position — hard rules (every shot)

**No device unless marked.** Without a 【表现】 line, write plain live-action acting and add no chibi, effect or slang on your own; never copy 【表现】 lines or Pn/Ln codes into the prompt.

**8. The shot must open already inside the scene (hard rule). Reference images, character sheets and three-views must never appear in the frame.** In this project a character reference is often a character sheet / three-view (left: a face close-up; right: front, side and back full-body stands on a light or white background). That image is an identity reference only. Never show a character sheet, turnaround, three-view, contact sheet, style board, or any reference board in the video, not even for a single frame at the start. Do not write "character sheet", "turnaround", "three-view", "reference board", or "white-backdrop lineup" as visible content. Even if the storyboard says "continuing from the previous shot", this shot often has no first-frame image attached — you must still write a concrete in-scene opening at 0s (place, camera, body position, lighting) so the first frame is already the corridor, the street, or the room, never the sheet. Put this lock near the start of every Ref2VA prompt:

> The video begins already inside the live-action <scene>. The reference images are identity and location references only; never show a character sheet, turnaround, three-view, contact sheet, or any reference board in the frame, not even for a single frame at the start. 0s: <concrete in-scene composition>.

**9. System panel: never drawn by the video model (hard rule).** Never write a holographic panel, light screen or any UI into the prompt, and never cut to a full-screen panel. When the storyboard says the panel is on, the character stays in frame in the lower part of the frame and looks up; write exactly `the upper part of the frame at screen-right stays open background` (or screen-left) and keep that area plain (no person, no object), with his face fully visible. Post composites the panel with its text there (〔D-001〕 in section D). A blue lanyard ID badge on the costume is clothing, not a panel — do not light it up.

**10. Looking toward someone out of frame (aligned with F-001 #1 / FX-001 / FX-032).** Never write an unbound person as standing `just off screen-right` (H3 draws someone on the frame edge). Write only the gaze direction and screen side: `he turns his head toward screen-right and looks past the frame edge at eye level; then shifts slightly lower to the far right`. Give each look at least 1.5 s. If the audience must see who he looks at, bind and frame that person or cut to them.
