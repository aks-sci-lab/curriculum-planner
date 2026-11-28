// AI 편성(ai-scheduler.js): 문제 요약·AI 안 넣기·검사·되돌려 보내기 반복. AI는 가짜 전송(정해 둔 답)으로 대신한다. 모든 자료는 합성이다.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));

function context() {
  const ctx = vm.createContext({ console });
  for (const file of ["timetable.js", "timetable-solve.js", "class-sections.js", "ai-scheduler.js"]) vm.runInContext(read(file), ctx);
  return ctx;
}

// 작은 학교(tests/timetable-solve.test.cjs와 같은 모양): 학년마다 3반, 월~금 6교시, 전교 창체 월1.
function small() {
  const teachers = [];
  const staff = (department, count) => { for (let n = 1; n <= count; n += 1) teachers.push({ id: `${department}${n}`, name: `${department}${n}`, departments: [department] }); };
  for (const [department, count] of Object.entries({ 국어: 3, 수학: 3, 영어: 3, 사회: 1, 과학: 1, 체육: 2, 음악: 1, 미술: 1, 진로: 1, 선택가: 2, 선택나: 2, 선택다: 2 })) staff(department, count);
  const sections = (prefix, hours) => ["선택가", "선택나", "선택다"].map((department, index) => ({ id: `${prefix}-${index + 1}`, subject: `${department} 과목`, department, credits: hours }));
  return {
    semester: "1", days: "월,화,수,목,금", periods: 6, lunchAfter: { 3: 3 },
    grades: [{ grade: "1", classes: 3 }, { grade: "2", classes: 3 }, { grade: "3", classes: 3 }],
    creative: { school: 1, schoolTimes: ["월1"] }, teachers,
    lessons: [
      ...[["국어", 4], ["수학", 4], ["영어", 4], ["사회", 3], ["과학", 3], ["체육", 2], ["음악", 2], ["미술", 2]].map(([subject, hours]) => ({ id: `1${subject}`, grade: "1", subject, department: subject, hours })),
      ...[["국어", 4], ["수학", 4], ["영어", 4], ["체육", 2]].map(([subject, hours]) => ({ id: `2${subject}`, grade: "2", subject: `${subject}Ⅱ`, department: subject, hours })),
      { id: "3체육", grade: "3", subject: "스포츠", department: "체육", hours: 2 }, { id: "3진로", grade: "3", subject: "진로", department: "진로", hours: 1 }
    ],
    blocks: [
      ...["a", "b"].map((id) => ({ id: `2${id}`, grade: "2", label: `${id}블록`, sections: sections(`2${id}`, 3) })),
      ...["a", "b", "c"].map((id) => ({ id: `3${id}`, grade: "3", label: `${id}블록`, sections: sections(`3${id}`, 4) }))
    ],
    rules: { maxPerDay: 6, run: 3, runLunch: 0, maxHours: 22 }
  };
}

// 앱 풀이기 결과를 'AI 답' 모양으로 바꾼다(좋은 답 흉내).
function planFrom(result) {
  return { note: "", semesters: Object.entries(result.layers).map(([semester, layer]) => ({ semester,
    lessons: Object.entries(layer.lessons).map(([id, item]) => ({ id, slots: item.slots.filter(Boolean), teacherId: item.teacherId || "" })),
    blocks: Object.entries(layer.blocks).map(([id, item]) => ({ id, slots: item.slots.filter(Boolean) })), creative: [] })) };
}

test("시간표 문제 요약: 수업 id·후보 교사·블록·실제 시각, 성명 없음, 조건 문장은 설정값에서", () => {
  const ctx = context();
  const problem = plain(ctx.aiSchedulerTimetableProblem({ 1: small() }));
  const semester = problem.semesters[0];
  assert.equal(semester.semester, "1");
  const lesson = semester.lessons.find((item) => item.id === "1국어@1-1");
  assert.deepEqual([lesson.hours, lesson.candidates], [4, ["국어1", "국어2", "국어3"]]);
  assert.deepEqual(semester.blocks.find((item) => item.id === "3a").classes, ["3-1", "3-2", "3-3"]);
  assert.equal(semester.grades.find((item) => item.grade === "3").lunchAfter, 3);
  assert.ok(semester.everyoneBusy.includes("월-1"), "전교 창체 시각은 모든 교사가 묶임");
  assert.ok(!JSON.stringify(problem).includes("\"name\""), "교사 이름은 보내지 않는다");
  assert.ok(problem.rules.some((line) => line.includes("하루 최대 6시간")));
  assert.ok(problem.rules.some((line) => line.includes("점심")));
});

