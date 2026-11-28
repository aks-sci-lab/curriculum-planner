// 편제 점검 AI 검증(curriculum-compliance.js 'AI 검증(순수 계산)' + ai-scheduler.js 되돌려 보내기 반복). AI는 가짜 전송으로 대신한다. 모든 자료는 합성이다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const plain = (value) => JSON.parse(JSON.stringify(value));
const pure = (file) => {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const marker = source.indexOf("\n// ---- 앱 연결");
  return marker >= 0 ? source.slice(0, marker) : source;
};

function context() {
  const ctx = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(root, "curriculum-subject-list.js"), "utf8"), ctx);
  vm.runInContext(pure("course-checks.js"), ctx);
  vm.runInContext(pure("curriculum-compliance.js"), ctx);
  vm.runInContext(pure("ai-scheduler.js"), ctx);
  return ctx;
}

let nextId = 1;
const subject = (name, area, kind, credits, extra = {}) => ({ id: `s${nextId++}`, category: "학교 지정 교육과정", area, kind, name, base: "4", op: "4", credits, texts: {}, cross: null, note: "", ...extra });
function plan(mathCredit = 4) {
  nextId = 1;
  const subjects = [
    subject("공통국어1", "국어", "공통", { sem11: 4 }), subject("공통수학1", "수학", "공통", { sem11: mathCredit }),
    subject("미적분Ⅰ", "수학", "일반선택", { sem21: 4 }), subject("체육1", "체육", "일반선택", { sem11: 2 }, { base: "3", op: "2" }),
    subject("물리학", "과학", "일반선택", {}, { category: "학생 선택 교육과정" }), subject("화학", "과학", "일반선택", {}, { category: "학생 선택 교육과정" })
  ];
  return { planData: { subjects, groups: [{ id: "g1", fields: ["sem21"], pick: 1, credit: 4, members: ["s5", "s6"] }] }, rows: [["2026학년도 입학생 교육과정 편제표"]] };
}
const report = (ctx, layout = plan()) => ctx.planComplianceReport(layout, { cohortYear: "2026" });
const goodAnswer = (rep) => ({ summary: "규칙 결과와 대체로 같습니다.",
  items: rep.items.map((item) => ({ id: item.id, verdict: item.id === "a2" ? "disagree" : "agree", reason: item.id === "a2" ? "과학 선택 학점이 더 있습니다." : "" })),
  findings: [{ level: "참고", title: "미적분 위계", subjects: ["미적분 Ⅰ"], reason: "공통수학2가 없습니다.", suggestion: "공통수학2 편성 검토" }] });

test("문제 요약: 과목·묶음·점검 결과만 담고, 편제표가 바뀌면 서명이 달라진다", () => {
  const ctx = context();
  const rep = report(ctx);
  const problem = plain(ctx.planComplianceAiProblem(rep, { type: "cohort", year: "2026", rules: [{ before: "미적분Ⅰ", after: "미적분Ⅱ" }] }));
  assert.equal(problem.ruleResults.length, 20);
  assert.deepEqual(problem.subjects.find((row) => row.names[0] === "공통수학1").credits, { "1-1": 4 });
  assert.deepEqual(problem.groups[0].options, ["물리학", "화학"]);
  assert.deepEqual(problem.prerequisites, ["미적분Ⅰ → 미적분Ⅱ"]);
  assert.ok(!JSON.stringify(problem).includes("교육과정 편제표"), "편제표 제목(학교 이름이 들어갈 수 있음)은 보내지 않음");
  const again = ctx.planComplianceAiSignature(ctx.planComplianceAiProblem(report(ctx), { type: "cohort", year: "2026" }));
  assert.equal(ctx.planComplianceAiSignature(ctx.planComplianceAiProblem(rep, { type: "cohort", year: "2026" })), again);
  const changed = ctx.planComplianceAiSignature(ctx.planComplianceAiProblem(report(ctx, plan(3)), { type: "cohort", year: "2026" }));
  assert.notEqual(changed, again);
});

