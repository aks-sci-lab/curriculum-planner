#!/usr/bin/env node
// AI 편성 연결 프로그램: 브라우저 앱(교육과정 관리)의 'AI로 편성' 요청을 이 PC의 Claude Code CLI(`claude -p`)로 넘기고 답을 돌려준다.
// 쓰는 법: Claude Code에 로그인한 PC에서  node ai-bridge.cjs  를 실행해 두고 앱에서 'AI로 편성'을 누른다(API 키 필요 없음).
// 처음 한 번  node ai-bridge.cjs --install  을 하면 PC를 켤 때 저절로 켜지고, 앱의 '연결 프로그램 켜기' 단추(curriculum-ai:// 링크)로도 켜진다.
// 지우기:  node ai-bridge.cjs --uninstall
// 이 PC 안(127.0.0.1)에서만 받고, 앱 주소(file://, localhost, 학교 앱 게시 주소)에서 온 요청만 처리한다.
// 받는 자료는 앱이 만든 문제 요약(학생 성명·교사 이름 없음)이고, 파일로 남기지 않는다(시스템 문장만 잠깐 임시 파일).
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const PORT = Number(process.env.AI_BRIDGE_PORT) || 8765;
const PROTOCOL = "curriculum-ai";
const LINK_IDLE_MS = 3 * 3600 * 1000; // 링크로 켠 것은 3시간 요청이 없으면 스스로 끈다(자동 시작으로 켠 것은 계속).
const VERSION = 1;
const ALLOWED_ORIGINS = [/^null$/, /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, /^https:\/\/aks-sci-lab\.github\.io$/];

function bridgeOriginAllowed(origin) {
  if (origin === undefined) return true; // 브라우저가 아닌 도구(curl 등) — 이 PC 안에서만 받으므로 허용
  return ALLOWED_ORIGINS.some((pattern) => pattern.test(String(origin)));
}

// 대화(messages: user 자료 → assistant 답 → user 검사 결과 …)를 CLI 한 번에 넘길 글 하나로.
function bridgePrompt(messages) {
  const textOf = (content) => (Array.isArray(content) ? content.map((part) => (typeof part === "string" ? part : part?.text || "")).join("\n") : String(content ?? ""));
  let answer = 0;
  let feedback = 0;
  return (messages || []).map((message, index) => {
    const text = textOf(message.content);
    if (index === 0) return text;
    if (message.role === "assistant") { answer += 1; return `[당신의 앞 답 ${answer}]\n${text}`; }
    feedback += 1;
    return `[앱 검사 결과 ${feedback}]\n${text}`;
  }).join("\n\n");
}

// CLI 인수. 윈도에서는 셸을 거쳐야 해서(claude.cmd) JSON 인수 대신 시스템 문장에 형식을 적는다.
function bridgeArgs(request, systemFile, windows = process.platform === "win32") {
  const quote = (value) => (windows ? `"${String(value).replace(/"/g, '\\"')}"` : String(value));
  const args = ["-p", "--output-format", "json", "--no-session-persistence", "--tools", windows ? '""' : "", "--system-prompt-file", quote(systemFile)];
  if (request.model) args.push("--model", quote(request.model));
  if (request.schema && !windows) args.push("--json-schema", JSON.stringify(request.schema));
  return args;
}

function bridgeSystem(request, windows = process.platform === "win32") {
  const schema = request.schema && windows ? `\n\n답은 아래 JSON 스키마에 맞는 JSON 하나만 출력합니다(설명·코드 블록 없이).\n${JSON.stringify(request.schema)}` : "";
  return `${String(request.system || "")}${schema}`;
}

// CLI 출력(--output-format json) → 답 글자(JSON). 구조화 출력이 있으면 그것, 없으면 결과 글에서 JSON 부분.
function bridgeParseOutput(stdout) {
  let data;
  try { data = JSON.parse(String(stdout).trim().split("\n").filter(Boolean).pop()); }
  catch { throw new Error("Claude Code 출력을 읽지 못했습니다."); }
  if (data.is_error) throw new Error(String(data.result || data.error || "Claude Code 오류"));
  if (data.structured_output !== undefined && data.structured_output !== null) return JSON.stringify(data.structured_output);
  const text = String(data.result || "");
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return start >= 0 && end > start ? body.slice(start, end + 1) : body;
}

// Claude Code 출력 한도(고민 + 답). 기본 64,000이면 큰 학년 시간표에서 넘친다 → 앱이 보낸 maxTokens, 없으면 AI_BRIDGE_MAX_TOKENS, 없으면 128,000.
function bridgeEnv(request, base = process.env) {
  const tokens = Math.floor(Number(request?.maxTokens) || Number(base.AI_BRIDGE_MAX_TOKENS) || 128000);
  return { ...base, CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(tokens) };
}

// --install 때 적어 둔 claude·node 위치(자동 시작·링크로 켜면 PATH가 짧아 claude를 못 찾는 PC가 있음).
function bridgeHomeDir(home = os.homedir()) { return path.join(home, ".curriculum-ai"); }
function bridgeSavedConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(bridgeHomeDir(), "config.json"), "utf8")) || {}; } catch { return {}; }
}

