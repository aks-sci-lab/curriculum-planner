// AI 편성: 6단계 분반 편성(분반 → 블록)과 7단계 시간표(반 수업·블록·창체 → 요일·교시, 담당 교사)를 AI가 정하고,
// 앱은 지금 있는 계산·검증기로 결과를 만들어 검사한 뒤 위반을 AI에게 되돌려 보내 고치게 한다. 설계: docs/ai-scheduling-design.md.
// 위쪽은 순수 계산(DOM·state 없음, 테스트가 vm으로 올림) → `// ---- 앱 연결` 아래 전송·팝업·단추.
// 보내는 자료에는 학생 성명·교사 이름을 넣지 않는다(학생은 과목 조합별 인원, 교사는 id).

const AI_SCHEDULER_DEFAULTS = { transport: "cli", port: 8765, model: "claude-opus-5-5", rounds: 3, effort: "high", maxTokens: 64000 };
const AI_SCHEDULER_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"];

// ---- 공통: 조건 문장 ----
// 시간표 규칙(rules)을 AI에게 줄 문장 목록으로. 값은 모두 앱 설정값 그대로(바뀌면 프롬프트도 바뀜).
function aiSchedulerRuleLines(rules = {}) {
  const level = (value) => (value === "hard" ? "반드시" : value === "soft" ? "되도록" : "");
  const lines = [
    "반드시: 같은 반이 같은 칸에 두 수업을 받지 않는다. 같은 교사가 같은 실제 시각에 두 곳에 서지 않는다. 같은 장소(체육관 등)를 수용 수보다 많이 쓰지 않는다.",
    "반드시: 교사는 후보(candidates) 안에서만 고른다(전공 일치). 교사의 불가 시각(unavailable)에는 세우지 않는다.",
    "반드시: 블록(선택과목 이동수업)은 그 블록을 듣는 모든 반이 같은 칸에 함께 비워 둔다. 블록 칸에는 그 반들의 다른 수업을 넣지 않는다.",
    "반드시: 수업마다 시수(hours)만큼 정확히 칸을 준다. 반의 주간 칸은 모두 채운다(반 수업 + 블록 + 창체 = 그 학년 칸 수)."
  ];
  if (Number(rules.maxPerDay) > 0) lines.push(`반드시: 교사 하루 최대 ${rules.maxPerDay}시간.`);
  if (level(rules.lunch)) lines.push(`${level(rules.lunch)}: 교사마다 점심 시각(학년별 점심 칸 가운데 하나)은 비운다.`);
  if (level(rules.lunchSide)) lines.push(`${level(rules.lunchSide)}: 교사의 점심 바로 앞이나 바로 뒤 가운데 한 시간은 비운다(앞뒤가 모두 수업이면 위반).`);
  if (Number(rules.run) > 0) lines.push(`반드시: 교사 연강은 쉬는 칸 없이 ${rules.run}시간까지${Number(rules.runLunch) > 0 ? `, 비어 있는 점심 칸을 사이에 두면 ${rules.runLunch}시간까지` : ""}.`);
  if (level(rules.gap)) lines.push(`${level(rules.gap)}: 반 공강 없음 — 반의 하루 안 빈칸은 그날 맨 뒤쪽에만.`);
  if (level(rules.oncePerDay)) lines.push(`${level(rules.oncePerDay)}: 같은 교사가 같은 반에 하루 두 번 들어가지 않는다(double = 2시간 연속 허용 과목은 이어 붙인 2시간이면 한 번으로 봄).`);
  if (level(rules.blockTwice)) lines.push(`${level(rules.blockTwice)}: 같은 블록을 하루에 두 번 두지 않는다.`);
  if (level(rules.shortDay)) lines.push(`${level(rules.shortDay)}: 반은 수업이 있는 날 최소 ${rules.minPerDay || 4}교시까지 한다.`);
  if (level(rules.semesterFrame)) lines.push(`${level(rules.semesterFrame)}: 2학기는 1학기와 같은 칸(블록 자리·교사–반 짝).`);
  if (Number(rules.maxHours) > 0) lines.push(`참고: 교사 주당 ${rules.maxHours}시수를 넘지 않게 고르게(넘으면 순회교사가 맡는 학교 — 넘겨도 되지만 알림). softHours가 그 교사의 참고 상한, maxHours(있으면)는 필수 상한.`);
  lines.push("그 밖의 배치는 자유롭게 정한다(정한 조건 말고는 제한하지 않음).");
  return lines;
}

