# OMA-CommanderRclone

Total Commander-style two-pane rclone remote transfer for Linux —
core only. Part of OneMoreApp (OMA).

Same structure as OMA Commander FTP v11 (Bufflo, 2026-12-23:
"이 구조 동일하게 commander rclone 만들수 잇나?"): top menu, log
window, two file panes (My folder | Remote), 3 site tabs, bookmark
window, right-click menu for most actions, back/forward/up/home
icons + mouse back/forward buttons, bottom long transfer window.
The remote side is an **rclone remote** (`gdrive:`, `nas:`, ...)
instead of FTP/SSH. Separate from OMA-SCP (explorer style) and
Commander FTP.

## What's new in v5

- **First setup in one click** (Bufflo: "최초에 리모트 찾아서
  북마크 등록하는거 한번에 되게"): the new
  **★ Find remotes & add bookmarks** button in the connection bar
  finds every rclone remote (`rclone listremotes`) and registers
  them all as bookmarks at once — no bookmark-window detour, no
  second confirm. Duplicates are skipped, the first remote is
  filled into the remote box, and nothing connects by itself;
  Connect is still your click. With no bookmarks yet, the log
  points at this button on startup (detect only). No remotes?
  It says to make one with `rclone config` first.
- **Compare folders** (Bufflo: "비교하는 기능"): the **Compare
  folders** button compares the My folder pane with the Remote
  pane, recursively, by relative path + size + modified time
  (within 2 s counts as same). The result shows same /
  only-in-My-folder / different / only-on-remote counts and
  sizes, with lists (first 100 each). Hidden files are included,
  empty folders are not compared, local symlinks are skipped and
  counted. Comparing uploads and deletes nothing.
- **Upload only different** (Bufflo: "다른것만 올리는 기능"):
  the compare result's **Upload only different (N · size)**
  button sends just the only-local + different files, keeping
  their subfolder paths, with the usual whole-batch + per-file
  progress and Cancel. Files only on the remote are never
  deleted.

## What's new in v4

- **Transfer percent/count no longer stuck at 0** (Bufflo:
  "rclone도 전송률 갯수 전부 0으로 나오는데?"). Root cause: the
  backend read rclone's stderr with `read_until(b'\r')`, but when
  stderr is a pipe rclone ends its `--stats` lines with `\n` only,
  so the read blocked until the process exited and no progress
  event arrived during the transfer. Both streams are now read
  incrementally and split on `\r` and `\n`, so each stats line
  updates percent, transferred/remaining size and count at once.
- The stats parser also tolerates log prefixes
  (`2026/12/23 14:39:00 NOTICE: Transferred: ...`), JSON-log
  wrappers, ANSI codes and thousands separators in file counts.
- On completion each item reconciles to its real pre-measured
  bytes/file count, so a missed stats line cannot leave it at 0.

## What's new in v3

- **Upload/download Cancel actually stops rclone** (Bufflo: "업로드
  취소가 안되네"). Root cause: the app managed `Arc<RemoteJobs>`
  but the cancel command asked Tauri for `State<RemoteJobs>`, so the
  cancel invoke could fail before signalling any process — and the
  frontend swallowed that error. The command now takes the managed
  Arc type and returns how many processes it signalled; the UI shows
  "Cancelling…", logs the count, and surfaces a cancel failure
  instead of hiding it.
- Each rclone child runs in its own process group. Cancel sends
  SIGTERM to the whole group immediately and SIGKILL after 1.5 s to
  any group still registered, so a stuck rclone (or a helper it
  spawned) cannot keep uploading. PIDs are unregistered as soon as
  a child exits, so the delayed KILL cannot hit a reused PID.
- Cancel also drops queued transfers in the same batch, marks rows
  "Cancelled" (not "Failed"), and a cancel clicked in the spawn /
  register race still terminates the new process.

## What's new in v2

- **Fixed `directory not found` / `download/download`** (Bufflo log):
  one double-click opened the folder twice (mousedown `detail=2`
  plus `dblclick`), joining the name again. Double-click now opens
  once, and a listing already in flight is not repeated
  (no more repeated "Loading list…" / duplicate lsjson errors).
- **Path normalization**: `gdrive:download`, `~/download`,
  `./download`, `download//sub`, `download/./sub`,
  `download/../x` all fold to the plain root-relative path in the
  path box, bookmarks and the backend spec.
- **Missing folder guidance**: lsjson "directory not found" is not
  retried; the log/toast names the missing `remote:path` and says
  clearing the folder box goes to the root, or use ↑/home.

## What's new in v1

- **rclone remote connection**: pick from `rclone listremotes`
  (↻ Remotes button fills the list) or type a remote name, then
  Connect. Nothing connects automatically. Test lists the remote
  root. No remote yet? Create one first with `rclone config` —
  this app stores no passwords/tokens; credentials stay in
  `rclone.conf`.
- **3 site tabs**: up to 3 remotes open at once, each tab keeps its
  own remote, folder, listing and back/forward history.
- **Bookmarks**: save remote + folder, separate bookmark window
  with search, click to connect in the current tab. "Import
  rclone remotes" adds every configured remote as a bookmark
  (preview + confirm).
- **Upload / download**: selected files and folders, F5 copy,
  F6 move (copy, then delete source after success), double-click
  folder to open, double-click file to transfer. Ctrl/Shift/
  checkbox multi-select in both panes, Ctrl+A, Esc, Tab switch,
  Insert select, Ctrl+U swap, F7 new folder, F8 delete, F2 refresh.
- **Progress, whole + per-file**: bottom transfer window shows ONE
  whole-transfer percent with total / transferred / remaining
  size+count, speed and ETA, plus one live row per selected
  file/folder (name, bar, %, bytes, status). Folder totals expand
  to real inner files (`rclone size`), and rclone `--progress`
  stats move bytes and completed-file count continuously, so a
  multi-GB file and a 360-file folder both advance in real time.
- **Parallel**: 1/2/4/8/12/16 items at once (default 4; each item
  is one rclone process with `--transfers 4` inside).
- **Skip done files** (default on): rclone skips files already
  identical at the destination, so re-running a transfer resumes
  at file level. Off = force re-transfer (`--ignore-times`).
  Note: rclone does not resume a single half-transferred file on
  most remotes; that file starts over, finished files are skipped.
- **Sort** by name / size / modified in both panes (click header,
  click again reverses, first Size click biggest first, folders
  first, per-pane sort saved).
- **Delete / overwrite**: preview + confirm first. Local delete
  goes to trash; remote delete (`purge`/`deletefile`) has no
  remote trash and says so.
- Pastel caramel cloud + two-pane icon (no face-like elements),
  caramel theme default, 10 themes, English default / Korean
  saved, name in title bar only, version in the bottom corner,
  studio json included.

## Build

```sh
./build-appimage.sh --install-deps --install
```

`--install-deps` also installs `rclone` (apt/pacman). Environment
baseline: Xubuntu 24.04 KDE X11 first, Arch in KVM next.

## Checks for Bufflo

1. ↻ Remotes shows your remotes; Connect lists the remote root.
2. Tabs: open 3 different remotes, switch back and forth.
3. Upload a big file: whole % and its file row move continuously.
4. Upload a folder with many files: remaining count falls file
   by file; per-file rows update independently in parallel.
5. Download back, bookmark save/import, delete preview.
6. Double-click a folder once: it opens once (no `download/download`);
   type a missing folder: one guidance message, no repeated loading.
7. Start a big upload and press Cancel: it shows "Cancelling…",
   the rclone process stops, and rows end as Cancelled.
8. ★ Find remotes & add bookmarks: every remote becomes a
   bookmark in one click; pressing again adds nothing.
9. Compare folders on a folder you uploaded before: same /
   only-local / different / only-remote counts look right, then
   Upload only different sends just those files (subfolder paths
   kept) and a second compare shows them as same.