function bridgeRun(request) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-bridge-"));
    const systemFile = path.join(dir, "system.txt");
    fs.writeFileSync(systemFile, bridgeSystem(request, windows), "utf8");
    const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 이미 지움 */ } };
    const child = spawn(process.env.AI_BRIDGE_CLAUDE || bridgeSavedConfig().claude || "claude", bridgeArgs(request, systemFile, windows), { shell: windows, stdio: ["pipe", "pipe", "pipe"], env: bridgeEnv(request) });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", (error) => { cleanup(); reject(new Error(error.code === "ENOENT" ? "claude 명령을 찾지 못했습니다(Claude Code CLI를 설치하고 로그인하세요)." : error.message)); });
    child.on("close", (code) => {
      cleanup();
      if (code !== 0 && !out.trim()) { reject(new Error(err.trim().split("\n").slice(-3).join(" ") || `claude가 ${code}로 끝났습니다.`)); return; }
      try { resolve(bridgeParseOutput(out)); } catch (error) { reject(error); }
    });
    child.stdin.end(bridgePrompt(request.messages));
  });
}

function bridgeServer() {
  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    const headers = { "content-type": "application/json; charset=utf-8", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-private-network": "true" };
    if (origin !== undefined) headers["access-control-allow-origin"] = origin;
    const send = (status, value) => { res.writeHead(status, headers); res.end(JSON.stringify(value)); };
    if (!bridgeOriginAllowed(origin)) return send(403, { error: "이 주소에서 온 요청은 받지 않습니다." });
    if (req.method === "OPTIONS") { res.writeHead(204, headers); res.end(); return; }
    if (req.method === "GET" && req.url === "/health") return send(200, { ok: true, version: VERSION });
    if (req.method !== "POST" || req.url !== "/ai") return send(404, { error: "없는 주소" });
    bridgeServer.lastActive = Date.now();
    let body = "";
    req.on("data", (chunk) => { body += chunk; if (body.length > 50e6) req.destroy(); });
    req.on("end", async () => {
      let request;
      try { request = JSON.parse(body); } catch { return send(400, { error: "요청을 읽지 못했습니다." }); }
      const started = Date.now();
      console.log(`[${new Date().toLocaleTimeString()}] AI 편성 요청 받음(${Math.round(body.length / 1024)}KB, 대화 ${request.messages?.length || 0}개)`);
      bridgeServer.busy = (bridgeServer.busy || 0) + 1;
      try {
        const text = await bridgeRun(request);
        console.log(`  → 답 ${Math.round(text.length / 1024)}KB, ${Math.round((Date.now() - started) / 1000)}초`);
        send(200, { text });
      } catch (error) {
        console.log(`  → 실패: ${error.message}`);
        send(500, { error: error.message });
      } finally {
        bridgeServer.busy -= 1;
        bridgeServer.lastActive = Date.now();
      }
    });
  });
}