// ---- 7단계 시간표: 문제 요약 ----
// inputs = { "1": 입력, "2": 입력 } (timetableSolveInputs의 inputs). 돌려주는 값은 AI에게 그대로 보낼 JSON.
function aiSchedulerTimetableProblem(inputs) {
  const semesters = [];
  let rules = {};
  for (const [semester, input] of Object.entries(inputs || {})) {
    const model = timetableModel(input);
    rules = model.rules;
    const timeLabel = (abs) => `${model.days[Math.floor(abs / model.positions)]}-${(abs % model.positions) + 1}`;
    const grades = model.grades.map((grade) => {
      const creative = model.creative.byGrade?.[grade.grade] || {};
      return {
        grade: grade.grade, classes: grade.classes, lunchAfter: grade.lunchAfter,
        periods: grade.periodsOf, slotCount: grade.slotCount,
        creative: { schoolHours: Number(creative.school) || 0, gradeHours: Number(creative.grade) || 0, byClass: Boolean(creative.byClass),
          fixedTimes: [...(model.creative.schoolTimes || []).map((time) => `${time.day}${time.period}`), ...(creative.times || []).map((time) => `${time.day}${time.period}`)] }
      };
    });
    const teachers = model.teachers.map((teacher) => ({
      id: teacher.id, departments: teacher.departments, ...(Number.isFinite(teacher.maxHours) && teacher.maxHours > 0 ? { maxHours: teacher.maxHours } : {}),
      ...(Number.isFinite(teacher.softHours) ? { softHours: teacher.softHours } : {}), ...(teacher.roaming ? { roaming: true } : {}), ...(teacher.homeroom ? { homeroom: teacher.homeroom } : {}),
      unavailable: [...teacher.blocked].filter((abs) => !model.everyoneBusy.has(abs)).sort((a, b) => a - b).map(timeLabel)
    }));
    const lessons = model.lessons.map((lesson) => ({
      id: lesson.id, classId: lesson.classId, subject: lesson.subject, hours: lesson.hours, candidates: lesson.candidates,
      ...(lesson.fixedTeacher ? { fixedTeacher: lesson.fixedTeacher } : {}), ...(lesson.support?.length ? { support: lesson.support } : {}),
      ...(lesson.venue ? { venue: lesson.venue } : {}), ...(lesson.double ? { double: true } : {}), ...(lesson.pins?.length ? { pinned: lesson.pins } : {})
    }));
    const blocks = model.blocks.map((block) => ({
      id: block.id, grade: block.grade, label: block.label, classes: block.classIds, hours: block.hours,
      ...(block.times.length ? { fixedTimes: block.times.map((time) => `${time.day}${time.period}`) } : {}),
      sections: block.sections.map((section) => ({ id: section.id, subject: section.subject, candidates: section.candidates, ...(section.fixedTeacher ? { fixedTeacher: section.fixedTeacher } : {}) }))
    }));
    semesters.push({ semester, days: model.days, grades, teachers, lessons, blocks,
      everyoneBusy: [...model.everyoneBusy].sort((a, b) => a - b).map(timeLabel), venues: model.venues });
  }
  return { rules: aiSchedulerRuleLines(rules), semesters };
}

const AI_SCHEDULER_TIMETABLE_SYSTEM = [
  "당신은 한국 고등학교 시간표 담당 교사를 돕습니다. 주어진 자료와 조건으로 학기별 주간 시간표 배치를 정합니다.",
  "칸 표기: '월3' = 월요일 3교시(그 학년 기준). 학년마다 점심 위치(lunchAfter = 점심 앞 교시 수)가 다를 수 있어 교사 겹침은 '실제 시각'으로 셉니다:",
  "실제 시각 = '요일-n', n = 교시 ≤ lunchAfter 이면 교시, 아니면 교시 + 1. 점심 칸의 실제 시각은 '요일-(lunchAfter+1)'. 예: lunchAfter 4인 학년의 월5 = 월-6, lunchAfter 3인 학년의 월4 = 월-5.",
  "teachers[].unavailable·everyoneBusy는 실제 시각 목록입니다. everyoneBusy 시각에는 어떤 교사도 세우지 않습니다.",
  "fixedTimes·pinned가 있는 블록·수업·창체는 그 칸 그대로 둡니다. 창체(creative)는 byClass면 반마다 따로 놓고 앱이 채우므로 비워 두되 그만큼 칸을 남기고, 아니면 학년 전체 같은 칸(gradeHours)을 creative 항목으로 정합니다.",
  "답은 JSON 형식 하나로만. 모든 학기·모든 수업(lessons)·블록(blocks)을 빠짐없이 넣습니다. lessons[].teacherId는 그 수업의 candidates 가운데 하나(fixedTeacher가 있으면 그 교사)입니다.",
  "앱이 결과를 검사해 위반을 돌려주면, 앞 답에서 위반이 생긴 부분을 고친 전체 답을 다시 냅니다."
].join("\n");

const AI_SCHEDULER_TIMETABLE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["semesters", "note"],
  properties: {
    note: { type: "string" },
    semesters: { type: "array", items: { type: "object", additionalProperties: false, required: ["semester", "lessons", "blocks", "creative"], properties: {
      semester: { type: "string" },
      lessons: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "slots", "teacherId"], properties: {
        id: { type: "string" }, slots: { type: "array", items: { type: "string" } }, teacherId: { type: "string" } } } },
      blocks: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "slots"], properties: {
        id: { type: "string" }, slots: { type: "array", items: { type: "string" } } } } },
      creative: { type: "array", items: { type: "object", additionalProperties: false, required: ["grade", "slots"], properties: {
        grade: { type: "string" }, slots: { type: "array", items: { type: "string" } } } } }
    } } }
  }
};

// AI 안을 입력에 넣는다: 수업 칸·교사 = 고정(pins), 블록 시간 = blocks[].times, 학년 창체 = creative.gradeTimes(정해지지 않은 학년만).
// 원래 입력은 건드리지 않고 복사본을 돌려준다.
function aiSchedulerTimetableApply(inputs, plan) {
  const out = JSON.parse(JSON.stringify(inputs || {}));
  for (const item of plan?.semesters || []) {
    const input = out[String(item.semester)];
    if (!input) continue;
    const pins = { lessons: { ...(input.pins?.lessons || {}) }, teachers: { ...(input.pins?.teachers || {}) } };
    for (const lesson of item.lessons || []) {
      const id = String(lesson.id || "");
      if (!id) continue;
      if (!pins.lessons[id] && Array.isArray(lesson.slots) && lesson.slots.length) pins.lessons[id] = lesson.slots.map(String);
      if (!pins.teachers[id] && lesson.teacherId) pins.teachers[id] = String(lesson.teacherId);
    }
    input.pins = pins;
    const byId = new Map((item.blocks || []).map((block) => [String(block.id), block]));
    for (const block of input.blocks || []) {
      const mine = byId.get(String(block.id));
      if (mine && !(Array.isArray(block.times) ? block.times.length : String(block.times || "").trim()) && Array.isArray(mine.slots) && mine.slots.length) block.times = mine.slots.map(String);
    }
    const creative = input.creative && typeof input.creative === "object" ? input.creative : (input.creative = {});
    for (const entry of item.creative || []) {
      const grade = String(entry.grade || "");
      if (!grade || !Array.isArray(entry.slots) || !entry.slots.length) continue;
      creative.gradeTimes = creative.gradeTimes && typeof creative.gradeTimes === "object" ? creative.gradeTimes : {};
      const have = creative.gradeTimes[grade];
      if (!(Array.isArray(have) ? have.length : String(have || "").trim())) creative.gradeTimes[grade] = entry.slots.map(String);
    }
  }
  return out;
}

