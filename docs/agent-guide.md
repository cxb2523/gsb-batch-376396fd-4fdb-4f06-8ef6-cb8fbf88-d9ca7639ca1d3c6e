# Driving Studio well

This is the guide for whoever is *doing* the edit: an AI agent connected over MCP, or a person writing the prompts
for one. [docs/mcp-tools.md](mcp-tools.md) says what every tool takes; this says what to do with them, in what
order, and what goes wrong when you skip a step.

If you are an agent reading this for the first time: read **[The loop](#the-loop)** and
**[Seven rules](#seven-rules-that-prevent-most-bad-edits)**, then jump to the recipe that matches the job.

- [The loop](#the-loop) · [Seven rules](#seven-rules-that-prevent-most-bad-edits)
- Recipes: [a talk or lesson](#recipe-a-talk-or-a-lesson) · [a vertical reel](#recipe-a-vertical-reel-from-wide-footage) ·
  [captions](#recipe-captions-including-bengali) · [motion graphics](#recipe-motion-graphics-on-the-words) ·
  [colour and sound](#recipe-colour-and-sound) · [many files at once](#recipe-many-files-at-once)
- [Looking at your own work](#looking-at-your-own-work) · [Working as several agents](#working-as-several-agents) ·
  [When the user leaves a note on a frame](#when-the-user-leaves-a-note-on-a-frame)
- [Prompts to copy](#prompts-to-copy) · [When something is not available](#when-something-is-not-available)

## The loop

```
capabilities → projects/import_media → look → edit → look again → qa_check → export_video
```

1. **`capabilities`** — once per session. It says whether automatic captions, the Lottie engine and Remotion are
   there. Believe it over any assumption; most of what people think needs Remotion does not.
2. **`projects {action:'create', name, preset}`** then **`import_media {path, addToTimeline:true}`**. The first video
   sets the project's size and frame rate, so import before you choose a format — or set the format with
   `apply_preset` afterwards, deliberately.
3. **Look before you edit.** `studio_overview` for the structure, `view_sheet` to scan the footage, `get_transcript`
   or `get_words` for what is said. You cannot edit footage you have not seen.
4. **Edit.** Cutting first, then everything else — see rule 2.
5. **Look again** with `view_frame {mode:'render'}`. This is the only way to know what the export will contain.
6. **`qa_check`.** Every issue carries a time, and most carry a ready `fix` op you can pass straight to `edit`.
7. **`export_video`**, then poll `export_status`. Read the job's `omitted` and `approximated` lists and tell the
   user if anything is in them.

## Seven rules that prevent most bad edits

**1. Timeline seconds, not source seconds.** Every time in every tool is a timeline second — where it sits in the
edit now — unless the parameter says *source*. `insert_segment`'s `in`/`out` are source seconds; so is `time` in
`view_frame` when you pass an `asset`. Mixing the two silently puts a caption on the wrong sentence.

**2. Cut first, then the rest.** Cutting moves every later timeline time. Do all the cutting
(`remove_silences`, `ripple_delete`, `keep_range`, `split_at`), *then* add zooms, captions, graphics, audio and
colour. Zooms and captions are anchored to the footage, so they survive a later cut — overlays and audio clips are
not, and will drift.

**3. Reframe when the shape changes.** A 16:9 clip in a 9:16 project is cropped to about a third of its width, and
the default centre is usually the wall behind the speaker. Run **`auto_reframe`** after cutting. It finds the
subject, splits the clip where the speaker changes and frames each piece. Only clips still on the default centre are
touched — a clip you (or a person) framed by hand is left as it is — so it is safe to run again when the frame or the
cut changes. Anything it returns with confidence below 0.6, look at yourself. `qa_check` reports `unframed-crop`
when this was skipped.

**4. Look at a frame before you say it is done.** `view_frame {mode:'render'}` at the hook, at each layout change
and at the end. An export that succeeds is not an export that is right: a reel of a curtain exports perfectly.

**5. Never cover the face.** Graphics default to chest height (`y` around 0.62) for this reason. If you move one up,
look at the frame. Same for the top of the head: on a vertical crop it is easy to cut it off.

**6. Read the transcript before cutting words.** `get_words` gives word-level timing. Cut on a word boundary with a
little air around it; a cut inside a word is audible, and `qa_check` will tell you about it after the fact.

**7. Say what you are doing.** `announce` moves your cursor in the editor and writes a line in the activity panel.
The person is watching the same timeline; a silent agent is unsettling to sit next to.

## Recipe: a talk or a lesson

Long, wide, one speaker, often a board. The goal is to make it tighter without making it feel chopped.

```
projects create {preset:'lecture'} → import_media {addToTimeline:true}
enhance_voice            (denoise, de-ess, compressor, EQ)
remove_silences {padding:0.15}   ← bigger padding reads calmer; 0.05 is aggressive
get_words → ripple_delete_many   ← retakes, "ইয়ে", "umm", a sentence started twice
transcribe or import_srt → set_caption_style {preset:'lectureBar'}
find_scenes → add_zoom           ← a gentle push-in when the board changes, scale 1.15–1.3
add_marker {kind:'chapter'} per topic → chapters   ← the YouTube chapter list
qa_check → export_video
```

Notes that matter:

- `remove_silences` returns what it cut. Read it. If it cut 40% of a 50-minute lecture, the noise floor is probably
  wrong — raise `noiseDb` and try again rather than shipping it.
- Zooms on a lecture should be rare and slow. One every couple of minutes, not one per sentence.
- Chapters need markers of kind `chapter`; `chapters` then writes the list.

## Recipe: a vertical reel from wide footage

```
(in the long project) get_transcript → choose a 20–60 s range that stands on its own
create_clip {start, end, preset:'reel'}        ← captions, zooms and overlays come along
auto_reframe                                   ← the step people forget; see rule 3
view_frame {mode:'render'} at 3–4 times        ← is the person in the shot, head not cut off
set_caption_style {preset:'kinetic'|'karaoke'} ← one word at a time reads best on a phone
add_overlay kinetic/shape/icons on the hook    ← see the next recipe
add_sfx on the hook and on each graphic
qa_check → export_video
```

Choose the range by meaning, not by length: a reel needs a sentence that makes sense with no run-up. The first
second decides whether anyone watches the rest, so put the strongest line there, even if it was said in the middle.

## Recipe: captions, including Bengali

- **With a Whisper engine** (`capabilities` says so): `transcribe`, then **proofread**. Automatic Bangla
  transcription gets names, numbers and English loanwords wrong. Fix the text with
  `update_caption {id, text, words}` and keep the word timings you were given.
- **Without one**: `import_srt`, or write the captions yourself with `add_caption`.
- **Never put an unproofread word on screen.** A wrong word on screen is worse than no caption.
- Bengali, Arabic and other complex scripts are shaped properly by the built-in renderer (this is checked against
  HarfBuzz in the tests). Use a Bengali font — Hind Siliguri, Anek Bangla, Baloo Da 2 or one of the Notos. Latin
  fonts fall back to Hind Siliguri for Bengali, which works, but choosing on purpose looks better.
- 19 caption presets; `library` lists them. `lectureBar` for classes, `kinetic` or `karaoke` for reels, `minimal`
  when the footage is already busy.
- `qa_check` catches captions that are too long, too fast or overlapping.

## Recipe: motion graphics on the words

The built-in renderer draws all of these — Remotion is not needed for any of them. Put a graphic **on the word that
earns it**, from the transcript, not on a timer.

| The speaker says | Use |
|---|---|
| a number, an amount, a result | `counter` or `stat` |
| two to four things in a list | `icons` with one item per thing, each at the second it is said |
| "community", "people", "network" | `network` (1.3–2 s, not under a zoom) |
| "growth", "opportunity", "results" | `growth` |
| a name, a title, who is speaking | `lowerThird` |
| the hook line | `kinetic`, with `*word*` for the accent colour |
| pointing at something on the board | `shape` (arrow, circle, underline, box, highlight) |
| "people are saying", a quote | `comment` or `post` |

Keep them short (1–2 s), keep them off the face, and do not run two at once — `qa_check` reports overlapping
graphics. A `lottie` overlay is the one thing that needs an extra component; without it the export leaves it out and
says so.

## Recipe: colour and sound

- `library` lists the LUTs. **Sony S-Log3 footage: apply `slog3-rec709` at 1.0 first**, then grade on top. Grading
  log footage without the transform gives the washed-out look people blame on the camera.
- `set_color` for exposure, contrast, saturation, temperature, tint, lift/gamma/gain and vignette — whole project or
  one segment.
- `view_scope` to check your work: `waveform` for exposure and clipping, `vectorscope` for saturation and the skin
  tone line, `histogram` for the overall spread. Judge the numbers, not the thumbnail on your screen.
- `enhance_voice` before anything else in the audio chain. `add_sfx` for the 11 generated effects and 2 music beds;
  set `duck` on music so it drops under speech.
- `measure_loudness` and `loudness` to check levels. Exports are normalised to −14 LUFS by default, which is right
  for YouTube; turn it off with `normalizeAudio:false` only if you know why.

## Recipe: many files at once

`batch {paths, preset, outputDir, steps}` runs preset → voice enhance → silence cut → captions → export over a list
of files, with no decisions in it. Poll it with `batch_status`. Use it for a first pass over a folder of lectures,
then open the ones that matter and edit them properly. Do not use it for anything anyone will see unreviewed: it
makes no judgements, and it cannot tell a good take from a bad one.

## Looking at your own work

| Tool | What it answers |
|---|---|
| `view_frame {mode:'render'}` | What will the export look like at this moment? |
| `view_frame {mode:'source'}` | What is in the raw footage here (before grade, crop, captions)? |
| `view_sheet` | What happens across this stretch? Best way to scan an hour quickly. |
| `view_scope` | Is the exposure or the colour actually right? |
| `get_words` | Exactly when was each word said? |
| `qa_check` | What is wrong that I have not noticed? |
| `studio_overview` | What is on the timeline right now, with ids? |

`qa_check` finds cuts inside words, flash cuts, caption problems, overlapping graphics, soft zooms, leftover pauses,
level problems and unframed crops. Run it before every export, and fix what it finds — most issues come with the
`fix` op already written.

## Working as several agents

Pass `agent` on every call: `cut`, `zoom`, `subs`, `color`, `brand`, `mix`, `motion`, `qa`. Each gets its own cursor
and activity line in the editor, so the person can see who did what.

Split by responsibility, never by time range: **cutting first, alone**, because it moves every later time. Once the
cut is locked, zooms, captions, graphics, audio and colour can run in parallel. QA runs last, by itself.

Studio ships these as Claude Code sub-agents in `.claude/agents/`; they are plain Markdown prompts and work in any
client that can take a system prompt.

## When the user leaves a note on a frame

They can pin a note on a frame in the editor and send it to you. `review_notes` returns the notes waiting
(`status: 'sent'`), each with its time, the point and area drawn on the frame, the caption spoken there and a crop
of the drawing. Fix it, then `resolve_note {id, resolution}` with one short line saying what you changed, with
numbers ("moved the stat card from y 0.45 to 0.62, off the face"). The person then approves it or sends it back as
`reopened` — read the history before answering a reopened note, so you do not try the same fix twice.

## Prompts to copy

These are written for a person talking to an agent that has Studio connected.

> Create a project called "Lecture 3", import /path/to/class.mp4, clean the voice, cut the pauses, caption it with
> the lectureBar style, add a gentle zoom each time the board changes, mark the chapters, run the quality check and
> export to /path/to/out.mp4. Show me a rendered frame from each chapter before you export.

> From the project that is open, find the three strongest 30-second moments, make a 9:16 reel of each, reframe them
> on the speaker, kinetic captions, a counter on any number he says, a sound effect on the hook. Show me the first
> frame of each reel.

> Import /path/to/footage.mp4. It is S-Log3 — apply the Rec.709 LUT first, then grade it warm, and show me the
> waveform and the vectorscope at 0:10 so I can see what you did.

> Run the quality check and fix everything it finds, then tell me what you changed and what you decided to leave.

## When something is not available

Call `capabilities` and repeat what it says. In particular:

- **Automatic captions** need a Whisper engine. Without one, use `import_srt` or write the captions with
  `add_caption`. Do not invent a transcript.
- **Lottie animations** need the free Lottie engine: `npm run lottie:install`. Without it the overlay is drawn as a
  labelled box and the export says it was left out.
- **Remotion** is optional, is not MIT, and is **not** needed for graphics, captions, transitions, camera moves or
  picture-in-picture — all of those are drawn by the built-in renderer. Never tell someone to install it for those.
- The export job's `omitted` and `approximated` lists are the honest record of what the renderer could not do
  exactly. Pass them on to the person rather than quietly shipping.

More: [architecture](architecture.md) · [project format and every edit op](project-format.md) ·
[how rendering works](rendering.md) · [troubleshooting](troubleshooting.md).
