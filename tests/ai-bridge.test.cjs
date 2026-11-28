// AI 편성 연결 프로그램(ai-bridge.cjs): 받는 주소, 대화 → CLI 글, CLI 인수, 출력 읽기, 가짜 claude로 서버 끝까지.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const bridge = require("../ai-bridge.cjs");

test("받는 주소: file://(null)·localhost·학교 앱 주소만", () => {
  for (const origin of ["null", "http://localhost:8080", "http://127.0.0.1:5500", "https://aks-sci-lab.github.io", undefined]) assert.equal(bridge.bridgeOriginAllowed(origin), true, String(origin));
  for (const origin of ["https://evil.example", "https://other.github.io", "http://localhost.evil.example"]) assert.equal(bridge.bridgeOriginAllowed(origin), false, origin);
});

test("대화를 CLI 글 하나로: 자료 → 앞 답 → 앱 검사 결과", () => {
  const text = bridge.bridgePrompt([
    { role: "user", content: [{ type: "text", text: "자료(JSON):\n{}", cache_control: { type: "ephemeral" } }] },
    { role: "assistant", content: '{"a":1}' },
    { role: "user", content: "위반 2건" }
  ]);
  assert.equal(text, '자료(JSON):\n{}\n\n[당신의 앞 답 1]\n{"a":1}\n\n[앱 검사 결과 1]\n위반 2건');
});

test("CLI 인수: 도구 없음·세션 저장 안 함·구조화 출력(윈도는 시스템 문장에 형식)", () => {
  const request = { system: "시스템", schema: { type: "object" }, model: "claude-opus-5-5" };
  const unix = bridge.bridgeArgs(request, "/tmp/s.txt", false);
  assert.deepEqual(unix, ["-p", "--output-format", "json", "--no-session-persistence", "--tools", "", "--system-prompt-file", "/tmp/s.txt", "--model", "claude-opus-5-5", "--json-schema", '{"type":"object"}']);
  const win = bridge.bridgeArgs(request, "C:\\Users\\a b\\s.txt", true);
  assert.ok(!win.includes("--json-schema"));
  assert.ok(win.includes('"C:\\Users\\a b\\s.txt"'));
  assert.match(bridge.bridgeSystem(request, true), /JSON 스키마[\s\S]*"type":"object"/);
  assert.equal(bridge.bridgeSystem(request, false), "시스템");
});

test("출력 읽기: 구조화 출력 > 코드 블록 안 JSON > 글 속 JSON, 오류는 던짐", () => {
  assert.equal(bridge.bridgeParseOutput(JSON.stringify({ type: "result", result: "", structured_output: { a: 1 } })), '{"a":1}');
  assert.equal(bridge.bridgeParseOutput(JSON.stringify({ type: "result", result: "답입니다\n```json\n{\"b\":2}\n```" })), '{"b":2}');
  assert.equal(bridge.bridgeParseOutput(JSON.stringify({ type: "result", result: "앞말 {\"c\":3} 끝" })), '{"c":3}');
  assert.throws(() => bridge.bridgeParseOutput(JSON.stringify({ type: "result", is_error: true, result: "로그인 필요" })), /로그인 필요/);
  assert.throws(() => bridge.bridgeParseOutput("엉망"), /읽지 못했습니다/);
});

test("서버: 가짜 claude로 /health·/ai, 다른 주소는 거절", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-bridge-test-"));
  const fake = path.join(dir, "claude");
  // 받은 글(stdin)과 인수를 그대로 구조화 출력에 담아 돌려주는 가짜 claude
  fs.writeFileSync(fake, `#!/usr/bin/env node\nlet input = "";\nprocess.stdin.setEncoding("utf8");\nprocess.stdin.on("data", (c) => { input += c; });\nprocess.stdin.on("end", () => { const args = process.argv.slice(2); const system = require("fs").readFileSync(args[args.indexOf("--system-prompt-file") + 1], "utf8"); process.stdout.write(JSON.stringify({ type: "result", result: "", structured_output: { input, system, schema: args.includes("--json-schema") } }) + "\\n"); });\n`);
  fs.chmodSync(fake, 0o755);
  process.env.AI_BRIDGE_CLAUDE = fake;
  const server = bridge.bridgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/health`, { headers: { origin: "null" } });
    assert.deepEqual([health.status, (await health.json()).ok, health.headers.get("access-control-allow-origin")], [200, true, "null"]);
    const response = await fetch(`${base}/ai`, { method: "POST", headers: { origin: "null", "content-type": "application/json" },
      body: JSON.stringify({ system: "시스템 문장", schema: { type: "object" }, messages: [{ role: "user", content: "자료" }] }) });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.deepEqual(JSON.parse(data.text), { input: "자료", system: "시스템 문장", schema: true });
    // 큰 한글 요청(여러 조각으로 옴)도 글자가 깨지지 않음
    const big = "제2외국어/한문 기술·가정 ".repeat(20000);
    const large = await (await fetch(`${base}/ai`, { method: "POST", headers: { origin: "null", "content-type": "application/json" },
      body: JSON.stringify({ system: "시스템", schema: { type: "object" }, messages: [{ role: "user", content: big }] }) })).json();
    assert.equal(JSON.parse(large.text).input, big);
    assert.ok(!large.text.includes("\ufffd"));
    const evil = await fetch(`${base}/health`, { headers: { origin: "https://evil.example" } });
    assert.equal(evil.status, 403);
  } finally {
    server.close();
    delete process.env.AI_BRIDGE_CLAUDE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