// 결과 + 검증 → 점수(작을수록 좋음)와 AI에게 돌려줄 문장. 절대 조건 오류 > 못 넣은·고정 못 지킨 수업 > '반드시' 위반 > 담당 교사 없음 > '되도록' 위반.
function aiSchedulerTimetableReview(result, validation) {
  const errors = validation?.errors || [];
  const violations = result?.violations || [];
  const hard = violations.filter((item) => item.level === "hard");
  const soft = violations.filter((item) => item.level !== "hard");
  const missed = (result?.notes || []).filter((text) => /고정한 칸|놓지 못했/.test(String(text)));
  const noTeacher = result?.noTeacher || [];
  const noTeacherHours = noTeacher.reduce((sum, item) => sum + (Number(item.hours) || 0), 0);
  const unplaced = (result?.unplaced || []).length;
  const score = errors.length * 100000 + (unplaced + missed.length) * 10000 + hard.length * 100 + noTeacherHours * 10 + soft.length;
  const lines = [
    ...errors.slice(0, 40).map((item) => `[절대 조건] ${item.semester ? `${item.semester}학기 ` : ""}${item.text}`),
    ...missed.slice(0, 40).map((text) => `[배치 실패] ${text}`),
    ...hard.slice(0, 60).map((item) => `[반드시] ${item.semester ? `${item.semester}학기 ` : ""}${item.cause}`),
    ...noTeacher.slice(0, 30).map((item) => `[담당 교사 없음] ${item.semester}학기 ${item.classId ? `${item.classId}반 ` : ""}${item.subject} ${item.hours}시간${item.reason ? ` (${item.reason})` : ""}`),
    ...soft.slice(0, 20).map((item) => `[되도록] ${item.semester ? `${item.semester}학기 ` : ""}${item.cause}`)
  ];
  return { score, ok: !errors.length && !unplaced && !missed.length && !hard.length, counts: { errors: errors.length, unplaced: unplaced + missed.length, hard: hard.length, soft: soft.length, noTeacherHours }, lines };
}

// ---- 6단계 분반 편성: 문제 요약 ----
// groupInputs = classSectionsBuildInput 결과 목록(같은 학기 그룹들). 학생은 과목 조합별 인원으로만 보낸다.
function aiSchedulerSectionsProblem(groupInputs) {
  const groups = [];
  const teachers = new Map();
  for (const input of groupInputs || []) {
    const model = classSectionsNormalize(input);
    const combos = new Map();
    for (const student of model.students) {
      const names = (student.courses || []).map((index) => model.courses[index]?.key).filter(Boolean).sort();
      if (!names.length) continue;
      const key = names.join("|");
      combos.set(key, (combos.get(key) || 0) + 1);
    }
    const pinned = input.pins?.sections || {};
    groups.push({
      groupId: String(input.groupId || ""), label: String(input.label || input.groupId || ""),
      blocks: model.blocks.map((block) => ({ id: block.id, ...(Number.isFinite(block.maxSections) ? { maxSections: block.maxSections } : {}) })),
      courses: model.courses.map((course) => ({ key: course.key, name: course.name, department: course.department, sections: course.sections, capacity: course.capacity || model.defaultCapacity || 0 })),
      sections: model.sections.map((section) => ({ id: section.id, course: model.courses[section.course]?.key || "", capacity: section.capacity, ...(pinned[section.id] !== undefined ? { fixedBlock: String(pinned[section.id]) } : {}) })),
      combos: [...combos.entries()].sort((a, b) => b[1] - a[1]).map(([courses, count]) => ({ courses: courses.split("|"), students: count }))
    });
    for (const teacher of input.teachers || []) if (!teachers.has(String(teacher.id))) teachers.set(String(teacher.id), { id: String(teacher.id), departments: (teacher.departments || []).map(String) });
  }
  const departmentCount = {};
  for (const teacher of teachers.values()) for (const department of teacher.departments) departmentCount[department] = (departmentCount[department] || 0) + 1;
  const extra = groupInputs?.[0]?.departmentTeachers || {};
  for (const [department, count] of Object.entries(extra)) departmentCount[department] = Math.max(departmentCount[department] || 0, Number(count) || 0);
  return { departmentTeachers: departmentCount, groups };
}

const AI_SCHEDULER_SECTIONS_SYSTEM = [
  "당신은 한국 고등학교 선택과목 분반 편성을 돕습니다. 그룹마다 분반(sections)을 블록(blocks)에 배치합니다. 학생 배정은 앱이 합니다.",
  "목표: 학생이 신청한 과목 조합(combos)마다 그 과목들의 분반이 서로 다른 블록에 있어야 학생이 모두 들을 수 있습니다. 모든 학생이 배정되게 배치하세요.",
  "반드시: 블록마다 분반 수 ≤ maxSections(내년 학급 수 — 무조건 지킴). fixedBlock이 있는 분반은 그 블록 그대로.",
  "반드시: 같은 블록(같은 시간)에 한 교과 분반 수 ≤ 그 교과 교사 수(departmentTeachers). 같은 학기의 다른 그룹(다른 학년) 블록과 같은 시간이 될 수 있으니 교과가 한 블록에 몰리지 않게 고르게.",
  "되도록: 한 과목의 분반은 정원(capacity) 안에서 학생이 고르게 나뉘도록 여러 블록에 퍼뜨리고, 블록마다 분반 수를 비슷하게.",
  "답은 JSON 형식 하나로만, 모든 그룹의 모든 분반을 넣습니다. 앱이 위반(배정 못 한 학생 조합 등)을 돌려주면 고친 전체 답을 다시 냅니다."
].join("\n");

const AI_SCHEDULER_SECTIONS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["groups", "note"],
  properties: {
    note: { type: "string" },
    groups: { type: "array", items: { type: "object", additionalProperties: false, required: ["groupId", "placement"], properties: {
      groupId: { type: "string" },
      placement: { type: "array", items: { type: "object", additionalProperties: false, required: ["sectionId", "blockId"], properties: {
        sectionId: { type: "string" }, blockId: { type: "string" } } } }
    } } }
  }
};

