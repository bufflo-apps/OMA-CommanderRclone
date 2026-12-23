"use strict";
/* OMA-CommanderRclone v5 frontend.
   Same commander structure as Commander FTP v11 (two panes, 3 site
   tabs, bookmark window, right-click menu, back/mouse-back, bottom
   transfer window with whole-batch + per-file progress); the remote
   side is an rclone remote instead of FTP/SSH.
   Nothing connects automatically: Connect / bookmark click /
   transfer buttons start everything. Delete and overwrite preview
   + confirm. No passwords here: rclone.conf holds credentials. */

const THEMES = ["black", "dark-green", "navy", "dark-gray", "caramel",
  "light-gray", "slate", "beige-pink", "lavender", "clean-white"];
const CONCURRENCIES = [1, 2, 4, 8, 12, 16];

/* ---------- pure helpers (node-tested) ---------- */
function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/* v2: fold a typed/pasted remote path to root-relative form:
   "gdrive:download", "~/download", "./download", "download//sub",
   "download/./sub", "download/../x" -> "download", "download/sub",
   "x". Without this the remote name / "." got joined again and
   lsjson failed with "directory not found" (download/download). */
function normalizeRemotePath(path, remote) {
  let p = String(path || "").trim().replace(/\\/g, "/");
  const r = String(remote || "").trim().replace(/:+$/, "");
  if (r && p.startsWith(r + ":")) p = p.slice(r.length + 1);
  const parts = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === "." || seg === "~") continue;
    if (seg === "..") parts.pop(); else parts.push(seg);
  }
  return parts.join("/");
}
function remoteJoin(dir, name) {
  const d = normalizeRemotePath(dir);
  const n = normalizeRemotePath(name);
  return !n ? d : !d ? n : d + "/" + n;
}
function remoteParent(path) {
  const p = normalizeRemotePath(path);
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}
function localParent(path) {
  const p = String(path || "").replace(/\/+$/, "");
  if (!p || p === "/") return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
function baseName(path) {
  return String(path || "").replace(/\/+$/, "").split("/").pop() || "";
}
/* Parse a human size column ("1.2 MB", "123") back to bytes; 0 = unknown. */
function parseSize(s) {
  const m = String(s || "").trim().replace(/,/g, "")
    .match(/^([\d.]+)\s*([KMGT]I?B?|B)?$/i);
  if (!m) return 0;
  const unit = (m[2] || "").toUpperCase().replace("I", "");
  const mult = { "": 1, B: 1, K: 1024, KB: 1024, M: 1024 ** 2, MB: 1024 ** 2,
    G: 1024 ** 3, GB: 1024 ** 3, T: 1024 ** 4, TB: 1024 ** 4 };
  return Math.round(parseFloat(m[1]) * (mult[unit] || 1));
}
/* Exact byte count of a listing item (backend size_bytes, v4);
   falls back to parsing the size column. */
function itemBytes(item) {
  const exact = Number(item?.size_bytes);
  return Number.isFinite(exact) && exact > 0 ? exact : parseSize(item?.size);
}
/* Size column always with a unit (B/KB/MB/GB), never a bare number:
   remote listings arrive as raw bytes ("1234567"). */
function displaySize(item) {
  if (!item || item.is_dir) return "";
  const bytes = itemBytes(item);
  return bytes > 0 ? fmtBytes(bytes) : (item.size ? fmtBytes(parseSize(item.size)) : "0 B");
}
function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

/* v11: pane sorting. Click Name/Size/Modified header; click again
   reverses. Folders stay first (commander style) so navigation does
   not scatter; within folders/files the chosen key orders them.
   Size uses exact bytes (size_bytes), not the display string. */
function sortItems(items, key, dir) {
  const d = dir === -1 ? -1 : 1;
  const nameCmp = (a, b) => String(a.name || "").localeCompare(
    String(b.name || ""), undefined, { numeric: true, sensitivity: "base" });
  return [...items].sort((a, b) => {
    if (!!a.is_dir !== !!b.is_dir) return a.is_dir ? -1 : 1;
    let c = 0;
    if (key === "size") c = itemBytes(a) - itemBytes(b);
    else if (key === "modified") {
      const ta = Date.parse(a.modified || ""), tb = Date.parse(b.modified || "");
      c = Number.isFinite(ta) && Number.isFinite(tb) ? ta - tb
        : String(a.modified || "").localeCompare(String(b.modified || ""));
    } else c = nameCmp(a, b);
    return (c || nameCmp(a, b)) * d;
  });
}
/* v11: one row per selected file/folder in the transfer window.
   Percent is byte-based when the item size is known; a folder with
   unknown bytes falls back to completed inner-file count. */
function fileProgressPercent(totalBytes, doneBytes, totalCount, doneCount, unknown) {
  const tb = Math.max(0, Number(totalBytes) || 0);
  const db = Math.max(0, Number(doneBytes) || 0);
  const tc = Math.max(0, Math.trunc(Number(totalCount) || 0));
  const dc = Math.max(0, Math.trunc(Number(doneCount) || 0));
  if (tb > 0 && !unknown) return Math.min(100, Math.round(db / tb * 1000) / 10);
  if (tc > 0) return Math.min(100, Math.round(dc / tc * 100));
  return 0;
}
/* One aggregate progress for the whole transfer batch (active + queued),
   never a separate bar per file. Percent is byte-based when every item size
   is known; if folders make the byte total partial, count-based percent is
   the honest whole-batch figure. */
function transferSummary(totalBytes, totalCount, doneBytes, doneCount, unknownCount) {
  const tb = Math.max(0, Number(totalBytes) || 0);
  const tc = Math.max(0, Math.trunc(Number(totalCount) || 0));
  const db = Math.min(tb, Math.max(0, Number(doneBytes) || 0));
  const dc = Math.min(tc, Math.max(0, Math.trunc(Number(doneCount) || 0)));
  const unknown = Math.max(0, Math.trunc(Number(unknownCount) || 0));
  // v8: one decimal for byte percent, so a multi-GB file visibly
  // moves (12.3%) instead of sitting on whole numbers.
  const percent = tc === 0 ? 0
    : (tb > 0 && unknown === 0 ? Math.round(db / tb * 1000) / 10
      : Math.round(dc / tc * 100));
  return { totalBytes: tb, totalCount: tc, doneBytes: db, doneCount: dc,
    remainBytes: Math.max(0, tb - db), remainCount: Math.max(0, tc - dc),
    unknownCount: unknown, percent: Math.min(100, Math.max(0, percent)) };
}
/* Names that would be overwritten at the destination. */
function findConflicts(names, existingNames) {
  const existing = new Set(existingNames);
  return names.filter((n) => existing.has(n));
}
/* Merge imported bookmarks, skipping same remote/path. */
function mergeBookmarks(existing, imported) {
  const key = (b) => [b.remote || "", b.path || ""].join("|");
  const seen = new Set(existing.map(key));
  const added = [];
  for (const b of imported) {
    if (!b || !b.remote || seen.has(key(b))) continue;
    seen.add(key(b));
    added.push(b);
  }
  return { merged: existing.concat(added), added };
}
/* Multi-select (v4): plain click = one, Ctrl/Cmd or checkbox =
   toggle keeping the rest, Shift = range from the anchor,
   Ctrl+Shift = add the range. Works on the visible (filtered)
   names so files and folders mix freely in both panes. */
function nextSelection(names, selected, anchorName, index, mods) {
  const sel = new Set(selected);
  const name = names[index];
  if (name === undefined) return { selected: sel, anchor: anchorName };
  const anchorIdx = names.indexOf(anchorName);
  if (mods.shift && anchorIdx >= 0) {
    if (!mods.ctrl) sel.clear();
    const [a, b] = [Math.min(anchorIdx, index), Math.max(anchorIdx, index)];
    for (let k = a; k <= b; k++) sel.add(names[k]);
    return { selected: sel, anchor: anchorName };
  }
  if (mods.ctrl || mods.checkbox) {
    sel.has(name) ? sel.delete(name) : sel.add(name);
    return { selected: sel, anchor: name };
  }
  return { selected: new Set([name]), anchor: name };
}
function defaultRemotePath() { return ""; }
/* v5: files a compare sends up - only-local + different.
   Only-remote files are never in here (nothing gets deleted). */
function compareUploadItems(result) {
  if (!result) return [];
  return [...(result.only_local || []), ...(result.different || [])];
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { THEMES, CONCURRENCIES, escapeHtml, remoteJoin, remoteParent,
    localParent, baseName, parseSize, itemBytes, displaySize, fmtBytes, sortItems, fileProgressPercent, nextSelection, transferSummary, findConflicts, mergeBookmarks, defaultRemotePath, normalizeRemotePath, compareUploadItems };
}

/* ---------- i18n ---------- */
const STR = {
  en: {
    menuFile: "File", menuEdit: "Edit", menuTools: "Tools", menuHelp: "Help",
    theme: "Theme", connect: "Connect", test: "Test", disconnect: "Disconnect",
    bmSave: "★ Save bookmark", conc: "Parallel", bookmarks: "★ Bookmarks",
    bmImport: "Import rclone remotes", local: "My folder", remote: "Remote",
    go: "Go", filterPh: "Filter…", hidden: "Hidden", mkdir: "New folder",
    del: "Delete", name: "Name", size: "Size", modified: "Modified",
    upload: "Upload →", download: "← Download", cancel: "Cancel", cancelling: "Cancelling…", cancelRequested: (n) => `Cancelling upload/download — stopped ${n} rclone process(es).`, cancelFailed: (e) => `Cancel failed: ${e}`, stCancelled: "Cancelled",
    hostPh: "Remote (gdrive)", remoteLabel: "rclone remote", remotesBtn: "↻ Remotes", remotePathPh: "Remote folder (empty = root)",
    notConnected: "Not connected. Pick an rclone remote above and press Connect — nothing connects automatically. No remote yet? Make one with `rclone config` first.",
    noBookmarks: "No bookmarks yet. Connect once, then ★ Save bookmark.",
    items: (n, s) => `${n} items · ${s} selected`,
    connectedTo: (h) => `Connected: ${h}`,
    connecting: "Connecting…", listing: "Loading list…",
    needHost: "Enter the rclone remote first (e.g. gdrive).", needConnect: "Connect first.",
    selectLocal: "Select files in My folder first.",
    selectRemote: "Select files in Remote first.",
    overwriteTitle: "Overwrite?",
    overwriteBody: (list) => `These already exist at the destination and will be overwritten:<ul>${list}</ul>`,
    overwriteBtn: "Overwrite", cancelBtn: "Cancel", okBtn: "OK",
    deleteLocalTitle: "Move to trash?",
    deleteLocalBody: (list) => `These move to the trash (not permanently deleted):<ul>${list}</ul>`,
    deleteRemoteTitle: "Delete on remote?",
    deleteRemoteBody: (list) => `These are deleted on the rclone remote. There is no remote trash:<ul>${list}</ul>`,
    deleteBtn: "Delete", trashBtn: "Move to trash",
    mkdirTitle: "New folder", mkdirPh: "Folder name", createBtn: "Create",
    bmSaved: (n) => `Bookmark saved: ${n}`,
    bmDeleted: (n) => `Bookmark deleted: ${n}`,
    bmDeleteTitle: "Delete bookmark?",
    bmEditing: (n) => `Editing bookmark: ${n} — change it and press ★ Save bookmark.`,
    importTitle: "Import rclone remotes as bookmarks?",
    importBody: (list) => `These rclone remotes will be added as bookmarks:<ul>${list}</ul>`,
    importBtn: "Import", importNone: "No new rclone remotes to import.",
    importDone: (n) => `Imported ${n} bookmark(s).`,
    bmImportAll: "★ Find remotes & add bookmarks",
    importNoRemotes: "No rclone remotes found. Make one first with `rclone config`, then press this again.",
    importAllDone: (n, total) => n > 0
      ? `Found remotes and added ${n} bookmark(s) at once. ${total} bookmark(s) in all.`
      : `All remotes are already bookmarked (${total} in all).`,
    bmFirstHint: "First time? Press ★ Find remotes & add bookmarks above - every rclone remote becomes a bookmark in one click.",
    compareBtn: "Compare folders", comparing: "Comparing both folders (including subfolders)…",
    compareTitle: "Compare result",
    cmpSame: "Same", cmpOnlyLocal: "Only in My folder", cmpOnlyRemote: "Only on remote",
    cmpDifferent: "Different", cmpUpload: "To upload",
    uploadDifferentBtn: (n, size) => `Upload only different (${n} · ${size})`,
    uploadingDifferent: (n, c) => `Uploading only the ${n} different file(s), ${c} at a time…`,
    compareNone: "No differences. Both folders match.",
    compareNote: "Compared by relative path + size + modified time (2 s window), subfolders and hidden files included; empty folders are not compared. Uploading sends only-local + different files and never deletes files that are only on the remote.",
    cmpSkipped: (n) => `${n} local symlink/unreadable item(s) were skipped.`,
    reasonSize: "size differs", reasonModified: "modified time differs",
    moreItems: (n) => `… and ${n} more`,
    compareLog: (same, onlyLocal, onlyRemote, different) =>
      `Compare: same ${same} · only local ${onlyLocal} · only remote ${onlyRemote} · different ${different}`,
    uploading: (n, c) => `Uploading ${n} item(s), ${c} at a time…`,
    downloading: (n, c) => `Downloading ${n} item(s), ${c} at a time…`,
    progress: (d, t, name) => `${d} / ${t} — ${name}`,
    disconnected: "Disconnected.",
    about: "OMA-CommanderRclone v5 — Total Commander-style rclone remote transfer.\nSame structure as Commander FTP; remote side is an rclone remote.\nBookmarks, skip-done resume, up to 16 parallel items.\nNothing connects automatically. Delete and overwrite ask first.\nCredentials stay in rclone.conf; this app stores none.",
    shortcuts: "Total Commander style: Tab switch pane · Insert select · F5 copy · F6 move · F7 new folder · F8 delete · F2 refresh · Ctrl+U swap panes\nDouble-click folder: open · Double-click file: transfer · Ctrl/Shift+click: multi-select",
    quit: "Quit", selectAllLocal: "Select all (My folder)", selectAllRemote: "Select all (Remote)",
    clearSel: "Clear selection", refresh: "Refresh both panes",
    language: "한국어", aboutMenu: "About", shortcutsMenu: "Shortcuts",
    themeMenu: "Theme", hiddenMenu: "Show hidden files", resume: "Skip done files", closeBtn: "Close", fkCopy: "Copy", fkMove: "Move", fkHint: "Right-click for menu · Tab: switch pane · Insert: select · F5 copy · F6 move · F7 new folder · F8 delete", doneTitle: "Done ✓", failedTitle: "Failed", queued: (n) => `${n} queued`, moveTitle: "Move (copy, then delete source)?", moveBody: (list) => `Copied first; the source is deleted only after success:<ul>${list}</ul>`, moveBtn: "Move", logTitle: "Log", tlHost: "Remote", tlDest: "Destination", tlType: "Type", tlStatus: "Status", tlSource: "Source", tlEmpty: "No transfers yet", ctxUpload: "Upload", ctxDownload: "Download", ctxQueue: "Queue transfer", ctxSelectAll: "Select all", ctxRefresh: "Refresh", ctxClear: "Clear selection", ctxUp: "Up one folder", ctxHome: "Home", ctxSwap: "Swap panes", ctxConnect: "Connect", ctxDisconnect: "Disconnect", ctxBmSave: "★ Save bookmark", stQueued: "Queued", stRunning: "Running", stDone: "Done", stFailed: "Failed", bmWindow: "★ Bookmarks window", bmSearchPh: "Search bookmarks…", bmWindowHint: "Click a bookmark to connect it in the current site tab.", siteHint: "3 sites at once — each tab keeps its own connection", siteTab: (n) => `Site ${n}`, back: "Back", forward: "Forward", statTotal: "Total size / count", statCurrent: "Transferred size / count", statRemaining: "Remaining size / count", statValue: (bytes, count) => `${bytes} · ${count} item${count === 1 ? "" : "s"}`, speedLine: (speed, eta) => `Speed ${speed}${eta ? " · about " + eta + " left" : ""}`, bytesUnknown: (n) => `${n} item(s) could not be sized`, connectingTo: (h) => `Connecting to ${h}…`, connectSlow: (sec) => `Still connecting… ${sec}s (server is slow to answer)`, sortHint: "Click to sort · click again to reverse", fileProgress: "Per-file progress", stRetry: "Retrying", innerFiles: (d, t) => `${d}/${t} files`,
  },
  ko: {
    menuFile: "파일", menuEdit: "편집", menuTools: "도구", menuHelp: "도움말",
    theme: "테마", connect: "접속", test: "접속 테스트", disconnect: "접속 끊기",
    bmSave: "★ 북마크 저장", conc: "동시 전송", bookmarks: "★ 북마크",
    bmImport: "rclone remote 가져오기", local: "내 폴더", remote: "원격",
    go: "이동", filterPh: "거르기…", hidden: "숨김 파일", mkdir: "새 폴더",
    del: "삭제", name: "이름", size: "크기", modified: "수정한 날짜",
    upload: "올리기 →", download: "← 내리기", cancel: "취소", cancelling: "취소 중…", cancelRequested: (n) => `전송 취소 중 — rclone 프로세스 ${n}개에 종료 신호를 보냈어요.`, cancelFailed: (e) => `취소 실패: ${e}`, stCancelled: "취소됨",
    hostPh: "remote (gdrive)", remoteLabel: "rclone remote", remotesBtn: "↻ remote 목록", remotePathPh: "원격 폴더 (비우면 루트)",
    notConnected: "아직 접속 안 했어요. 위에 rclone remote를 고르고 접속 버튼을 누르세요. 자동으로 접속하지 않아요. remote가 없으면 `rclone config`로 먼저 만드세요.",
    noBookmarks: "북마크가 없어요. 한 번 접속한 뒤 ★ 북마크 저장을 누르세요.",
    items: (n, s) => `${n}개 · ${s}개 선택`,
    connectedTo: (h) => `접속됨: ${h}`,
    connecting: "접속 중…", listing: "목록 가져오는 중…",
    needHost: "rclone remote를 먼저 입력하세요 (예: gdrive).", needConnect: "먼저 접속하세요.",
    selectLocal: "내 폴더에서 파일을 먼저 고르세요.",
    selectRemote: "원격에서 파일을 먼저 고르세요.",
    overwriteTitle: "덮어쓸까요?",
    overwriteBody: (list) => `받는 쪽에 이미 있어 덮어쓰게 돼요:<ul>${list}</ul>`,
    overwriteBtn: "덮어쓰기", cancelBtn: "취소", okBtn: "확인",
    deleteLocalTitle: "휴지통으로 보낼까요?",
    deleteLocalBody: (list) => `휴지통으로 옮겨요 (바로 지우지 않아요):<ul>${list}</ul>`,
    deleteRemoteTitle: "원격에서 삭제할까요?",
    deleteRemoteBody: (list) => `rclone remote에서 바로 삭제돼요. 원격 휴지통은 없어요:<ul>${list}</ul>`,
    deleteBtn: "삭제", trashBtn: "휴지통으로",
    mkdirTitle: "새 폴더", mkdirPh: "폴더 이름", createBtn: "만들기",
    bmSaved: (n) => `북마크 저장했어요: ${n}`,
    bmDeleted: (n) => `북마크 삭제했어요: ${n}`,
    bmDeleteTitle: "북마크를 삭제할까요?",
    bmEditing: (n) => `북마크 수정 중: ${n} — 고치고 ★ 북마크 저장을 누르세요.`,
    importTitle: "rclone remote를 북마크로 가져올까요?",
    importBody: (list) => `이 rclone remote들을 북마크로 추가해요:<ul>${list}</ul>`,
    importBtn: "가져오기", importNone: "가져올 새 rclone remote가 없어요.",
    importDone: (n) => `북마크 ${n}개를 가져왔어요.`,
    bmImportAll: "★ remote 찾아 북마크 등록",
    importNoRemotes: "rclone remote가 없어요. `rclone config`로 먼저 만든 뒤 다시 눌러주세요.",
    importAllDone: (n, total) => n > 0
      ? `remote를 찾아 북마크 ${n}개를 한 번에 등록했어요. 전부 ${total}개예요.`
      : `remote가 전부 이미 북마크에 있어요 (전부 ${total}개).`,
    bmFirstHint: "처음이시면 위 ★ remote 찾아 북마크 등록을 누르세요. rclone remote 전부가 한 번에 북마크가 돼요.",
    compareBtn: "폴더 비교", comparing: "양쪽 폴더 비교 중 (하위 폴더 포함)…",
    compareTitle: "비교 결과",
    cmpSame: "같음", cmpOnlyLocal: "내 폴더에만 있음", cmpOnlyRemote: "원격에만 있음",
    cmpDifferent: "다름", cmpUpload: "올릴 것",
    uploadDifferentBtn: (n, size) => `다른 것만 올리기 (${n}개 · ${size})`,
    uploadingDifferent: (n, c) => `다른 파일 ${n}개만 올리는 중 (동시 ${c}개)…`,
    compareNone: "차이가 없어요. 양쪽 폴더가 같아요.",
    compareNote: "상대 경로 + 크기 + 수정 시간(2초 차이까지 같음)으로 비교해요. 하위 폴더와 숨김 파일 포함, 빈 폴더는 비교하지 않아요. 올리기는 내 폴더에만 있는 것과 다른 것만 보내고, 원격에만 있는 파일은 지우지 않아요.",
    cmpSkipped: (n) => `내 폴더 심볼릭 링크/못 읽은 항목 ${n}개는 건너뛰었어요.`,
    reasonSize: "크기 다름", reasonModified: "수정 시간 다름",
    moreItems: (n) => `… 외 ${n}개`,
    compareLog: (same, onlyLocal, onlyRemote, different) =>
      `비교: 같음 ${same}개 · 내 폴더만 ${onlyLocal}개 · 원격만 ${onlyRemote}개 · 다름 ${different}개`,
    uploading: (n, c) => `${n}개 올리는 중 (동시 ${c}개)…`,
    downloading: (n, c) => `${n}개 내리는 중 (동시 ${c}개)…`,
    progress: (d, t, name) => `${d} / ${t} — ${name}`,
    disconnected: "접속을 끊었어요.",
    about: "OMA-CommanderRclone v5 — Total Commander 방식 rclone remote 전송.\nCommander FTP와 같은 구조, 원격 쪽만 rclone remote예요.\n북마크, 끝난 파일 건너뛰기, 동시 최대 16개.\n자동 접속은 없어요. 삭제·덮어쓰기는 먼저 물어봐요.\n인증 정보는 rclone.conf에만 있고 이 앱은 저장하지 않아요.",
    shortcuts: "Total Commander 방식: Tab 창 전환 · Insert 선택 · F5 복사 · F6 이동 · F7 새 폴더 · F8 삭제 · F2 새로고침 · Ctrl+U 창 바꾸기\n폴더 더블클릭: 열기 · 파일 더블클릭: 전송 · Ctrl/Shift+클릭: 여러 개 선택",
    quit: "종료", selectAllLocal: "전부 선택 (내 폴더)", selectAllRemote: "전부 선택 (원격)",
    clearSel: "선택 해제", refresh: "양쪽 새로고침",
    language: "English", aboutMenu: "정보", shortcutsMenu: "단축키",
    themeMenu: "테마", hiddenMenu: "숨김 파일 보기", resume: "끝난 파일 건너뛰기", closeBtn: "닫기", fkCopy: "복사", fkMove: "이동", fkHint: "우클릭 메뉴 · Tab: 창 전환 · Insert: 선택 · F5 복사 · F6 이동 · F7 새 폴더 · F8 삭제", doneTitle: "완료 ✓", failedTitle: "실패", queued: (n) => `대기 ${n}개`, moveTitle: "이동할까요? (복사 후 원본 삭제)", moveBody: (list) => `먼저 복사하고, 성공한 뒤에만 원본을 지워요:<ul>${list}</ul>`, moveBtn: "이동", logTitle: "로그", tlHost: "remote", tlDest: "받는 곳", tlType: "종류", tlStatus: "상태", tlSource: "보내는 곳", tlEmpty: "아직 전송이 없어요", ctxUpload: "올리기", ctxDownload: "내리기", ctxQueue: "대기열에 넣기", ctxSelectAll: "전부 선택", ctxRefresh: "새로고침", ctxClear: "선택 해제", ctxUp: "위 폴더", ctxHome: "홈", ctxSwap: "창 바꾸기", ctxConnect: "접속", ctxDisconnect: "접속 끊기", ctxBmSave: "★ 북마크 저장", stQueued: "대기", stRunning: "전송 중", stDone: "완료", stFailed: "실패", bmWindow: "★ 북마크 창", bmSearchPh: "북마크 검색…", bmWindowHint: "북마크를 누르면 지금 사이트 탭에 접속해요.", siteHint: "사이트 3개 동시 접속 — 탭마다 접속이 따로예요", siteTab: (n) => `사이트 ${n}`, back: "이전", forward: "다음", statTotal: "전체 용량 / 개수", statCurrent: "현재 전송량 / 개수", statRemaining: "남은 용량 / 개수", statValue: (bytes, count) => `${bytes} · ${count}개`, speedLine: (speed, eta) => `속도 ${speed}${eta ? " · 약 " + eta + " 남음" : ""}`, bytesUnknown: (n) => `${n}개는 용량을 확인하지 못했어요`, connectingTo: (h) => `${h} 접속 중…`, connectSlow: (sec) => `아직 접속 중… ${sec}초 (서버 응답이 늦어요)`, sortHint: "눌러서 정렬 · 다시 누르면 반대 순서", fileProgress: "파일별 진행상황", stRetry: "다시 시도 중", innerFiles: (d, t) => `${d}/${t}개 파일`,
  },
};

/* ---------- app (browser only) ---------- */
if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args || {});
  let settings = { theme: "caramel", lang: "en", localPath: "", showHidden: false,
    concurrency: 4, resume: true,
    localSort: { key: "name", dir: 1 }, remoteSort: { key: "name", dir: 1 } };
  let localItems = [], remoteItems = [];
  let localSel = new Set(), remoteSel = new Set();
  let activePane = "local"; let jobQueue = []; let jobRunning = false;
  let localAnchor = null, remoteAnchor = null; // anchor item name
  let connected = false, bmEdit = null; // {kind, index}
  // v2: back/forward history per pane; remote history lives per site tab
  let localHist = [], localHistIdx = -1;
  let remoteHist = [], remoteHistIdx = -1;
  let navigating = false; // true while back/forward moves (don't push history)
  let connecting = false;
  let remoteLoading = null; // v2: one listing at a time, no repeat loads
  let lastOpen = { key: "", at: 0 }; // v2: mousedown detail=2 + dblclick dedupe
  // v2: 3 site tabs, each keeps its own connection form + remote state.
  // Globals above mirror the active tab; save/load on tab switch.
  const blankSite = () => ({ host: "", remotePath: "", remoteItems: [], remoteSel: new Set(),
    connected: false, remoteState: "", remoteHist: [], remoteHistIdx: -1 });
  let sites = [blankSite(), blankSite(), blankSite()];
  let activeSite = 0;
  let bookmarks = { rclone: [] };
  let currentJob = null;
  let cancelRequested = false; // v3: current + queued jobs stop together

  const t = (k, ...a) => {
    const v = (STR[settings.lang] || STR.en)[k] ?? STR.en[k] ?? k;
    return typeof v === "function" ? v(...a) : v;
  };
  function log(msg) {
    const el = $("log");
    const lines = (el.textContent + String(msg) + "\n").split("\n").slice(-120);
    el.textContent = lines.join("\n");
    el.scrollTop = el.scrollHeight;
  }
  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg; el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }
  function saveSettings() { invoke("save_settings", { settings }).catch(() => {}); }

  /* modal: buttons = [{label, primary, danger, value}], resolves value (null = dismiss) */
  function modal(title, bodyHtml, buttons, inputPh) {
    return new Promise((resolve) => {
      $("modal-title").textContent = title;
      $("modal-body").innerHTML = bodyHtml +
        (inputPh ? `<input id="modal-input" placeholder="${escapeHtml(inputPh)}">` : "");
      const btns = $("modal-btns"); btns.innerHTML = "";
      const done = (v) => { $("modal").classList.add("hidden"); resolve(v); };
      for (const b of buttons) {
        const btn = document.createElement("button");
        btn.textContent = b.label;
        if (b.primary) btn.className = "primary";
        if (b.danger) btn.className = "danger";
        btn.onclick = () => done(inputPh && b.value !== null
          ? $("modal-input").value.trim() : b.value);
        btns.appendChild(btn);
      }
      $("modal").classList.remove("hidden");
      const input = $("modal-input");
      if (input) { input.focus(); input.onkeydown = (e) => {
        if (e.key === "Enter") btns.querySelector(".primary")?.click();
        if (e.key === "Escape") done(null);
      }; }
      $("modal").onclick = (e) => { if (e.target === $("modal")) done(null); };
    });
  }
  const confirmModal = (title, body, okLabel, danger) =>
    modal(title, body, [{ label: t("cancelBtn"), value: null },
      { label: okLabel, value: true, primary: !danger, danger }])
      .then((v) => v === true);
  const listHtml = (names) =>
    names.map((n) => `<li>${escapeHtml(n)}</li>`).join("");

  /* ---------- connection form ---------- */
  const conn = () => ({ remote: $("host").value.trim().replace(/:+$/, "") });
  /* Fill the remote datalist from `rclone listremotes`.
     Only on the Remotes button / import: nothing runs at startup. */
  async function loadRemotes() {
    try {
      const remotes = await invoke("rclone_remotes") || [];
      $("remotes-list").innerHTML = remotes.map((r) =>
        `<option value="${escapeHtml(r)}">`).join("");
      log(`rclone remote ${remotes.length}: ${remotes.join(", ") || "-"}`);
      return remotes;
    } catch (e) { log(e); return []; }
  }

  /* ---------- bookmarks ---------- */
  async function loadBookmarks() {
    for (const kind of ["rclone"]) {
      try { bookmarks[kind] = await invoke("conn_bookmarks_load", { kind }) || []; }
      catch (e) { bookmarks[kind] = []; }
    }
    renderBookmarks();
  }
  function renderBookmarks() {
    const list = $("bm-list"); list.innerHTML = "";
    let any = false;
    const q = ($("bm-search")?.value || "").toLowerCase();
    for (const kind of ["rclone"]) {
      bookmarks[kind].forEach((b, i) => {
        if (q && !`${b.name || ""} ${b.remote || ""} ${b.path || ""}`.toLowerCase().includes(q)) return;
        any = true;
        const chip = document.createElement("span"); chip.className = "bm-chip";
        const label = `☁ ${b.name || b.remote}`;
        chip.innerHTML =
          `<button class="bm-go" title="${escapeHtml((b.remote || "") + ":" + (b.path || ""))}">${escapeHtml(label)}</button>` +
          `<button class="bm-edit" title="Edit">✎</button>` +
          `<button class="bm-del" title="Delete">✕</button>`;
        chip.querySelector(".bm-go").onclick = () => { $("bm-window").classList.add("hidden"); fillBookmark(kind, b); connect(); };
        chip.querySelector(".bm-edit").onclick = () => {
          fillBookmark(kind, b); bmEdit = { kind, index: i };
          log(t("bmEditing", b.name || b.remote));
        };
        chip.querySelector(".bm-del").onclick = async () => {
          if (!await confirmModal(t("bmDeleteTitle"),
            `<p>${escapeHtml(b.name || b.remote)}</p>`, t("deleteBtn"), true)) return;
          bookmarks[kind].splice(i, 1); bmEdit = null;
          try {
            await invoke("conn_bookmarks_save", { kind, items: bookmarks[kind] });
            log(t("bmDeleted", b.name || b.remote)); renderBookmarks();
          } catch (e) { log(e); }
        };
        list.appendChild(chip);
      });
    }
    if (!any) list.innerHTML = `<span class="bm-empty">${escapeHtml(t("noBookmarks"))}</span>`;
  }
  function fillBookmark(kind, b) {
    $("host").value = b.remote || "";
    $("remote-path").value = normalizeRemotePath(b.path || "", b.remote || "");
  }
  async function saveBookmark() {
    const c = conn();
    if (!c.remote) { log(t("needHost")); toast(t("needHost")); return; }
    const kind = "rclone";
    const path = normalizeRemotePath($("remote-path").value, c.remote);
    $("remote-path").value = path;
    const bm = { name: path ? `${c.remote}:${path}` : c.remote,
      remote: c.remote, path };
    if (bmEdit && bmEdit.kind === kind && bmEdit.index < bookmarks[kind].length) {
      bm.name = bookmarks[kind][bmEdit.index].name || bm.name;
      bookmarks[kind][bmEdit.index] = bm;
    } else {
      bookmarks[kind].push(bm);
    }
    bmEdit = null;
    try {
      await invoke("conn_bookmarks_save", { kind, items: bookmarks[kind] });
      log(t("bmSaved", bm.name)); renderBookmarks();
    } catch (e) { log(e); }
  }
  /* v5 (Bufflo: "최초에 리모트 찾아서 북마크 등록하는거 한번에
     되게"): one click finds every rclone remote and registers
     them all as bookmarks - no bookmark-window detour, no second
     confirm. Duplicates are skipped; nothing connects by itself.
     The first found remote is filled into the remote box (not
     connected) so Connect is the only next step. */
  async function importRemotes() {
    const remotes = await loadRemotes();
    if (!remotes.length) { log(t("importNoRemotes")); toast(t("importNoRemotes")); return; }
    const imported = remotes.map((r) => ({ name: r, remote: r, path: "" }));
    const { merged, added } = mergeBookmarks(bookmarks.rclone, imported);
    bookmarks.rclone = merged;
    try {
      await invoke("conn_bookmarks_save", { kind: "rclone", items: merged });
    } catch (e) { log(e); toast(String(e)); return; }
    if (!$("host").value.trim()) $("host").value = remotes[0];
    const msg = t("importAllDone", added.length, merged.length);
    log(msg); toast(msg); renderBookmarks();
  }

  function showCtxMenu(which, x, y) {
    const menu = $("ctxmenu");
    const items = [
      [`← ${t("back")}`, () => goBack(which)],
      [`→ ${t("forward")}`, () => goForward(which)],
      [`↑ ${t("ctxUp")}`, () => goUp(which)],
      [`⌂ ${t("ctxHome")}`, () => goHome(which)],
      null,
      [which === "local" ? t("ctxUpload") : t("ctxDownload"),
        () => which === "local" ? upload() : download()],
      [t("ctxQueue"), () => which === "local" ? upload() : download()],
      null,
      [t("ctxSelectAll"), () => {
        const all = (which === "local" ? localItems : remoteItems).map((i) => i.name);
        if (which === "local") localSel = new Set(all); else remoteSel = new Set(all);
        renderPane(which);
      }],
      [t("ctxClear"), () => {
        if (which === "local") localSel.clear(); else remoteSel.clear();
        renderPane(which);
      }],
      [t("ctxRefresh"), () => which === "local" ? refreshLocal() : refreshRemote()],
      null,
      [t("mkdir"), () => mkdir(which)],
      [t("del"), () => which === "local" ? deleteLocal() : deleteRemote()],
      null,
      [t("compareBtn"), () => comparePanes()],
      [t("bmWindow"), () => openBmWindow()],
      [which === "remote" && connected ? t("ctxDisconnect") : t("ctxConnect"),
        () => which === "remote" && connected ? disconnect() : connect()],
    ];
    menu.innerHTML = "";
    items.forEach((it) => {
      if (!it) { const d = document.createElement("div"); d.className = "ctx-sep"; menu.appendChild(d); return; }
      const b = document.createElement("button");
      b.textContent = it[0];
      b.onclick = () => { menu.classList.add("hidden"); it[1](); };
      menu.appendChild(b);
    });
    menu.classList.remove("hidden");
    menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 6)) + "px";
  }
  /* ---------- panes ---------- */
  function rowHtml(item, sel) {
    const icon = item.is_dir ? "📁" : "📄";
    return `<input type="checkbox" ${sel ? "checked" : ""} tabindex="-1">` +
      `<span class="fname">${icon} ${escapeHtml(item.name)}</span>` +
      `<span class="fsize">${escapeHtml(displaySize(item))}</span>` +
      `<span class="fdate">${escapeHtml(item.modified || "")}</span>`;
  }

  function renderSortHeads() {
    document.querySelectorAll("[data-sort-pane]").forEach((btn) => {
      const sort = settings[btn.dataset.sortPane + "Sort"] || { key: "name", dir: 1 };
      const active = sort.key === btn.dataset.sortKey;
      btn.textContent = t(btn.dataset.sortKey === "modified" ? "modified" : btn.dataset.sortKey)
        + (active ? (sort.dir === 1 ? " ▲" : " ▼") : "");
      btn.title = t("sortHint");
      btn.classList.toggle("sort-active", active);
    });
  }
  function toggleSort(which, key) {
    const cur = settings[which + "Sort"] || { key: "name", dir: 1 };
    // First Size click: biggest first (the usual reason to sort by
    // size); first Name/Modified click: ascending. Again: reverse.
    settings[which + "Sort"] = cur.key === key
      ? { key, dir: cur.dir === 1 ? -1 : 1 }
      : { key, dir: key === "size" ? -1 : 1 };
    saveSettings();
    setActivePane(which);
    renderPane(which);
  }
  function renderPane(which) {
    const isLocal = which === "local";
    const items = isLocal ? localItems : remoteItems;
    const sel = isLocal ? localSel : remoteSel;
    const filter = ($(which + "-filter").value || "").toLowerCase();
    const el = $(which + "-list"); el.innerHTML = "";
    if (!isLocal && !connected) {
      el.innerHTML = `<div class="empty-note">${escapeHtml(t("notConnected"))}</div>`;
    }
    const sort = settings[which + "Sort"] || { key: "name", dir: 1 };
    const visible = sortItems(items.filter((item) =>
      !filter || item.name.toLowerCase().includes(filter)), sort.key, sort.dir);
    renderSortHeads();
    visible.forEach((item, i) => {
      const row = document.createElement("div");
      row.className = "file-row" + (sel.has(item.name) ? " sel" : "");
      row.innerHTML = rowHtml(item, sel.has(item.name));
      row.onmousedown = (e) => {
        if (e.button !== 0) return;
        // v6: the first click re-renders the pane (selectRow), which
        // replaces this row element, so the browser never delivers
        // dblclick to it - remote folders would not open. The second
        // mousedown carries detail===2; open from here instead.
        if (e.detail === 2 && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
            e.target.type !== "checkbox") {
          e.preventDefault();
          setActivePane(which);
          openItem(which, item);
          return;
        }
        // Keep Ctrl/Shift clicks from starting a text selection,
        // and stop the checkbox from toggling a second time.
        if (e.ctrlKey || e.metaKey || e.shiftKey ||
            e.target.type === "checkbox") e.preventDefault();
        setActivePane(which);
        selectRow(which, visible, i, e);
      };
      // No ondblclick: mousedown detail===2 above already opens.
      // Both firing joined the folder twice (download/download).
      row.oncontextmenu = (e) => { e.preventDefault(); setActivePane(which);
        if (!(which === "local" ? localSel : remoteSel).has(item.name))
          selectRow(which, visible, i, e);
        showCtxMenu(which, e.clientX, e.clientY); };
      el.appendChild(row);
    });
    $(which + "-status").textContent = t("items", items.length, sel.size);
  }
  function selectRow(which, visible, i, e) {
    const sel = which === "local" ? localSel : remoteSel;
    const anchor = which === "local" ? localAnchor : remoteAnchor;
    const next = nextSelection(visible.map((x) => x.name), sel, anchor, i, {
      ctrl: !!(e.ctrlKey || e.metaKey), shift: !!e.shiftKey,
      checkbox: e.target?.type === "checkbox" });
    if (which === "local") { localSel = next.selected; localAnchor = next.anchor; }
    else { remoteSel = next.selected; remoteAnchor = next.anchor; }
    renderPane(which);
  }
  function openItem(which, item) {
    // v2: one physical double-click must open once, not join twice.
    const key = which + "|" + (which === "local" ? $("local-path").value
      : $("remote-path").value) + "|" + item.name;
    const now = Date.now();
    if (lastOpen.key === key && now - lastOpen.at < 800) return;
    lastOpen = { key, at: now };
    if (item.is_dir) {
      if (which === "local") { $("local-path").value = item.path; refreshLocal(); }
      else {
        if (remoteLoading) return; // a listing is already on its way
        const prev = normalizeRemotePath($("remote-path").value, conn().remote);
        $("remote-path").value = remoteJoin(prev, item.name);
        refreshRemote().then((ok) => {
          if (!ok) $("remote-path").value = prev;
        });
      }
    } else if (which === "local") {
      if (!localSel.has(item.name)) localSel = new Set([item.name]);
      renderPane("local"); upload();
    } else {
      if (!remoteSel.has(item.name)) remoteSel = new Set([item.name]);
      renderPane("remote"); download();
    }
  }

  async function refreshLocal() {
    const path = $("local-path").value.trim() || "~";
    try {
      localItems = await invoke("local_list", { path, showHidden: settings.showHidden });
      if (!navigating && localHist[localHistIdx] !== path) {
        localHist = localHist.slice(0, localHistIdx + 1); localHist.push(path);
        localHistIdx = localHist.length - 1;
      }
      localSel.clear(); localAnchor = null; updateNav();
      settings.localPath = path; saveSettings();
      renderPane("local");
    } catch (e) { log(e); }
  }
  function refreshRemote() {
    if (!connected) { renderPane("remote"); return Promise.resolve(false); }
    if (remoteLoading) return remoteLoading; // v2: no repeated Loading list…
    remoteLoading = (async () => {
    log(t("listing"));
    try {
      const rp = normalizeRemotePath($("remote-path").value, conn().remote)
        || defaultRemotePath();
      $("remote-path").value = rp;
      remoteItems = await invoke("rclone_list", { ...conn(), path: rp });
      if (!navigating && remoteHist[remoteHistIdx] !== rp) {
        remoteHist = remoteHist.slice(0, remoteHistIdx + 1); remoteHist.push(rp);
        remoteHistIdx = remoteHist.length - 1;
      }
      remoteSel.clear(); remoteAnchor = null; updateNav();
      renderPane("remote");
      log(`${conn().remote}:${rp} — ${remoteItems.length}`);
      return true;
    } catch (e) { log(e); toast(String(e)); return false; }
    finally { remoteLoading = null; }
    })();
    return remoteLoading;
  }

  async function connect() {
    if (connecting) return;
    const c = conn();
    if (!c.remote) { log(t("needHost")); toast(t("needHost")); return; }
    connecting = true; $("connect-btn").disabled = true;
    const started = Date.now();
    log(t("connectingTo", c.remote + ":"));
    const slow = setInterval(() =>
      log(t("connectSlow", Math.round((Date.now() - started) / 1000))), 5000);
    try {
      const rp = normalizeRemotePath($("remote-path").value, c.remote)
        || defaultRemotePath();
      $("remote-path").value = rp;
      remoteItems = await invoke("rclone_list", { ...c, path: rp });
      connected = true; remoteSel.clear();
      if (remoteHist[remoteHistIdx] !== rp) {
        remoteHist = remoteHist.slice(0, remoteHistIdx + 1); remoteHist.push(rp);
        remoteHistIdx = remoteHist.length - 1;
      }
      updateNav();
      $("remote-state").textContent = t("connectedTo", c.remote + ":");
      renderPane("remote"); renderSiteTabs();
      log(t("connectedTo", c.remote + ":") + ` — ${remoteItems.length} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    } catch (e) { connected = false; log(e); toast(String(e)); renderPane("remote"); renderSiteTabs(); }
    finally { clearInterval(slow); connecting = false; $("connect-btn").disabled = false; }
  }
  function disconnect() {
    connected = false; remoteItems = []; remoteSel.clear();
    $("remote-state").textContent = "";
    renderPane("remote"); renderSiteTabs(); log(t("disconnected"));
  }

  /* ---------- v2: site tabs / navigation / bookmark window ---------- */
  function saveSite() {
    sites[activeSite] = { host: $("host").value,
      remotePath: $("remote-path").value,
      remoteItems, remoteSel, connected,
      remoteState: $("remote-state").textContent, remoteHist, remoteHistIdx };
  }
  function loadSite(i) {
    const st = sites[i];
    $("host").value = st.host;
    $("remote-path").value = st.remotePath;
    remoteItems = st.remoteItems; remoteSel = st.remoteSel;
    connected = st.connected; remoteHist = st.remoteHist; remoteHistIdx = st.remoteHistIdx;
    $("remote-state").textContent = st.remoteState;
    renderPane("remote"); updateNav(); renderSiteTabs();
  }
  function renderSiteTabs() {
    const bar = $("site-tabs"); if (!bar) return;
    saveSite();
    bar.innerHTML = "";
    sites.forEach((st, i) => {
      const b = document.createElement("button");
      b.className = "site-tab" + (i === activeSite ? " active" : "");
      b.setAttribute("role", "tab");
      const label = st.host ? `${st.host}:` : t("siteTab", i + 1);
      b.innerHTML = `${st.connected ? '<span class="dot">●</span> ' : ""}${escapeHtml(label)}`;
      b.title = label;
      b.onclick = () => { if (i === activeSite) return; saveSite(); activeSite = i; loadSite(i); };
      bar.appendChild(b);
    });
  }
  function updateNav() {
    const set = (id, off) => { const el = $(id); if (el) el.disabled = !!off; };
    set("local-back", localHistIdx <= 0);
    set("local-forward", localHistIdx >= localHist.length - 1);
    set("remote-back", remoteHistIdx <= 0);
    set("remote-forward", remoteHistIdx >= remoteHist.length - 1);
  }
  async function goBack(which) {
    if (which === "local") {
      if (localHistIdx <= 0) return;
      localHistIdx--; navigating = true;
      $("local-path").value = localHist[localHistIdx];
      await refreshLocal(); navigating = false; updateNav();
    } else {
      if (remoteHistIdx <= 0) return;
      remoteHistIdx--; navigating = true;
      $("remote-path").value = remoteHist[remoteHistIdx];
      await refreshRemote(); navigating = false; updateNav();
    }
  }
  async function goForward(which) {
    if (which === "local") {
      if (localHistIdx >= localHist.length - 1) return;
      localHistIdx++; navigating = true;
      $("local-path").value = localHist[localHistIdx];
      await refreshLocal(); navigating = false; updateNav();
    } else {
      if (remoteHistIdx >= remoteHist.length - 1) return;
      remoteHistIdx++; navigating = true;
      $("remote-path").value = remoteHist[remoteHistIdx];
      await refreshRemote(); navigating = false; updateNav();
    }
  }
  function goUp(which) {
    if (which === "local") {
      $("local-path").value = localParent($("local-path").value.trim() || "/");
      refreshLocal();
    } else {
      $("remote-path").value = remoteParent($("remote-path").value);
      if (connected) refreshRemote();
    }
  }
  async function goHome(which) {
    if (which === "local") {
      $("local-path").value = await invoke("home").catch(() => "~");
      refreshLocal();
    } else {
      $("remote-path").value = defaultRemotePath();
      if (connected) refreshRemote();
    }
  }
  function openBmWindow() {
    renderBookmarks();
    $("bm-window").classList.remove("hidden");
    $("bm-search").focus();
  }

  /* ---------- transfers: one whole-batch progress (v3) ----------
     The bottom window shows ONE percent for the whole transfer batch
     (the running job plus anything queued behind it), not one bar per
     file: total size/count, transferred size/count, remaining
     size/count. v8: backend also sends in-flight byte events
     (kind:"bytes", destination size polled while transferring), so
     one big file advances the percent continuously instead of
     jumping 0% -> 100% when it finishes. */
  let transferBatch = null;   // {totalBytes,totalCount,doneBytes,doneCount,unknownCount,started,timer}
  let activeTransfer = null;  // running job slice of the batch
  let allFileStates = [];     // v11: one progress row per selected file/folder
  function batchSummary() {
    const b = transferBatch || {};
    return transferSummary(b.totalBytes, b.totalCount, b.doneBytes,
      b.doneCount, b.unknownCount);
  }
  function renderTransferStats() {
    const sum = batchSummary();
    const setStat = (id, bytes, count) => {
      const el = $(id); if (el) el.textContent = t("statValue", fmtBytes(bytes), count);
    };
    setStat("progress-total", sum.totalBytes, sum.totalCount);
    setStat("progress-current", sum.doneBytes, sum.doneCount);
    setStat("progress-remaining", sum.remainBytes, sum.remainCount);
    const pct = $("progress-percent");
    if (pct) pct.textContent = `${Number.isInteger(sum.percent) ? sum.percent : sum.percent.toFixed(1)}%`;
    const fill = $("progress-fill");
    if (fill) fill.style.width = `${sum.percent}%`;
    const el = $("progress-bytes");
    if (el) {
      if (!transferBatch) { el.textContent = ""; return; }
      const sec = Math.max(0.1, (Date.now() - transferBatch.started) / 1000);
      const speed = sum.doneBytes / sec;
      const eta = speed > 0 && sum.remainBytes > 0
        ? (sum.remainBytes / speed >= 60
          ? `${Math.ceil(sum.remainBytes / speed / 60)}m`
          : `${Math.ceil(sum.remainBytes / speed)}s`) : "";
      const parts = [t("speedLine", `${fmtBytes(speed)}/s`, eta)];
      if (sum.unknownCount > 0) parts.push(t("bytesUnknown", sum.unknownCount));
      el.textContent = parts.join(" · ");
    }
  }
  function updateQueueText() {
    const el = $("progress-queue");
    if (el) el.textContent = jobQueue.length ? t("queued", jobQueue.length) : "";
  }

  /* v11: per-file progress list. Not hard: the backend already
     tracked bytes/files per selected item for the whole-batch bar;
     it now also sends itemIndex + that item's own bytes/files and
     running/done/failed, so each selected file (a folder = one row
     with its inner file count) gets its own live row under the
     whole-transfer percent. Parallel items update independently. */
  function renderFileRow(st) {
    if (!st.rowEl) return;
    const pct = st.status === "done" ? 100
      : fileProgressPercent(st.totalBytes, st.doneBytes, st.totalCount, st.doneCount, st.unknown);
    const pctText = `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
    const statusText = st.status === "done" ? t("stDone")
      : st.status === "cancelled" ? t("stCancelled")
      : st.status === "failed" ? t("stFailed")
      : st.status === "retrying" ? t("stRetry")
      : st.status === "running" ? t("stRunning") : t("stQueued");
    const countText = st.totalCount > 1 || st.isDir
      ? ` · ${t("innerFiles", Math.min(st.doneCount, st.totalCount), st.totalCount)}` : "";
    st.rowEl.className = "file-progress-row st-" + st.status;
    st.rowEl.innerHTML =
      `<span class="fp-name" title="${escapeHtml(st.name)}">${st.isDir ? "📁" : "📄"} ${escapeHtml(st.name)}</span>` +
      `<span class="fp-bar"><span class="fp-fill" style="width:${pct}%"></span></span>` +
      `<span class="fp-pct">${pctText}</span>` +
      `<span class="fp-bytes">${fmtBytes(Math.min(st.doneBytes, st.totalBytes || st.doneBytes))} / ${st.totalBytes ? fmtBytes(st.totalBytes) : "?"}${countText}</span>` +
      `<span class="fp-status">${escapeHtml(statusText)}</span>`;
    if (st.error) st.rowEl.title = st.error;
  }
  function createFileRows(job) {
    const list = $("file-progress-list");
    const items = job.args._items?.length ? job.args._items
      : (job.args.localPaths || job.args.remotePaths || job.args.relPaths || []).map((x) =>
          ({ name: baseName(x), bytes: 0, count: 1, unknown: 1, isDir: false }));
    job.fileStates = items.map((it) => {
      const st = { name: it.name, totalBytes: Number(it.bytes) || 0,
        totalCount: Math.max(1, Math.trunc(Number(it.count) || 1)),
        unknown: Number(it.unknown) || 0, isDir: !!it.isDir,
        doneBytes: 0, doneCount: 0, status: "queued", error: "", rowEl: null };
      if (list) {
        st.rowEl = document.createElement("div");
        list.appendChild(st.rowEl);
        renderFileRow(st);
      }
      allFileStates.push(st);
      return st;
    });
    const wrap = $("file-progress-wrap");
    if (wrap) wrap.classList.toggle("hidden", allFileStates.length === 0);
  }
  function updateFileProgress(payload) {
    const job = activeTransfer?.job;
    if (!job?.fileStates || !payload) return;
    const idx = Number(payload.itemIndex);
    if (!Number.isInteger(idx) || !job.fileStates[idx]) return;
    const st = job.fileStates[idx];
    const bytes = Number(payload.itemBytesDone);
    if (Number.isFinite(bytes)) st.doneBytes = Math.max(st.doneBytes, bytes);
    const files = Number(payload.itemFilesDone);
    if (Number.isFinite(files)) st.doneCount = Math.max(st.doneCount,
      Math.min(st.totalCount, Math.trunc(files)));
    if (payload.status === "done" || payload.kind === "done") {
      st.status = "done";
      if (st.totalBytes) st.doneBytes = st.totalBytes;
      st.doneCount = st.totalCount;
    } else if (payload.status === "failed" || payload.status === "retrying") {
      st.status = payload.status;
      st.error = payload.error || "";
    } else if (st.status !== "done") {
      st.status = "running";
    }
    renderFileRow(st);
  }
  function setProgress(done, total, name, bytesDone, kind, filesDone, payload) {
    updateFileProgress(payload);
    $("progress-wrap").classList.remove("hidden");
    if (activeTransfer && transferBatch) {
      // v8: in-flight bytes for this job (absolute, summed by the
      // backend over parallel items). Only ever move forward.
      const reported = Number(bytesDone);
      if (Number.isFinite(reported) && reported > activeTransfer.doneBytes) {
        const target = activeTransfer.totalBytes > 0
          ? Math.min(activeTransfer.totalBytes, reported) : reported;
        const deltaBytes = target - activeTransfer.doneBytes;
        if (deltaBytes > 0) {
          activeTransfer.doneBytes = target;
          transferBatch.doneBytes = transferBatch.totalBytes > 0
            ? Math.min(transferBatch.totalBytes, transferBatch.doneBytes + deltaBytes)
            : transferBatch.doneBytes + deltaBytes;
        }
      }
      // v10: backend reports completed REAL files (folder contents
      // included) on every progress event. Before this, a folder
      // of 360 files only reported bytes while it ran, so the
      // remaining size fell but the remaining count stayed at 360
      // until the whole folder finished.
      const reportedFiles = Number(filesDone);
      if (Number.isFinite(reportedFiles)) {
        activeTransfer.filesDone = Math.max(activeTransfer.filesDone || 0,
          Math.min(activeTransfer.totalCount, Math.trunc(reportedFiles)));
      }
      const applyDoneCount = () => {
        const target = Math.min(activeTransfer.totalCount, Math.max(
          activeTransfer.filesDone || 0,
          activeTransfer.completedFiles || 0));
        const delta = target - activeTransfer.doneCount;
        if (delta > 0) {
          activeTransfer.doneCount = target;
          transferBatch.doneCount = Math.min(transferBatch.totalCount,
            transferBatch.doneCount + delta);
        }
      };
      if (kind === "bytes") {
        applyDoneCount();
        const sumB = batchSummary();
        $("progress-text").textContent =
          t("progress", sumB.doneCount, sumB.totalCount, name || "");
        renderTransferStats();
        return;
      }
      if (name && Object.prototype.hasOwnProperty.call(activeTransfer.sizes, name)
          && !activeTransfer.counted.has(name)) {
        activeTransfer.counted.add(name);
        // Top up to this item's full size; in-flight bytes already
        // counted must not be added a second time.
        const itemTotal = [...activeTransfer.counted]
          .reduce((n, k) => n + (activeTransfer.sizes[k] || 0), 0);
        const bytes = Math.max(0, itemTotal - activeTransfer.doneBytes);
        activeTransfer.doneBytes += bytes;
        transferBatch.doneBytes = Math.min(transferBatch.totalBytes,
          transferBatch.doneBytes + bytes);
        // v4/v10: a finished top-level item contributes every real
        // file inside it. filesDone already counted the ones that
        // completed during the transfer; this tops up any the
        // backend could not observe (e.g. no find on the server).
        const files = Math.max(1,
          Math.trunc(activeTransfer.counts?.[name] || 0));
        activeTransfer.completedFiles =
          (activeTransfer.completedFiles || 0) + files;
      }
      applyDoneCount();
    }
    const sum = batchSummary();
    $("progress-text").textContent =
      t("progress", sum.doneCount, sum.totalCount, name || "");
    renderTransferStats();
  }
  function addTransferRow(cmd, args) {
    const rows = $("transfer-rows");
    const empty = rows.querySelector(".empty-note");
    if (empty) empty.remove();
    const up = cmd.includes("upload");
    const srcs = args.localPaths || args.remotePaths || args.relPaths || [];
    const row = document.createElement("div");
    row.className = "transfer-row";
    row.innerHTML = `<span>${escapeHtml($("host").value || "-")}</span>` +
      `<span>${escapeHtml(args.dest || "")}</span>` +
      `<span>${up ? "⬆" : "⬇"} rclone</span>` +
      `<span class="st">${t("stQueued")}</span>` +
      `<span>${escapeHtml(srcs.map((x) => baseName(x)).join(", "))}</span>`;
    rows.prepend(row);
    return row;
  }
  async function runJob(cmd, args, label) {
    return new Promise((resolve) => {
      // A transfer started while another runs/waits joins the same
      // whole-batch totals; a transfer after the batch finished
      // starts a fresh batch (the old result does not pile up).
      if (!jobRunning && jobQueue.length === 0) {
        if (transferBatch?.timer) clearInterval(transferBatch.timer);
        transferBatch = { totalBytes: 0, totalCount: 0, doneBytes: 0,
          doneCount: 0, unknownCount: 0, started: Date.now(), timer: null };
        transferBatch.timer = setInterval(renderTransferStats, 1000);
        allFileStates = [];
        const fpList = $("file-progress-list");
        if (fpList) fpList.innerHTML = "";
      }
      transferBatch.totalBytes += args._totalBytes || 0;
      transferBatch.totalCount += args._totalCount
        ?? (args.remotePaths?.length || args.localPaths?.length || args.relPaths?.length || 0);
      transferBatch.unknownCount += args._unknownCount || 0;
      const job = { cmd, args, label, resolve, row: addTransferRow(cmd, args) };
      createFileRows(job);
      jobQueue.push(job);
      $("progress-wrap").classList.remove("hidden");
      renderTransferStats();
      updateQueueText();
      pumpQueue();
    });
  }
  async function pumpQueue() {
    if (jobRunning) return;
    const job = jobQueue.shift();
    if (!job) return;
    jobRunning = true;
    updateQueueText();
    if (job.row) { const st = job.row.querySelector(".st"); st.textContent = t("stRunning"); st.className = "st st-running"; }
    const jobId = "job-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
    currentJob = jobId;
    cancelRequested = false;
    $("progress-close").classList.add("hidden");
    const cancelBtn = $("cancel-btn");
    cancelBtn.disabled = false;
    cancelBtn.textContent = t("cancel");
    cancelBtn.classList.remove("hidden");
    activeTransfer = { totalBytes: job.args._totalBytes || 0,
      totalCount: job.args._totalCount
        ?? (job.args.remotePaths?.length || job.args.localPaths?.length || job.args.relPaths?.length || 0),
      doneBytes: 0, doneCount: 0, filesDone: 0, completedFiles: 0,
      sizes: job.args._sizes || {}, counts: job.args._counts || {},
      counted: new Set(), job };
    setProgress(0, activeTransfer.totalCount, "");
    log(job.label);
    let ok = true;
    let failReason = "";
    try {
      const { _totalBytes, _sizes, _counts, _totalCount, _unknownCount, _items, ...cleanArgs } = job.args;
      const result = await invoke(job.cmd, { ...cleanArgs, jobId,
        itemBytes: (_items || []).map((x) => Number(x.bytes) || 0),
        itemCounts: (_items || []).map((x) => Math.max(1, Number(x.count) || 1)) });
      log(result);
    } catch (e) {
      ok = false; log(e);
      // v5: show WHY it failed, not just "Failed" (2.7GB file case).
      failReason = String(e).split("\n")
        .map((x) => x.trim())
        .filter((x) => x && !/^동시 \d+개로/.test(x))
        .map((x) => x.replace(/^실패:\s*/, ""))
        .join(" · ");
    }
    const wasCancelled = cancelRequested;
    currentJob = null; jobRunning = false;
    if (ok && transferBatch && activeTransfer) {
      // Reconcile any completion the event stream did not report.
      transferBatch.doneCount = Math.min(transferBatch.totalCount,
        transferBatch.doneCount + (activeTransfer.totalCount - activeTransfer.doneCount));
      transferBatch.doneBytes = Math.min(transferBatch.totalBytes,
        transferBatch.doneBytes + (activeTransfer.totalBytes - activeTransfer.doneBytes));
    }
    // v11: reconcile per-file rows with the job result (events for
    // very small files can arrive after invoke resolves).
    for (const st of job.fileStates || []) {
      if (ok) {
        st.status = "done";
        if (st.totalBytes) st.doneBytes = st.totalBytes;
        st.doneCount = st.totalCount;
      } else if (st.status !== "done") {
        st.status = wasCancelled ? "cancelled" : "failed";
        if (!st.error) st.error = wasCancelled ? t("stCancelled") : failReason;
      }
      renderFileRow(st);
    }
    activeTransfer = null;
    renderTransferStats();
    // completion / failure stays in the bottom window until closed;
    // the single percent is the whole batch, so a failed part of a
    // batch does not get rounded up to 100%.
    $("progress-text").textContent = ok ? t("doneTitle")
      : wasCancelled ? t("stCancelled")
      : t("failedTitle") + (failReason ? " — " + failReason : "");
    $("cancel-btn").classList.add("hidden");
    $("progress-close").classList.remove("hidden");
    $("progress-wrap").classList.remove("hidden");
    toast(ok ? t("doneTitle") : wasCancelled ? t("stCancelled")
      : t("failedTitle") + (failReason ? ": " + failReason.slice(0, 120) : ""));
    if (job.row) { const st = job.row.querySelector(".st");
      st.textContent = ok ? t("stDone") : wasCancelled ? t("stCancelled")
        : t("stFailed") + (failReason ? ": " + failReason : "");
      st.title = failReason;
      st.className = "st " + (ok ? "st-done" : "st-failed"); }
    updateQueueText();
    job.resolve(ok);
    if (jobQueue.length) pumpQueue();
    else if (transferBatch?.timer) {
      clearInterval(transferBatch.timer);
      transferBatch.timer = null;
      renderTransferStats();
    }
  }
  /* v4: ask the backend for the real totals first. A selected folder
     expands to every file inside it (count + bytes); before this a
     folder transfer showed "1 item · 0 B" the whole time. If the
     stats call fails, fall back to the listing figures. */
  async function transferTotals(chosen, remoteDir) {
    let stats = null;
    try {
      stats = remoteDir === null
        ? await invoke("local_transfer_stats", { paths: chosen.map((i) => i.path) })
        : await invoke("rclone_transfer_stats", { ...conn(),
            items: chosen.map((i) => ({ path: remoteJoin(remoteDir, i.name),
              isDir: !!i.is_dir, sizeBytes: itemBytes(i) })) });
    } catch (e) { log(e); }
    if (!Array.isArray(stats) || stats.length !== chosen.length) {
      stats = chosen.map((i) => ({ name: i.name,
        bytes: i.is_dir ? 0 : itemBytes(i), count: 1,
        unknown: i.is_dir ? 1 : 0 }));
    }
    return {
      _totalBytes: stats.reduce((n, x) => n + (Number(x.bytes) || 0), 0),
      _totalCount: stats.reduce((n, x) => n + (Number(x.count) || 0), 0),
      _unknownCount: stats.reduce((n, x) => n + (Number(x.unknown) || 0), 0),
      _sizes: Object.fromEntries(stats.map((x, i) => [chosen[i].name, Number(x.bytes) || 0])),
      _counts: Object.fromEntries(stats.map((x, i) => [chosen[i].name, Number(x.count) || 0])),
      _items: stats.map((x, i) => ({ name: chosen[i].name,
        bytes: Number(x.bytes) || 0, count: Number(x.count) || 0,
        unknown: Number(x.unknown) || 0, isDir: !!chosen[i].is_dir })),
    };
  }
  async function upload() {
    if (!connected) { log(t("needConnect")); toast(t("needConnect")); return; }
    const chosen = localItems.filter((i) => localSel.has(i.name));
    if (!chosen.length) { log(t("selectLocal")); toast(t("selectLocal")); return; }
    const conflicts = findConflicts(chosen.map((i) => i.name), remoteItems.map((i) => i.name));
    if (conflicts.length && !await confirmModal(t("overwriteTitle"),
      t("overwriteBody", listHtml(conflicts)), t("overwriteBtn"), true)) return;
    const c = +$("conc").value || 4;
    const totals = await transferTotals(chosen, null);
    await runJob("rclone_upload_many_job",
      { ...conn(), localPaths: chosen.map((i) => i.path),
        dest: normalizeRemotePath($("remote-path").value, conn().remote) || defaultRemotePath(), concurrency: c, resume: $("resume").checked,
        ...totals },
      t("uploading", totals._totalCount, c));
    refreshRemote();
  }
  async function download() {
    if (!connected) { log(t("needConnect")); toast(t("needConnect")); return; }
    const chosen = remoteItems.filter((i) => remoteSel.has(i.name));
    if (!chosen.length) { log(t("selectRemote")); toast(t("selectRemote")); return; }
    const conflicts = findConflicts(chosen.map((i) => i.name), localItems.map((i) => i.name));
    if (conflicts.length && !await confirmModal(t("overwriteTitle"),
      t("overwriteBody", listHtml(conflicts)), t("overwriteBtn"), true)) return;
    const c = +$("conc").value || 4;
    const dir = normalizeRemotePath($("remote-path").value, conn().remote) || defaultRemotePath();
    const totals = await transferTotals(chosen, dir);
    await runJob("rclone_download_many_job",
      { ...conn(), remotePaths: chosen.map((i) => remoteJoin(dir, i.name)),
        dest: $("local-path").value.trim() || "~", concurrency: c, resume: $("resume").checked,
        ...totals },
      t("downloading", totals._totalCount, c));
    refreshLocal();
  }

  /* v5: compare the two pane folders (recursive), then upload
     only what differs. Compare is read-only; the upload button in
     the result is the confirmation, and files only on the remote
     are never deleted. */
  let comparing = false;
  async function comparePanes() {
    if (!connected) { log(t("needConnect")); toast(t("needConnect")); return; }
    if (comparing) return;
    comparing = true;
    const btn = $("compare-btn"); if (btn) btn.disabled = true;
    const localRoot = $("local-path").value.trim() || "~";
    const remotePath = normalizeRemotePath($("remote-path").value, conn().remote)
      || defaultRemotePath();
    log(t("comparing"));
    let result;
    try {
      result = await invoke("rclone_compare",
        { ...conn(), localPath: localRoot, remotePath });
    } catch (e) { log(e); toast(String(e)); return; }
    finally { comparing = false; if (btn) btn.disabled = false; }
    const onlyLocal = result.only_local || [];
    const onlyRemote = result.only_remote || [];
    const different = result.different || [];
    const uploadItems = compareUploadItems(result);
    log(t("compareLog", result.same_count || 0, onlyLocal.length,
      onlyRemote.length, different.length));
    const section = (title, items, fmt) => {
      if (!items.length) return "";
      const shown = items.slice(0, 100)
        .map((i) => `<li>${escapeHtml(fmt(i))}</li>`).join("");
      const more = items.length > 100
        ? `<li>${escapeHtml(t("moreItems", items.length - 100))}</li>` : "";
      return `<h4>${escapeHtml(title)} (${items.length})</h4><ul>${shown}${more}</ul>`;
    };
    const stat = (label, count, bytes) =>
      `<div class="cmp-stat"><span>${escapeHtml(label)}</span>` +
      `<strong>${count} · ${escapeHtml(fmtBytes(bytes || 0))}</strong></div>`;
    const body =
      `<div class="cmp-paths">${escapeHtml(localRoot)} ↔ ` +
      `${escapeHtml(conn().remote + ":" + remotePath)}</div>` +
      `<div class="cmp-summary">` +
      stat(t("cmpSame"), result.same_count || 0, result.same_bytes) +
      stat(t("cmpOnlyLocal"), onlyLocal.length,
        onlyLocal.reduce((n, i) => n + Math.max(0, i.local_size || 0), 0)) +
      stat(t("cmpDifferent"), different.length,
        different.reduce((n, i) => n + Math.max(0, i.local_size || 0), 0)) +
      stat(t("cmpOnlyRemote"), onlyRemote.length,
        onlyRemote.reduce((n, i) => n + Math.max(0, i.remote_size || 0), 0)) +
      `</div>` +
      (uploadItems.length === 0 && onlyRemote.length === 0
        ? `<p>${escapeHtml(t("compareNone"))}</p>` : "") +
      section(t("cmpOnlyLocal"), onlyLocal,
        (i) => `${i.path} (${fmtBytes(Math.max(0, i.local_size || 0))})`) +
      section(t("cmpDifferent"), different,
        (i) => `${i.path} (${fmtBytes(Math.max(0, i.local_size || 0))} ↔ ` +
          `${i.remote_size < 0 ? "?" : fmtBytes(i.remote_size)}, ` +
          `${t(i.reason === "modified" ? "reasonModified" : "reasonSize")})`) +
      section(t("cmpOnlyRemote"), onlyRemote,
        (i) => `${i.path} (${i.remote_size < 0 ? "?" : fmtBytes(i.remote_size)})`) +
      (result.skipped ? `<p>${escapeHtml(t("cmpSkipped", result.skipped))}</p>` : "") +
      `<p class="muted">${escapeHtml(t("compareNote"))}</p>`;
    const buttons = [{ label: t("closeBtn"), value: null }];
    if (uploadItems.length) {
      buttons.push({ label: t("uploadDifferentBtn", uploadItems.length,
        fmtBytes(result.upload_bytes || 0)), value: "upload", primary: true });
    }
    const choice = await modal(t("compareTitle"), body, buttons);
    if (choice === "upload") {
      await uploadDifferent(localRoot, remotePath, uploadItems);
    }
  }
  async function uploadDifferent(localRoot, remotePath, items) {
    const c = +$("conc").value || 4;
    const totals = {
      _totalBytes: items.reduce((n, i) => n + Math.max(0, i.local_size || 0), 0),
      _totalCount: items.length,
      _unknownCount: 0,
      _sizes: Object.fromEntries(items.map((i) =>
        [i.path, Math.max(0, i.local_size || 0)])),
      _counts: Object.fromEntries(items.map((i) => [i.path, 1])),
      _items: items.map((i) => ({ name: i.path,
        bytes: Math.max(0, i.local_size || 0), count: 1,
        unknown: 0, isDir: false })),
    };
    await runJob("rclone_upload_files_job",
      { ...conn(), localRoot, dest: remotePath,
        relPaths: items.map((i) => i.path),
        concurrency: c, resume: $("resume").checked, ...totals },
      t("uploadingDifferent", items.length, c));
    refreshRemote();
  }

  async function moveActive() {
    const fromLocal = activePane === "local";
    const chosen = (fromLocal ? localItems : remoteItems)
      .filter((i) => (fromLocal ? localSel : remoteSel).has(i.name));
    if (!chosen.length) { toast(t(fromLocal ? "selectLocal" : "selectRemote")); return; }
    if (!await confirmModal(t("moveTitle"), t("moveBody", listHtml(chosen.map((i) => i.name))), t("moveBtn"), true)) return;
    if (fromLocal) {
      await upload();
      try { await invoke("local_trash", { paths: chosen.map((i) => i.path) }); } catch (e) { log(e); }
      refreshLocal();
    } else {
      await download();
      const dir = normalizeRemotePath($("remote-path").value, conn().remote) || defaultRemotePath();
      try {
        await invoke("rclone_delete", { ...conn(), items: chosen.map((i) => ({ path: remoteJoin(dir, i.name), isDir: i.is_dir, sizeBytes: itemBytes(i) })) });
      } catch (e) { log(e); }
      refreshRemote();
    }
  }
  function setActivePane(which) {
    activePane = which;
    $("local-pane").classList.toggle("active-pane", which === "local");
    $("remote-pane").classList.toggle("active-pane", which === "remote");
  }

  /* ---------- delete / mkdir (preview + confirm) ---------- */
  async function deleteLocal() {
    const chosen = localItems.filter((i) => localSel.has(i.name));
    if (!chosen.length) { log(t("selectLocal")); return; }
    if (!await confirmModal(t("deleteLocalTitle"),
      t("deleteLocalBody", listHtml(chosen.map((i) => i.name))), t("trashBtn"), true)) return;
    try {
      await invoke("local_trash", { paths: chosen.map((i) => i.path) });
      log(`${chosen.length} → trash`);
      refreshLocal();
    } catch (e) { log(e); }
  }
  async function deleteRemote() {
    if (!connected) { log(t("needConnect")); return; }
    const chosen = remoteItems.filter((i) => remoteSel.has(i.name));
    if (!chosen.length) { log(t("selectRemote")); return; }
    if (!await confirmModal(t("deleteRemoteTitle"),
      t("deleteRemoteBody", listHtml(chosen.map((i) => i.name))), t("deleteBtn"), true)) return;
    const dir = normalizeRemotePath($("remote-path").value, conn().remote) || defaultRemotePath();
    try {
      const msg = await invoke("rclone_delete", { ...conn(),
        items: chosen.map((i) => ({ path: remoteJoin(dir, i.name), isDir: i.is_dir, sizeBytes: itemBytes(i) })) });
      log(msg); refreshRemote();
    } catch (e) { log(e); }
  }
  async function mkdir(which) {
    const name = await modal(t("mkdirTitle"), "", [
      { label: t("cancelBtn"), value: null },
      { label: t("createBtn"), value: true, primary: true }], t("mkdirPh"));
    if (!name) return;
    try {
      if (which === "local") {
        log(await invoke("local_mkdir",
          { parent: $("local-path").value.trim() || "~", name }));
        refreshLocal();
      } else {
        if (!connected) { log(t("needConnect")); return; }
        const dir = normalizeRemotePath($("remote-path").value, conn().remote) || defaultRemotePath();
        log(await invoke("rclone_mkdir",
          { ...conn(), path: remoteJoin(dir, name) }));
        refreshRemote();
      }
    } catch (e) { log(e); }
  }

  /* ---------- menus / language / theme ---------- */
  function applyLang() {
    document.documentElement.lang = settings.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-ph]").forEach((el) => {
      el.placeholder = t(el.dataset.i18nPh);
    });
    $("lang-btn").textContent = t("language");
    renderBookmarks(); renderPane("local"); renderPane("remote"); renderSiteTabs(); updateNav(); renderTransferStats(); allFileStates.forEach(renderFileRow);
  }
  function menuItems(name) {
    if (name === "file") return [
      [t("connect"), connect], [t("disconnect"), disconnect], null,
      [t("bmSave"), saveBookmark], [t("bmImport"), importRemotes], null,
      [t("quit"), () => window.__TAURI__.window.getCurrentWindow().close()],
    ];
    if (name === "edit") return [
      [t("selectAllLocal"), () => { localSel = new Set(localItems.map((i) => i.name)); renderPane("local"); }],
      [t("selectAllRemote"), () => { remoteSel = new Set(remoteItems.map((i) => i.name)); renderPane("remote"); }],
      [t("clearSel"), () => { localSel.clear(); remoteSel.clear(); renderPane("local"); renderPane("remote"); }],
    ];
    if (name === "tools") return [
      [t("compareBtn"), () => comparePanes()],
      [t("bmImportAll"), () => importRemotes()], null,
      [t("refresh") + "  (F5)", () => { refreshLocal(); refreshRemote(); }],
      [(settings.showHidden ? "✓ " : "") + t("hiddenMenu"), () => {
        settings.showHidden = !settings.showHidden;
        $("show-hidden").checked = settings.showHidden; saveSettings(); refreshLocal();
      }], null,
      ...THEMES.map((th) => [(settings.theme === th ? "✓ " : "　") + t("themeMenu") + ": " + th,
        () => { settings.theme = th; $("theme-sel").value = th;
          document.documentElement.dataset.theme = th; saveSettings(); }]),
    ];
    return [
      [t("aboutMenu"), () => modal(t("aboutMenu"),
        `<p>${escapeHtml(t("about")).replace(/\n/g, "<br>")}</p>`,
        [{ label: t("okBtn"), value: true, primary: true }])],
      [t("shortcutsMenu"), () => modal(t("shortcutsMenu"),
        `<p>${escapeHtml(t("shortcuts")).replace(/\n/g, "<br>")}</p>`,
        [{ label: t("okBtn"), value: true, primary: true }])],
    ];
  }
  document.querySelectorAll(".menu").forEach((menu) => {
    const btn = menu.querySelector(".menu-btn");
    const pop = menu.querySelector(".menu-pop");
    btn.onclick = (e) => {
      e.stopPropagation();
      const wasHidden = pop.classList.contains("hidden");
      document.querySelectorAll(".menu-pop").forEach((p) => p.classList.add("hidden"));
      if (!wasHidden) return;
      pop.innerHTML = "";
      for (const item of menuItems(menu.dataset.menu)) {
        if (!item) { const s = document.createElement("div"); s.className = "sep"; pop.appendChild(s); continue; }
        const b = document.createElement("button");
        b.textContent = item[0];
        b.onclick = () => { pop.classList.add("hidden"); item[1](); };
        pop.appendChild(b);
      }
      pop.classList.remove("hidden");
    };
  });
  document.addEventListener("click", () =>
    document.querySelectorAll(".menu-pop").forEach((p) => p.classList.add("hidden")));

  /* ---------- wiring ---------- */
  async function init() {
    try { settings = { ...settings, ...(await invoke("load_settings")) }; } catch (e) {}
    if (!THEMES.includes(settings.theme)) settings.theme = "caramel";
    if (!["en", "ko"].includes(settings.lang)) settings.lang = "en";
    for (const k of ["localSort", "remoteSort"]) {
      const v = settings[k];
      if (!v || !["name", "size", "modified"].includes(v.key))
        settings[k] = { key: "name", dir: 1 };
      else settings[k] = { key: v.key, dir: v.dir === -1 ? -1 : 1 };
    }
    document.documentElement.dataset.theme = settings.theme;
    const themeSel = $("theme-sel");
    themeSel.innerHTML = THEMES.map((th) => `<option>${th}</option>`).join("");
    themeSel.value = settings.theme;
    themeSel.onchange = () => {
      settings.theme = themeSel.value;
      document.documentElement.dataset.theme = settings.theme; saveSettings();
    };
    $("lang-btn").onclick = () => {
      settings.lang = settings.lang === "en" ? "ko" : "en";
      saveSettings(); applyLang();
    };
    const conc = $("conc");
    conc.innerHTML = CONCURRENCIES.map((n) =>
      `<option value="${n}"${n === settings.concurrency ? " selected" : ""}>${n}</option>`).join("");
    conc.onchange = () => { settings.concurrency = +conc.value; saveSettings(); };

    $("remotes-btn").onclick = loadRemotes;
    $("connect-btn").onclick = connect;
    $("disconnect-btn").onclick = disconnect;
    $("test-btn").onclick = async () => {
      if (!conn().remote) { log(t("needHost")); return; }
      log(t("connecting"));
      try { log(await invoke("rclone_test", conn())); } catch (e) { log(e); }
    };
    $("bm-save-btn").onclick = saveBookmark;
    $("bm-import-btn").onclick = importRemotes;
    $("bm-import-all-btn").onclick = importRemotes;
    $("compare-btn").onclick = comparePanes;
    $("bm-window-btn").onclick = openBmWindow;
    $("bm-window-close").onclick = () => $("bm-window").classList.add("hidden");
    $("bm-window").onclick = (e) => { if (e.target === $("bm-window")) $("bm-window").classList.add("hidden"); };
    $("bm-search").oninput = renderBookmarks;
    $("local-back").onclick = () => goBack("local");
    $("local-forward").onclick = () => goForward("local");
    $("local-up").onclick = () => goUp("local");
    $("local-home").onclick = () => goHome("local");
    $("remote-back").onclick = () => goBack("remote");
    $("remote-forward").onclick = () => goForward("remote");
    $("remote-up").onclick = () => goUp("remote");
    $("remote-home").onclick = () => goHome("remote");
    $("cancel-btn").onclick = async () => {
      if (!currentJob || cancelRequested) return;
      cancelRequested = true;
      const btn = $("cancel-btn");
      btn.disabled = true;
      btn.textContent = t("cancelling");
      $("progress-text").textContent = t("cancelling");
      // Queued transfers are part of the same batch the user is
      // cancelling; do not let the next one start after this stops.
      const queued = jobQueue.splice(0, jobQueue.length);
      for (const q of queued) {
        for (const st of q.fileStates || []) {
          if (st.status !== "done") { st.status = "cancelled"; st.error = t("stCancelled"); renderFileRow(st); }
        }
        if (q.row) {
          const st = q.row.querySelector(".st");
          st.textContent = t("stCancelled");
          st.className = "st st-failed";
        }
        q.resolve(false);
      }
      updateQueueText();
      try {
        const stopped = await invoke("remote_job_cancel", { jobId: currentJob });
        log(t("cancelRequested", Number(stopped) || 0));
      } catch (e) {
        // v2 swallowed this error, so a broken cancel looked like a
        // dead button. Surface it and let the user try again.
        cancelRequested = false;
        btn.disabled = false;
        btn.textContent = t("cancel");
        log(t("cancelFailed", e));
        toast(t("cancelFailed", e));
      }
    };
    $("local-path").onkeydown = (e) => { if (e.key === "Enter") refreshLocal(); };
    $("remote-path").onkeydown = (e) => { if (e.key === "Enter") connected ? refreshRemote() : connect(); };
    $("host").onkeydown = (e) => { if (e.key === "Enter") connect(); };
    document.querySelectorAll("[data-sort-pane]").forEach((btn) => {
      btn.onclick = () => toggleSort(btn.dataset.sortPane, btn.dataset.sortKey);
    });
    $("local-filter").oninput = () => renderPane("local");
    $("remote-filter").oninput = () => renderPane("remote");
    $("show-hidden").checked = !!settings.showHidden;
    $("show-hidden").onchange = () => {
      settings.showHidden = $("show-hidden").checked; saveSettings(); refreshLocal();
    };
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#ctxmenu")) $("ctxmenu").classList.add("hidden");
    });
    $("ctxmenu").addEventListener("mousedown", (e) => e.stopPropagation());
    $("ctxmenu").addEventListener("contextmenu", (e) => e.preventDefault());
    $("resume").checked = settings.resume !== false;
    $("resume").onchange = () => { settings.resume = $("resume").checked; saveSettings(); };
    $("progress-close").onclick = () => $("progress-wrap").classList.add("hidden");
    $("local-pane").addEventListener("mousedown", () => setActivePane("local"));
    ["local", "remote"].forEach((which) => {
      $(which + "-pane").addEventListener("mousedown", (e) => {
        if (e.button === 3) { e.preventDefault(); setActivePane(which); goBack(which); }
        else if (e.button === 4) { e.preventDefault(); setActivePane(which); goForward(which); }
      });
      $(which + "-pane").addEventListener("auxclick", (e) => {
        if (e.button === 3 || e.button === 4) e.preventDefault();
      });
    });
    ["local", "remote"].forEach((which) => {
      $(which + "-pane").addEventListener("contextmenu", (e) => {
        if (e.target.closest(".file-row")) return;
        e.preventDefault(); setActivePane(which);
        showCtxMenu(which, e.clientX, e.clientY);
      });
    });
    $("remote-pane").addEventListener("mousedown", () => setActivePane("remote"));
    function fkey(k) {
      if (k === "F5") activePane === "local" ? upload() : download();
      else if (k === "F6") moveActive();
      else if (k === "F7") mkdir(activePane);
      else if (k === "F8") activePane === "local" ? deleteLocal() : deleteRemote();
      else if (k === "F2") { refreshLocal(); refreshRemote(); }
    }
    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;
      if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); goBack(activePane); }
      else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); goForward(activePane); }
      else if (e.key === "Tab") { e.preventDefault(); setActivePane(activePane === "local" ? "remote" : "local"); }
      else if (["F5", "F6", "F7", "F8", "F2"].includes(e.key)) { e.preventDefault(); fkey(e.key); }
      else if (e.ctrlKey && e.key.toLowerCase() === "u") { e.preventDefault(); $("panes").classList.toggle("swapped"); }
      else if (e.ctrlKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        const items = activePane === "local" ? localItems : remoteItems;
        const all = new Set(items.map((x) => x.name));
        if (activePane === "local") localSel = all; else remoteSel = all;
        renderPane(activePane);
      }
      else if (e.key === "Escape") {
        if (activePane === "local") localSel.clear(); else remoteSel.clear();
        renderPane(activePane);
      }
      else if (e.key === "Enter") {
        // Enter opens the selected folder (same as double-click).
        const items = activePane === "local" ? localItems : remoteItems;
        const sel = activePane === "local" ? localSel : remoteSel;
        const anchor = activePane === "local" ? localAnchor : remoteAnchor;
        const item = items.find((x) => x.name === anchor) ||
          items.find((x) => sel.has(x.name));
        if (item && item.is_dir) { e.preventDefault(); openItem(activePane, item); }
      }
      else if (e.key === "Insert") {
        const items = activePane === "local" ? localItems : remoteItems;
        const sel = activePane === "local" ? localSel : remoteSel;
        const anchor = activePane === "local" ? localAnchor : remoteAnchor;
        const item = items.find((x) => x.name === anchor) || items[0];
        if (item) { sel.has(item.name) ? sel.delete(item.name) : sel.add(item.name); renderPane(activePane); }
      }
    });

    if (window.__TAURI__?.event?.listen) {
      window.__TAURI__.event.listen("job-progress", (ev) => {
        const p = ev.payload || {};
        if (p.jobId === currentJob) setProgress(p.done, p.total, p.name, p.bytesDone, p.kind, p.filesDone, p);
      });
    }

    $("local-path").value = settings.localPath || await invoke("home").catch(() => "~");
    renderSiteTabs(); updateNav();
    applyLang();
    await loadBookmarks();
    if (!bookmarks.rclone.length) log(t("bmFirstHint"));
    await refreshLocal();      // local listing only; no auto-connect
    renderPane("remote");
    updateMemory(); setInterval(updateMemory, 15000);
  }
  async function updateMemory() {
    if (document.hidden) return;
    try {
      const mb = await invoke("memory_usage");
      $("version").textContent = `omacommrclone-v6 · v0.6.0 · ${mb}MB`;
    } catch (e) {}
  }
  init();
}
