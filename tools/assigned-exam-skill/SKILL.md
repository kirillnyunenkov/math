---
name: assigned-exam
description: Prepare, upload and assign Kirill's own mock exams (пробники) for the exam trainer, and report what is assigned or waiting for a check. Use when Кирилл sends the source of a new пробник (PDF, Word, text, photos), asks to load a пробник into the catalog, asks to assign one to a student for a date and time, asks what is assigned or waiting for a check, asks to pause a running пробник or give a student extra time («поставь на паузу», «добавь 15 минут»), asks to attach a link to the solutions of a пробник, or sends old results to record in «Мои пробники».
---

# Assigned mock exams (пробники от преподавателя)

The trainer has a hidden catalog of Кирилл's own exams. He assigns one exam to one student for a date
and time; the student writes it inside a hard time window, photos of part 2 go to the site or the bot,
Кирилл checks part 2 in the panel. Design: `docs/superpowers/specs/2026-10-05-assigned-exams-design.md`.
Your job: turn his source into a correct `exam.json`, get it approved, give him the upload command, and
assign when he explicitly asks. Run every command from the repo root (`~/math`). Messages to Кирилл are in Russian.

## Hard rules

- The repository is public. Never put exam statements, answers, solutions or figures into the repo, a
  commit or `/tmp`. Work in `~/math-source/exams/<slug>/` (slug: `proba-<n>` or `YYYY-MM-DD-<name>`).
- Never print, log or paste `~/ege-teacher-link.txt`, a token or any secret. The tools read the file themselves.
- Never invent answers. Recompute every part 1 answer yourself (Python/sympy) and compare with the source.
- **Production writes are the owner's to run, unless he says otherwise in that request.** `tools/exam_api.mjs` targets
  production by default. By default you never run `upload`, `assign`, `delete`, `pause`, `link` or `history add|delete` against production:
  you give Кирилл the command in a bash block. If he writes "делай сам" (or similar) for a request, you may run the write with
  `--yes` yourself, but only after his explicit yes that names the exact data (student, dates, titles, scores). The permission
  covers that request only, never later ones. The read-only
  `exams`, `students` and `status` you may run for him. To test the tools, use only a local dev stack (`node tools/exam-dev-stack.mjs`), always with an explicit
  `--api http://127.0.0.1:8090/api --link-file <throwaway file>`.
- Assigning sends a Telegram message to the student. Run `--yes` (or give him the `--yes` command) only after
  his explicit yes that names the student, the exam (№ and title) and the time.
- Assign only after the trainer screens release has been deployed together with the updated server hooks (backend/README.md, "Rollout of the trainer screens"), and only if the photo routes are on the server (`curl -s -o /dev/null -w '%{http_code}\n' https://api.kirillnyun.space/api/ege/exams/x/photos` prints 403; 404 = not deployed). Until then the student cannot open the exam.
- Times are Moscow time. Default duration is 235 minutes.

## The usual request: a saved Школково variant (the owner sends this almost every time)

Кирилл builds a variant in the Школково constructor, saves the page (`Поставьте баллы своим ответам.html` + the
`…_files` folder in ~/Downloads) and writes something like «название "пробник №N", разборы пиши сам, у тренажёра
разборы идеальные — делай по такому же принципу, найди ту же задачу и замени числа». That sentence is the whole brief:
do not ask what he wants, do the steps below and show the preview. Ask only if the title is missing (default: «Пробник №N»
with the next free number from `exams`). Use the current full format (`full: true`, tasks 1–19, 12 + 7 tasks).

1. **Dump the page** (no repository files are written):
   `python3 tools/assigned-exam-skill/shkolkovo_extract.py "<page>.html" ~/math-source/exams/<slug>/` → `tasks.txt`
   (statement, the site's answer and solution, criteria of every task) and `src/` (statement drawings and graphs).
   Formulas in `tasks.txt` are ASCII-art alt text and can be wrong (fractions, roots, systems): render a picture to look
   at it (`/usr/bin/python3 tools/assigned-exam-skill/render_svg.py <svg> <png>`, then Read the PNG) before typesetting anything unclear.
   The site's answer and solution are claims, not truth: recompute (step 3 of the workflow). Its solutions have typos
   (one said "интервале (−3;5)" for (−3;6)); never copy a solution of the site, only use it to see the intended method.
   The pages are the site's copyright and Кирилл's private material: keep them in `~/math-source/`, never in the repo.
2. **Use the trainer's solutions for part 1.** For each task 1–12, find the matching prototype in the current bank
   (`img/bank19/t<n>/data.js` and `sol.js`). Use `protoList(n)` from `config.js` to match groups to task IDs.
   For a group whose first ID is `id`, read the statement and answer at `TASKDATA[n][id - 1]` and the solution at
   `SOLDATA[n][id]`. `tools/sol_show.mjs` reads `img/t<n>/`, which uses the old numbering and content.
   In the current bank, № 6 is equations, № 7 is calculations and transformations, № 8 is the derivative and its graph,
   № 9 is formula problems, № 10 is word problems, № 11 is graphs, and № 12 is extrema.
   Adapt the bank solution to the variant's numbers. For an identical statement, verify the answer matches and reuse the
   solution. If there is no matching prototype, write the solution yourself in the trainer's format (idea, one action per
   step, a table for motion/work/mixtures, a real typical mistake) and say so in the report.
   Keep the order: Идея → picture → steps → «Где ошибаются» (only if a mistake really exists; compute the wrong
   answer it leads to and check that it differs from the right one). Exam HTML has no classes: write plain `<p><b>Идея.</b>`, `<ol>`,
   `<table>` (no `table-wrapper`), `<p>$$…$$</p>` (no `math-display`). Part 2 (13–19): only the answer, no solution.