// AI 배치를 그룹 입력의 pins.sections(분반 고정)로. 블록당 최대 분반을 넘기는 배치는 넣지 않고 넘긴 수를 돌려준다(앱이 무조건 지킴).
function aiSchedulerSectionsApply(groupInputs, plan) {
  const out = JSON.parse(JSON.stringify(groupInputs || []));
  const rejected = [];
  for (const input of out) {
    const mine = (plan?.groups || []).find((item) => String(item.groupId) === String(input.groupId || ""));
    if (!mine) continue;
    const model = classSectionsNormalize(input);
    const blockIds = new Set(model.blocks.map((block) => block.id));
    const maxOf = new Map(model.blocks.map((block) => [block.id, block.maxSections]));
    const sectionIds = new Set(model.sections.map((section) => section.id));
    const pins = { ...(input.pins?.sections || {}) };
    const used = new Map();
    for (const value of Object.values(pins)) used.set(String(value), (used.get(String(value)) || 0) + 1);
    for (const item of mine.placement || []) {
      const sectionId = String(item.sectionId || "");
      const blockId = String(item.blockId || "");
      if (!sectionIds.has(sectionId) || pins[sectionId] !== undefined) continue;
      if (!blockIds.has(blockId)) { rejected.push(`${input.label || input.groupId}: 분반 ${sectionId}의 블록 '${blockId}'가 없습니다.`); continue; }
      const count = used.get(blockId) || 0;
      if (count >= (maxOf.get(blockId) ?? Infinity)) { rejected.push(`${input.label || input.groupId}: ${blockId} 블록이 최대 분반 ${maxOf.get(blockId)}개를 넘어 분반 ${sectionId}을(를) 넣지 않았습니다.`); continue; }
      pins[sectionId] = blockId;
      used.set(blockId, count + 1);
    }
    input.pins = { ...(input.pins || {}), sections: pins };
  }
  return { inputs: out, rejected };
}

// 함께 계산 결과(classSectionsSolveAll) → 점수와 문장. 배정 못 한 학생 > 오류 이슈 > 경고.
function aiSchedulerSectionsReview(all, rejected = []) {
  const lines = rejected.slice(0, 30).map((text) => `[최대 분반] ${text}`);
  let unassigned = 0;
  let errors = 0;
  for (const item of all?.groups || []) {
    const result = item.result || {};
    const missing = new Map();
    for (const entry of result.unassigned || []) missing.set(entry.courseKey, (missing.get(entry.courseKey) || 0) + 1);
    unassigned += (result.unassigned || []).length;
    for (const [course, count] of missing) lines.push(`[배정 못 함] ${item.label || item.groupId}: ${course} 신청 학생 ${count}명이 다른 과목과 같은 블록이라 들을 수 없습니다.`);
    for (const issue of (result.issues || []).filter((entry) => entry.severity === "error" && entry.type !== "unassigned").slice(0, 20)) { errors += 1; lines.push(`[오류] ${item.label || item.groupId}: ${issue.message}`); }
  }
  for (const issue of (all?.issues || []).filter((entry) => entry.severity === "error").slice(0, 20)) { errors += 1; lines.push(`[오류] ${issue.message}`); }
  return { score: rejected.length * 10000 + unassigned * 100 + errors, ok: !rejected.length && !unassigned && !errors, counts: { rejected: rejected.length, unassigned, errors }, lines };
}

// ---- 되돌려 보내기 반복(전송 방식과 무관) ----
// spec = { system, problem, schema, rounds, transport(request) → Promise<string(JSON)>, evaluate(plan) → Promise<{ review, payload }>, onProgress(info), shouldStop() }
// 돌려주는 값: { best: { plan, review, payload, round } | null, history: [{ round, review?, error? }] }
async function aiSchedulerLoop(spec) {
  const rounds = Math.max(1, Math.floor(Number(spec.rounds) || AI_SCHEDULER_DEFAULTS.rounds));
  const messages = [{ role: "user", content: [{ type: "text", text: `자료(JSON):\n${JSON.stringify(spec.problem)}`, cache_control: { type: "ephemeral" } }] }];
  const history = [];
  let best = null;
  for (let round = 1; round <= rounds; round += 1) {
    if (spec.shouldStop?.()) break;
    spec.onProgress?.({ round, rounds, phase: "ask" });
    let text;
    try { text = await spec.transport({ system: spec.system, messages, schema: spec.schema }); }
    catch (error) { history.push({ round, error: error?.message || String(error) }); break; }
    let plan;
    try { plan = JSON.parse(text); }
    catch { history.push({ round, error: "AI 답이 JSON이 아닙니다." }); messages.push({ role: "assistant", content: String(text || "(빈 답)") }, { role: "user", content: "답이 JSON 형식이 아닙니다. 형식에 맞춰 전체 답을 다시 내 주세요." }); continue; }
    messages.push({ role: "assistant", content: text });
    spec.onProgress?.({ round, rounds, phase: "check" });
    let checked;
    try { checked = await spec.evaluate(plan); }
    catch (error) { history.push({ round, error: `검사 실패: ${error?.message || error}` }); break; }
    history.push({ round, review: checked.review });
    if (!best || checked.review.score < best.review.score) best = { plan, review: checked.review, payload: checked.payload, round };
    spec.onProgress?.({ round, rounds, phase: "done", review: checked.review, best });
    if (checked.review.ok) break;
    if (round < rounds) messages.push({ role: "user", content: `앱이 검사한 결과 아래 위반이 있습니다(${checked.review.lines.length}건). 고친 전체 답을 다시 내 주세요.\n${checked.review.lines.join("\n")}` });
  }
  return { best, history };
}