test("시간표: AI 안을 고정으로 넣어 만든 결과는 그 배치 그대로이고, 검증기가 조건을 센다", () => {
  const ctx = context();
  const inputs = { 1: small() };
  const good = plain(ctx.timetableSolve(inputs, { seed: 3, iterations: 60000 }));
  const applied = plain(ctx.aiSchedulerTimetableApply(inputs, planFrom(good)));
  assert.deepEqual(applied["1"].pins.lessons["1국어@1-1"], good.layers["1"].lessons["1국어@1-1"].slots.filter(Boolean));
  assert.equal(inputs[1].pins, undefined, "원래 입력은 그대로");
  const rebuilt = plain(ctx.timetableSolve(applied, { seed: 1, iterations: 0, rounds: 0 }));
  const review = plain(ctx.aiSchedulerTimetableReview(rebuilt, plain(ctx.timetableValidate(inputs, rebuilt))));
  assert.deepEqual([review.ok, review.counts.errors, review.counts.hard, review.counts.unplaced], [true, 0, 0, 0], review.lines.join("\n"));
  for (const [id, item] of Object.entries(good.layers["1"].lessons)) assert.deepEqual([...rebuilt.layers["1"].lessons[id].slots].sort(), [...item.slots].sort(), id);
  // 같은 반 두 수업을 같은 칸에 두면: 하나는 그 칸에 못 놓았다고 알리고 점수가 나빠진다
  const bad = planFrom(good);
  const lessons = bad.semesters[0].lessons;
  const a = lessons.find((item) => item.id === "1국어@1-1");
  const b = lessons.find((item) => item.id === "1수학@1-1");
  b.slots = [...a.slots];
  const broken = plain(ctx.timetableSolve(ctx.aiSchedulerTimetableApply(inputs, bad), { seed: 1, iterations: 0, rounds: 0 }));
  const worse = plain(ctx.aiSchedulerTimetableReview(broken, plain(ctx.timetableValidate(inputs, broken))));
  assert.equal(worse.ok, false);
  assert.ok(worse.score > review.score);
  assert.ok(worse.lines.some((line) => line.startsWith("[배치 실패]")), worse.lines.join("\n"));
});

test("되돌려 보내기: 첫 안의 위반을 문장으로 보내고, 고친 안이 조건을 다 지키면 멈춘다", async () => {
  const ctx = context();
  const inputs = { 1: small() };
  const good = plainFromCtx(ctx, inputs);
  const first = planFrom(good);
  first.semesters[0].lessons.find((item) => item.id === "1수학@1-1").slots = [...first.semesters[0].lessons.find((item) => item.id === "1국어@1-1").slots];
  const answers = [JSON.stringify(first), JSON.stringify(planFrom(good)), JSON.stringify(planFrom(good))];
  const requests = [];
  const outcome = await ctx.aiSchedulerLoop({
    system: ctx.AI_SCHEDULER_TIMETABLE_SYSTEM, schema: ctx.AI_SCHEDULER_TIMETABLE_SCHEMA, problem: ctx.aiSchedulerTimetableProblem(inputs), rounds: 3,
    transport: async (request) => { requests.push(plain(request)); return answers[requests.length - 1]; },
    evaluate: async (plan) => {
      const result = ctx.timetableSolve(ctx.aiSchedulerTimetableApply(inputs, plan), { seed: 1, iterations: 0, rounds: 0 });
      return { review: ctx.aiSchedulerTimetableReview(result, ctx.timetableValidate(inputs, result)), payload: result };
    }
  });
  assert.equal(requests.length, 2, "두 번째 안이 다 지켜서 세 번째는 묻지 않음");
  assert.deepEqual([outcome.best.round, outcome.best.review.ok, outcome.history.length], [2, true, 2]);
  const feedback = requests[1].messages.at(-1).content;
  assert.match(feedback, /위반이 있습니다/);
  assert.match(feedback, /\[배치 실패\]/);
  assert.equal(requests[1].messages[1].role, "assistant", "앞 답을 대화에 남긴다");
  // 요청 본문: 구조화 출력·스트리밍
  const body = plain(ctx.aiSchedulerClaudeBody(requests[0], { model: "claude-opus-5-5" }));
  assert.deepEqual([body.model, body.stream, body.output_config.format.type], ["claude-opus-5-5", true, "json_schema"]);
});

