#!/usr/bin/env node
// AI 편성 연결 프로그램: 브라우저 앱(교육과정 관리)의 'AI로 편성' 요청을 이 PC의 Claude Code CLI(`claude -p`)로 넘기고 답을 돌려준다.
// 쓰는 법: Claude Code에 로그인한 PC에서  node ai-bridge.cjs  를 실행해 두고 앱에서 'AI로 편성'을 누른다(API 키 필요 없음).
// 이 PC 안(127.0.0.1)에서만 받고, 앱 주소(file://, localhost, 학교 앱 게시 주소)에서 온 요청만 처리한다.
// 받는 자료는 앱이 만든 문제 요약(학생 성명·교사 이름 없음)이고, 파일로 남기지 않는다(시스템 문장만 잠깐 임시 파일).
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const PORT = Number(process.env.AI_BRIDGE_PORT) || 8765;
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

function bridgeRun(request) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-bridge-"));
    const systemFile = path.join(dir, "system.txt");
    fs.writeFileSync(systemFile, bridgeSystem(request, windows), "utf8");
    const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 이미 지움 */ } };
    const child = spawn(process.env.AI_BRIDGE_CLAUDE || "claude", bridgeArgs(request, systemFile, windows), { shell: windows, stdio: ["pipe", "pipe", "pipe"], env: bridgeEnv(request) });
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
    let body = "";
    req.on("data", (chunk) => { body += chunk; if (body.length > 50e6) req.destroy(); });
    req.on("end", async () => {
      let request;
      try { request = JSON.parse(body); } catch { return send(400, { error: "요청을 읽지 못했습니다." }); }
      const started = Date.now();
      console.log(`[${new Date().toLocaleTimeString()}] AI 편성 요청 받음(${Math.round(body.length / 1024)}KB, 대화 ${request.messages?.length || 0}개)`);
      try {
        const text = await bridgeRun(request);
        console.log(`  → 답 ${Math.round(text.length / 1024)}KB, ${Math.round((Date.now() - started) / 1000)}초`);
        send(200, { text });
      } catch (error) {
        console.log(`  → 실패: ${error.message}`);
        send(500, { error: error.message });
      }
    });
  });
}

if (require.main === module) {
  bridgeServer().listen(PORT, "127.0.0.1", () => {
    console.log(`AI 편성 연결 프로그램이 켜졌습니다: http://127.0.0.1:${PORT}`);
    console.log("앱의 6단계·7단계에서 'AI로 편성'을 누르세요. 끝내려면 이 창에서 Ctrl+C.");
  });
}

module.exports = { bridgeOriginAllowed, bridgePrompt, bridgeArgs, bridgeSystem, bridgeEnv, bridgeParseOutput, bridgeServer, bridgeRun };