// Claude API 요청 본문(전송 계층이 씀): 구조화 출력 + adaptive thinking(기본) + 스트리밍.
function aiSchedulerClaudeBody(request, config = {}) {
  return {
    model: config.model || AI_SCHEDULER_DEFAULTS.model, max_tokens: Number(config.maxTokens) || AI_SCHEDULER_DEFAULTS.maxTokens, stream: true,
    system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
    output_config: { effort: config.effort || AI_SCHEDULER_DEFAULTS.effort, format: { type: "json_schema", schema: request.schema } },
    messages: request.messages
  };
}

// 스트리밍(SSE) 글자 덩어리를 읽어 text_delta만 모은다. 돌려주는 값: { text, rest(덜 읽은 줄), stop(stop_reason), error }
function aiSchedulerReadSse(buffer, acc = { text: "", stop: "", error: "" }) {
  const lines = buffer.split("\n");
  const rest = lines.pop();
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    let event;
    try { event = JSON.parse(line.slice(5).trim()); } catch { continue; }
    if (event.type === "content_block_delta" && event.delta?.type === "text_delta") acc.text += event.delta.text;
    else if (event.type === "message_delta" && event.delta?.stop_reason) acc.stop = event.delta.stop_reason;
    else if (event.type === "error") acc.error = event.error?.message || "AI 서버 오류";
  }
  return { ...acc, rest };
}

// ---- 앱 연결 ----
const AI_SCHEDULER_VIEW = { running: null, log: [] };

function aiSchedulerConfig() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("ai-scheduler-config") || "{}") || {}; } catch { saved = {}; }
  return { ...AI_SCHEDULER_DEFAULTS, ...saved };
}
function aiSchedulerSaveConfig(patch) {
  try { localStorage.setItem("ai-scheduler-config", JSON.stringify({ ...aiSchedulerConfig(), ...patch })); } catch { /* 저장 못 함 */ }
}
// API 키는 이 PC의 localStorage에만(작업 자료·백업·PC 파일에 들어가지 않음).
function aiSchedulerKey() {
  try { return localStorage.getItem("ai-scheduler-key") || ""; } catch { return ""; }
}
function aiSchedulerSaveKey(value) {
  try { if (value) localStorage.setItem("ai-scheduler-key", value); else localStorage.removeItem("ai-scheduler-key"); } catch { /* 저장 못 함 */ }
}

// 전송: Claude API(브라우저에서 바로). 빌드 도구 없는 file:// 앱이라 SDK 대신 fetch.
async function aiSchedulerTransportClaude(request) {
  const key = aiSchedulerKey();
  if (!key) throw new Error("API 키가 없습니다. 이 창의 '설정'에서 넣어 주세요.");
  const controller = new AbortController();
  if (AI_SCHEDULER_VIEW.running) AI_SCHEDULER_VIEW.running.controller = controller;
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal: controller.signal,
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify(aiSchedulerClaudeBody(request, aiSchedulerConfig()))
  });
  if (!response.ok) {
    let detail = "";
    try { detail = (await response.json())?.error?.message || ""; } catch { detail = ""; }
    const reason = response.status === 401 ? "API 키가 맞지 않습니다" : response.status === 429 ? "요청이 많아 잠시 막혔습니다(조금 뒤 다시)" : `AI 서버 오류 ${response.status}`;
    throw new Error(`${reason}${detail ? ` — ${detail}` : ""}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let acc = { text: "", stop: "", error: "" };
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const read = aiSchedulerReadSse(rest + decoder.decode(value, { stream: true }), acc);
    rest = read.rest;
    acc = { text: read.text, stop: read.stop, error: read.error };
    aiSchedulerPaint({ chars: acc.text.length });
  }
  if (acc.error) throw new Error(acc.error);
  if (acc.stop === "refusal") throw new Error("AI가 이 요청에 답하지 않았습니다.");
  if (acc.stop === "max_tokens") throw new Error("답이 너무 길어 중간에 끊겼습니다(설정의 최대 길이를 늘리거나 모델을 바꿔 보세요).");
  return acc.text;
}

// 전송: Claude Code CLI(기본). 이 PC에서 켜 둔 연결 프로그램(ai-bridge.cjs, 127.0.0.1)이 `claude -p`로 답한다 — API 키 없이 로그인한 구독으로.
function aiSchedulerBridgeUrl(pathname) {
  return `http://127.0.0.1:${Number(aiSchedulerConfig().port) || AI_SCHEDULER_DEFAULTS.port}${pathname}`;
}
async function aiSchedulerTransportCli(request) {
  const controller = new AbortController();
  if (AI_SCHEDULER_VIEW.running) AI_SCHEDULER_VIEW.running.controller = controller;
  let response;
  try {
    response = await fetch(aiSchedulerBridgeUrl("/ai"), { method: "POST", signal: controller.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ system: request.system, messages: request.messages, schema: request.schema, model: aiSchedulerConfig().model }) });
  } catch {
    throw new Error("연결 프로그램에 닿지 못했습니다. 이 PC에서 'node ai-bridge.cjs'를 켜 두었는지 확인하세요.");
  }
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) throw new Error(data.error || `연결 프로그램 오류 ${response.status}`);
  return String(data.text || "");
}
async function aiSchedulerBridgeCheck() {
  try {
    const response = await fetch(aiSchedulerBridgeUrl("/health"));
    const data = await response.json();
    AI_SCHEDULER_VIEW.bridge = data?.ok ? "ok" : "off";
  } catch { AI_SCHEDULER_VIEW.bridge = "off"; }
  aiSchedulerRepaint();
}
function aiSchedulerReady() {
  return aiSchedulerConfig().transport === "api" ? Boolean(aiSchedulerKey()) : AI_SCHEDULER_VIEW.bridge === "ok";
}