// ---- 한 번 설치(자동 시작 + curriculum-ai:// 링크) ----
// 순수 계산: 운영체제별로 만들 파일과 실행할 명령. env = { platform, home, appData, node, script(설치한 ai-bridge.cjs), pathEnv }
function bridgeInstallPlan(env) {
  const { platform, home, node, script } = env;
  const q = (value) => `"${value}"`;
  if (platform === "win32") {
    const startup = path.win32.join(env.appData || path.win32.join(home, "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "curriculum-ai-bridge.cmd");
    const key = `HKCU\\Software\\Classes\\${PROTOCOL}`;
    return {
      files: [{ path: startup, content: `@echo off\r\nstart "AI 편성 연결 프로그램" /min ${q(node)} ${q(script)}\r\n` }],
      commands: [
        ["reg", ["add", key, "/ve", "/d", `URL:${PROTOCOL}`, "/f"]],
        ["reg", ["add", key, "/v", "URL Protocol", "/d", "", "/f"]],
        ["reg", ["add", `${key}\\shell\\open\\command`, "/ve", "/d", `${q(node)} ${q(script)} --from-link "%1"`, "/f"]]
      ],
      uninstall: { files: [startup], commands: [["reg", ["delete", key, "/f"]]] },
      start: [node, [script]]
    };
  }
  if (platform === "darwin") {
    // macOS는 링크 처리기에 앱 묶음이 필요해 대신 로그인할 때 켜고 꺼지면 다시 켜는 LaunchAgent로 항상 켜 둔다.
    const plist = path.posix.join(home, "Library", "LaunchAgents", "kr.curriculum-ai.bridge.plist");
    const esc = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    return {
      files: [{ path: plist, content: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>kr.curriculum-ai.bridge</string>\n<key>ProgramArguments</key><array><string>${esc(node)}</string><string>${esc(script)}</string></array>\n<key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(env.pathEnv || "/usr/local/bin:/usr/bin:/bin")}</string></dict>\n<key>RunAtLoad</key><true/>\n<key>KeepAlive</key><true/>\n</dict></plist>\n` }],
      commands: [["launchctl", ["unload", plist], { ignore: true }], ["launchctl", ["load", "-w", plist]]],
      uninstall: { files: [plist], commands: [["launchctl", ["unload", "-w", plist], { ignore: true }]] },
      start: null
    };
  }
  const desktop = path.posix.join(home, ".local", "share", "applications", `${PROTOCOL}.desktop`);
  const autostart = path.posix.join(home, ".config", "autostart", "curriculum-ai-bridge.desktop");
  const entry = (exec, extra = "") => `[Desktop Entry]\nType=Application\nName=AI 편성 연결 프로그램\nExec=${exec}\nTerminal=false\nNoDisplay=true\n${extra}`;
  return {
    files: [
      { path: desktop, content: entry(`${q(node)} ${q(script)} --from-link %u`, `MimeType=x-scheme-handler/${PROTOCOL};\n`) },
      { path: autostart, content: entry(`${q(node)} ${q(script)}`) }
    ],
    commands: [["xdg-mime", ["default", `${PROTOCOL}.desktop`, `x-scheme-handler/${PROTOCOL}`], { ignore: true }]],
    uninstall: { files: [desktop, autostart], commands: [] },
    start: [node, [script]]
  };
}

function bridgeFindClaude() {
  const { execFileSync } = require("node:child_process");
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const lines = out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return lines.find((line) => /\.(cmd|exe)$/i.test(line)) || lines[0] || "";
  } catch { return ""; }
}

function bridgeInstall(uninstall = false) {
  const { execFileSync } = require("node:child_process");
  const dir = bridgeHomeDir();
  const script = path.join(dir, "ai-bridge.cjs");
  const plan = bridgeInstallPlan({ platform: process.platform, home: os.homedir(), appData: process.env.APPDATA, node: process.execPath, script, pathEnv: process.env.PATH });
  const run = (commands) => { for (const [cmd, args, opts] of commands) { try { execFileSync(cmd, args, { stdio: "ignore" }); } catch (error) { if (!opts?.ignore) throw new Error(`${cmd} 실행 실패: ${error.message}`); } } };
  if (uninstall) {
    run(plan.uninstall.commands);
    for (const file of plan.uninstall.files) fs.rmSync(file, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("AI 편성 연결 프로그램의 자동 시작·링크를 지웠습니다.");
    return;
  }
  const claude = bridgeFindClaude();
  fs.mkdirSync(dir, { recursive: true });
  if (path.resolve(__filename) !== path.resolve(script)) fs.copyFileSync(__filename, script);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ claude, node: process.execPath, installedAt: new Date().toISOString() }, null, 2));
  for (const file of plan.files) { fs.mkdirSync(path.dirname(file.path), { recursive: true }); fs.writeFileSync(file.path, file.content, "utf8"); }
  run(plan.commands);
  if (plan.start) spawn(plan.start[0], plan.start[1], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  console.log(`설치했습니다(${dir}). 이제 PC를 켤 때 저절로 켜지고, 앱의 '연결 프로그램 켜기' 단추로도 켜집니다.`);
  if (!claude) console.log("주의: claude 명령을 찾지 못했습니다. Claude Code를 설치하고 로그인한 뒤 다시 --install 하세요.");
}

function bridgeStart(fromLink) {
  const server = bridgeServer();
  server.on("error", async (error) => {
    if (error.code !== "EADDRINUSE") { console.error(error.message); process.exit(1); }
    // 이미 켜져 있으면(자동 시작·앞서 누른 링크) 조용히 끝낸다.
    try { const res = await fetch(`http://127.0.0.1:${PORT}/health`); if ((await res.json())?.ok) { console.log("연결 프로그램이 이미 켜져 있습니다."); process.exit(0); } } catch { /* 다른 프로그램 */ }
    console.error(`${PORT}번 포트를 다른 프로그램이 쓰고 있습니다(AI_BRIDGE_PORT로 바꿀 수 있음).`);
    process.exit(1);
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`AI 편성 연결 프로그램이 켜졌습니다: http://127.0.0.1:${PORT}`);
    console.log("앱의 6단계·7단계에서 'AI로 편성'을 누르세요. 끝내려면 이 창에서 Ctrl+C.");
    if (fromLink) {
      bridgeServer.lastActive = Date.now();
      setInterval(() => { if (Date.now() - bridgeServer.lastActive > LINK_IDLE_MS && !bridgeServer.busy) process.exit(0); }, 60000);
    }
  });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--install")) bridgeInstall(false);
  else if (args.includes("--uninstall")) bridgeInstall(true);
  else bridgeStart(args.includes("--from-link") || args.some((arg) => arg.startsWith(`${PROTOCOL}:`)));
}

module.exports = { bridgeOriginAllowed, bridgePrompt, bridgeArgs, bridgeSystem, bridgeEnv, bridgeParseOutput, bridgeServer, bridgeRun, bridgeInstallPlan };
