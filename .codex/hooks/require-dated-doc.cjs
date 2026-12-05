#!/usr/bin/env node
// PreToolUse(Write) 훅: reports/·문서/ 아래에 새 .md 문서를 만들 때 파일명 앞 YYYYMMDD_ 일자를 강제한다.
// 규칙: claude.md "문서 파일 명명 규칙"
const fs = require("fs");
const path = require("path");

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
} catch {
  process.exit(0);
}

const toolInput = input.tool_input || {};
const patchPaths = Array.from(
  String(toolInput.command || "").matchAll(/^\*\*\* Add File: (.+)$/gm),
  (match) => match[1].trim()
);
const filePath = [toolInput.file_path, ...patchPaths].find((candidate) => {
  if (typeof candidate !== "string") return false;
  const normalized = candidate.replace(/\\/g, "/");
  return /(^|\/)(reports|문서)\/[^/]+\.md$/i.test(normalized) &&
    !fs.existsSync(path.resolve(input.cwd || process.cwd(), candidate)) &&
    !/^\d{8}_/.test(path.posix.basename(normalized));
});
if (!filePath) process.exit(0);

const norm = filePath.replace(/\\/g, "/");
const base = path.basename(norm);

const now = new Date(Date.now() + 9 * 3600 * 1000); // KST
const ymd = now.toISOString().slice(0, 10).replace(/-/g, "");
const suggested = path.posix.join(path.posix.dirname(norm), `${ymd}_${base}`);

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        `[require-dated-doc] 문서 파일명 앞에 작성 일자(YYYYMMDD_)를 붙여야 합니다. ` +
        `예: ${suggested} — 첫 제목(H1)도 '# ${ymd} ...' 로 시작하세요. (claude.md 문서 파일 명명 규칙)`,
    },
  })
);