test("나눠 묻기: 학년마다 차례로, 앞 학년 교사 시각은 busy로, 다시 물을 땐 위반이 있는 학년만, 교사 이름은 id로", async () => {
  const ctx = context();
  const inputs = { 1: small() };
  const good = planFrom(plainFromCtx(ctx, inputs));
  const problem = ctx.aiSchedulerTimetableProblem(inputs);
  const parts = plain(ctx.aiSchedulerTimetableParts(problem));
  assert.deepEqual(parts.map((part) => part.key), ["1:1", "1:2", "1:3"]);
  const answerFor = (grade, broken) => {
    const part = parts.find((item) => item.grade === grade);
    const lessons = good.semesters[0].lessons.filter((item) => part.lessonIds.includes(item.id)).map((item) => ({ ...item }));
    if (broken) lessons.find((item) => item.id === "1수학@1-1").slots = [...lessons.find((item) => item.id === "1국어@1-1").slots];
    return JSON.stringify({ note: "", lessons, blocks: good.semesters[0].blocks.filter((item) => part.blockIds.includes(item.id)), creative: [] });
  };
  const requests = [];
  const outcome = await ctx.aiSchedulerPartsLoop({
    system: ctx.AI_SCHEDULER_TIMETABLE_SYSTEM, schema: ctx.AI_SCHEDULER_TIMETABLE_SCHEMA, problem, rounds: 3,
    transport: async (request) => {
      const data = JSON.parse(request.messages[0].content[0].text.replace(/^자료\(JSON\):\n/, ""));
      requests.push({ data, messages: plain(request.messages) });
      return answerFor(data.part.grade, data.part.grade === "1" && requests.length === 1);
    },
    evaluate: async (plan) => {
      const result = ctx.timetableSolve(ctx.aiSchedulerTimetableApply(inputs, plan), { seed: 1, iterations: 0, rounds: 0 });
      return { review: ctx.aiSchedulerTimetableReview(result, ctx.timetableValidate(inputs, result)), payload: result };
    }
  });
  assert.deepEqual(requests.map((item) => item.data.part.grade), ["1", "2", "3", "1"], "1회차는 세 학년, 2회차는 위반이 있는 1학년만");
  assert.ok(requests[0].data.lessons.every((lesson) => lesson.classId.startsWith("1-")), "그 학년 수업만 보낸다");
  assert.ok(requests[1].data.teachers.some((teacher) => teacher.busy?.length), "앞 학년이 정한 교사 시각을 busy로");
  assert.equal(requests[3].messages[1].role, "assistant");
  assert.match(requests[3].messages[2].content, /1학기 1학년/);
  assert.deepEqual([outcome.best.round, outcome.best.review.ok], [2, true]);
  // 검증기 문장의 교사 이름은 id로 바꿔 보낸다
  const review = plain(ctx.aiSchedulerTimetableReview({ violations: [{ semester: "1", rule: "maxPerDay", level: "hard", kind: "teacher", id: "국어1", cause: "홍길동 교사 월요일 5시간(하루 최대 4)." }] }, { errors: [] }, [["홍길동", "국어1"]]));
  assert.ok(!review.lines.join("").includes("홍길동"));
  assert.match(review.lines[0], /국어1/);
});

function plainFromCtx(ctx, inputs) { return plain(ctx.timetableSolve(inputs, { seed: 3, iterations: 60000 })); }

test("되돌려 보내기: JSON이 아닌 답·전송 실패", async () => {
  const ctx = context();
  let calls = 0;
  const outcome = await ctx.aiSchedulerLoop({ system: "", schema: {}, problem: {}, rounds: 2,
    transport: async () => { calls += 1; if (calls === 1) return "죄송합니다"; throw new Error("API 키가 맞지 않습니다"); },
    evaluate: async () => { throw new Error("부르면 안 됨"); } });
  assert.equal(outcome.best, null);
  assert.deepEqual(plain(outcome.history).map((item) => item.error), ["AI 답이 JSON이 아닙니다.", "API 키가 맞지 않습니다"]);
});