test("AI 답 검사: 없는 항목·빠진 항목·편제표에 없는 과목을 되돌려 보낼 문장으로", () => {
  const ctx = context();
  const rep = report(ctx);
  const good = ctx.planComplianceAiCheck(rep, goodAnswer(rep));
  assert.equal(good.ok, true);
  assert.deepEqual(plain(good.clean.findings[0].subjects), ["미적분Ⅰ"], "띄어쓰기가 달라도 편제표 이름으로 맞춤");
  assert.equal(good.clean.items.a2.verdict, "disagree");
  const bad = goodAnswer(rep);
  bad.items = bad.items.filter((item) => item.id !== "a5");
  bad.items.push({ id: "a99", verdict: "agree", reason: "" });
  bad.findings.push({ level: "확인필요", title: "없는 과목", subjects: ["양자역학"], reason: "", suggestion: "" });
  const checked = ctx.planComplianceAiCheck(rep, bad);
  assert.equal(checked.ok, false);
  assert.deepEqual(plain(checked.counts), { format: 0, unknownItem: 1, missingItem: 1, unknownSubject: 1 });
  assert.ok(checked.lines.some((line) => line.includes("'양자역학'")));
  assert.deepEqual(plain(checked.clean.findings[1].unknown), ["양자역학"]);
  assert.equal(ctx.planComplianceAiCheck(rep, { summary: "x" }).counts.format, 1);
});

test("되돌려 보내기: 첫 답이 틀리면 고친 답을 받아 쓴다", async () => {
  const ctx = context();
  const rep = report(ctx);
  const bad = goodAnswer(rep);
  bad.findings[0].subjects = ["양자역학"];
  const answers = [bad, goodAnswer(rep)];
  const sent = [];
  const outcome = await ctx.aiSchedulerLoop({
    rounds: 2, system: ctx.PLAN_COMPLIANCE_AI_SYSTEM, schema: ctx.PLAN_COMPLIANCE_AI_SCHEMA, problem: ctx.planComplianceAiProblem(rep, {}),
    transport: async (request) => { sent.push(plain(request.messages)); return JSON.stringify(answers.shift()); },
    evaluate: async (answer) => { const checked = ctx.planComplianceAiCheck(rep, answer); return { review: checked, payload: checked.clean }; }
  });
  assert.equal(outcome.best.round, 2);
  assert.equal(outcome.best.review.ok, true);
  assert.ok(sent[1].at(-1).content.includes("양자역학"), "위반 문장을 AI에게 보냄");
});

test("저장 정리: AI 검증만 있는 편제표도 남기고, 모르는 값은 버린다", () => {
  const ctx = context();
  const state = plain(ctx.planComplianceNormalizeState({ plans: {
    "cohort:2026": { ai: { at: "2026-11-28T10:00:00Z", model: "m", sig: "s", summary: "요약", items: { a1: { verdict: "agree", reason: "" }, zz: { verdict: "agree" }, a2: { verdict: "??" } },
      findings: [{ level: "엉뚱", title: "t", subjects: ["화학"], reason: "r", suggestion: "" }], unresolved: 1 } },
    "cohort:2025": { ai: "깨진 값" }
  } }));
  assert.deepEqual(Object.keys(state.plans), ["cohort:2026"]);
  const ai = state.plans["cohort:2026"].ai;
  assert.deepEqual(ai.items, { a1: { verdict: "agree", reason: "" }, a2: { verdict: "unsure", reason: "" } });
  assert.equal(ai.findings[0].level, "참고");
  assert.equal(ai.unresolved, 1);
});

test("엑셀 'AI 검증' 시트: 항목마다 앱 결과와 AI 판단을 나란히", () => {
  const ctx = context();
  const rep = report(ctx);
  const ai = ctx.planComplianceAiNormalize({ at: "2026-11-28T10:00:00Z", model: "m", sig: "s", ...ctx.planComplianceAiCheck(rep, goodAnswer(rep)).clean });
  const sheet = plain(ctx.planComplianceAiSheetRows(rep, ai, "AI 검증", true));
  assert.ok(sheet.rows[1][0].v.includes("다시 검증 필요"));
  const a2 = sheet.rows.find((row) => row[0]?.v === 2);
  assert.equal(a2[3].v, "다르게 봄");
  assert.ok(sheet.rows.some((row) => row[1]?.v === "미적분 위계" && row[2].v === "미적분Ⅰ"));
  assert.deepEqual(plain(ctx.planComplianceAiCounts(ai)), { disagree: 1, unsure: 0, findings: 1, check: 0 });
});
