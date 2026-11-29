// AI 편성 화면 확인(사용자처럼 클릭): 하네스 백업 복원 → 7단계 메인 단추 'AI로 편성' → 팝업(CLI 연결 프로그램 꺼짐 안내 → 다시 확인 → 켜짐) → 시작
// → 진행 기록 → 결과 저장 → 설정에서 'Claude API 키'로 바꿔(키 없음 안내 → 키 저장) 다시 → 6단계도 CLI로.
// 연결 프로그램(127.0.0.1:8765)과 AI 서버(api.anthropic.com)는 가짜 응답으로 막는다(실제 요청 없음).
// 가짜 AI의 답: 7단계는 앱 풀이기로 만든 배치(좋은 답 흉내), 6단계는 분반을 블록에 차례로 나눈 배치. 요청 본문에 교사 이름이 없는지도 본다.
// 사용: node e2e/run.cjs --seed 1 --out /tmp/e2e  →  node e2e/ai-scheduler-ui.cjs /tmp/ai-ui /tmp/e2e/downloads/workspace-backup.json.gz
const path = require("path"), fs = require("fs");
const { execFileSync } = require("child_process");
const ROOT = path.join(__dirname, "..");
const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const { chromium } = require(path.join(globalRoot, "playwright"));
const { startStaticServer } = require(path.join(ROOT, "e2e/lib/static-server.cjs"));
const OUT = process.argv[2]; const BACKUP = process.argv[3];
if (!OUT || !BACKUP) { console.error("사용: node e2e/ai-scheduler-ui.cjs <출력 폴더> <백업 .json.gz>"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const check = (ok, message, detail) => { if (!ok) { problems.push({ message, detail }); console.log("  ✗", message, detail ? JSON.stringify(detail).slice(0, 500) : ""); } else console.log("  ✓", message); };
const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();
const sse = (text) => [
  `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_fake", type: "message", role: "assistant", content: [] } })}\n\n`,
  `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
  ...text.match(/[\s\S]{1,4000}/g).map((part) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: part } })}\n\n`),
  `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\n`,
  `event: message_stop\ndata: {"type":"message_stop"}\n\n`
].join("");

(async () => {
  const { server, url } = await startStaticServer(ROOT);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, locale: "ko-KR", deviceScaleFactor: 2 });
  await context.route(/supabase\.co|googleapis|gstatic/, (route) => route.abort());
  // curriculum-ai:// 링크는 OS가 연결 프로그램을 켜는 것이라 브라우저 안에서는 열지 않고 기록만 한다(켜진 것은 bridgeOn으로 흉내).
  await context.addInitScript(() => {
    const click = HTMLAnchorElement.prototype.click;
    window.__bridgeLinks = [];
    HTMLAnchorElement.prototype.click = function () { if (String(this.href).startsWith("curriculum-ai:")) { window.__bridgeLinks.push(this.href); return; } return click.call(this); };
  });
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => { if (m.type() === "error") logs.push(`error: ${m.text()}`); });
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("dialog", (d) => d.accept());
  const requests = [];
  let bridgeOn = false;
  let fakeTimetable = null;
  const answerFor = async (body) => {
    const problem = JSON.parse(String(body.messages?.[0]?.content?.[0]?.text || "").replace(/^자료\(JSON\):\n/, ""));
    let answer;
    if (problem.groups) {
      // 6단계: 분반을 블록에 차례로(블록당 최대 분반 안에서)
      answer = { note: "가짜 AI", groups: problem.groups.map((group) => {
        const used = {};
        return { groupId: group.groupId, placement: group.sections.map((section, index) => {
          let pick = group.blocks[index % group.blocks.length];
          for (let k = 0; k < group.blocks.length && (used[pick.id] || 0) >= (pick.maxSections ?? Infinity); k += 1) pick = group.blocks[(index + k + 1) % group.blocks.length];
          used[pick.id] = (used[pick.id] || 0) + 1;
          return { sectionId: section.id, blockId: pick.id };
        }) };
      }) };
    } else {
      // 7단계(학기·학년 part마다 한 번): 앱 풀이기 배치를 그 part의 AI 답 모양으로(가짜 AI가 '좋은 답'을 내는 흉내 — 검사·저장 흐름은 화면이 함)
      if (!fakeTimetable) fakeTimetable = await page.evaluate(() => {
        const prepared = timetableSolveInputs();
        return timetableSolve(prepared.inputs, { seed: 3, iterations: 40000 }).layers;
      });
      const layer = fakeTimetable[problem.part.semester];
      answer = { note: "가짜 AI",
        lessons: problem.lessons.map((lesson) => ({ id: lesson.id, slots: (layer.lessons[lesson.id]?.slots || []).filter(Boolean), teacherId: layer.lessons[lesson.id]?.teacherId || "" })),
        blocks: problem.blocks.map((block) => ({ id: block.id, slots: (layer.blocks[block.id]?.slots || []).filter(Boolean) })), creative: [] };
    }
    return answer;
  };
  await context.route("https://api.anthropic.com/**", async (route) => {
    const request = route.request();
    const body = JSON.parse(request.postData() || "{}");
    requests.push({ via: "api", headers: request.headers(), body });
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: sse(JSON.stringify(await answerFor(body))) });
  });
  // 가짜 연결 프로그램(ai-bridge.cjs와 같은 주소·모양). 꺼져 있을 때는 연결을 끊는다.
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "content-type": "application/json" };
  await context.route("http://127.0.0.1:8765/**", async (route) => {
    const request = route.request();
    if (!bridgeOn) return route.abort();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (request.url().endsWith("/health")) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, version: 1 }) });
    const body = JSON.parse(request.postData() || "{}");
    requests.push({ via: "cli", headers: request.headers(), body });
    await route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ text: JSON.stringify(await answerFor(body)) }) });
  });
  const restore = async (file) => {
    await page.locator("#workspaceDataMenu summary").click();
    const nav = page.waitForEvent("load", { timeout: 30000 }).catch(() => null);
    await page.locator("#restoreWorkspaceBackup").setInputFiles(file);
    await page.locator("#appConfirmDialog[open] #appConfirmOk").click({ timeout: 10000 }).catch(() => {});
    await nav; await sleep(2500);
  };
  await page.goto(url); await page.waitForLoadState("networkidle"); await sleep(1000);
  await restore(BACKUP);
  const dialog = page.locator("#aiSchedulerDialog");

  console.log("▶ 7단계 시간표: AI로 편성");
  await page.getByRole("button", { name: /7\. 시간표/ }).click();
  const panel = page.locator("#workflowStep6Panel");
  await panel.waitFor({ state: "visible" }); await sleep(500);
  const aiButton = panel.locator("#timetableAi");
  check(await aiButton.isVisible() && /AI로 편성/.test(clean(await aiButton.innerText())) && /primary/.test(await aiButton.getAttribute("class")), "메인 단추 'AI로 편성'", clean(await panel.locator("#timetableRunBar").innerText()));
  check(/예비/.test(clean(await panel.locator("#timetableRun").innerText())), "앱 계산은 예비 단추로 남음");
  await aiButton.click();
  await dialog.waitFor({ state: "visible" });
  await dialog.locator("#aiSchedulerBridge[data-state='off']").waitFor({ timeout: 10000 });
  check(await dialog.locator("#aiSchedulerStart").isDisabled() && /node ai-bridge\.cjs/.test(clean(await dialog.locator("#aiSchedulerBridge").innerText())), "CLI 기본: 연결 프로그램이 꺼져 있으면 실행 방법 안내 + 시작 단추 꺼짐");
  await dialog.screenshot({ path: path.join(OUT, "01-dialog-bridge-off.png") });
  check(await dialog.locator("#aiSchedulerInstall[open]").count() === 1 && /--install/.test(clean(await dialog.locator("#aiSchedulerInstall").innerText())), "처음이면 '처음 한 번만: 이 PC에 설치'(--install)가 펼쳐져 있음");
  await dialog.locator("#aiSchedulerLaunch").click();
  await dialog.locator("#aiSchedulerBridge[data-state='starting']").waitFor({ timeout: 5000 });
  check((await page.evaluate(() => window.__bridgeLinks)).includes("curriculum-ai://start"), "'연결 프로그램 켜기' → curriculum-ai:// 링크를 열고 켜질 때까지 확인");
  bridgeOn = true;
  await dialog.locator("#aiSchedulerBridge[data-state='ok']").waitFor({ timeout: 10000 });
  check(await page.evaluate(() => localStorage.getItem("ai-bridge-linked")) === "1", "켜지면 이 PC를 '설치됨'으로 기억");
  // 다음부터는 꺼져 있으면 'AI로 편성'을 누르는 것만으로 링크를 연다
  bridgeOn = false;
  await dialog.locator("#aiSchedulerClose").click();
  await page.evaluate(() => { AI_SCHEDULER_VIEW.bridge = "off"; window.__bridgeLinks = []; });
  await aiButton.click();
  await dialog.locator("#aiSchedulerBridge[data-state='starting']").waitFor({ timeout: 5000 });
  check((await page.evaluate(() => window.__bridgeLinks)).length === 1, "설치된 PC: 꺼져 있으면 'AI로 편성'만 눌러도 저절로 켬");
  bridgeOn = true;
  await dialog.locator("#aiSchedulerBridge[data-state='ok']").waitFor({ timeout: 10000 });
  await dialog.locator("#aiSchedulerRecheck").click().catch(() => {});
  await dialog.locator("#aiSchedulerBridge[data-state='ok']").waitFor({ timeout: 10000 });
  check(await dialog.locator("#aiSchedulerStart").isEnabled(), "연결 프로그램이 켜지면 시작 가능");
  const runOnce = async (label) => {
    const count = requests.length;
    await dialog.locator("#aiSchedulerStart").click();
    await dialog.locator("#aiSchedulerLog li").first().waitFor({ timeout: 240000 });
    await dialog.locator("#aiSchedulerStart").waitFor({ timeout: 240000 });
    const logText = clean(await dialog.locator("#aiSchedulerLog").innerText());
    const progress = clean(await dialog.locator("#aiSchedulerProgress").innerText());
    check(/1번째 안/.test(logText) && /저장했습니다/.test(progress), `${label}: 1번째 안 검사 → 결과 저장`, { logText, progress });
    return requests.slice(count);
  };
  const viaCli = await runOnce("CLI");
  check(viaCli.length > 0 && viaCli.every((item) => item.via === "cli") && viaCli[0].body.schema?.type === "object" && viaCli[0].body.system, "CLI: 연결 프로그램으로 시스템 문장·형식·대화를 보냄");
  check(!/"name"\s*:/.test(JSON.stringify(viaCli[0].body.messages)), "요청 자료에 이름 칸 없음");
  const partsAsked = viaCli.map((item) => JSON.parse(item.body.messages[0].content[0].text.replace(/^자료\(JSON\):\n/, "")).part);
  check(partsAsked.length > 1 && partsAsked.every((part) => part?.semester && part?.grade), "7단계는 학기·학년(part)마다 나눠 물음", partsAsked.map((part) => `${part?.semester}:${part?.grade}`).join(" "));
  await dialog.screenshot({ path: path.join(OUT, "02-dialog-done.png") });
  // API 키 방식으로 바꾸기
  await dialog.locator("#aiSchedulerSettings summary").click().catch(() => {});
  if (!(await dialog.locator("#aiSchedulerTransport").isVisible())) await dialog.locator("#aiSchedulerSettings summary").click();
  await dialog.locator("#aiSchedulerTransport").selectOption("api");
  await dialog.locator("#aiSchedulerNoKey").waitFor({ timeout: 5000 });
  check(await dialog.locator("#aiSchedulerStart").isDisabled(), "API 방식: 키가 없으면 안내 + 시작 단추 꺼짐");
  await dialog.locator("#aiSchedulerKeyInput").fill("sk-ant-test-key");
  await dialog.locator("#aiSchedulerSaveSettings").click();
  check(!(await dialog.locator("#aiSchedulerNoKey").count()) && await dialog.locator("#aiSchedulerStart").isEnabled(), "키 저장 뒤 시작 가능");
  check(!(await page.evaluate(() => JSON.stringify(workspacePayload()).includes("sk-ant-test-key"))), "API 키는 작업 자료(백업)에 들어가지 않음");
  const viaApi = await runOnce("API");
  const first = viaApi[0];
  check(first && first.via === "api" && first.headers["x-api-key"] === "sk-ant-test-key" && first.headers["anthropic-dangerous-direct-browser-access"] === "true" && first.body.output_config?.format?.type === "json_schema", "API: 키·브라우저 머리글·구조화 출력", first && { model: first.body.model });
  // 다시 CLI로
  if (!(await dialog.locator("#aiSchedulerTransport").isVisible())) await dialog.locator("#aiSchedulerSettings summary").click();
  await dialog.locator("#aiSchedulerTransport").selectOption("cli");
  await dialog.locator("#aiSchedulerBridge[data-state='ok']").waitFor({ timeout: 10000 });
  await dialog.locator("#aiSchedulerClose").click();
  await sleep(500);
  const summary = panel.locator("#timetableResultSummary");
  check(await summary.isVisible(), "7단계 결과 요약이 보임", clean(await summary.innerText().catch(() => "")));
  check((await panel.locator("#timetableResultStale").count()) === 0, "지금 조건의 결과(바뀌기 전 결과 아님)");
  await panel.screenshot({ path: path.join(OUT, "03-step7-result.png") });

  console.log("▶ 6단계 분반 편성: AI로 편성");
  const before = requests.length;
  await page.getByRole("button", { name: /6\. 분반 편성/ }).click();
  const step6 = page.locator("#workflowStep8Panel");
  await step6.waitFor({ state: "visible" }); await sleep(800);
  const csButton = step6.locator("#classSectionsAi");
  check(await csButton.isVisible() && /primary/.test(await csButton.getAttribute("class")), "6단계 메인 단추 'AI로 편성'");
  await csButton.click();
  await dialog.waitFor({ state: "visible" });
  check(/분반/.test(clean(await dialog.locator("#aiSchedulerTitle").innerText())), "분반 편성 팝업");
  await dialog.locator("#aiSchedulerStart").click();
  await dialog.locator("#aiSchedulerLog li").first().waitFor({ timeout: 240000 });
  await dialog.locator("#aiSchedulerStart").waitFor({ timeout: 240000 });
  check(requests.length > before && requests[before].via === "cli", "6단계 요청을 연결 프로그램으로 보냄");
  const sectionsBody = JSON.stringify(requests[before]?.body.messages || []);
  check(!/\d+-\d+-\d+/.test(sectionsBody.replace(/"(?:id|sectionId)":"[^"]*"/g, "")), "학생 키(학년-반-번호)를 보내지 않음");
  const progress = clean(await dialog.locator("#aiSchedulerProgress").innerText());
  check(/저장했습니다/.test(progress), "6단계 결과 저장", progress);
  await dialog.locator("#aiSchedulerClose").click();
  await sleep(500);
  check(/AI 편성/.test(clean(await step6.locator("#classSectionsStatus").innerText())), "6단계 상태 줄에 AI 편성", clean(await step6.locator("#classSectionsStatus").innerText()));
  await step6.screenshot({ path: path.join(OUT, "04-step6-result.png") });

  // 연결 프로그램이 꺼져 있을 때(일부러 끊은 확인 요청) 브라우저가 남기는 'Failed to load resource'는 빼고 본다
  const realLogs = logs.filter((line) => !/Failed to load resource: net::ERR_FAILED/.test(line));
  check(!realLogs.length, "콘솔 오류 없음(꺼진 연결 프로그램 확인 요청 제외)", realLogs.slice(0, 5));
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ problems, requests: requests.length, logs }, null, 2));
  await browser.close(); server.close();
  console.log(problems.length ? `문제 ${problems.length}건` : "모두 통과");
  process.exit(problems.length ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