test("스트리밍 읽기: text_delta만 모으고 덜 온 줄은 남긴다", () => {
  const ctx = context();
  const one = plain(ctx.aiSchedulerReadSse('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"{\\"a\\""}}\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"x"}}\ndata: {"type":"content_'));
  assert.deepEqual([one.text, one.rest], ['{"a"', 'data: {"type":"content_']);
  const two = plain(ctx.aiSchedulerReadSse(`${one.rest}block_delta","index":0,"delta":{"type":"text_delta","text":":1}"}}\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n`, one));
  assert.deepEqual([two.text, two.stop], ['{"a":1}', "end_turn"]);
});

// 분반: 과목 A·B·C 한 분반씩, 블록 2개(블록당 최대 2분반). A+B, A+C를 신청한 학생 → A는 B·C와 다른 블록이어야 모두 배정.
function sectionsGroup(extra = {}) {
  const students = [];
  for (let n = 1; n <= 10; n += 1) students.push({ key: `1-1-${n}`, courses: ["A", "B"] });
  for (let n = 11; n <= 20; n += 1) students.push({ key: `1-1-${n}`, courses: ["A", "C"] });
  return { groupId: "1:1:2-1", label: "2학년 1학기", blocks: [{ id: "a", maxSections: 2 }, { id: "b", maxSections: 2 }], seed: 1,
    courses: ["A", "B", "C"].map((key) => ({ key, name: key, sections: 1, capacity: 30, department: key })), students, ...extra };
}

test("분반: 문제 요약은 과목 조합별 인원(학생 키 없음), 블록당 최대 분반을 넘기는 배치는 넣지 않음, 배정 못 한 학생을 되돌려 보냄", () => {
  const ctx = context();
  const groups = [sectionsGroup()];
  const problem = plain(ctx.aiSchedulerSectionsProblem(groups));
  assert.deepEqual(problem.groups[0].combos, [{ courses: ["A", "B"], students: 10 }, { courses: ["A", "C"], students: 10 }]);
  assert.ok(!JSON.stringify(problem).includes("1-1-"), "학생 키는 보내지 않는다");
  assert.deepEqual(problem.groups[0].sections.map((item) => item.id), ["A#1", "B#1", "C#1"]);

  const solve = (plan) => {
    const applied = ctx.aiSchedulerSectionsApply(groups, plan);
    const all = ctx.classSectionsSolveAll({ groups: applied.inputs, teachers: [], seed: 1 });
    return { applied: plain(applied), review: plain(ctx.aiSchedulerSectionsReview(all, applied.rejected)) };
  };
  const placement = (pairs) => ({ note: "", groups: [{ groupId: "1:1:2-1", placement: pairs.map(([sectionId, blockId]) => ({ sectionId, blockId })) }] });
  const bad = solve(placement([["A#1", "a"], ["B#1", "a"], ["C#1", "b"]]));
  assert.equal(bad.review.ok, false);
  assert.ok(bad.review.counts.unassigned > 0);
  assert.ok(bad.review.lines.some((line) => line.startsWith("[배정 못 함]")), bad.review.lines.join("\n"));
  const good = solve(placement([["A#1", "a"], ["B#1", "b"], ["C#1", "b"]]));
  assert.deepEqual([good.review.ok, good.review.counts.unassigned], [true, 0], good.review.lines.join("\n"));
  assert.deepEqual(good.applied.inputs[0].pins.sections, { "A#1": "a", "B#1": "b", "C#1": "b" });
  // 블록당 최대 1분반인데 둘을 한 블록에: 둘째는 넣지 않고 [최대 분반]으로 알림
  const tight = ctx.aiSchedulerSectionsApply([sectionsGroup({ blocks: [{ id: "a", maxSections: 1 }, { id: "b", maxSections: 1 }, { id: "c", maxSections: 1 }] })], placement([["A#1", "a"], ["B#1", "a"], ["C#1", "b"]]));
  assert.deepEqual(plain(tight.inputs[0].pins.sections), { "A#1": "a", "C#1": "b" });
  assert.match(tight.rejected[0], /최대 분반 1개/);
  // 배치로 못 고치는 미배정(학급 단위 과목인데 그 반이 이동 등)은 점수·되돌려 보내기에서 빼고 개수만
  const structural = plain(ctx.aiSchedulerSectionsReview({ groups: [{ groupId: "g", label: "g", result: { unassigned: [
    { studentKey: "1-1-1", courseKey: "지구과학", reason: "class-unit-other-room" },
    { studentKey: "1-1-2", courseKey: "A", reason: "too-many" }] } }] }, []));
  assert.deepEqual([structural.ok, structural.score, structural.counts.structural, structural.lines.length], [true, 0, 2, 0]);
});