function aiSchedulerEsc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function aiSchedulerDialog() {
  let dialog = document.getElementById("aiSchedulerDialog");
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.id = "aiSchedulerDialog";
  dialog.className = "cs-dialog ai-dialog";
  dialog.setAttribute("aria-labelledby", "aiSchedulerTitle");
  document.body.appendChild(dialog);
  dialog.addEventListener("click", aiSchedulerDialogClick);
  dialog.addEventListener("change", (event) => {
    if (event.target?.id !== "aiSchedulerTransport") return;
    const transport = event.target.value === "api" ? "api" : "cli";
    aiSchedulerSaveConfig({ transport });
    if (transport === "cli") { AI_SCHEDULER_VIEW.bridge = "checking"; void aiSchedulerBridgeCheck(); }
    aiSchedulerRepaint();
    document.getElementById("aiSchedulerSettings")?.setAttribute("open", "");
  });
  dialog.addEventListener("close", () => { if (AI_SCHEDULER_VIEW.running) AI_SCHEDULER_VIEW.running.stop = true; });
  return dialog;
}

function aiSchedulerDialogHtml(kind, extra = {}) {
  const config = aiSchedulerConfig();
  const hasKey = Boolean(aiSchedulerKey());
  const cli = config.transport !== "api";
  const ready = aiSchedulerReady();
  const port = Number(config.port) || AI_SCHEDULER_DEFAULTS.port;
  const notice = cli
    ? (AI_SCHEDULER_VIEW.bridge === "ok" ? '<p class="cs-note" id="aiSchedulerBridge" data-state="ok">Claude Code 연결 프로그램이 켜져 있습니다.</p>'
      : `<p class="cs-note is-warn" id="aiSchedulerBridge" data-state="${AI_SCHEDULER_VIEW.bridge === "off" ? "off" : "checking"}">${AI_SCHEDULER_VIEW.bridge === "off" ? `연결 프로그램이 꺼져 있습니다. Claude Code에 로그인한 이 PC에서 <code>node ai-bridge.cjs</code>를 실행한 뒤(파일이 없으면 <a href="ai-bridge.cjs" download="ai-bridge.cjs" id="aiSchedulerBridgeDownload">연결 프로그램 내려받기</a>) <button class="button" type="button" id="aiSchedulerRecheck">다시 확인</button>` : "연결 프로그램을 확인하는 중…"}</p>`)
    : (hasKey ? "" : '<p class="cs-note is-warn" id="aiSchedulerNoKey">API 키를 아래 설정에 넣어야 시작할 수 있습니다.</p>');
  const running = AI_SCHEDULER_VIEW.running;
  const title = kind === "sections" ? "AI 분반 편성" : kind === "compliance" ? "AI 편제 점검 검증" : "AI 시간표 편성";
  const what = kind === "sections"
    ? "AI가 분반을 블록에 배치하면, 앱이 학생을 배정하고 블록당 최대 분반·교사 수·배정 못 한 학생을 검사해 고칠 곳을 다시 AI에게 보냅니다."
    : kind === "compliance"
      ? "앱이 규칙으로 계산한 편제 점검 결과를 AI가 항목마다 다시 보고, 규칙이 놓칠 수 있는 점(위계·이수 순서·학점 증감·선택권 등)을 더 찾습니다. 앱은 AI가 말한 항목·과목이 이 편제표에 실제로 있는지 검사해 틀리면 다시 보냅니다. 결과는 참고용이며 점검 결과(O·확인필요)는 바뀌지 않습니다."
      : "AI가 반 수업·블록·창체의 요일·교시와 담당 교사를 정하면, 앱이 겹침·교사 하루 4시간·점심·연강·공강을 검사해 고칠 곳을 다시 AI에게 보냅니다.";
  const privacy = kind === "compliance" ? "편제표의 과목·학점과 점검 결과만 보냅니다(학교 이름·파일 이름·학생 자료 없음)." : "학생 성명·교사 이름은 보내지 않습니다.";
  const log = AI_SCHEDULER_VIEW.log.map((line) => `<li>${aiSchedulerEsc(line)}</li>`).join("");
  return `<h2 id="aiSchedulerTitle">${title}</h2>
    <p class="cs-note">${aiSchedulerEsc(what)} ${privacy}</p>
    ${notice}
    <div class="ai-actions">
      ${running ? '<button class="button" type="button" id="aiSchedulerStop">멈추고 지금까지 가장 좋은 안 쓰기</button>'
        : `<button class="button button-primary primary" type="button" id="aiSchedulerStart" data-ai-kind="${kind}"${ready ? "" : " disabled"}>${kind === "compliance" ? "AI 검증 시작" : "AI 편성 시작"}</button>`}
      <button class="button" type="button" id="aiSchedulerClose">닫기</button>
    </div>
    <div class="ai-progress" id="aiSchedulerProgress" role="status">${aiSchedulerEsc(extra.status || AI_SCHEDULER_VIEW.status || "")}</div>
    ${log ? `<ol class="ai-log" id="aiSchedulerLog">${log}</ol>` : ""}
    <details class="ai-settings" id="aiSchedulerSettings"${!cli && !hasKey ? " open" : ""}><summary>설정</summary>
      <label>연결 방식 <select id="aiSchedulerTransport"><option value="cli"${cli ? " selected" : ""}>Claude Code CLI(이 PC의 연결 프로그램)</option><option value="api"${cli ? "" : " selected"}>Claude API 키</option></select></label>
      ${cli ? `<label>연결 프로그램 포트 <input type="number" id="aiSchedulerPort" min="1024" max="65535" value="${port}"></label>` : `<label>Claude API 키 <input type="password" id="aiSchedulerKeyInput" autocomplete="off" placeholder="${hasKey ? "저장됨(바꾸려면 새로 입력)" : "sk-ant-…"}"></label>`}
      <label>모델 <select id="aiSchedulerModel">${AI_SCHEDULER_MODELS.map((model) => `<option value="${model}"${model === config.model ? " selected" : ""}>${model}</option>`).join("")}</select></label>
      <label>고쳐 받는 횟수 <input type="number" id="aiSchedulerRounds" min="1" max="10" value="${Number(config.rounds) || AI_SCHEDULER_DEFAULTS.rounds}"></label>
      <p class="cs-note">${cli ? "CLI 방식은 API 키 없이 Claude Code에 로그인한 계정으로 돌아갑니다." : "키는 이 PC의 브라우저에만 저장되고 백업 파일에는 들어가지 않습니다."}</p>
      <button class="button" type="button" id="aiSchedulerSaveSettings">설정 저장</button>
      ${!cli && hasKey ? '<button class="button" type="button" id="aiSchedulerForgetKey">키 지우기</button>' : ""}
    </details>`;
}

