// 편제 점검 AI 검증 화면 확인(사용자처럼 클릭): 하네스 백업 복원 → 1단계 편제표 카드 '점검' → 점검표 팝업 'AI로 검증'
// → AI 팝업(연결 프로그램 켜짐) → 시작 → 1번째 답(편제표에 없는 과목) 되돌려 보냄 → 2번째 답 저장 → 점검표에 'AI 검증' 상자·'AI:' 표시
// → 엑셀에 'AI 검증' 시트 → 기준값을 바꾸면 '지난 결과' 표시 → 새로 고쳐도 남음.
// 연결 프로그램(127.0.0.1:8765)은 가짜 응답으로 막는다(실제 AI 요청 없음).
// 사용: node e2e/run.cjs --seed 1 --out /tmp/e2e  →  node e2e/compliance-ai-ui.cjs /tmp/pc-ai /tmp/e2e/downloads/workspace-backup.json.gz
const path = require("path"), fs = require("fs");
const { execFileSync } = require("child_process");
const ROOT = path.join(__dirname, "..");
const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const { chromium } = require(path.join(globalRoot, "playwright"));
const { startStaticServer } = require(path.join(ROOT, "e2e/lib/static-server.cjs"));
const OUT = process.argv[2]; const BACKUP = process.argv[3];
if (!OUT || !BACKUP) { console.error("사용: node e2e/compliance-ai-ui.cjs <출력 폴더> <백업 .json.gz>"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const check = (ok, message, detail) => { if (!ok) { problems.push({ message, detail }); console.log("  ✗", message, detail ? JSON.stringify(detail).slice(0, 500) : ""); } else console.log("  ✓", message); };
const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

(async () => {
  const { server, url } = await startStaticServer(ROOT);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, locale: "ko-KR", deviceScaleFactor: 2, acceptDownloads: true });
  await context.route(/supabase\.co|googleapis|gstatic/, (route) => route.abort());
  const page = await context.newPage();
  const logs = [];
  page.on("console", (m) => { if (m.type() === "error") logs.push(`error: ${m.text()}`); });
  page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
  page.on("dialog", (d) => d.accept());
  const requests = [];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "content-type": "application/json" };
  await context.route("http://127.0.0.1:8765/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (request.url().endsWith("/health")) return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ ok: true, version: 1 }) });
    const body = JSON.parse(request.postData() || "{}");
    requests.push(body);
    const problem = JSON.parse(String(body.messages?.[0]?.content?.[0]?.text || "").replace(/^자료\(JSON\):\n/, ""));
    const first = problem.subjects[0].names[0];
    const answer = { summary: "가짜 AI: 규칙 결과를 대부분 같다고 봅니다.",
      items: problem.ruleResults.map((item) => ({ id: item.id, verdict: item.id === "a1" ? "disagree" : "agree", reason: item.id === "a1" ? "가짜 근거: 창체 학기 배치를 다시 보세요." : "" })),
      findings: [{ level: "확인필요", title: "가짜 발견", subjects: requests.length === 1 ? ["양자역학"] : [first], reason: "가짜 근거", suggestion: "가짜 제안" }] };
    await route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ text: JSON.stringify(answer) }) });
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

  const openCompliance = async () => {
    await page.getByRole("button", { name: /1\. 편제표/ }).first().click();
    await sleep(600);
    const card = page.locator("[data-plan-compliance^='cohort:']").first();
    await card.click();
    const dialog = page.locator("#planComplianceDialog");
    await dialog.waitFor({ state: "visible" });
    return dialog;
  };
  console.log("▶ 편제 점검 팝업 → AI로 검증");
  const pc = await openCompliance();
  const aiOpen = pc.locator("#planComplianceAiOpen");
  check(await aiOpen.isVisible(), "점검표 위 'AI로 검증' 단추", clean(await pc.locator(".plan-compliance-recheck").innerText()));
  const statusBefore = await pc.locator("[data-pc-item] .plan-compliance-result b").allInnerTexts();
  await aiOpen.click();
  const ai = page.locator("#aiSchedulerDialog");
  await ai.waitFor({ state: "visible" });
  check(/편제 점검 검증/.test(clean(await ai.locator("#aiSchedulerTitle").innerText())), "AI 팝업 제목 'AI 편제 점검 검증'");
  check(/학생 자료 없음/.test(clean(await ai.innerText())), "보내는 자료 안내");
  await ai.locator("#aiSchedulerBridge[data-state='ok']").waitFor({ timeout: 10000 });
  await ai.locator("#aiSchedulerStart").click();
  await ai.locator("#aiSchedulerLog li").nth(1).waitFor({ timeout: 60000 });
  await ai.locator("#aiSchedulerStart").waitFor({ timeout: 60000 });
  const logText = clean(await ai.locator("#aiSchedulerLog").innerText());
  const progress = clean(await ai.locator("#aiSchedulerProgress").innerText());
  check(/1번째 답: 편제표에 없는 과목 1/.test(logText) && /2번째 답: 항목·과목이 모두 편제표와 맞습니다/.test(logText), "틀린 과목은 되돌려 보내 고친 답을 받음", logText);
  check(/점검표에 표시했습니다/.test(progress) && /다르게 본 항목 1개/.test(progress), "마침 문장", progress);
  check(requests.length === 2 && /양자역학/.test(JSON.stringify(requests[1].messages.at(-1))), "2번째 요청에 앱 검사 결과를 담아 보냄");
  const sentText = JSON.stringify(requests[0]);
  const fileName = await page.evaluate(() => state.curriculumCohorts && Object.values(state.curriculumCohorts).map((item) => item?.fileName).filter(Boolean));
  check(!fileName.some((name) => sentText.includes(name)) && !/학교/.test(JSON.parse(requests[0].messages[0].content[0].text.replace(/^자료\(JSON\):\n/, "")).plan.type), "파일 이름을 보내지 않음", fileName);
  await ai.screenshot({ path: path.join(OUT, "01-ai-dialog.png") });
  await ai.locator("#aiSchedulerClose").click();
  await sleep(400);

  const box = pc.locator("#planComplianceAi");
  check(await box.isVisible() && (await box.getAttribute("data-stale")) === "0", "점검표에 'AI 검증' 상자", clean(await box.innerText().catch(() => "")));
  check(/다르게 본 항목 1/.test(clean(await box.locator("summary").innerText())) && /가짜 발견/.test(clean(await box.innerText())), "요약 줄·더 찾은 점");
  const a1 = pc.locator("[data-pc-item='a1']");
  check(/AI: 다르게 봄/.test(clean(await a1.innerText())) && /창체 학기 배치/.test(clean(await a1.innerText())), "1번 항목 'AI: 다르게 봄' + 근거");
  check(/AI: 같음/.test(clean(await pc.locator("[data-pc-item='a2']").innerText())), "2번 항목 'AI: 같음'");
  const statusAfter = await pc.locator("[data-pc-item] .plan-compliance-result b").allInnerTexts();
  check(JSON.stringify(statusBefore) === JSON.stringify(statusAfter), "점검 결과(O/확인필요)는 그대로");
  await pc.screenshot({ path: path.join(OUT, "02-compliance-ai.png") });

  console.log("▶ 엑셀 내보내기");
  const downloadPromise = page.waitForEvent("download");
  await pc.locator("[data-pc-action='export']").click();
  const download = await downloadPromise;
  const xlsx = path.join(OUT, "compliance.xlsx");
  await download.saveAs(xlsx);
  const workbook = execFileSync("unzip", ["-p", xlsx, "xl/workbook.xml"], { encoding: "utf8" });
  check(/name="AI 검증"/.test(workbook), "엑셀에 'AI 검증' 시트", workbook.match(/<sheet [^>]+>/g));

  console.log("▶ 기준값을 바꾸면 지난 결과로 표시");
  await pc.locator("[data-pc-action='settings']").click();
  const settings = page.locator("#planComplianceSettingsDialog");
  await settings.waitFor({ state: "visible" });
  const total = settings.locator("[data-pc-setting='subjects']");
  await total.fill("200"); await total.press("Tab"); await sleep(300);
  await settings.locator("button[type='submit']").click();
  await sleep(400);
  check((await pc.locator("#planComplianceAi").getAttribute("data-stale")) === "1" && /다시 검증/.test(clean(await pc.locator("#planComplianceAi").innerText())), "기준이 바뀌면 '지난 결과' 안내");
  await pc.locator("[data-pc-action='settings']").click();
  await settings.locator("[data-pc-action='reset-settings']").click();
  await settings.locator("button[type='submit']").click();
  await sleep(400);
  check((await pc.locator("#planComplianceAi").getAttribute("data-stale")) === "0", "기준을 되돌리면 다시 최신 결과");

  console.log("▶ 새로 고친 뒤에도 남음");
  await page.reload(); await page.waitForLoadState("networkidle"); await sleep(2500);
  const pc2 = await openCompliance();
  check(await pc2.locator("#planComplianceAi").isVisible() && /AI: 다르게 봄/.test(clean(await pc2.locator("[data-pc-item='a1']").innerText())), "새로 고친 뒤에도 AI 검증 결과가 보임");

  check(!logs.length, "콘솔 오류 없음", logs.slice(0, 5));
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ problems, requests: requests.length, logs }, null, 2));
  await browser.close(); server.close();
  console.log(problems.length ? `문제 ${problems.length}건` : "모두 통과");
  process.exit(problems.length ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