3. **Pictures.** Before drawing anything, **load the `solution-visuals` skill with the Skill tool and follow it** (which tasks get a picture
   and which do not, colours, labels, sizes, the checks) — the owner expects it on every exam. Statement drawings come from `src/` (render to PNG). Solution figures: overlay
   on the statement drawing (graphs, triangles), the bank's own tree/box helpers (`tools/figs/t5.py` `_tree`, `t3.py` BOX) for the rest.
   Work outside the repo: copy `~/math-source/exams/proba-1/mkfigs.py` / `build_exam.py` as the starting point of a new exam (they
   show how to overlay on a dvisvgm drawing: the page group is scaled ×2, grid origin and cell are read from the SVG's axis paths).
   Render with `render_svg.py` (headless Chrome, no extra installs), shrink with Pillow via `/usr/bin/python3` (the `python3` on PATH has no Pillow).
   `exam_build_lib.py` has `Exam.img / sol / short / long / write` so `build_exam.py` stays about content only. Look at every PNG you made.
   Do not draw over a statement figure when the picture contradicts the numbers; if it is merely not to scale (Школково triangles often
   are), overlay anyway and tell Кирилл.
4. **Checks before showing him anything:** `exam_check` clean; `exam_preview`, then open `preview.html` in headless Chrome
   (`--allow-file-access-from-files --virtual-time-budget=5000 --dump-dom`) and count `katex-error` (must be 0); look at screenshots of
   the tables and figures. Dark theme: exam text lives in `.tex`, so the trainer's `--img-filter: invert(.92) hue-rotate(180deg)` is applied
   to every `<img>`; drawings on a white background with black ink and ACCENT blue work (checked 07.10.2026), do not use other colours.
5. **Report to Кирилл** (short, Russian): the answer table (task · answer · matched the site), which solutions are copies / adapted /
   written anew, where a picture is not to scale, what was verified by computation. Then `open …/preview.html` and wait for «ок».

## Workflow

1. **Collect the source** into `~/math-source/exams/<slug>/` (`source.pdf|docx|md|jpg…`). Ask only for what
   is missing: the title (up to 120 characters, plain text), whether it is a full variant (`full: true` only for
   a full variant: ask), and the answers if the source has none.
2. **Typeset `exam.json`** next to the source (write it with Python `json.dump`, so escaping is right):
   ```json
   { "title": "Пробник 3", "full": false,
     "tasks": [ {"n": 1, "kind": "short", "max": 1, "cond": "<p>Найдите $2+3$.</p>"},
                {"n": 13, "kind": "long", "max": 2, "cond": "<p>Решите уравнение …</p>"} ],
     "key": { "1": {"a": "5", "sol": "<p>…</p>"}, "13": {"a": "<p>$x=\\pm1$</p>"} } }
   ```
   - `short` = part 1, 1 point. `a` is **plain text** as a student types it: only digits, a comma and a minus
     (`-1,5`; the answer field accepts nothing else, `exam_check` refuses any other character, so no fractions
     like `3/2`, no letters, no units), no tags. `sol` is required, in the approved format: «Идея» → numbered one-action steps → «Где
     ошибаются» (only if a typical mistake really exists) → the answer.
   - `long` = part 2, `max` from the criteria, `a` is HTML, no solution (it is not shown; do not add one).
   - A new full variant (`full: true`) has exactly 19 tasks. Tasks 1–12 are `short` (1 point each). Tasks 13–19 are
     `long`, with maxima 13:2, 14:3, 15:2, 16:2, 17:3, 18:4, 19:4, for 32 primary points in all.
     The trainer uses `SCALE_32` in `exam-history-core.js` (the same scale as `SEC_SCORE` in `index.html`).
     Use the primary score as the index into that scale when verifying a displayed test score, e.g. 11 → 64,
     12 → 70, 32 → 100. The trainer calculates the test score for a full variant. `exam_check` also accepts the
     legacy 20-task shape for existing exams. An exam with `full: false` can have any tasks.
   - Formulas: `$…$` inline, `$$…$$` display, LaTeX. A "less than" sign is `\lt`, never a bare `<` (a `<`
     followed by a letter is an error). A dollar sign in text goes only inside a formula: `$\$5$`.
   - HTML is an allowlist, nothing else passes. Tags: p br hr b i em strong u sup sub span div ul ol li table
     thead tbody tr th td blockquote pre code h3 h4 img. Attributes: only `img` src/width/height/alt and
     `th`/`td` colspan/rowspan/align. No links, forms, scripts, handlers, `style`, `class`, inline `<svg>` tags (an SVG figure goes only as an image, see below).
   - Raster figures only as `<img src="data:image/(png|jpeg|webp|gif);base64,…">`. Crop, shrink with Pillow to at most
     ~900 px wide, save as PNG/JPEG, then check the file size stays small (the validator rejects oversize files).
   - A vector figure is an SVG used as an image: `<img src="data:image/svg+xml;base64,…">`, the same way the
     trainer's own figures (`img/tN/gfx/*.svg`) are shown (dark theme inverts them automatically). Never an inline `<svg>` tag.
     Inside the SVG the gate refuses scripts, event handlers (`onload`…), `foreignObject`, animation, entities/DOCTYPE and any
     external reference (only `#id` and embedded png/jpeg/webp/gif are allowed); at most 400 000 characters. Export from
     Inkscape/matplotlib as plain SVG; if the gate complains, fix the file, do not strip the check. **The site shows an SVG at
     the size written on its root tag** (the `width`/`height` of the `<img>` are ignored), so the root `<svg>` must carry
     `width="300" height="200"` in px/pt (about 250-350 px wide for a figure beside text); the gate refuses an SVG without them.
     A plain W3C `<!DOCTYPE svg PUBLIC …>` line (matplotlib writes it) is fine; entities and other DOCTYPEs are not.
3. **Verify.** Recompute every part 1 answer independently. Show Кирилл a table: task · source answer · your
   answer · match. Resolve every mismatch with him before going on; never pick one silently.
4. **Check:** `node tools/exam_check.mjs ~/math-source/exams/<slug>/exam.json` until "Ошибок нет".
5. **Preview:** `node tools/exam_preview.mjs ~/math-source/exams/<slug>/exam.json` writes `preview.html` next to
   the file (it refuses to build while there are errors). Give him `open ~/math-source/exams/<slug>/preview.html`
   in a bash block. Wait for his «ок»; corrections mean repeating steps 3–5.
6. **Upload** (only after «ок»): give him this in a bash block, he runs it against production:
   `node tools/exam_api.mjs upload ~/math-source/exams/<slug>/exam.json`. It prints the catalog number
   («№N») and that students do not see the exam until it is assigned. `node tools/exam_api.mjs exams`
   lists the numbered catalog (same numbers as the panel). `exams` prints «(полный вариант)» after a full exam's title:
   that is only the tool's label (the panel shows a chip), the title students see is exactly the `title` of the file.
   There is no edit in place. To fix an uploaded exam that was **never assigned** (or whose assignment he cancelled in the panel
   before the start): `delete --exam <№ or title>` (add `--yes` after he confirms), then upload again. Deleting shifts the numbers of
   later exams: tell him. What deleting does to a result of a student who already wrote it is not documented: do not promise anything,
   check `backend/` first. So catch mistakes before assigning.
7. **Assign.** He can do it in the panel (tab «Пробники» → «Назначить пробник»), or ask you ("назначь Ивану
   пробник 3 на пятницу 18:00"). Resolve names with `students` and `exams` (read-only). You never run `assign`
   against production, not even without `--yes`: describe the plan yourself from that output (student, exam
   № and title, start in Moscow time, duration, "the student gets a Telegram message now and a reminder an hour
   before"). Ask for his explicit yes naming student, exam (№ and title) and time. After it, give him the command
   in a bash block for him to run against production (he sees the tool's own plan, then adds `--yes`):
   `node tools/exam_api.mjs assign --student "<name>" --exam <№> --at "YYYY-MM-DD HH:MM" [--minutes 235]`.
   Ambiguous student or exam: ask, do not guess.
8. **Status:** `node tools/exam_api.mjs status` answers "что назначено / ждёт проверки" (read-only, you may run it).
   Part 2 is checked in the panel: `teacher.html#/check/<assignment id>`; the bot sends that
   link when a student submits.

## During and after an exam: pause, link to the solutions

Both are production writes: give him the command in a bash block (or run it with `--yes` under the "делай сам" rule).
Without `--yes` each command prints its plan and writes nothing; read-only `students` / `exams` resolve names first.

- **Pause** (a one-off exception: a student had to stop in the middle, the connection dropped, etc.):
  `node tools/exam_api.mjs pause --student "<name>" --exam <№> [--at "YYYY-MM-DD HH:MM"] [--add <minutes>]`.
  From `--at` (Moscow time, default now; it may be in the past, back to the moment the student actually stopped, but not
  before they opened the exam and not in the future) the exam window stands still: the student sees no tasks and a
  «Возобновить» button. On resume the paused time is added back, plus `--add` extra minutes (whole number, 0-60).
  No Telegram message is sent, so tell him to warn the student himself. The plan line shows how many minutes the student
  will have after resuming: repeat it to him. Refused (nothing written) when the exam is not running now or the student
  has not opened it yet: there is nothing to pause, tell him so. A 400 means `--at` is outside the time the exam was open.
  404 from the server = the pause route is not deployed (backend/README.md, "Pausing a running exam").
- **Link to the solutions:** `node tools/exam_api.mjs link --exam <№> --url https://…` attaches a link (for example a
  video or a PDF with the разбор) to a catalog exam. It is shown only to Кирилл on the check page in the panel, never to
  students. Only a plain `https://` link up to 500 characters; a new link replaces the old one. A 400 from the server = the
  migration `1790800016_exam_solution_url.js` is not applied.

## Archive exams (results written before the trainer: «Мои пробники»)

Kirill sends a table or screenshot of old results (a Google sheet: tasks 1-20 down, exams across, with dates,
the primary score row and the test score row). Each exam becomes one entry on the student's page «Мои пробники».
Run `git pull` in `~/math` first (the `history` command must exist). Never put student data into files of the repo.

- **Cell meaning:** empty = the student did not solve it; `0` = solved, got 0; `-` = the task was not in the variant.
  The archive CLI still takes the legacy 20-slot layout. In old sheets with task 6 absent, use `-` in that slot.
  Legacy maxima by task: 1–13: 1; 14: 2; 15: 3; 16: 2; 17: 2; 18: 3; 19: 4; 20: 4.
- **Test score:** copy the recorded score from Kirill's sheet into `--test`. Check that the calculated primary total
  matches the primary score row of the sheet. Use `SCALE_32` when checking new full exams taken in the trainer.
- **Year:** sheets show only `dd.mm`. Infer the year from the order (dates run forward in time, the last one is in the past),
  say so, and get his yes on the years before writing. Default title if he gives none: «Вариант N» as in the sheet.
- **Student:** `node tools/exam_api.mjs students` (read-only). `--student` accepts a name or a part of it; an exact match wins.
  Two similar names: ask which one.
- **One exam:** `node tools/exam_api.mjs history add --student "<name>" --date YYYY-MM-DD --title "<title>" --scores "<20 values>" --test <0..100>`
  `--scores` is 20 comma-separated values for tasks 1..20, e.g. `1,1,,1,1,-,1,,,1,0,1,,,,2,,,,`. Without `--yes` the tool prints
  the check table (every task, `Первичный балл: N из M`, the test score as given) and writes nothing. Show him a compact table
  (title, date, primary, test) and ask for his yes naming the student. Then add `--yes`.
  `history list --student "<name>"` shows what is recorded (with row ids); `history delete --student "<name>" --id <id> --yes` removes one
  row (it checks that the id belongs to that student). Duplicate (same student, date and title) is refused.
- **Many exams in a row:** the server limits logins (HTTP 429, nothing is written). Leave about 8 seconds between commands
  (a small script that runs them one after another, run in the background, stops at the first failure and ends with `history list`).
  Dry-run (no `--yes`) of 8 exams also logs in 8 times: do the dry-run for one exam, or space them out too.
- **Rollout:** the page needs the server part of PR «Мои пробники» (collection `exam_history`): check
  `curl -s -o /dev/null -w '%{http_code}\n' https://api.kirillnyun.space/api/ege/exams/summary` prints 403 (404 = not deployed).
- **Check:** after writing, show the `history list` output; tell him to open «Пробники» in the trainer as that student.

## When something fails

- `exam_check` errors: fix the JSON, never loosen the validator.
- Upload answers 413: the Caddy body-limit step of `backend/README.md` was not applied on the server; tell Кирилл.
- Assign says "уже назначен": that exam is already given to that student; assignments can be moved or
  canceled in the panel before the start, or when it was missed (never opened and the window has passed).