function aiSchedulerOpen(kind) {
  const dialog = aiSchedulerDialog();
  AI_SCHEDULER_VIEW.kind = kind;
  if (!AI_SCHEDULER_VIEW.running) { AI_SCHEDULER_VIEW.log = []; AI_SCHEDULER_VIEW.status = ""; }
  if (aiSchedulerConfig().transport !== "api" && AI_SCHEDULER_VIEW.bridge !== "ok") { AI_SCHEDULER_VIEW.bridge = "checking"; void aiSchedulerBridgeCheck(); }
  dialog.innerHTML = aiSchedulerDialogHtml(kind);
  if (!dialog.open) { try { dialog.showModal(); } catch { dialog.setAttribute("open", ""); } }
}

function aiSchedulerRepaint() {
  const dialog = document.getElementById("aiSchedulerDialog");
  if (dialog?.open) dialog.innerHTML = aiSchedulerDialogHtml(AI_SCHEDULER_VIEW.kind || "timetable");
}

function aiSchedulerPaint(info = {}) {
  const box = document.getElementById("aiSchedulerProgress");
  if (!box || !AI_SCHEDULER_VIEW.running) return;
  if (info.chars !== undefined) box.textContent = `${AI_SCHEDULER_VIEW.status} · 받는 중 ${info.chars.toLocaleString()}자`;
}

function aiSchedulerProgress(info) {
  const unit = AI_SCHEDULER_VIEW.kind === "compliance" ? "답" : "안";
  const label = info.phase === "ask" ? `${info.round}/${info.rounds}번째 ${unit}을 AI에게 받는 중…` : info.phase === "check" ? `${info.round}번째 ${unit}을 앱이 검사하는 중…` : "";
  if (info.phase === "done") {
    const counts = info.review.counts;
    const parts = Object.entries(counts).filter(([, value]) => value).map(([name, value]) => `${({ errors: "절대 조건", unplaced: "배치 실패", hard: "반드시 위반", soft: "되도록 위반", noTeacherHours: "담당 교사 없음(시간)", rejected: "최대 분반 초과", unassigned: "배정 못 한 학생",
      format: "형식 오류", unknownItem: "없는 점검 항목", missingItem: "빠진 점검 항목", unknownSubject: "편제표에 없는 과목" })[name] || name} ${value}`);
    const okText = AI_SCHEDULER_VIEW.kind === "compliance" ? "항목·과목이 모두 편제표와 맞습니다." : "모든 조건을 지켰습니다.";
    AI_SCHEDULER_VIEW.log.push(`${info.round}번째 ${AI_SCHEDULER_VIEW.kind === "compliance" ? "답" : "안"}: ${info.review.ok ? okText : parts.join(" · ") || "확인 필요"}`);
  }
  AI_SCHEDULER_VIEW.status = label;
  aiSchedulerRepaint();
}

async function aiSchedulerStart(kind) {
  if (AI_SCHEDULER_VIEW.running) return;
  AI_SCHEDULER_VIEW.running = { stop: false, controller: null };
  AI_SCHEDULER_VIEW.log = [];
  AI_SCHEDULER_VIEW.status = "자료를 모으는 중…";
  aiSchedulerRepaint();
  try {
    const message = kind === "sections" ? await aiSchedulerRunSections()
      : kind === "compliance" ? (typeof planComplianceAiRun === "function" ? await planComplianceAiRun() : Promise.reject(new Error("편제 점검 기능을 찾지 못했습니다.")))
      : await aiSchedulerRunTimetable();
    AI_SCHEDULER_VIEW.status = message;
  } catch (error) {
    AI_SCHEDULER_VIEW.status = `AI 편성을 마치지 못했습니다: ${error?.message || error}`;
  } finally {
    AI_SCHEDULER_VIEW.running = null;
    aiSchedulerRepaint();
  }
}

function aiSchedulerLoopOptions() {
  const config = aiSchedulerConfig();
  return { rounds: config.rounds, transport: config.transport === "api" ? aiSchedulerTransportClaude : aiSchedulerTransportCli, onProgress: aiSchedulerProgress, shouldStop: () => Boolean(AI_SCHEDULER_VIEW.running?.stop) };
}

// 7단계: 두 학기 입력 → AI 안 → 고정으로 넣어 결과 만들기(탐색 없음) → 검증 → 되돌려 보내기. 가장 좋은 안을 7단계 결과로 저장.
async function aiSchedulerRunTimetable() {
  const prepared = timetableSolveInputs();
  if (prepared.blocked.length) throw new Error(`${prepared.blocked[0].semester}학기: ${prepared.blocked[0].cause}`);
  const startedAt = Date.now();
  const outcome = await aiSchedulerLoop({
    ...aiSchedulerLoopOptions(), system: AI_SCHEDULER_TIMETABLE_SYSTEM, schema: AI_SCHEDULER_TIMETABLE_SCHEMA, problem: aiSchedulerTimetableProblem(prepared.inputs),
    evaluate: async (plan) => {
      const applied = aiSchedulerTimetableApply(prepared.inputs, plan);
      const result = timetableSolve(applied, { seed: 1, iterations: 0, rounds: 0 });
      const validation = timetableValidate(prepared.inputs, result);
      return { review: aiSchedulerTimetableReview(result, validation), payload: result };
    }
  });
  if (!outcome.best) throw new Error(outcome.history.find((item) => item.error)?.error || "AI 안을 받지 못했습니다.");
  const result = { ...outcome.best.payload, ai: { rounds: outcome.history.length, picked: outcome.best.round, note: String(outcome.best.plan?.note || "").slice(0, 500) } };
  timetableRunFinish({ round: timetableRound(), signature: prepared.signature, inputs: prepared.inputs, plans: [{ seed: 1 }], results: [result], startedAt, choice: "AI 편성", timer: 0, stopping: false });
  return `${outcome.best.round}번째 안을 시간표 결과로 저장했습니다${outcome.best.review.ok ? " — 모든 조건을 지켰습니다." : ` — 남은 문제 ${outcome.best.review.lines.length}건은 결과 화면의 '못 지킨 조건'에 있습니다.`}`;
}

// 6단계: 같은 학기 그룹들 → AI 배치(분반 → 블록) → 분반 고정으로 함께 계산(학생·교사 배정은 앱) → 검사 → 되돌려 보내기.
async function aiSchedulerRunSections() {
  const context = classSectionsCurrent();
  if (!context?.group) throw new Error("편성할 그룹이 없습니다.");
  const { round, source, group } = context;
  const groups = source.groups.filter((item) => item.semester === group.semester);
  const inputs = groups.map((item) => {
    const entry = classSectionsEntry(round, item.key, true);
    return classSectionsBuildInput(round, item, entry, { noOccupied: true });
  });
  const settingsNow = classSectionsSettings();
  const solveAll = async (list) => {
    const joint = classSectionsJointTeachers(list);
    return classSectionsRunSolver({ kind: "solveAll", input: { groups: list, teachers: joint.teachers, departmentTeachers: joint.departmentTeachers, seed: list[0]?.seed || 1,
      pairing: { week: classSectionsWeekCells(settingsNow), forced: classSectionsBlockPairs(round, settingsNow) } } });
  };
  const outcome = await aiSchedulerLoop({
    ...aiSchedulerLoopOptions(), system: AI_SCHEDULER_SECTIONS_SYSTEM, schema: AI_SCHEDULER_SECTIONS_SCHEMA, problem: aiSchedulerSectionsProblem(inputs),
    evaluate: async (plan) => {
      const applied = aiSchedulerSectionsApply(inputs, plan);
      const all = await solveAll(applied.inputs);
      return { review: aiSchedulerSectionsReview(all, applied.rejected), payload: { all, inputs: applied.inputs } };
    }
  });
  if (!outcome.best) throw new Error(outcome.history.find((item) => item.error)?.error || "AI 안을 받지 못했습니다.");
  const { all, inputs: used } = outcome.best.payload;
  const batch = `ai-${new Date().toISOString()}`;
  all.groups.forEach((item, index) => {
    const result = item.result;
    result.issues = [...(result.issues || []), ...classSectionsJointIssuesFor(all.issues || [], used[index].groupId)];
    result.ai = { rounds: outcome.history.length, picked: outcome.best.round };
    // AI가 정한 배치는 고정이 아니라 결과로만 남긴다(저장 입력에서 AI 고정을 빼야 '직접 조정'의 고정 표시가 그대로).
    classSectionsSaveResult(classSectionsEntry(round, groups[index].key, true), result, inputs[index], groups[index], source, batch);
  });
  classSectionsSetStatus(`AI 편성: ${group.semester}학기 ${groups.length}개 그룹 · ${outcome.best.round}번째 안${outcome.best.review.ok ? " · 모두 배정" : ` · 확인 필요 ${outcome.best.review.lines.length}건`}.`, !outcome.best.review.ok, { round, group: group.key });
  if (typeof persistStateSoon === "function") persistStateSoon();
  if (typeof renderClassSections === "function") renderClassSections();
  return `${outcome.best.round}번째 안을 분반 편성 결과로 저장했습니다${outcome.best.review.ok ? " — 학생을 모두 배정했습니다." : ` — 남은 문제 ${outcome.best.review.lines.length}건은 6단계 화면에 있습니다.`}`;
}

function aiSchedulerDialogClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.id === "aiSchedulerClose") { document.getElementById("aiSchedulerDialog")?.close(); return; }
  if (target.id === "aiSchedulerStart") { void aiSchedulerStart(target.dataset.aiKind || "timetable"); return; }
  if (target.id === "aiSchedulerStop" && AI_SCHEDULER_VIEW.running) { AI_SCHEDULER_VIEW.running.stop = true; AI_SCHEDULER_VIEW.status = "멈추는 중 — 지금 받는 안까지 검사합니다."; aiSchedulerRepaint(); return; }
  if (target.id === "aiSchedulerRecheck") { AI_SCHEDULER_VIEW.bridge = "checking"; aiSchedulerRepaint(); void aiSchedulerBridgeCheck(); return; }
  if (target.id === "aiSchedulerForgetKey") { aiSchedulerSaveKey(""); aiSchedulerRepaint(); return; }
  if (target.id === "aiSchedulerSaveSettings") {
    const key = document.getElementById("aiSchedulerKeyInput")?.value.trim();
    const transport = document.getElementById("aiSchedulerTransport")?.value === "api" ? "api" : "cli";
    const portValue = Math.floor(Number(document.getElementById("aiSchedulerPort")?.value));
    if (key) aiSchedulerSaveKey(key);
    const model = document.getElementById("aiSchedulerModel")?.value;
    const rounds = Math.max(1, Math.min(10, Math.floor(Number(document.getElementById("aiSchedulerRounds")?.value) || AI_SCHEDULER_DEFAULTS.rounds)));
    aiSchedulerSaveConfig({ ...(AI_SCHEDULER_MODELS.includes(model) ? { model } : {}), rounds, transport, ...(portValue >= 1024 && portValue <= 65535 ? { port: portValue } : {}) });
    if (transport === "cli") { AI_SCHEDULER_VIEW.bridge = "checking"; void aiSchedulerBridgeCheck(); }
    AI_SCHEDULER_VIEW.status = "설정을 저장했습니다.";
    aiSchedulerRepaint();
  }
}

// 6·7단계 메인 단추: [data-ai-schedule="sections|timetable"]
if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-ai-schedule]") : null;
    if (!button || button.disabled) return;
    aiSchedulerOpen(button.getAttribute("data-ai-schedule") === "sections" ? "sections" : "timetable");
  });
}
