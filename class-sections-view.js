"use strict";
// 6단계 분반 편성 화면 연결(내부 단계 번호 8). 계산은 class-sections.js(순수, Worker), 이 파일은 입력 모으기·저장·그리기·내보내기.
// app.js·hours-stats.js 뒤에 로드한다. 다른 파일 함수는 typeof 가드로 부른다.
// 저장: state.classSections = { settings: {교사·고정 시간·특별실·기준}, "<차수>": { "<현학년>:<학기>:<그룹>": 그룹 설정 + sectionResult } }
// 개인정보: 저장하는 학생 키는 '현학년-반-번호'뿐이다. 성명은 명렬표·나이스 내보내기 때 차수 자료에서 읽어 파일에만 쓴다.

var CLASS_SECTIONS_VIEW = { round: "", group: "", running: false, worker: null, workerFailed: false, compare: null, search: "", teacherSlot: -1, manualOpen: false };
var CLASS_SECTIONS_MANUAL_KEY = "class-sections-manual-open"; // '직접 조정' 펼침(보기 편의, localStorage)
var CLASS_SECTIONS_DAY_NAMES = ["월", "화", "수", "목", "금"];
var CLASS_SECTIONS_PERIODS = 7;
var CLASS_SECTIONS_MODE_OPTIONS = [["move", "완전 이동"], ["homeroom", "같은 담임반끼리 묶기 우선"], ["balance", "분반 인원 균형"]];
// 나이스 편제명(교과군). 5단계 담당 교과에서 추정한다(확인 필요).
var CLASS_SECTIONS_NEIS_FAMILY = { 국어: "국어", 수학: "수학", 영어: "영어", 과학: "과학", 사회: "사회(역사/도덕포함)", 체육: "체육", 음악: "예술", 미술: "예술",
  제2외국어: "제2외국어/한문", 정보: "기술·가정/정보", 기술가정: "기술·가정/정보", 교양: "교양", 진로: "교양" };

function classSectionsEsc(value) {
  return typeof escapeHtml === "function" ? escapeHtml(value) : String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function classSectionsPlain(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// ---- 저장 ----
function classSectionsStore() {
  if (!classSectionsPlain(state.classSections)) state.classSections = {};
  return state.classSections;
}

function classSectionsSettings() {
  const store = classSectionsStore();
  if (!classSectionsPlain(store.settings)) store.settings = {};
  const settings = store.settings;
  if (!Array.isArray(settings.teachers)) settings.teachers = [];
  // 교사 id가 겹치면(삭제 후 다시 만들기 등) 두 사람이 한 사람으로 배정되므로 뒤의 것을 다시 매긴다.
  const seenIds = new Set();
  for (const teacher of settings.teachers) {
    if (!teacher || typeof teacher !== "object") continue;
    let id = String(teacher.id || "") || `t${seenIds.size + 1}`;
    if (seenIds.has(id)) {
      let serial = 2;
      while (seenIds.has(`${id}~${serial}`)) serial += 1;
      CLASS_SECTIONS_VIEW.teacherIdWarning = `교사 id가 겹쳐 '${id}'를 '${id}~${serial}'로 바꿨습니다(같은 사람으로 배정되지 않게).`;
      id = `${id}~${serial}`;
    }
    if (teacher.id !== id) teacher.id = id;
    seenIds.add(id);
  }
  if (!Array.isArray(settings.fixedSlots)) settings.fixedSlots = [];
  for (const key of ["rooms", "courseModes", "courseDepartments", "courseRooms"]) if (!classSectionsPlain(settings[key])) settings[key] = {};
  if (!(Number(settings.spreadWarn) > 0)) settings.spreadWarn = 4;
  if (typeof settings.useHoursTeachers !== "boolean") settings.useHoursTeachers = true;
  if (typeof settings.gridDays !== "string" || !settings.gridDays.trim()) settings.gridDays = "월,화,수,목,금";
  if (!(Number(settings.gridPeriods) > 0)) settings.gridPeriods = 7;
  if (!classSectionsPlain(settings.reserve)) settings.reserve = {};
  if (!classSectionsPlain(settings.promotion)) settings.promotion = {};
  return settings;
}

// 과목 운영(이동/학급 단위)·담당 교과·특별실은 현 학년마다 따로 둔다(2학년 '정보' 학급 단위가 3학년 '정보'에 번지지 않게).
// 예전 저장값(과목 이름 → 값, 모든 학년 공통)은 처음 읽을 때 1·2·3학년에 복사해 옮긴다.
function classSectionsCourseConf(settings, kind, grade) {
  const store = settings[kind];
  const values = Object.values(store);
  if (values.length && values.some((value) => !classSectionsPlain(value))) {
    const flat = Object.fromEntries(Object.entries(store).filter(([, value]) => !classSectionsPlain(value)));
    for (const key of Object.keys(flat)) delete store[key];
    for (const g of ["1", "2", "3"]) store[g] = { ...(classSectionsPlain(store[g]) ? store[g] : {}), ...flat };
  }
  const key = String(grade);
  if (!classSectionsPlain(store[key])) store[key] = {};
  return store[key];
}

// 과목 운영 방식(이동/학급 단위) 읽기: 합친 그룹(이동수업 그룹 합치기)은 모든 과목이 이동 분반 — 저장된 학급 단위 설정은 지우지 않고 쓰지 않는다
// (합치기를 끄면 예전 그대로). 고치는 곳은 classSectionsCourseConf(settings, "courseModes", 학년) 그대로.
var CLASS_SECTIONS_NO_MODES = Object.freeze({});
function classSectionsCourseModes(settings, group) {
  return group?.merged ? CLASS_SECTIONS_NO_MODES : classSectionsCourseConf(settings, "courseModes", group.grade);
}

function classSectionsEntry(round, groupKey, create = true) {
  const store = classSectionsStore();
  if (!classSectionsPlain(store[round])) { if (!create) return null; store[round] = {}; }
  if (!classSectionsPlain(store[round][groupKey])) { if (!create) return null; store[round][groupKey] = {}; }
  const entry = store[round][groupKey];
  for (const key of ["classCounts", "capacities", "blockMax", "blockTimes", "classUnit"]) if (!classSectionsPlain(entry[key])) entry[key] = {};
  if (!classSectionsPlain(entry.pins)) entry.pins = {};
  for (const key of ["sections", "students", "teachers"]) if (!classSectionsPlain(entry.pins[key])) entry.pins[key] = {};
  return entry;
}

// 내년 반 배정표(현 학년마다): { '현학년-반-번호': { classroom, number } }. 진급 때 반이 새로 편성되므로(예 현1 10학급 → 내년 11학급)
// '같은 담임반끼리 묶기'·학급 단위 과목 학생 배정·나이스 반·번호는 이 표가 있을 때만 새 반 기준으로 한다. 학생 키·반·번호만 저장(성명 없음).
function classSectionsClassMap(grade) {
  const maps = classSectionsStore().classMaps;
  const map = classSectionsPlain(maps) ? maps[String(grade)] : null;
  return classSectionsPlain(map) && Object.keys(map).length ? map : null;
}

// 진급 때 반 편성(현 학년마다): "same" 그대로 올라감 / "new" 새로 편성 / "unknown" 아직 모름.
// 학급 수가 바뀌면(현 반 수 ≠ 내년 학급 수) 'new'로 고정한다. 고르지 않았으면 같을 때 'unknown'.
var CLASS_SECTIONS_PROMOTION_LABELS = { same: "그대로 올라감", new: "새로 편성", unknown: "아직 모름" };
function classSectionsPromotion(group) {
  const changes = Boolean(group.nextClasses && group.rosterClasses && group.nextClasses !== group.rosterClasses);
  if (changes) return { value: "new", forced: true, reason: `현 ${group.rosterClasses}학급 → 내년 ${group.nextClasses}학급으로 학급 수가 바뀌어 새로 편성합니다.` };
  const saved = classSectionsSettings().promotion[String(group.grade)];
  return { value: ["same", "new", "unknown"].includes(saved) ? saved : "unknown", forced: false, reason: "" };
}

// 실제로 쓸 내년 반: 올린 배정표 > '그대로 올라감'(지금 반 = 내년 반, 번호는 비움) > 없음.
// 번호를 비우는 이유: 반이 그대로여도 진급 때 번호는 다시 매기는 경우가 많고(전입·전출·성명 순), 틀린 번호로 나이스에 올리면
// 다른 학생에게 잘못 편성돼도 알아채기 어렵지만 빈칸은 올리기 전에 드러난다.
function classSectionsEffectiveClassMap(group) {
  const map = classSectionsClassMap(group.grade);
  if (map) return { map, basis: "map" };
  if (classSectionsPromotion(group).value === "same") {
    return { map: Object.fromEntries((group.gradeStudents || group.students).map((student) => [student.key, { classroom: String(student.homeroom), number: "" }])), basis: "same" };
  }
  return { map: null, basis: "none" };
}

// 복원: 예전 저장분·백업에 없으면 빈 객체. 모양이 틀린 값은 버린다(app.js restorePersistedState가 부름).
function classSectionsRestore(saved) {
  if (!classSectionsPlain(saved)) return {};
  const result = {};
  for (const [key, value] of Object.entries(saved)) {
    if (key === "settings" && classSectionsPlain(value)) result.settings = value;
    else if (key === "classMaps" && classSectionsPlain(value)) result.classMaps = value;
    else if (/^\d+$/.test(key) && classSectionsPlain(value)) {
      result[key] = Object.fromEntries(Object.entries(value).filter(([, entry]) => classSectionsPlain(entry)));
    }
  }
  return result;
}

// ---- 입력 모으기(차수 자료 → 그룹) ----
function classSectionsRoundChoices() {
  const rounds = typeof applicationRoundNumbers === "function" ? applicationRoundNumbers() : Object.keys(state.rounds || {});
  return rounds.filter((round) => typeof roundStatusData === "function" && roundStatusData(round)?.students?.length);
}

function classSectionsDefaultRound() {
  // 맨 위에서 고른 차수(사용자 결정 2026-11 · 차수별 흐름 분리). 6단계 차수 선택 상자는 없앴다.
  return String(state.currentRound || "1");
}

// 편제표 교과(군)·학점: 현 학년 신청 과목 목록(collectApplicationSubjects)에서 N+1학년 과목을 이름으로 찾는다.
function classSectionsPlanSubjects(grade) {
  const map = new Map();
  const key = (name) => (typeof normalizeResultCourseName === "function" ? normalizeResultCourseName(name) : String(name || "").replace(/\s+/g, ""));
  map.lookup = (name) => map.get(key(name)) || null;
  if (typeof collectApplicationSubjects !== "function") return map;
  let subjects = null;
  try { subjects = collectApplicationSubjects({ includeExcluded: true, currentGrade: String(grade) }); } catch { subjects = null; }
  for (const item of subjects?.[String(Number(grade) + 1)] || []) {
    const name = key(item.subject);
    if (name && !map.has(name)) map.set(name, { area: String(item.area || "").trim(), credit: Number(String(item.onceCredit || item.credit || "").match(/\d+/)?.[0]) || 0 });
  }
  return map;
}

// 나이스 편제명: 편제표 교과(군)이 있으면 그것(띄어쓰기 없앰, 예 '사회(역사/도덕포함)'), 없으면 담당 교과에서 추정.
function classSectionsNeisFamily(area, department) {
  const value = String(area || "").replace(/\s+/g, "");
  return value || classSectionsFamily(department);
}

function classSectionsDisplayName(name) {
  return String(name || "").replace(/\s*[(（]\s*[12]\s*학기\s*[)）]\s*$/, "").trim() || String(name || "");
}

function classSectionsFamily(department) {
  const group = String(department || "").split("-")[0];
  return CLASS_SECTIONS_NEIS_FAMILY[group] || CLASS_SECTIONS_NEIS_FAMILY[department] || "";
}

function classSectionsSource(round) {
  const year = $("#schoolYear")?.value || "";
  let thresholds = { openingPercent: 90, divisionPercent: 110 };
  try { if (typeof aggregateThresholds === "function") thresholds = aggregateThresholds(); } catch { /* 기본값 */ }
  const compute = () => classSectionsSourceCompute(round, thresholds);
  return typeof cachedByStateRevision === "function"
    ? cachedByStateRevision("classSectionsSource", `${round}|${year}|${thresholds.openingPercent}|${thresholds.divisionPercent}`, compute)
    : compute();
}

function classSectionsSourceCompute(round, thresholds) {
  const data = typeof roundStatusData === "function" ? roundStatusData(round) : null;
  if (!data?.students?.length || typeof aggregateRecords !== "function") return { groups: [], locked: false };
  const locked = typeof isRoundLocked === "function" && isRoundLocked(round);
  const snapshot = locked ? state.roundStatuses?.[round]?.snapshot : null;
  const classBases = snapshot?.classBases || (typeof nextYearClassBases === "function" ? nextYearClassBases() : {});
  const aggregate = aggregateRecords(data.students, data.courses, thresholds.openingPercent, thresholds.divisionPercent,
    data.classOverrides || {}, data.semesterAssignments || {}, data.groupAssignments || {}, classBases,
    // 이 차수의 개설/폐강 결정(4단계와 같은 기준). 확정 스냅샷 classCount가 있으면 아래에서 그것이 우선.
    (typeof effectiveRoundClosures === "function" ? effectiveRoundClosures(round) : state.roundClosures?.[round]) || {});
  const unassignedName = typeof UNASSIGNED_GROUP === "string" ? UNASSIGNED_GROUP : "미분류";
  const snapshotCount = new Map((snapshot?.rows || []).map((row) => [`${row.grade}|${row.semester}|${row.group}|${row.name}`, Number(row.classCount) || 0]));
  const groups = [];
  for (const { summary, semesters } of aggregate.reports) {
    const grade = String(summary.grade);
    const plan = classSectionsPlanSubjects(grade);
    const targetGrade = String(Number(grade) + 1);
    const gradeRecords = data.students.filter((student) => String(student.grade) === grade);
    // 그 현 학년 학생 전체(학급 단위 과목 나이스 행·내년 반 배정표 양식은 신청하지 않은 학생도 대상).
    const gradeStudents = gradeRecords.map((student) => ({ key: classSectionsStudentKey(grade, student.classroom, student.number),
      homeroom: classSectionsKeyPart(student.classroom), number: classSectionsKeyPart(student.number) }));
    for (const semester of semesters) {
      const semesterKey = semester.order === 1 || semester.order === 2 ? String(semester.order) : "";
      if (!semesterKey) continue;
      for (const group of semester.groups) {
        if (group.category === unassignedName || !(Number(group.choiceCount) > 0)) continue;
        const columns = new Map();
        const courses = [];
        for (const course of group.courses) {
          const name = course.subjectName || course.name;
          if (courses.some((item) => item.key === name)) { columns.set(String(course.column), name); continue; }
          const stage4 = snapshot ? (snapshotCount.get(`${grade}|${semesterKey}|${group.category}|${name}`) ?? course.classCount) : course.classCount;
          // 두 학기 과목 꼬리표 '(1학기)'는 계산 키에만 남기고 표시·담당 교과·나이스 과목명·강의실 이름에서는 뗀다.
          const display = classSectionsDisplayName(name);
          const planned = plan.lookup(display) || plan.lookup(name);
          const area = planned?.area || "";
          const department = typeof hoursDefaultDepartment === "function" ? hoursDefaultDepartment(display, area) : "";
          courses.push({ key: name, name: display, enrollment: course.enrollment, classCount: Number(stage4) || 0, closed: Boolean(course.closed), department, area,
            planCredits: planned?.credit || 0, credits: 0 });
          columns.set(String(course.column), name);
        }
        const credits = new Map();
        const students = [];
        for (const student of gradeRecords) {
          const picked = [];
          for (const selection of student.selections || []) {
            const key = columns.get(String(selection.column));
            if (!key || picked.includes(key)) continue;
            picked.push(key);
            const value = Number(selection.credits);
            if (value > 0) credits.set(key, value);
          }
          if (picked.length) students.push({ key: classSectionsStudentKey(grade, student.classroom, student.number), homeroom: classSectionsKeyPart(student.classroom), number: classSectionsKeyPart(student.number), courses: picked });
        }
        for (const course of courses) course.credits = credits.get(course.key) || course.planCredits || 0;
        // 학급 수 기준은 내년 학급 수(4단계 기준 설정·확정 스냅샷). 없을 때만 지금 명단의 반 수.
        const rosterClasses = new Set(gradeStudents.map((student) => student.homeroom)).size;
        const nextClasses = Number(classBases?.[targetGrade]) || 0;
        const classes = nextClasses || rosterClasses || Number(summary.classes) || 0;
        groups.push({ key: `${grade}:${semesterKey}:${group.category}`, grade, targetGrade, semester: semesterKey, category: group.category,
          choice: Number(group.choiceCount), classes, rosterClasses, nextClasses, courses, students, gradeStudents,
          label: `현${grade} → ${targetGrade}학년 ${semesterKey}학기 · ${group.category}` });
      }
    }
  }
  // 현 학년별로 묶고 그 안에서 학기 순(현1 → 2-1 택3, 2-1 택1, 2-2 …; 현2 → …).
  const choiceOf = (group) => -group.choice;
  groups.sort((a, b) => a.grade.localeCompare(b.grade) || a.semester.localeCompare(b.semester) || choiceOf(a) - choiceOf(b) || a.category.localeCompare(b.category, "ko"));
  // 이동수업 그룹 합치기(6단계만 — 편제표·2단계 그룹·4단계 집계는 그대로): 켠 현 학년·학기의 그룹들을 한 블록 세트로.
  const merged = classSectionsMergeGroups(groups, typeof classSectionsSettings === "function" ? classSectionsSettings().mergeGroups : null);
  return { groups: merged.groups, mergeable: merged.mergeable, locked, maxClassSize: Number(snapshot?.maxClassSize) || Number($("#maxClassSize")?.value) || 34 };
}

// 이동수업 그룹 합치기(순수): 같은 현 학년·학기의 그룹이 둘 이상이고 merge["현학년:학기"]가 켜져 있으면 한 그룹으로 합친다.
//   합친 그룹 키 = '현학년:학기:그룹A+그룹B'(원래 그룹 키와 겹치지 않아 저장 칸이 따로 — 켜고 꺼도 서로의 편성 결과를 지우지 않음),
//   과목 = 두 그룹 과목을 차례로(course.from = 원래 그룹), 학생 = 두 그룹에서 고른 과목을 합침(택5 + 택1 → 6과목, 블록마다 한 과목),
//   choice = 합(블록 수 기본값), merged = [{ key, category, choice, courses: [과목 키] }]. 과목 키가 두 그룹에 겹치면 합치지 않고 problem으로 알린다.
// 돌려주는 값: { groups, mergeable: [{ id: '현학년:학기', grade, targetGrade, semester, parts: [그룹 이름], on, key, problem }] }
function classSectionsMergeGroups(groups, merge) {
  const sets = new Map();
  for (const group of groups || []) {
    const id = `${group.grade}:${group.semester}`;
    if (!sets.has(id)) sets.set(id, []);
    sets.get(id).push(group);
  }
  const out = [];
  const mergeable = [];
  for (const [id, parts] of sets) {
    if (parts.length < 2) { out.push(...parts); continue; }
    const first = parts[0];
    const category = parts.map((group) => group.category).join("+");
    const info = { id, grade: first.grade, targetGrade: first.targetGrade, semester: first.semester, parts: parts.map((group) => group.category), on: Boolean(merge && merge[id]), key: `${id}:${category}`, problem: "" };
    mergeable.push(info);
    if (!info.on) { out.push(...parts); continue; }
    const seen = new Map();
    const twice = [];
    for (const group of parts) for (const course of group.courses) { if (seen.has(course.key)) twice.push(course.name); else seen.set(course.key, group.category); }
    if (twice.length) { info.problem = `같은 과목(${[...new Set(twice)].join(", ")})이 두 그룹에 모두 있어 합치지 못했습니다.`; out.push(...parts); continue; }
    const students = new Map();
    for (const group of parts) for (const student of group.students) {
      const have = students.get(student.key);
      if (have) have.courses.push(...student.courses.filter((key) => !have.courses.includes(key)));
      else students.set(student.key, { ...student, courses: [...student.courses] });
    }
    out.push({ ...first, key: info.key, category, choice: parts.reduce((sum, group) => sum + group.choice, 0),
      courses: parts.flatMap((group) => group.courses.map((course) => ({ ...course, from: group.category }))), students: [...students.values()],
      label: `현${first.grade} → ${first.targetGrade}학년 ${first.semester}학기 · ${parts.map((group) => group.category).join(" + ")}(합침)`,
      merged: parts.map((group) => ({ key: group.key, category: group.category, choice: group.choice, courses: group.courses.map((course) => course.key) })) });
  }
  return { groups: out, mergeable };
}

function classSectionsParseTimes(text) {
  return String(text || "").split(/[,\s/]+/).map((item) => item.trim()).filter(Boolean)
    .map((item) => item.match(/^([월화수목금토])\s*:?\s*(\d{1,2})$/)).filter(Boolean)
    .map((match) => ({ day: match[1], period: Number(match[2]) }));
}

// 교사 불가 시간 한 칸: '월4', 또는 학년을 적은 '월4(3학년)'·'월4(1·2학년)' — 점심이 학년마다 달라 같은 교시라도 실제 시각이 다른 학교에서
// '그 학년 기준 교시의 시각에만 불가'. 학년을 안 적으면(또는 세 학년 모두면) 그 교시의 모든 시각이 불가. 못 읽으면 null.
function classSectionsUnavailableSlot(text) {
  const match = String(text ?? "").replace(/\s+/g, "").match(/^([월화수목금토일])(?:요일)?:?(\d{1,2})(?:교시)?(?:[(（]([^)）]*)[)）])?$/);
  if (!match) return null;
  const grades = match[3] === undefined ? [] : [...new Set(match[3].replace(/[^123]/g, "").split(""))].sort();
  if (match[3] !== undefined && !grades.length) return null;
  return { day: match[1], period: Number(match[2]), grades: grades.length >= 3 ? [] : grades };
}
function classSectionsUnavailableText(slot) {
  return `${slot.day}${slot.period}${slot.grades?.length ? `(${slot.grades.join("·")}학년)` : ""}`;
}
// 저장 모양으로 정리: 같은 칸은 한 번, 학년 구분 없는 '월4'가 있으면 '월4(3학년)'은 뺌, 같은 칸의 학년 구분은 합침.
function classSectionsUnavailableNormalize(list) {
  const byKey = new Map();
  for (const raw of list || []) {
    const slot = classSectionsUnavailableSlot(raw);
    if (!slot) continue;
    const key = `${slot.day}${slot.period}`;
    const have = byKey.get(key);
    if (!have) byKey.set(key, slot);
    else if (!have.grades.length || !slot.grades.length) have.grades = [];
    else { have.grades = [...new Set([...have.grades, ...slot.grades])].sort(); if (have.grades.length >= 3) have.grades = []; }
  }
  return [...byKey.values()].map(classSectionsUnavailableText);
}
// 학년을 적은 불가 시간이 grade 학년 수업에도 걸리는지: 적은 학년의 그 교시와 실제 시각이 같을 때만(lunchAfter = { 학년: 점심 앞 교시 }, 모르면 모든 학년).
function classSectionsUnavailableApplies(slot, grade, lunchAfter) {
  if (!slot.grades?.length || !lunchAfter) return true;
  const pos = (g) => (slot.period > (Number(lunchAfter[g]) || Infinity) ? slot.period + 1 : slot.period);
  return slot.grades.some((g) => pos(g) === pos(String(grade)));
}

function classSectionsTimesText(times) {
  return (times || []).map((time) => (typeof time === "string" ? time.replace(":", "") : `${time.day}${time.period}`)).join(",");
}

// 학급 단위 과목은 이동 블록에서 빠지므로, 학생이 고른 학급 단위 과목 수(가장 많은 학생 기준)만큼 블록 수를 줄여 제안한다.
// 블록 수 제안: 학급 단위 반이 내년 모든 반을 덮으면(반마다 한 과목) 그 한 칸만큼 이동 블록이 줄고(택n−1),
// '이동' 반이 남으면 그 반 학생은 택n 과목을 모두 이동으로 들으므로 블록 수는 택n 그대로.
function classSectionsSuggestedBlocks(group, settings = classSectionsSettings(), entry = null) {
  const unitCourses = group.courses.filter((course) => classSectionsCourseModes(settings, group)[course.key] === "class");
  if (!unitCourses.length) return { blocks: group.choice, removed: 0 };
  const plan = classSectionsClassUnitPlan(group, entry || classSectionsEntry(CLASS_SECTIONS_VIEW.round || classSectionsDefaultRound() || "1", group.key, true), settings);
  const covered = plan.homerooms.length > 0 && plan.homerooms.every((room) => plan.assign[room]);
  const removed = covered ? 1 : 0;
  return { blocks: Math.max(1, group.choice - removed), removed };
}

function classSectionsGroupSettings(source, group, entry) {
  return {
    capacity: Number(entry.defaultCapacity) || source.maxClassSize || 34,
    blocks: Number(entry.blocks) || classSectionsSuggestedBlocks(group, classSectionsSettings(), entry).blocks,
    maxSectionsPerBlock: Number(entry.maxSectionsPerBlock) || group.classes || 0
  };
}

// 담임반 묶기 기준 반: 내년 반 배정표가 있으면 새 반(없는 학생은 '미정'), 없으면 지금 반.
function classSectionsHomeroomStudents(group) {
  const { map } = classSectionsEffectiveClassMap(group);
  if (!map) return group.students;
  return group.students.map((student) => ({ ...student, homeroom: String(map[student.key]?.classroom || "미정") }));
}

// 학급 단위 과목이 있고 내년 반을 알면: 학급 단위 반 학생은 이동 분반에서 빠지고(택n−1만 이동), 이동 반 학생은 학급 단위 과목을 못 듣는다.
// 검증기용 unitOf(학생 → 학급 단위 과목)를 함께 넘겨 학생별 그룹 과목 수가 택n을 넘지 않는지 확인한다.
function classSectionsClassUnitInput(group, entry, settings) {
  const students = classSectionsHomeroomStudents(group);
  const unitKeys = group.courses.filter((course) => classSectionsCourseModes(settings, group)[course.key] === "class").map((course) => course.key);
  if (!unitKeys.length || !classSectionsEffectiveClassMap(group).map || typeof classSectionsClassUnitStudents !== "function") return { students };
  const plan = classSectionsClassUnitPlan(group, entry, settings);
  const moved = classSectionsClassUnitStudents({ students, choose: group.choice, unitKeys, byClass: plan.assign });
  return { students: moved.students, classUnit: { choose: group.choice, unitOf: moved.unitOf } };
}

// grade(내년 학년)를 주면 그 학년 수업에 걸리는 불가 시간만(학년을 적은 '월4(3학년)'은 실제 시각이 같은 학년에만 — 점심은 7단계 시간표 설정),
// 안 주면 모두(학년을 적은 칸은 grades와 함께 — 6단계 계산은 grades를 보지 않으므로 두 시각 모두 불가로 봄, 7단계 시간표가 grades를 읽음).
function classSectionsTeacherList(settings, grade = null) {
  const lunch = grade !== null && typeof timetableLunchSetting === "function" ? timetableLunchSetting() : null;
  // 이름(또는 별칭)을 아직 안 넣은 줄(방금 추가한 빈 줄)은 빼고 센다.
  const list = settings.teachers.filter((teacher) => teacher && (teacher.name || teacher.alias)).map((teacher, index) => ({
    id: String(teacher.id || `t${index + 1}`), name: String(teacher.alias || teacher.name || teacher.id), departments: teacher.department ? [teacher.department] : [],
    courses: String(teacher.courses || "").split(/[,·]/).map((item) => item.trim()).filter(Boolean),
    unavailable: (teacher.unavailable || []).map(classSectionsUnavailableSlot).filter((slot) => slot && (grade === null || classSectionsUnavailableApplies(slot, grade, lunch)))
      .map((slot) => ({ day: slot.day, period: slot.period, ...(grade === null && slot.grades.length ? { grades: slot.grades } : {}), reason: teacher.reason || "" })),
    ...classSectionsTeacherRoamValues(teacher, settings)
  }));
  // 오는 순회교사: 오지 않는 요일은 모든 교시 불가(6단계 블록 시간·교사 배정과 7단계 시간표가 함께 읽는다)
  for (const teacher of list) if (teacher.days) {
    const taken = new Set(teacher.unavailable.filter((slot) => !slot.grades).map((slot) => `${slot.day}${slot.period}`));
    for (const day of teacher.awayDays) for (let period = 1; period <= teacher.gridPeriods; period += 1) if (!taken.has(`${day}${period}`)) teacher.unavailable.push({ day, period, reason: "순회" });
    delete teacher.awayDays; delete teacher.gridPeriods;
  }
  return list.length ? [...list, ...classSectionsAssumedTeachers(list)] : list;
}

// 명단의 순회 값(teacher.roam·roamHours·roamDays) → 계산용: 오는 순회교사 = { roaming, maxHours(주당 시수 = 필수 상한), days(오는 요일) }, 나가는 교사 = { outHours }.
function classSectionsTeacherRoamValues(teacher, settings) {
  const hours = Math.floor(Number(teacher.roamHours) || 0);
  if (!(hours > 0)) return {};
  if (teacher.roam === "out") return { outHours: hours };
  if (teacher.roam !== "in") return {};
  const gridDays = String(settings?.gridDays || CLASS_SECTIONS_DAY_NAMES.join(",")).split(/[,\s]+/).filter(Boolean);
  const days = gridDays.filter((day) => String(teacher.roamDays || "").includes(day));
  if (!days.length || days.length === gridDays.length) return { roaming: true, maxHours: hours };
  return { roaming: true, maxHours: hours, days, awayDays: gridDays.filter((day) => !days.includes(day)), gridPeriods: Math.max(Number(settings?.gridPeriods) || 0, CLASS_SECTIONS_PERIODS) };
}

// 명단에 없는 '교사 0명인데 수업이 있는 교과'(5단계 assumedTeachers — 교양·공통 제외)의 자리 교사: 사용자 결정 "그런 교과는 자리 교사 1명을 두고 계산".
// 명단을 이미 만든 뒤 이 규칙이 생긴 자료는 명단에 그 교과 교사가 없으므로, 계산에 쓰는 명단(classSectionsTeacherList)에만 보충한다(저장된 명단은 그대로).
// 7단계 시간표와 같은 규칙·같은 자리 이름(t-교과-1, '교과 이름 1'): 그 교과 과목 가운데 맡을 교사(담당 교과·담당 과목)가 없는 과목이 있을 때만.
function classSectionsAssumedTeachers(list) {
  if (typeof hoursTimetableTeacherCounts !== "function") return [];
  let assumed = [];
  let items = [];
  try {
    assumed = hoursTimetableTeacherCounts().assumed || [];
    if (!assumed.length) return [];
    const stats = typeof hoursStatsCached === "function" && typeof hoursTargetYear === "function" ? hoursStatsCached(hoursTargetYear()) : null;
    items = stats?.items || [];
  } catch { return []; }
  const courseKey = (name) => (typeof normalizeResultCourseName === "function" ? normalizeResultCourseName(name) : String(name ?? "").replace(/\s+/g, ""));
  const out = [];
  for (const department of assumed) {
    const id = `t-${department}-1`;
    if (list.some((teacher) => teacher.id === id)) continue;
    const subjects = [...new Set(items.filter((item) => item.department === department && Number(item.hours) > 0).map((item) => item.subject))];
    const covered = (subject) => list.some((teacher) => teacher.departments.includes(department) || teacher.courses.some((course) => courseKey(course) === courseKey(subject)));
    if (subjects.length ? subjects.every(covered) : list.some((teacher) => teacher.departments.includes(department))) continue;
    out.push({ id, name: `${typeof hoursDepartmentName === "function" ? hoursDepartmentName(department) : department} 1`, departments: [department], courses: [], unavailable: [], assumed: true });
  }
  return out;
}

// 공통 과목마다 맡는 세부 교과: { 과목명: [세부 교과 id] }. 먼저 5단계 반별 배분(assignment = hoursCommonClassAssignment(학년, 학기)
// = { 과목: { 반: 교과 id } }, 통합과학은 전공별로 같은 수)에서 그 과목을 받은 교과, 없으면 5단계 공통 시수 배분 메모
// (allocationNotes[세부 교과][학기] = '통과8 · 융과4', 줄인 과목명 hoursShortSubject + 시수)에 그 과목이 나오는 교과. 둘 다 없으면 빈 목록.
function classSectionsCommonMemoDepartments(courseNames, notes, semester, assignment = null) {
  const out = {};
  const plainName = (name) => String(name || "").replace(/\s+/g, "").replace(/\s*[(（]\s*[12]\s*학기\s*[)）]\s*$/, "");
  if (assignment && typeof assignment === "object") {
    for (const name of courseNames) {
      const key = Object.keys(assignment).find((item) => plainName(item) === plainName(name));
      // 반마다 값: 교과 id(예전 계약) 또는 { 교과 id: 주당 시간 }(통합과학 4시간 = 물·화·생·지 1시간씩). 시간이 있는 교과만.
      const departments = key ? [...new Set(Object.values(assignment[key] || {}).flatMap((value) => (value && typeof value === "object"
        ? Object.entries(value).filter(([, hours]) => Number(hours) > 0).map(([department]) => department) : [value])).map((value) => String(value ?? "")).filter(Boolean))] : [];
      if (departments.length) out[name] = departments;
    }
  }
  if (!notes || typeof notes !== "object") return out;
  const short = (name) => (typeof hoursShortSubject === "function" ? String(hoursShortSubject(name) || "") : "");
  for (const name of courseNames) {
    if (out[name]) continue;
    const key = short(name);
    if (!key) continue;
    const token = new RegExp(`(^|[\\s·,])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\d`);
    const departments = Object.entries(notes).filter(([, bySemester]) => token.test(String(bySemester?.[String(semester)] || ""))).map(([department]) => department);
    if (departments.length) out[name] = departments;
  }
  return out;
}

// grade = 그 수업의 학년(내년 학년). 5단계 세션의 hoursCommonClassAssignment가 있으면 반별 배분도 함께(없으면 메모만).
function classSectionsCommonMemo(semester, grade = "") {
  if (typeof hoursSettings !== "function" || typeof hoursTargetYear !== "function") return null;
  let assignment = null;
  if (typeof hoursCommonClassAssignment === "function") { try { assignment = hoursCommonClassAssignment(String(grade), String(semester)) || null; } catch { assignment = null; } }
  try { return { notes: hoursSettings(hoursTargetYear()).allocationNotes || null, semester: String(semester), assignment }; } catch { return assignment ? { notes: null, semester: String(semester), assignment } : null; }
}

// 공통 교과(예: 과학-공통 = 통합과학·융합과학 탐구, 사회-공통)에 따로 정한 교사가 없으면 세부 교과 교사를 그 공통 과목의 자동 배정 후보로 넣는다.
// 5단계 배분 메모가 그 과목을 어느 세부 교과에 줬는지 적혀 있으면(memo = { notes, semester }) 그 세부 교과 교사의 담당 과목에 그 과목을 더하고,
// 메모가 없는 과목은 예전처럼 같은 교과군 세부 교과 교사 모두(담당 교과에 공통을 더함). 시수표 교사 수만 있으면 그 세부 교과 교사 수 합.
function classSectionsCommonDepartmentFallback(courses, teachers, departmentTeachers, memo = null) {
  const commons = [...new Set(courses.map((course) => course.department).filter((dept) => /-공통$/.test(dept || "")))];
  for (const dept of commons) {
    const family = dept.replace(/공통$/, "");
    const names = [...new Set(courses.filter((course) => course.department === dept && course.name).map((course) => course.name))];
    const byMemo = memo ? classSectionsCommonMemoDepartments(names, memo.notes, memo.semester, memo.assignment) : {};
    const memoDepartments = [...new Set(Object.values(byMemo).flat())];
    if (teachers.length) {
      if (teachers.some((teacher) => teacher.departments.includes(dept))) continue;
      for (const [name, departments] of Object.entries(byMemo)) {
        for (const teacher of teachers) if (teacher.departments.some((item) => departments.includes(item)) && !(teacher.courses ||= []).includes(name)) teacher.courses.push(name);
      }
      if (names.every((name) => byMemo[name]) && names.length) continue;
      for (const teacher of teachers) if (teacher.departments.some((item) => item.startsWith(family))) teacher.departments.push(dept);
    } else if (departmentTeachers && !(Number(departmentTeachers[dept]) > 0)) {
      const sum = Object.entries(departmentTeachers).filter(([key]) => key !== dept && (memoDepartments.length ? memoDepartments.includes(key) : key.startsWith(family)))
        .reduce((total, [, value]) => total + (Number(value) || 0), 0);
      if (sum > 0) departmentTeachers[dept] = sum;
    }
  }
}

// 학급 단위로만 운영되는 그룹(개설 과목이 모두 '학급 단위'): 반마다 따로 하는 반 수업이라 블록 시간을 두지 않는다
// (그 시간에 맞추면 그 과목 교사가 반 수만큼 동시에 필요). 화면·블록 시간 추천·다른 그룹 겹침 점검·출력물은 '반 수업(시간표에서 배치)'.
// 일부 반만 학급 단위인 그룹은 이동 분반이 있으니 블록 시간을 그대로 둔다.
function classSectionsClassUnitOnly(group, entry, settings = classSectionsSettings()) {
  const modes = classSectionsCourseModes(settings, group);
  const open = (group.courses || []).filter((course) => !course.closed
    && (entry?.classCounts?.[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : Number(course.classCount) || 0) > 0);
  return open.length > 0 && open.every((course) => modes[course.key] === "class");
}

var CLASS_SECTIONS_CLASS_UNIT_TIME = "반 수업(시간표에서 배치)";

function classSectionsBuildInput(round, group, entry, extra = {}) {
  const settings = classSectionsSettings();
  const source = classSectionsSource(round);
  const base = classSectionsGroupSettings(source, group, entry);
  const unitOnly = classSectionsClassUnitOnly(group, entry, settings);
  const blocks = Array.from({ length: Math.max(1, Math.min(10, base.blocks)) }, (_, index) => {
    const letter = "abcdefghij"[index];
    return { id: letter, maxSections: Number(entry.blockMax[letter]) || base.maxSectionsPerBlock || undefined, times: unitOnly ? [] : classSectionsParseTimes(entry.blockTimes[letter]) };
  });
  const courses = group.courses.map((course) => {
    const sections = entry.classCounts[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : course.classCount;
    const capacities = String(entry.capacities[course.key] || "").split(/[,\s]+/).map(Number).filter((value) => value > 0);
    // 4단계가 목표 학급수에 맞추느라 학급당 최대 인원을 넘긴 과목(사용자 결정: 총 학급수 먼저)은 그 과목 정원을 신청 ÷ 분반으로 올려 받는다.
    const demand = Number(course.enrollment) || 0;
    const capacity = sections > 0 && demand > sections * base.capacity ? Math.ceil(demand / sections) : base.capacity;
    return { key: course.key, name: course.name, sections, capacity, capacities,
      department: classSectionsCourseConf(settings, "courseDepartments", group.grade)[course.key] || course.department, room: classSectionsCourseConf(settings, "courseRooms", group.grade)[course.key] || "",
      credits: course.credits, mode: classSectionsCourseModes(settings, group)[course.key] === "class" ? "class" : "move" };
  });
  const teachers = classSectionsTeacherList(settings, group.targetGrade);
  let departmentTeachers = null;
  if (!teachers.length && settings.useHoursTeachers && typeof hoursSettings === "function" && typeof hoursTargetYear === "function") {
    // 교사 0명인데 수업이 있는 교과는 1명으로 본다(hoursTimetableTeacherCounts, 7단계 시간표와 같은 값).
    const counts = typeof hoursTimetableTeacherCounts === "function" ? hoursTimetableTeacherCounts().counts : hoursSettings(hoursTargetYear()).teachers || {};
    const used = Object.entries(counts).filter(([, value]) => Number(value) > 0);
    if (used.length) departmentTeachers = Object.fromEntries(used.map(([key, value]) => [key, Number(value)]));
  }
  classSectionsCommonDepartmentFallback(courses, teachers, departmentTeachers, classSectionsCommonMemo(group.semester, group.targetGrade));
  // 같은 차수·학기의 다른 그룹(다른 학년) 결과가 차지한 교사·교과·특별실(블록 시간이 있을 때만).
  const occupied = [];
  const store = classSectionsStore()[round] || {};
  const { noOccupied, ...rest } = extra;
  for (const other of noOccupied ? [] : source.groups) {
    if (other.key === group.key || other.semester !== group.semester) continue;
    const result = store[other.key]?.sectionResult;
    if (!result?.blocks || classSectionsClassUnitOnly(other, store[other.key], settings)) continue;
    const otherSettings = classSectionsSettings();
    for (const block of result.blocks) {
      if (!block.times?.length) continue;
      const departments = {};
      const teacherIds = [];
      for (const id of block.sectionIds || []) {
        const section = result.sections.find((item) => item.id === id);
        if (!section) continue;
        const department = classSectionsCourseConf(otherSettings, "courseDepartments", other.grade)[section.courseKey] || other.courses.find((course) => course.key === section.courseKey)?.department || "";
        if (department) departments[department] = (departments[department] || 0) + 1;
        if (section.teacherId) teacherIds.push(section.teacherId);
      }
      occupied.push({ label: `${other.label} ${block.letter}블록`, times: block.times, departments: teachers.length ? {} : departments, teacherIds });
    }
  }
  // 같은 현 학년·학기의 다른 그룹(같은 학생) 블록 시간: 겹치면 검증기가 오류로 알린다.
  const cohortTimes = [];
  for (const other of source.groups) {
    if (other.key === group.key || other.grade !== group.grade || other.semester !== group.semester) continue;
    const otherEntry = classSectionsEntry(round, other.key, false);
    if (classSectionsClassUnitOnly(other, otherEntry, settings)) continue;
    for (const [letter, text] of Object.entries(otherEntry?.blockTimes || {})) {
      const times = classSectionsParseTimes(text);
      if (times.length) cohortTimes.push({ label: `${other.label} ${letter}블록`, times });
    }
  }
  const fixedSlots = settings.fixedSlots.map((slot) => ({ label: slot.label, times: classSectionsParseTimes(slot.times),
    teacherIds: slot.allTeachers ? teachers.map((teacher) => teacher.id) : [] })).filter((slot) => slot.times.length);
  const rooms = Object.keys(settings.rooms).length ? Object.fromEntries(Object.entries(settings.rooms).map(([key, value]) => [key, Number(value) || 0])) : null;
  return {
    groupId: `${round}:${group.key}`, label: group.label, grade: group.grade, targetGrade: group.targetGrade, semester: group.semester,
    blocks, maxSectionsPerBlock: base.maxSectionsPerBlock || undefined, defaultCapacity: base.capacity,
    courses, ...classSectionsClassUnitInput(group, entry, settings), homeroomCount: group.classes, classUnitRoomsKnown: Boolean(classSectionsEffectiveClassMap(group).map), choose: group.choice, cohortTimes, teachers, departmentTeachers, rooms, occupied, fixedSlots, spreadWarn: settings.spreadWarn,
    homeroomBasis: classSectionsEffectiveClassMap(group).map ? "next" : "current", recommendExclude: classSectionsEffectiveClassMap(group).map ? [] : ["homeroom"],
    mode: entry.mode || "move", seed: Number(entry.seed) || 1,
    pins: { sections: { ...entry.pins.sections }, students: { ...entry.pins.students }, teachers: { ...entry.pins.teachers } },
    ...rest
  };
}

// ---- 계산(Worker, 실패하면 메인 스레드) ----
// 그 학년·학기 한 주에 블록을 더 넣을 칸이 몇 칸 남는지(7단계 사전 점검 P1과 같은 셈): 주 칸 − (가장 많은 반의 반 수업 + 창체) − 6단계 블록 시수.
// 6단계 제안('블록을 n개로 늘리면')이 시간표가 나오지 않는 안을 내지 않게 계산 입력에 붙인다(classSectionsExtraBlockRoom). 모르면 null.
// 입력 서명(classSectionsSignature)에는 넣지 않는다 — 다른 단계 자료가 바뀌었다고 '입력 변경됨'이 되지 않게.
function classSectionsWeekSpare(input, memo = new Map()) {
  if (!input || typeof timetablePrecheckFor !== "function") return null;
  try {
    const [round, ...rest] = String(input.groupId || "").split(":");
    const key = rest.join(":");
    const source = classSectionsSource(round);
    const group = source?.groups?.find((item) => item.key === key);
    if (!group) return null;
    const memoKey = `${round}|${group.semester || "1"}`;
    if (!memo.has(memoKey)) memo.set(memoKey, timetablePrecheckFor(round, String(group.semester || "1")));
    const check = memo.get(memoKey);
    const row = (check?.grades || []).find((item) => String(item.grade) === String(group.targetGrade));
    if (!row || !(Number(row.slots) > 0)) return null;
    const planned = classSectionsTimetablePrecheckFor(source, group, round)?.blockHours;
    const blocks = Number.isFinite(Number(planned)) ? Number(planned) : Number(row.blockHours) || 0;
    return Math.max(0, Number(row.slots) - (Number(row.total) - (Number(row.blockHours) || 0)) - blocks);
  } catch {
    return null;
  }
}

function classSectionsWithWeekSpare(request) {
  const input = request?.input;
  if (!input) return request;
  const memo = new Map(); // 같은 차수·학기 사전 점검은 한 번만
  if (Array.isArray(input.groups)) return { ...request, input: { ...input, groups: input.groups.map((group) => (group.weekSpare !== undefined ? group : { ...group, weekSpare: classSectionsWeekSpare(group, memo) })) } };
  return input.weekSpare !== undefined ? request : { ...request, input: { ...input, weekSpare: classSectionsWeekSpare(input) } };
}

function classSectionsRunSolver(request) {
  request = classSectionsWithWeekSpare(request);
  if (!CLASS_SECTIONS_VIEW.workerFailed && typeof Worker === "function" && typeof classSectionsWorkerSource === "function") {
    try {
      if (!CLASS_SECTIONS_VIEW.worker) {
        const url = URL.createObjectURL(new Blob([classSectionsWorkerSource()], { type: "text/javascript" }));
        CLASS_SECTIONS_VIEW.worker = new Worker(url);
      }
      const worker = CLASS_SECTIONS_VIEW.worker;
      const id = `${Date.now()}-${Math.random()}`;
      return new Promise((resolve, reject) => {
        const done = (event) => {
          if (event.data?.id !== id) return;
          worker.removeEventListener("message", done);
          worker.removeEventListener("error", failed);
          if (event.data.ok) resolve(event.data.value);
          else reject(new Error(event.data.error));
        };
        const failed = () => {
          worker.removeEventListener("message", done);
          worker.removeEventListener("error", failed);
          CLASS_SECTIONS_VIEW.workerFailed = true;
          CLASS_SECTIONS_VIEW.worker = null;
          classSectionsRunSolver(request).then(resolve, reject);
        };
        worker.addEventListener("message", done);
        worker.addEventListener("error", failed);
        worker.postMessage(JSON.parse(JSON.stringify({ ...request, id })));
      });
    } catch {
      CLASS_SECTIONS_VIEW.workerFailed = true;
    }
  }
  return new Promise((resolve, reject) => setTimeout(() => {
    try { resolve(classSectionsRun(JSON.parse(JSON.stringify(request)))); } catch (error) { reject(error); }
  }, 30));
}

function classSectionsCompactResult(result, input, draft) {
  return {
    version: result.version, signature: classSectionsSignature(input), createdAt: new Date().toISOString(), draft: Boolean(draft),
    mode: result.mode, seed: result.seed, blocks: result.blocks, sections: result.sections, assign: result.assign, unassigned: result.unassigned,
    metrics: result.metrics, explain: result.explain, teacherOf: result.teacherOf || {}, placement: result.placement,
    issues: (result.issues || []).slice(0, 200), elapsedMs: result.elapsedMs, roomRenames: result.roomRenames || [], closedRequests: result.closedRequests || []
  };
}

async function classSectionsSolveCurrent(kind = "solve") {
  const context = classSectionsCurrent();
  if (!context || CLASS_SECTIONS_VIEW.running) return;
  const { round, group, entry, source } = context;
  const scope = { round, group: group.key };
  const previous = entry.sectionResult;
  let input;
  if (kind === "partial" && previous?.assign) {
    const before = classSectionsPlain(entry.inputStudents) ? Object.entries(entry.inputStudents).map(([key, courses]) => ({ key, courses })) : [];
    input = classSectionsBuildInput(round, group, entry, { partial: true, roomNames: classSectionsPreviousRoomNames(previous),
      previous: { sections: previous.sections.map((section) => ({ id: section.id, blockId: section.blockId })), assign: previous.assign, teacherOf: previous.teacherOf },
      changedStudents: before.length ? classSectionsChangedStudents(before, group.students) : group.students.map((student) => student.key) });
  } else {
    // 새로 계산: 기존 결과는 '기존 대비 이동' 비교에만 쓴다(배정을 붙잡지 않음). 그대로 두려면 '바뀐 학생만 다시 계산'.
    // 블록 고정이 있으면 고정한 분반의 이름이 바뀌지 않게 기존 이름을 넘긴다.
    const keepNames = Object.keys(entry.pins.sections || {}).length ? { roomNames: classSectionsPreviousRoomNames(previous) } : {};
    input = classSectionsBuildInput(round, group, entry, { ...keepNames, ...(previous?.assign ? { baseline: { assign: previous.assign } } : {}) });
  }
  CLASS_SECTIONS_VIEW.running = true;
  classSectionsSetStatus(kind === "compare" ? "편성 방식 3가지를 계산하는 중…" : "분반 편성을 계산하는 중…", false, scope);
  renderClassSections();
  try {
    if (kind === "compare") {
      const compared = await classSectionsRunSolver({ kind: "compare", input });
      const pick = compared.results[compared.recommended] || compared.results.move;
      CLASS_SECTIONS_VIEW.compare = { groupKey: group.key, round, rows: compared.rows, recommended: compared.recommended, reason: compared.reason, results: compared.results, input,
        baselineAt: previous?.createdAt || "" };
      entry.mode = compared.recommended;
      classSectionsSaveResult(entry, pick, { ...input, mode: compared.recommended }, group, source);
      classSectionsSetStatus(`편성 방식 비교 완료 · 추천: ${CLASS_SECTIONS_MODE_LABELS[compared.recommended]}`, false, scope);
    } else {
      const result = await classSectionsRunSolver({ kind: "solve", input });
      classSectionsSaveResult(entry, result, input, group, source);
      classSectionsSetStatus(result.explain.feasible ? `편성 완료 · ${result.explain.summary}` : `편성 결과 확인 필요 · ${result.explain.summary}`, !result.explain.feasible, scope);
    }
  } catch (error) {
    classSectionsSetStatus(`편성 계산 실패: ${error?.message || error}`, true, scope);
  } finally {
    CLASS_SECTIONS_VIEW.running = false;
    if (typeof persistStateSoon === "function") persistStateSoon(); else if (typeof persistState === "function") persistState();
    renderClassSections();
  }
}

// 함께 배정한 교사·그룹 간 이슈: 원인 그룹(분반이 실제 속한 그룹, issue.groups·분반 id 접두 '그룹id::')에만 오류로 붙이고,
// 같은 학기 다른 그룹에는 '참고'(severity info)로만 붙인다 — 배정이 다 된 그룹이 다른 그룹 교사 부족 때문에 '불가'가 되지 않게.
function classSectionsJointIssuesFor(issues, groupId) {
  const prefix = `${groupId}::`;
  const own = [];
  for (const issue of issues) {
    const mine = Array.isArray(issue.groups) ? issue.groups.includes(groupId)
      : issue.sectionId ? String(issue.sectionId).startsWith(prefix) : issue.severity !== "error";
    if (mine) own.push(issue);
  }
  // 다른 그룹이 원인인 오류는 저장하지 않는다. 화면이 그릴 때 그 그룹의 지금 결과에서 '참고'로 보여 준다
  // (원인 그룹을 고쳐 다시 계산하면 참고도 함께 사라지게).
  return own;
}

// 함께 계산의 교사 명단: 그룹마다 입력에 공통 과목 대체 교사(담당 교과·과목)가 따로 들어가므로 교사 id별로 합친다
// (첫 그룹 명단만 쓰면 다른 그룹의 공통 과목 분반에 교사가 비었다). 시수표 교사 수는 교과마다 큰 값.
function classSectionsJointTeachers(inputs) {
  const byId = new Map();
  for (const input of inputs || []) {
    for (const teacher of input.teachers || []) {
      const have = byId.get(teacher.id);
      if (!have) { byId.set(teacher.id, { ...teacher, departments: [...(teacher.departments || [])], courses: [...(teacher.courses || [])], unavailable: [...(teacher.unavailable || [])] }); continue; }
      // 불가 시간은 학년마다 다를 수 있다('월4(3학년)') → 함께 계산할 때는 모두 합쳐 본다(어느 학년 블록에도 그 시간에는 세우지 않음).
      for (const item of teacher.unavailable || []) if (!have.unavailable.some((slot) => slot.day === item.day && slot.period === item.period)) have.unavailable.push(item);
      for (const item of teacher.departments || []) if (!have.departments.includes(item)) have.departments.push(item);
      for (const item of teacher.courses || []) if (!have.courses.includes(item)) have.courses.push(item);
    }
  }
  let departmentTeachers = null;
  for (const input of inputs || []) {
    for (const [key, value] of Object.entries(input.departmentTeachers || {})) {
      departmentTeachers ||= {};
      departmentTeachers[key] = Math.max(Number(departmentTeachers[key]) || 0, Number(value) || 0);
    }
  }
  return { teachers: [...byId.values()], departmentTeachers };
}

// 같은 차수·학기의 모든 그룹(학년)을 함께 푼다(classSectionsSolveAll). 그룹 순서는 화면 순서(학기·학년·그룹)로 고정이라
// 어느 그룹 화면에서 누르든 결과가 같다. 교사는 모든 그룹을 함께 배정한다.
// 한 주에 블록을 놓을 수 있는 칸 수(7단계 사전 점검 P5의 '주 n칸'과 같은 값): 요일별 교시 합 − 전 교사가 묶이는 칸.
function classSectionsWeekCells(settings = classSectionsSettings()) {
  if (typeof timetableWeekCells === "function") return timetableWeekCells();
  const days = String(settings.gridDays || "").split(/[,\s]+/).filter(Boolean);
  const busy = new Set();
  for (const slot of settings.fixedSlots || []) if (slot.allTeachers !== false) for (const time of classSectionsParseTimes(slot.times)) busy.add(`${time.day}${time.period}`);
  return days.length * (Number(settings.gridPeriods) || 7) - busy.size;
}

// 학년 간 겹치는 블록 쌍(같은 시간에 열 블록): settings.blockPairs[차수] = [{ a: '내년 학년:블록 글자', b: … }].
// '전 학년 함께 다시 계산'이 정해 적고(classSectionsPairBlocks), 다른 학기를 계산할 때 같은 쌍을 먼저 쓴다(두 학기가 같은 칸을 쓸 수 있게).
function classSectionsBlockPairs(round, settings = classSectionsSettings()) {
  const list = classSectionsPlain(settings.blockPairs) ? settings.blockPairs[String(round)] : null;
  return Array.isArray(list) ? list.filter((pair) => pair && typeof pair.a === "string" && typeof pair.b === "string") : [];
}

// 지금 저장된 결과에서 그 학기의 블록 쌍이 교사가 겹치지 않는지: [{ text, shared: [교사 이름], mine: 이 그룹 블록 글자 }] — 이 그룹이 낀 쌍만.
// 그 학기의 블록 칸 수 합이 주 칸 수를 넘지 않으면(쌍이 필요 없으면) 빈 목록.
function classSectionsPairStatus(round, group, source = classSectionsSource(round), settings = classSectionsSettings()) {
  const pairs = classSectionsBlockPairs(round, settings);
  if (!pairs.length) return [];
  const blocks = new Map(); // '내년 학년:블록 글자' → { teachers:Set, hours, key }
  let hours = 0;
  let untimed = 0;
  for (const item of source.groups.filter((other) => other.semester === group.semester)) {
    const saved = classSectionsEntry(round, item.key, false)?.sectionResult;
    if (!saved?.blocks) continue;
    const credits = new Map(item.courses.map((course) => [course.key, Number(course.credits) || 0]));
    for (const block of saved.blocks) {
      const sections = (saved.sections || []).filter((section) => section.blockId === block.id);
      if (!sections.length) continue;
      if (!(block.times || []).length) untimed += 1;
      const blockHours = Math.max(0, ...sections.map((section) => credits.get(section.courseKey) || 0));
      hours += blockHours;
      blocks.set(`${item.targetGrade}:${block.letter}`, { teachers: new Set(sections.map((section) => section.teacherId || saved.teacherOf?.[section.id]).filter(Boolean)), key: item.key });
    }
  }
  if (!untimed || hours <= classSectionsWeekCells(settings)) return []; // 모든 블록에 시간이 있으면 시간으로 겹침을 본다
  const nameOf = new Map(classSectionsTeacherList(settings).map((teacher) => [teacher.id, teacher.name]));
  const out = [];
  for (const pair of pairs) {
    const a = blocks.get(pair.a);
    const b = blocks.get(pair.b);
    if (!a || !b || (a.key !== group.key && b.key !== group.key)) continue;
    const label = (name) => `${name.split(":")[0]}학년 ${name.split(":")[1]}블록`;
    out.push({ text: `${label(pair.a)} × ${label(pair.b)}`, shared: [...a.teachers].filter((id) => b.teachers.has(id)).map((id) => nameOf.get(id) || id) });
  }
  return out;
}

function classSectionsPairNoteHtml(round, group, source) {
  const esc = classSectionsEsc;
  const list = classSectionsPairStatus(round, group, source);
  if (!list.length) return "";
  return `<div id="classSectionsPairs">${list.map((pair) => (pair.shared.length
    ? `<p class="cs-note is-warn" data-cs-pair="${esc(pair.text)}" data-shared="${pair.shared.length}">같은 시간에 열 블록 쌍 ${esc(pair.text)}: 두 블록에 같은 교사 ${pair.shared.length}명(${esc(pair.shared.slice(0, 4).join(", "))}${pair.shared.length > 4 ? " …" : ""})이 있습니다. '자동 편성'을 누르면 겹치지 않게 다시 배정합니다.</p>`
    : `<p class="cs-note" data-cs-pair="${esc(pair.text)}" data-shared="0">같은 시간에 열 블록 쌍 ${esc(pair.text)}: 교사가 겹치지 않습니다(두 학년 블록 칸 수 합이 한 주 칸 수보다 많아 이 두 블록은 같은 시간에 엽니다).</p>`)).join("")}</div>`;
}

async function classSectionsSolveSemesterCurrent() {
  const context = classSectionsCurrent();
  if (!context?.group || CLASS_SECTIONS_VIEW.running) return;
  const { round, source, group } = context;
  const scope = { round, group: group.key };
  const groups = source.groups.filter((item) => item.semester === group.semester);
  const inputs = groups.map((item) => {
    const entry = classSectionsEntry(round, item.key, true);
    const previous = entry.sectionResult;
    const keepNames = Object.keys(entry.pins.sections || {}).length ? { roomNames: classSectionsPreviousRoomNames(previous) } : {};
    return classSectionsBuildInput(round, item, entry, { noOccupied: true, ...keepNames, ...(previous?.assign ? { baseline: { assign: previous.assign } } : {}) });
  });
  CLASS_SECTIONS_VIEW.running = true;
  classSectionsSetStatus(`${group.semester}학기 그룹 ${groups.length}개를 함께 계산하는 중…`, false, scope);
  renderClassSections();
  try {
    const joint = classSectionsJointTeachers(inputs);
    const settingsNow = classSectionsSettings();
    const all = await classSectionsRunSolver({ kind: "solveAll", input: { groups: inputs, teachers: joint.teachers, departmentTeachers: joint.departmentTeachers, seed: inputs[0]?.seed || 1,
      pairing: { week: classSectionsWeekCells(settingsNow), forced: classSectionsBlockPairs(round, settingsNow) } } });
    let problems = 0;
    const shortageGroups = [];
    const batch = `all-${new Date().toISOString()}`;
    all.groups.forEach((item, index) => {
      const result = item.result;
      const own = classSectionsJointIssuesFor(all.issues || [], inputs[index].groupId);
      result.issues = [...(result.issues || []), ...own];
      const hard = result.issues.filter((issue) => issue.severity === "error" && issue.type !== "unassigned");
      if (hard.length && result.explain?.feasible) {
        result.explain = { ...result.explain, feasible: false,
          summary: `${result.unassigned.length ? result.explain.summary : "학생은 모두 배정했지만 확인 필요 —"} 오류 ${hard.length}건: ${hard.slice(0, 2).map((issue) => issue.message).join(" / ")}` };
      }
      // 함께 계산에서 생긴 학년 간 교사 부족: 나중에(저장 뒤) 다른 학년 사용량을 넣고 다시 풀어 확인된 제안을 붙인다.
      if (own.some((issue) => issue.type === "teacher-shortage" && issue.severity === "error")) shortageGroups.push(index);
      if (!result.explain?.feasible) problems += 1;
      classSectionsSaveResult(classSectionsEntry(round, groups[index].key, true), result, inputs[index], groups[index], source, batch);
    });
    // 교사 부족 그룹: 저장된 다른 그룹 결과(같은 시간 교사 사용량)를 넣고 이 그룹만 다시 풀어 블록 늘리기·학급 단위 제안을 확인한다.
    for (const index of shortageGroups) {
      const entry = classSectionsEntry(round, groups[index].key, true);
      const saved = entry.sectionResult;
      try {
        const check = await classSectionsRunSolver({ kind: "solve", input: classSectionsBuildInput(round, groups[index], entry) });
        const fresh = classSectionsGroupSuggestions(groups[index], check.explain?.suggestions || []).filter((item) => ["more-blocks", "week-full", "class-unit", "class-unit-rooms", "recommend-times", "check-teachers"].includes(item.type));
        const fallback = [{ type: "check-teachers", verified: false, message: `교사 명단·5단계 교사 수를 확인하세요: ${[...new Set((saved.issues || []).filter((issue) => issue.type === "teacher-shortage").map((issue) => issue.department))].join(", ")} 교사가 그 시간에 모자랍니다.` }];
        const have = new Set((saved.explain?.suggestions || []).map((item) => item.type));
        const merged = [...(saved.explain?.suggestions || []), ...(fresh.length ? fresh : fallback).filter((item) => !have.has(item.type))];
        entry.sectionResult = { ...saved, explain: { ...saved.explain, suggestions: merged } };
      } catch { /* 제안 확인은 선택 사항 */ }
    }
    const orderText = (all.orders || []).length > 1 ? ` · 순서 ${all.orders.length}가지 비교 → ‘${all.chosenOrder}’` : "";
    const shortText = (all.shortages || []).length ? ` · 교사 부족 ${all.shortages.length}곳(예: ${all.shortages[0].message})` : "";
    // 학년 간 겹치는 블록 쌍: 정한 쌍을 적어 두고(다른 학기도 같은 쌍으로), 다른 학기에서 정한 쌍과 달라졌으면 알린다.
    let pairText = "";
    if (all.pairing?.pairs?.length) {
      const before = classSectionsBlockPairs(round, settingsNow).map((pair) => `${pair.a}×${pair.b}`).sort().join(",");
      const pairs = all.pairing.pairs.map((pair) => ({ a: `${pair.a.grade}:${pair.a.letter}`, b: `${pair.b.grade}:${pair.b.letter}` }));
      if (!classSectionsPlain(settingsNow.blockPairs)) settingsNow.blockPairs = {};
      settingsNow.blockPairs[String(round)] = pairs;
      const missing = all.pairing.pairs.reduce((sum, pair) => sum + (pair.missing || 0), 0);
      const changed = before && before !== pairs.map((pair) => `${pair.a}×${pair.b}`).sort().join(",");
      pairText = ` · 같은 시간에 열 블록 쌍: ${all.pairing.pairs.map((pair) => `${pair.a.grade}학년 ${pair.a.letter}블록 × ${pair.b.grade}학년 ${pair.b.letter}블록`).join(", ")}(${missing ? `분반 ${missing}개 담당 교사 비움` : "교사 겹침 없음"})${changed ? " — 앞서 정한 쌍과 달라졌습니다. 다른 학기도 '자동 편성'으로 같은 쌍에 맞추세요" : ""}`;
    }
    classSectionsSetStatus(`${group.semester}학기 전 학년 ${groups.length}개 그룹을 함께 다시 계산했습니다${problems ? ` · 확인 필요 ${problems}개` : " · 모두 배정"}${orderText}${shortText}${pairText}.`, problems > 0 || Boolean(shortText), scope);
  } catch (error) {
    classSectionsSetStatus(`함께 계산 실패: ${error?.message || error}`, true, scope);
  } finally {
    CLASS_SECTIONS_VIEW.running = false;
    if (typeof persistStateSoon === "function") persistStateSoon(); else if (typeof persistState === "function") persistState();
    renderClassSections();
  }
}

// ---- 블록 시간 추천 ----
// 블록마다 교과별 분반 수: 저장된 편성 결과가 있으면 그 블록의 분반, 없으면 과목 분반을 블록에 고르게 나눈 추정.
function classSectionsBlockDemand(round, group, entry, settings) {
  const source = classSectionsSource(round);
  const base = classSectionsGroupSettings(source, group, entry);
  const letters = Array.from({ length: base.blocks }, (_, index) => "abcdefghij"[index]);
  const departmentOf = (key) => classSectionsCourseConf(settings, "courseDepartments", group.grade)[key] || group.courses.find((course) => course.key === key)?.department || "";
  const result = entry.sectionResult;
  const demand = Object.fromEntries(letters.map((letter) => [letter, {}]));
  if (result?.blocks?.length === letters.length) {
    for (const block of result.blocks) for (const id of block.sectionIds) {
      const section = result.sections.find((item) => item.id === id);
      const dept = section ? departmentOf(section.courseKey) : "";
      if (dept && demand[block.id]) demand[block.id][dept] = (demand[block.id][dept] || 0) + 1;
    }
  } else {
    let turn = 0;
    for (const course of group.courses) {
      if (classSectionsCourseModes(settings, group)[course.key] === "class") continue;
      const count = entry.classCounts[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : course.classCount;
      const dept = departmentOf(course.key);
      for (let k = 0; k < count; k += 1) {
        const letter = letters[(turn + k) % letters.length];
        if (dept) demand[letter][dept] = (demand[letter][dept] || 0) + 1;
      }
      turn += count;
    }
  }
  const hours = Math.max(...group.courses.map((course) => Number(course.credits) || 0), 0) || 3;
  return letters.map((letter) => ({ id: letter, hours, departments: demand[letter] }));
}

async function classSectionsRecommendTimesCurrent() {
  const context = classSectionsCurrent();
  if (!context?.group || CLASS_SECTIONS_VIEW.running) return;
  const { round, source, group } = context;
  const scope = { round, group: group.key };
  const settings = classSectionsSettings();
  const groups = source.groups.filter((item) => item.semester === group.semester && !classSectionsClassUnitOnly(item, classSectionsEntry(round, item.key, false), settings));
  if (!groups.length) return void classSectionsSetStatus(`${group.semester}학기에는 블록 시간을 둘 그룹이 없습니다(학급 단위 그룹은 ${CLASS_SECTIONS_CLASS_UNIT_TIME}).`, true, scope);
  const teachers = classSectionsTeacherList(settings);
  const sample = classSectionsBuildInput(round, groups.includes(group) ? group : groups[0], classSectionsEntry(round, (groups.includes(group) ? group : groups[0]).key, true), { noOccupied: true });
  classSectionsCommonDepartmentFallback(groups.flatMap((item) => item.courses.map((course) => ({ department: classSectionsCourseConf(settings, "courseDepartments", item.grade)[course.key] || course.department }))), teachers, null);
  const spec = {
    days: settings.gridDays.split(","), periods: settings.gridPeriods, seed: Number(context.entry.seed) || 1, reserve: { ...settings.reserve },
    teachers, departmentTeachers: sample.departmentTeachers, fixedSlots: sample.fixedSlots,
    groups: groups.map((item) => ({ groupId: item.key, label: item.label, grade: item.targetGrade, blocks: classSectionsBlockDemand(round, item, classSectionsEntry(round, item.key, true), settings) }))
  };
  CLASS_SECTIONS_VIEW.running = true;
  classSectionsSetStatus(`${group.semester}학기 블록 ${spec.groups.reduce((sum, item) => sum + item.blocks.length, 0)}개의 시간을 추천하는 중…`, false, scope);
  renderClassSections();
  try {
    const result = await classSectionsRunSolver({ kind: "recommendTimes", input: spec });
    CLASS_SECTIONS_VIEW.timesProposal = { round, semester: group.semester, result, edits: {},
      labels: Object.fromEntries(groups.map((item) => [item.key, item.label])) };
    classSectionsSetStatus(`블록 시간 추천 완료${result.shortages.length ? ` · 교사 부족 ${result.shortages.length}곳` : " · 교사 부족 없음"}. 칸을 고친 뒤 ‘추천 적용’을 누르세요.`, result.shortages.length > 0, scope);
  } catch (error) {
    classSectionsSetStatus(`블록 시간 추천 실패: ${error?.message || error}`, true, scope);
  } finally {
    CLASS_SECTIONS_VIEW.running = false;
    renderClassSections();
  }
}

function classSectionsTimesProposalHtml(round, source, group) {
  const proposal = CLASS_SECTIONS_VIEW.timesProposal;
  if (!proposal || proposal.round !== round || proposal.semester !== group.semester) return "";
  const esc = classSectionsEsc;
  const rows = proposal.result.groups.flatMap((item) => item.blocks.map((block) => {
    const key = `${item.groupId}|${block.id}`;
    const value = proposal.edits[key] ?? classSectionsTimesText(block.times);
    return `<tr${item.groupId === group.key ? ' class="is-current"' : ""}><th scope="row">${esc(proposal.labels[item.groupId] || item.groupId)}</th><td>${esc(block.id)}블록</td>
      <td><input class="cs-text cs-wide" type="text" value="${esc(value)}" data-cs-proposal="${esc(key)}" data-focus-key="cs-proposal-${esc(key)}" aria-label="${esc(proposal.labels[item.groupId] || item.groupId)} ${esc(block.id)}블록 추천 시간"></td></tr>`;
  })).join("");
  const free = Object.entries(proposal.result.free || {}).map(([grade, count]) => `${grade}학년 남는 칸 ${count}개`).join(" · ");
  const shortages = proposal.result.shortages.slice(0, 12).map((item) => `<li>${esc(item.message)}</li>`).join("");
  const issues = proposal.result.issues.slice(0, 12).map((item) => `<li>${esc(item.message)}</li>`).join("");
  return `<div class="cs-proposal" id="classSectionsTimesProposal" aria-label="블록 시간 추천안">
    <h5>블록 시간 추천안 <span class="cs-note">${esc(free)} (학교 지정·학급 단위 과목용)</span></h5>
    ${shortages ? `<ul class="cs-list is-error">${shortages}</ul>` : '<p class="cs-note">학년 간 같은 시각 같은 교과 분반 합이 교사 수를 넘는 곳이 없습니다.</p>'}
    ${issues ? `<ul class="cs-list">${issues}</ul>` : ""}
    <table class="cs-table"><thead><tr><th>그룹</th><th>블록</th><th>추천 시간(고칠 수 있음)</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="cs-actions"><button class="button button-primary" id="classSectionsApplyTimes" type="button">추천 적용</button>
      <button class="button" id="classSectionsDiscardTimes" type="button">추천 닫기</button></div></div>`;
}

function classSectionsApplyTimes() {
  const proposal = CLASS_SECTIONS_VIEW.timesProposal;
  if (!proposal) return;
  let count = 0;
  const settings = classSectionsSettings();
  for (const item of proposal.result.groups) {
    const entry = classSectionsEntry(proposal.round, item.groupId, true);
    const source = classSectionsSource(proposal.round);
    const group = source.groups.find((other) => other.key === item.groupId);
    if (group && classSectionsClassUnitOnly(group, entry, settings)) continue; // 반 수업 그룹은 블록 시간을 두지 않음
    for (const block of item.blocks) {
      const key = `${item.groupId}|${block.id}`;
      entry.blockTimes[block.id] = proposal.edits[key] ?? classSectionsTimesText(block.times);
      count += 1;
    }
  }
  CLASS_SECTIONS_VIEW.timesProposal = null;
  classSectionsSetStatus(`블록 ${count}개에 시간을 넣었습니다. ‘자동 편성’으로 교사 배정을 다시 하세요.`);
  classSectionsChanged();
}

// 앞 결과의 분반 id → 강의실 이름(나이스·명렬표에 이미 쓴 이름을 유지하려고 계산에 넘김).
function classSectionsPreviousRoomNames(previous) {
  return Object.fromEntries((previous?.sections || []).filter((section) => section.roomName).map((section) => [section.id, section.roomName]));
}

// 결과를 만들 때의 내년 반 기준(배정표·'그대로 올라감' → 학생별 반). 바뀌면 '재계산 필요'의 이유로 알린다.
function classSectionsHomeroomBasisKey(group) {
  const { map, basis } = classSectionsEffectiveClassMap(group);
  const rooms = map ? group.students.map((student) => [student.key, String(map[student.key]?.classroom || "")]) : [];
  return typeof classSectionsHash === "function" ? classSectionsHash(classSectionsStable({ basis, rooms })) : basis;
}

// 앞 결과의 교실 고정(roomPins: 분반 id → 교실)은 새 결과에 같은 분반 id가 있으면 이어받고, 없어진 분반의 교실은 버린다.
// 반환: 버린 수. 버린 것이 있으면 다음 상태 문구 끝에 '교실 고정 n개 해제'를 붙인다(CLASS_SECTIONS_VIEW.statusTail).
function classSectionsCarryRoomPins(previous, next) {
  const pins = previous?.roomPins && typeof previous.roomPins === "object" ? previous.roomPins : null;
  if (!pins || !next) return 0;
  const ids = new Set((next.sections || []).map((section) => section.id));
  const kept = {};
  let dropped = 0;
  for (const [id, room] of Object.entries(pins)) { if (ids.has(id)) kept[id] = room; else dropped += 1; }
  if (Object.keys(kept).length) next.roomPins = kept;
  return dropped;
}

// 합친 그룹은 모든 과목이 이동 분반이라 '학급 단위로 운영하면' 제안을 보이지 않는다.
function classSectionsGroupSuggestions(group, list) {
  return group?.merged ? (list || []).filter((item) => !/^class-unit/.test(String(item?.type || ""))) : list || [];
}

function classSectionsSaveResult(entry, result, input, group, source, batch = "") {
  const previous = entry.sectionResult;
  entry.sectionResult = classSectionsCompactResult(result, input, !source.locked);
  if (group?.merged && Array.isArray(entry.sectionResult.explain?.suggestions)) entry.sectionResult.explain = { ...entry.sectionResult.explain, suggestions: classSectionsGroupSuggestions(group, entry.sectionResult.explain.suggestions) };
  const dropped = classSectionsCarryRoomPins(previous, entry.sectionResult);
  const tails = [];
  if (dropped) tails.push(`교실 고정 ${dropped}개 해제(없어진 분반)`);
  entry.sectionResult.batch = batch || entry.sectionResult.createdAt;
  entry.sectionResult.homeroomRoomsKey = classSectionsHomeroomBasisKey(group);
  entry.inputStudents = Object.fromEntries(group.students.map((student) => [student.key, student.courses.slice()]));
  // 시간표 미리 점검(그 학년·학기): 저장 때마다 다시 계산해 결과에 붙인다(결과와 함께 저장, 경고만).
  try {
    const round = String(input?.groupId || "").split(":")[0] || CLASS_SECTIONS_VIEW.round; // groupId = '차수:그룹키'
    const check = classSectionsTimetablePrecheckFor(source, group, round);
    if (check) entry.sectionResult.timetableCheck = check;
    if (check?.issues?.length) tails.push(`시간표 미리 점검 경고 ${check.issues.length}건`);
  } catch { /* 점검은 선택 사항 */ }
  if (tails.length) CLASS_SECTIONS_VIEW.statusTail = tails.join(" · ");
}

// ---- 시간표 미리 점검 ----
// 규칙은 timetable.js(app.js보다 먼저 로드) timetablePrecheckDepartments 한 곳: 블록 밖 빈 칸 = 주 교시 − 블록 시수 − 고정 시간,
// 교과마다 그 학년 반 수업 시수가 교사 수 × 빈 칸보다 많으면 경고(교사를 늘리라는 문구는 쓰지 않는다). 학교 지정 과목 반 수업은 6단계 자료에 없어 넣지 않는다(7단계 시간표 사전 점검에서).
// spec: { slots: 주 교시 수, fixed: 고정 시간 수, blockHours, lessons: [{ department, label, hours }], teachers: { 교과: 명 } | null }
function classSectionsTimetablePrecheck(spec) {
  return timetablePrecheckDepartments(spec);
}

// 그 그룹의 학년(현 학년 → 내년 학년)·학기 자료로 점검 입력을 만든다.
function classSectionsTimetablePrecheckFor(source, group, round = CLASS_SECTIONS_VIEW.round) {
  const settings = classSectionsSettings();
  const days = String(settings.gridDays || "").split(/[,\s]+/).filter(Boolean);
  const slots = days.length * (Number(settings.gridPeriods) || 0);
  if (!slots) return null;
  const fixed = new Set(settings.fixedSlots.flatMap((slot) => classSectionsParseTimes(slot.times).map((time) => `${time.day}${time.period}`))).size;
  let blockHours = 0;
  const lessons = [];
  for (const item of source.groups.filter((other) => other.grade === group.grade && other.semester === group.semester)) {
    const entry = classSectionsEntry(round, item.key, false) || {};
    const modes = classSectionsCourseModes(settings, item);
    const departments = classSectionsCourseConf(settings, "courseDepartments", item.grade);
    const credit = (course) => Number(course.credits) || Number(course.planCredits) || 0;
    if (!classSectionsClassUnitOnly(item, entry, settings)) {
      const base = classSectionsGroupSettings(source, item, { blockMax: {}, blockTimes: {}, classCounts: {}, ...entry });
      const fallback = Math.max(0, ...item.courses.filter((course) => modes[course.key] !== "class").map(credit)) || 3;
      for (let index = 0; index < Math.max(1, Math.min(10, base.blocks)); index += 1) {
        const times = classSectionsParseTimes(entry.blockTimes?.["abcdefghij"[index]] || "");
        blockHours += times.length || fallback;
      }
    }
    for (const course of item.courses) {
      if (modes[course.key] !== "class" || course.closed) continue;
      const classes = entry.classCounts?.[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : Number(course.classCount) || 0;
      if (!classes) continue;
      lessons.push({ department: departments[course.key] || course.department || "기타", label: `${course.name} ${classes}반 × ${credit(course) || 0}시간`, hours: classes * credit(course) });
    }
  }
  const list = classSectionsTeacherList(settings);
  let teachers = null;
  if (list.length) {
    teachers = {};
    for (const lesson of lessons) {
      const name = lesson.label.replace(/ \d+반 × .*$/, "");
      teachers[lesson.department] = Math.max(teachers[lesson.department] || 0, list.filter((teacher) => teacher.departments.includes(lesson.department) || teacher.courses.includes(name)).length);
    }
  } else if (settings.useHoursTeachers && typeof hoursSettings === "function" && typeof hoursTargetYear === "function") {
    const counts = typeof hoursTimetableTeacherCounts === "function" ? hoursTimetableTeacherCounts().counts : hoursSettings(hoursTargetYear()).teachers || {};
    teachers = Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, Number(value) || 0]));
  }
  return { ...classSectionsTimetablePrecheck({ slots, fixed, blockHours, lessons, teachers, label: `${group.targetGrade}학년 ${group.semester}학기` }),
    grade: group.grade, targetGrade: group.targetGrade, semester: group.semester, at: new Date().toISOString() };
}

function classSectionsTimetableCheckHtml(result) {
  const check = result?.timetableCheck;
  if (!check) return "";
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const head = `시간표 미리 점검(${esc(check.targetGrade)}학년 ${esc(check.semester)}학기): 주 ${check.slots}교시 − 블록 ${check.blockHours} − 고정 ${check.fixed} = 블록 밖 빈 칸 ${check.free}칸`;
  if (!check.rows.length) return `<p class="cs-note" id="classSectionsTimetableCheck" data-count="0">${head} · 반 수업(학급 단위) 과목 없음</p>`;
  const rows = check.rows.map((row) => `${esc(row.department)} ${row.hours}시간${row.teachers === null ? "" : ` ÷ ${row.teachers}명`}`).join(", ");
  return `<div class="cs-timetable-check" id="classSectionsTimetableCheck" data-count="${check.issues.length}">
    <p class="cs-note${check.issues.length ? " is-warn" : ""}">${head} · 반 수업 ${rows}${check.teachersKnown ? "" : " (교사 수를 몰라 점검 안 함 — 교사 명단 또는 5단계 교사 수)"}</p>
    ${check.issues.length ? `<ul class="cs-list is-warn">${check.issues.map((issue) => `<li>${esc(issue.message)}</li>`).join("")}</ul>` : ""}
  </div>`;
}

// 상태 문구는 그 문구를 만든 차수·그룹에서만 보인다(그룹을 바꾸면 다른 그룹 결과 문구가 남지 않게).
function classSectionsSetStatus(text, error = false, scope = null) {
  if (CLASS_SECTIONS_VIEW.statusTail) { text = `${text} · ${CLASS_SECTIONS_VIEW.statusTail}`; CLASS_SECTIONS_VIEW.statusTail = ""; }
  CLASS_SECTIONS_VIEW.status = { text, error, round: scope?.round ?? CLASS_SECTIONS_VIEW.round, group: scope?.group ?? CLASS_SECTIONS_VIEW.group };
  if (scope && (scope.round !== CLASS_SECTIONS_VIEW.round || scope.group !== CLASS_SECTIONS_VIEW.group)) return;
  const box = typeof document !== "undefined" ? document.getElementById("classSectionsStatus") : null;
  if (box) { box.textContent = text; box.dataset.state = error ? "error" : "ok"; }
}

function classSectionsCurrent() {
  const rounds = classSectionsRoundChoices();
  if (!rounds.length) return null;
  // 차수 = 맨 위에서 고른 차수(5단계와 같음).
  CLASS_SECTIONS_VIEW.round = classSectionsDefaultRound();
  if (!rounds.includes(CLASS_SECTIONS_VIEW.round)) return null;
  const round = CLASS_SECTIONS_VIEW.round;
  const source = classSectionsSource(round);
  if (!source.groups.length) return { round, source, group: null, entry: null };
  if (!source.groups.some((group) => group.key === CLASS_SECTIONS_VIEW.group)) CLASS_SECTIONS_VIEW.group = source.groups[0].key;
  const group = source.groups.find((item) => item.key === CLASS_SECTIONS_VIEW.group);
  return { round, source, group, entry: classSectionsEntry(round, group.key, true) };
}

// 이동수업 그룹 합치기 켜기·끄기: 설정만 바꾼다(두 그룹과 합친 그룹의 편성 결과는 저장 칸이 달라 서로 지우지 않음). 고르던 그룹이 없어지면 그 학기의 그룹으로.
function classSectionsMergeToggle(id, on) {
  const settings = classSectionsSettings();
  if (!classSectionsPlain(settings.mergeGroups)) settings.mergeGroups = {};
  if (on) settings.mergeGroups[id] = true; else delete settings.mergeGroups[id];
  const source = classSectionsSource(CLASS_SECTIONS_VIEW.round || classSectionsDefaultRound());
  const item = (source.mergeable || []).find((entry) => entry.id === id);
  const here = source.groups.find((group) => `${group.grade}:${group.semester}` === id);
  if (here) CLASS_SECTIONS_VIEW.group = here.key;
  classSectionsSetStatus(item?.problem ? item.problem : on ? "그룹을 합쳤습니다. 블록 수·분반 수를 확인하고 '편성 계산'을 누르세요(그룹마다 편성한 예전 결과는 그대로 있습니다)." : "합치기를 껐습니다. 그룹마다 편성한 결과가 그대로 보입니다(합친 편성 결과도 지우지 않았습니다).", Boolean(item?.problem));
  if (typeof persistStateSoon === "function") persistStateSoon(); else if (typeof persistState === "function") persistState();
  renderClassSections();
}

// 이동수업 그룹 합치기 줄: 같은 현 학년·학기에 그룹이 둘 이상일 때만(택5 + 택1 → 블록 6개). 편제표·4단계 집계는 그대로, 6단계 편성만 합친다.
function classSectionsMergeHtml(source) {
  const esc = classSectionsEsc;
  const list = source.mergeable || [];
  if (!list.length) return "";
  // 설명은 제목 title로(한 줄 유지). 문제가 있을 때만 아래 줄에 보인다.
  return `<div class="cs-merge" id="classSectionsMerge"><strong title="켜면 그 학기의 그룹들을 한 블록 세트로 편성합니다(학생은 그룹마다 고른 과목을 서로 다른 블록에서, 과목은 모두 이동 분반). 편제표·4단계 집계는 바뀌지 않고, 끄면 그룹마다 편성한 예전 결과가 그대로 있습니다.">이동수업 그룹 합치기 <span class="cs-help-mark" aria-hidden="true">?</span></strong>
    ${list.map((item) => `<label><input type="checkbox" data-cs-merge="${esc(item.id)}"${item.on ? " checked" : ""}> 현${esc(item.grade)} → ${esc(item.targetGrade)}학년 ${esc(item.semester)}학기 (${esc(item.parts.join(" + "))})</label>`).join("")}
    ${list.filter((item) => item.problem).map((item) => `<p class="cs-note is-warn" data-cs-merge-problem="${esc(item.id)}">${esc(item.problem)}</p>`).join("")}</div>`;
}

// ---- 그리기 ----
function renderClassSections() {
  if (typeof deferRenderUntilStepVisible === "function" && deferRenderUntilStepVisible(8, "renderClassSections", renderClassSections)) return;
  if (typeof preserveViewDuring === "function") return preserveViewDuring(["#workflowStep8Panel", "#classSectionsTeacherDialog"], renderClassSectionsView);
  return renderClassSectionsView();
}

function renderClassSectionsView() {
  const panel = document.getElementById("classSectionsContent");
  if (!panel) return;
  const esc = classSectionsEsc;
  const rounds = classSectionsRoundChoices();
  const basis = typeof roundBasisHtml === "function" ? roundBasisHtml(state.currentRound) : "";
  if (!rounds.includes(String(state.currentRound))) {
    panel.innerHTML = `${basis}<p class="cs-empty">${esc(state.currentRound)}차에 수강신청 결과가 없습니다. 2단계에서 결과를 반영하고 4단계에서 개설 과목·분반 수를 확정한 뒤 분반을 편성하세요.</p>`;
    return;
  }
  const context = classSectionsCurrent();
  const badge = document.getElementById("classSectionsRoundBadge");
  if (badge) {
    badge.textContent = context.source.locked ? `${context.round}차 확정 결과` : `${context.round}차 · 확정 전 시안`;
    badge.dataset.state = context.source.locked ? "done" : "draft";
  }
  if (!context.group) {
    panel.innerHTML = `${basis}<p class="cs-empty">${esc(context.round)}차 결과에서 택n 선택 그룹을 찾지 못했습니다. 2단계 그룹 설정(택n)을 확인하세요.</p>`;
    return;
  }
  const { round, source, group, entry } = context;
  const settings = classSectionsSettings();
  const base = classSectionsGroupSettings(source, group, entry);
  const result = entry.sectionResult || null;
  const input = classSectionsBuildInput(round, group, entry);
  const signature = typeof classSectionsSignature === "function" ? classSectionsSignature(input) : "";
  const stale = Boolean(result && result.signature !== signature);
  const groupsHtml = source.groups.map((item) => {
    const saved = classSectionsEntry(round, item.key, false)?.sectionResult;
    const state = !saved ? "미편성" : saved.explain?.feasible ? "편성됨" : "확인 필요";
    return `<button class="cs-group${item.key === group.key ? " is-active" : ""}" type="button" data-cs-group="${esc(item.key)}" aria-pressed="${item.key === group.key}">
      <strong>${esc(item.label)}</strong><span>${item.students.length}명 · 과목 ${item.courses.length} · 택${item.choice}</span><em data-state="${saved ? (saved.explain?.feasible ? "done" : "warn") : "wait"}">${state}</em></button>`;
  }).join("");
  const courseRows = group.courses.map((course) => {
    const sections = entry.classCounts[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : course.classCount;
    const differs = sections !== course.classCount;
    const department = classSectionsCourseConf(settings, "courseDepartments", group.grade)[course.key] || course.department;
    const deptOptions = (typeof HOURS_DEPARTMENTS !== "undefined" ? HOURS_DEPARTMENTS : []).map((item) =>
      `<option value="${esc(item.id)}"${item.id === department ? " selected" : ""}>${esc(typeof hoursDepartmentName === "function" ? hoursDepartmentName(item.id) : item.id)}</option>`).join("");
    const key = esc(course.key);
    // 합친 그룹: 분반 수는 4단계 개설 학급 수 그대로 쓰되(자료 한 출처), 학급 단위로 운영하던 과목(개설 학급 수 = 반 수 기준)이
    // 정원으로 보면 더 적은 분반이면 되는 경우는 안내만 한다(줄이려면 4단계에서).
    const needed = Math.ceil((Number(course.enrollment) || 0) / (base.capacity || 34));
    const fewer = group.merged && !course.closed && classSectionsCourseConf(settings, "courseModes", group.grade)[course.key] === "class" && needed > 0 && needed < sections ? needed : 0;
    return `<tr${differs ? ' class="is-changed"' : ""}>
      <th scope="row">${esc(course.name)}${course.closed ? ' <span class="cs-tag">폐강</span>' : ""}</th>
      <td>${course.enrollment}</td>
      <td>${course.classCount}</td>
      <td><input class="cs-num" type="number" min="0" max="30" value="${sections}" data-cs-sections="${key}" data-focus-key="cs-sections-${key}" aria-label="${key} 6단계 분반 수">${differs ? `<span class="cs-diff" title="4단계 확정 ${course.classCount}개">4단계와 다름</span>` : ""}</td>
      <td><input class="cs-text" type="text" inputmode="numeric" value="${esc(entry.capacities[course.key] || "")}" placeholder="${base.capacity}" data-cs-capacities="${key}" data-focus-key="cs-cap-${key}" aria-label="${key} 분반별 정원(쉼표로 구분)"></td>
      <td>${group.merged ? `<span class="cs-note" data-cs-merged-mode="${key}" title="합친 그룹의 과목은 모두 이동 분반입니다(원래 그룹: ${esc(course.from || "")})">이동</span>${fewer ? ` <span class="cs-note" data-cs-fewer="${key}" title="학급 단위로 운영하던 과목입니다. 분반 수는 4단계 개설 학급 수(${course.classCount})를 그대로 씁니다. 줄이려면 4단계에서 개설 학급 수를 바꾸세요.">정원으로 보면 ${fewer}분반이면 됩니다</span>` : ""}`
        : `<select data-cs-mode="${key}" data-focus-key="cs-mode-${key}" aria-label="${key} 운영 방식"><option value="move">이동</option><option value="class"${classSectionsCourseModes(settings, group)[course.key] === "class" ? " selected" : ""}>학급 단위</option></select>`}</td>
      <td><select data-cs-dept="${key}" data-focus-key="cs-dept-${key}" aria-label="${key} 담당 교과">${deptOptions}</select></td>
      <td><input class="cs-text" type="text" value="${esc(classSectionsCourseConf(settings, "courseRooms", group.grade)[course.key] || "")}" placeholder="없음" data-cs-room="${key}" data-focus-key="cs-room-${key}" aria-label="${key} 특별실"></td>
    </tr>`;
  }).join("");
  const unitOnly = classSectionsClassUnitOnly(group, entry, settings);
  const blockRows = unitOnly
    ? `<tr><td colspan="3" id="classSectionsClassUnitOnly"><strong>${esc(CLASS_SECTIONS_CLASS_UNIT_TIME)}</strong> — 이 그룹은 모든 과목이 학급 단위라 반마다 따로 하는 반 수업입니다. 블록 시간을 두지 않고 전체 시간표에서 반마다 배치합니다(블록 시간 추천에서도 뺍니다).</td></tr>`
    : Array.from({ length: base.blocks }, (_, index) => {
    const letter = "abcdefghij"[index];
    return `<tr><th scope="row">${letter}블록</th>
      <td><input class="cs-num" type="number" min="1" max="40" value="${esc(entry.blockMax[letter] || "")}" placeholder="${base.maxSectionsPerBlock || ""}" data-cs-block-max="${letter}" data-focus-key="cs-block-max-${letter}" aria-label="${letter}블록 최대 분반"></td>
      <td><input class="cs-text cs-wide" type="text" value="${esc(entry.blockTimes[letter] || "")}" placeholder="예: 월1,수2,금3" data-cs-block-times="${letter}" data-focus-key="cs-block-times-${letter}" aria-label="${letter}블록 요일·교시"></td></tr>`;
  }).join("");
  const sum = group.courses.reduce((total, course) => total + (entry.classCounts[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : course.classCount), 0);
  const limit = base.maxSectionsPerBlock ? base.maxSectionsPerBlock * base.blocks : 0;
  const modeOptions = CLASS_SECTIONS_MODE_OPTIONS.map(([value, label]) => `<option value="${value}"${(entry.mode || "move") === value ? " selected" : ""}>${label}</option>`).join("");
  const statusHere = CLASS_SECTIONS_VIEW.status && CLASS_SECTIONS_VIEW.status.round === round && CLASS_SECTIONS_VIEW.status.group === group.key ? CLASS_SECTIONS_VIEW.status : null;
  const teacherNote = classSectionsTeacherNote(settings, group, input);
  const semesterGroups = source.groups.filter((item) => item.semester === group.semester).length;
  // 직접 조정 칸에 값이 들어간 수(4단계와 다른 분반 수·분반별 정원·블록별 최대·블록 시간·블록 수·정원·방식): 접어 둔 채로도 알 수 있게 요약에 적는다.
  const manualCount = group.courses.filter((course) => entry.classCounts[course.key] !== undefined && Number(entry.classCounts[course.key]) !== course.classCount).length
    + Object.values(entry.capacities || {}).filter(Boolean).length + Object.values(entry.blockMax || {}).filter(Boolean).length + Object.values(entry.blockTimes || {}).filter(Boolean).length
    + (Number(entry.blocks) ? 1 : 0) + (entry.mode && entry.mode !== "move" ? 1 : 0);
  panel.innerHTML = `${basis}
    <div class="cs-groups" role="group" aria-label="편성할 그룹">${groupsHtml}</div>
    ${classSectionsMergeHtml(source)}
    <div class="cs-badges">
      ${source.locked ? "" : '<span class="cs-badge" data-state="draft">확정 전 시안</span>'}
      ${stale ? '<span class="cs-badge" data-state="stale" id="classSectionsStale">입력 변경됨, 재계산 필요</span>' : ""}
      ${stale && entry.sectionResult?.homeroomRoomsKey && entry.sectionResult.homeroomRoomsKey !== classSectionsHomeroomBasisKey(group) ? '<span class="cs-note is-warn" id="classSectionsStaleReason">내년 반 배정표(진급 반 편성)가 바뀌어 담임반·학급 단위 배정을 다시 계산해야 합니다.</span>' : ""}
      <span class="cs-note" id="classSectionsTeacherNote">${esc(teacherNote)}</span>
    </div>
    <section class="cs-card cs-auto" aria-label="자동 편성">
      <div class="cs-actions">
        <button class="button button-primary" id="classSectionsAi" type="button" data-ai-schedule="sections" title="${semesterGroups > 1 ? `${group.semester}학기 그룹 ${semesterGroups}개의 분반을 AI가 블록에 배치하고, 앱이 학생 배정·검사를 합니다.` : "AI가 분반을 블록에 배치하고, 앱이 학생 배정·검사를 합니다."}"${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>AI로 편성</button>
        ${semesterGroups > 1
          ? `<button class="button" id="classSectionsSolveSemester" type="button" title="${group.semester}학기 그룹 ${semesterGroups}개를 함께 풀어 학년 간 교사 겹침까지 맞춥니다. 블록 시간은 7단계 시간표가 정합니다."${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>앱 계산(예비)</button>`
          : `<button class="button" id="classSectionsAuto" type="button" title="이 그룹을 편성합니다. 블록 시간은 7단계 시간표가 정합니다."${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>앱 계산(예비)</button>`}
        ${result ? `<button class="button" id="classSectionsPartial" type="button"${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>바뀐 학생만 다시 계산</button>` : ""}
        <span class="cs-status" id="classSectionsStatus" role="status" aria-live="polite" data-state="${statusHere?.error ? "error" : "ok"}">${esc(statusHere?.text || "")}</span>
      </div>
      <p class="cs-note${limit && sum > limit ? " is-warn" : ""}" id="classSectionsAutoSummary">${semesterGroups > 1 ? `${esc(group.semester)}학기 ${semesterGroups}개 그룹을 함께 편성` : "이 그룹을 편성"} · 분반은 4단계 확정 수 그대로(합 ${sum}개${limit ? ` / 블록 ${base.blocks}개 × 최대 ${base.maxSectionsPerBlock}분반 = ${limit}개` : ""}) · 정원 ${base.capacity}명 · ${esc((CLASS_SECTIONS_MODE_OPTIONS.find(([value]) => value === (entry.mode || "move")) || [, "완전 이동"])[1])} · 시간표가 나오는 안만 제안(한 주 칸·교실 수·교과 교사 수)${manualCount ? ` · <strong>직접 조정 ${manualCount}개 적용 중</strong>` : ""}</p>
      ${classSectionsClassesHtml(group, entry)}
      <details class="cs-advanced" id="classSectionsManual"${CLASS_SECTIONS_VIEW.manualOpen ? " open" : ""}>
        <summary>직접 조정 — 기준·과목별 분반·블록 시간·편성 방식</summary>
        <div class="cs-fields">
          <label>기본 정원 <input class="cs-num" type="number" min="1" max="60" value="${base.capacity}" data-cs-field="defaultCapacity" data-focus-key="cs-capacity" aria-label="분반 기본 정원"></label>
          <label>블록 수 <input class="cs-num" type="number" min="1" max="10" value="${base.blocks}" data-cs-field="blocks" data-focus-key="cs-blocks" aria-label="블록 수"></label>
          ${(() => { const hint = classSectionsSuggestedBlocks(group, settings); return hint.removed ? `<span class="cs-note${Number(entry.blocks) && Number(entry.blocks) !== hint.blocks ? " is-warn" : ""}" id="classSectionsBlocksHint">학급 단위 과목 ${hint.removed}개를 빼면 블록 ${hint.blocks}개(택${group.choice} − ${hint.removed}) 제안${Number(entry.blocks) && Number(entry.blocks) !== hint.blocks ? ` · 지금 ${entry.blocks}개로 직접 입력됨` : ""}</span>` : ""; })()}
          <label>블록당 최대 분반 <input class="cs-num" type="number" min="1" max="40" value="${base.maxSectionsPerBlock || ""}" data-cs-field="maxSectionsPerBlock" data-focus-key="cs-max" aria-label="블록당 최대 분반 수"></label>
          <label>편성 방식 <select data-cs-field="mode" data-focus-key="cs-mode" aria-label="편성 방식">${modeOptions}</select></label>
          <span class="cs-note${limit && sum > limit ? " is-warn" : ""}">분반 합 ${sum}개${limit ? ` / 블록 ${base.blocks}개 × ${base.maxSectionsPerBlock}개 = ${limit}개` : ""}</span>
        </div>
        <details class="cs-advanced" id="classSectionsBlocksBox"${Object.keys(entry.blockMax).length || Object.keys(entry.blockTimes).length || CLASS_SECTIONS_VIEW.timesProposal ? " open" : ""}>
          <summary>블록별로 다르게 · 블록 시간(요일·교시)</summary>
          <p class="cs-note">보통은 비워 두세요. 블록 시간은 7단계 시간표가 공강·교사 겹침을 보며 정합니다. 넣으면 교사 불가 시간·다른 학년 블록과의 겹침을 점검합니다. 블록 시수 = 과목 학점.</p>
          <table class="cs-table"><thead><tr><th>블록</th><th>최대 분반</th><th>요일·교시</th></tr></thead><tbody>${blockRows}</tbody></table>
          <div class="cs-actions"><button class="button" id="classSectionsRecommendTimes" type="button" title="이 학기 모든 학년 그룹의 블록에 요일·교시를 추천합니다(고정 시간·교사 불가 시간·학년 간 교사 수 고려)"${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>블록 시간 추천</button>
            <span class="cs-note">한 주 ${esc(settings.gridDays)} × ${settings.gridPeriods}교시 격자(교사·시간 설정에서 바꿈). 전체 시간표가 아니라 블록 칸만 정합니다.</span></div>
          ${classSectionsTimesProposalHtml(round, source, group)}
        </details>
        <div class="cs-scroll" data-scroll-key="cs-courses"><table class="cs-table">
          <thead><tr><th>과목</th><th>신청</th><th>4단계 분반</th><th>6단계 분반</th><th>분반별 정원</th><th>운영</th><th>담당 교과</th><th>특별실</th></tr></thead>
          <tbody>${courseRows}</tbody></table></div>
        <div class="cs-actions">
          <button class="button" id="classSectionsSolve" type="button" title="이 그룹만 계산합니다(다른 학년 그룹의 저장 결과를 겹침 기준으로 씀)"${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>이 그룹만 계산</button>
          <button class="button" id="classSectionsCompare" type="button"${CLASS_SECTIONS_VIEW.running ? " disabled" : ""}>방식 비교·추천</button>
        </div>
      </details>
    </section>
    ${classSectionsCompareHtml(group, entry)}
    ${result ? classSectionsResultHtml(round, group, entry, result, settings) : '<p class="cs-empty">아직 편성하지 않았습니다. ‘자동 편성’을 누르세요.</p>'}
    ${result && typeof classSectionsEditHtml === "function" ? classSectionsEditHtml(round, group, entry, result) : ""}
    ${classSectionsClassUnitHtml(group, entry, settings)}`;
}

function classSectionsClassesHtml(group, entry) {
  const esc = classSectionsEsc;
  const uploaded = classSectionsClassMap(group.grade);
  const promotion = classSectionsPromotion(group);
  const mapped = uploaded ? group.students.filter((student) => uploaded[student.key]?.classroom).length : 0;
  // 학급 수·진급 반 편성·배정표를 한 줄로(긴 설명은 title, 자세한 경고만 아래 줄).
  const classLine = group.nextClasses
    ? `현 ${group.grade}학년 ${group.rosterClasses}학급 → 내년 ${group.targetGrade}학년 ${group.nextClasses}학급`
    : `내년 ${group.targetGrade}학년 학급 수가 없어 지금 반 수 ${group.rosterClasses}학급으로 잡았습니다. 4단계 기준 설정에서 내년 학급 수를 넣으세요.`;
  const classTitle = group.nextClasses ? "블록당 최대 분반·학급 단위 반 수 기본값 = 내년 학급 수" : "";
  let mapLine, mapShort;
  if (uploaded) { mapLine = `내년 반 배정표: ${mapped}/${group.students.length}명 · 담임반 묶기·학급 단위 학생 배정·나이스 반·번호를 새 반 기준으로 합니다.`; mapShort = `내년 반 배정표 ${mapped}/${group.students.length}명`; }
  else if (promotion.value === "same") { mapLine = "진급 때 반이 그대로 올라감 · 지금 반을 내년 반으로 보고 담임반 묶기·학급 단위 학생 배정·나이스 반을 정합니다(나이스 번호는 진급 때 다시 매길 수 있어 비움). 배정표를 올리면 그것이 우선입니다."; mapShort = "지금 반 = 내년 반(그대로 올라감)"; }
  else if (promotion.value === "new") { mapLine = "내년 반 배정표 없음 · 진급 때 반을 새로 편성하므로 ‘같은 담임반끼리 묶기’는 지금 반 기준이라 효과가 없어 추천에서 뺍니다. 학급 단위 과목 학생 배정은 배정표를 올린 뒤."; mapShort = "내년 반 배정표 없음 · 담임반 묶기는 추천 제외"; }
  else { mapLine = "내년 반 배정표 없음 · 진급 때 반이 바뀌면 ‘같은 담임반끼리 묶기’(지금 반 기준)는 효과가 없으므로 추천에서 뺍니다. 반이 그대로 올라가면 ‘진급 때 반 편성’을 ‘그대로 올라감’으로 고르세요."; mapShort = "내년 반 배정표 없음 · 담임반 묶기는 추천 제외"; }
  const warnText = promotion.value === "new" ? "지금 반 기준 — 진급 때 반을 새로 편성하므로 효과 없음" : "지금 반 기준 — 진급 때 반이 바뀌면 효과 없음";
  const warn = (entry.mode || "move") === "homeroom" && !uploaded && promotion.value !== "same"
    ? `<p class="cs-note is-warn" id="classSectionsHomeroomWarn">같은 담임반끼리 묶기: ${esc(warnText)}. 내년 반 배정표를 올리면 새 반 기준으로 묶습니다.</p>` : "";
  const options = ["same", "new", "unknown"].map((value) => `<option value="${value}"${promotion.value === value ? " selected" : ""}${promotion.forced && value !== "new" ? " disabled" : ""}>${CLASS_SECTIONS_PROMOTION_LABELS[value]}</option>`).join("");
  return `<div class="cs-fields cs-classes-row"><span class="cs-note${group.nextClasses ? "" : " is-warn"}" id="classSectionsClassesLine"${classTitle ? ` title="${esc(classTitle)}"` : ""}>${esc(classLine)}</span>
      <label>진급 때 반 편성 <select data-cs-promotion="${esc(group.grade)}" data-focus-key="cs-promotion-${esc(group.grade)}" aria-label="현 ${esc(group.grade)}학년 진급 때 반 편성"${promotion.forced ? ' title="' + esc(promotion.reason) + '"' : ""}>${options}</select></label>
      ${promotion.forced ? `<span class="cs-note" id="classSectionsPromotionReason" title="${esc(promotion.reason)}">학급 수가 바뀌어 새로 편성</span>` : ""}
      <span class="cs-note" id="classSectionsClassMapLine" title="${esc(mapLine)}">${esc(mapShort)}</span></div>${warn}`;
}

// 교사 수 안내: 무엇으로 블록 분반 수를 제한하는지, 비어 있는 교과는 제한 없이 계산함을 분명히.
function classSectionsTeacherNote(settings, group, input) {
  const label = (id) => (typeof hoursDepartmentName === "function" ? hoursDepartmentName(id) : id);
  const departments = [...new Set(input.courses.filter((course) => course.mode !== "class").map((course) => course.department).filter(Boolean))];
  if (settings.teachers.length) {
    const list = classSectionsTeacherList(settings);
    const covered = new Set(list.flatMap((teacher) => teacher.departments));
    const missing = departments.filter((dept) => !covered.has(dept));
    // 명단에 없지만 5단계에서 교사 0명인데 수업이 있는 교과: 자리 교사 1명을 두고 계산(7단계 시간표와 같은 자리 교사)
    const assumed = list.filter((teacher) => teacher.assumed);
    const assumedText = assumed.length ? ` · 자리 교사 1명을 두고 계산: ${assumed.map((teacher) => teacher.name).join(", ")}(교사 명단에 없고 5단계 교사 수 0명 — '5단계 교사 수로 명단 만들기'를 누르면 명단에 생깁니다)` : "";
    return `교사 ${settings.teachers.length}명 입력됨${missing.length ? ` · 명단에 없는 교과는 교사 수 제한 없이 계산: ${missing.map(label).join(", ")}` : ""}${assumedText}`;
  }
  if (!settings.useHoursTeachers) return "교사 명단 없음 · 교사 수 제한 없이 계산합니다";
  if (!input.departmentTeachers) return "교사 명단 없음 · 5단계 교사 수가 비어 있어 교사 수 제한 없이 계산합니다";
  const missing = departments.filter((dept) => input.departmentTeachers[dept] === undefined);
  return `교사 명단 없음 · 5단계 교과별 교사 수로 블록당 분반을 제한합니다${missing.length ? ` · 5단계 교사 수가 비어 있는 교과(제한 없음): ${missing.map(label).join(", ")}` : ""}`;
}

function classSectionsCircled(number) {
  return number >= 1 && number <= 20 ? String.fromCharCode(0x2460 + number - 1) : number ? `(${number})` : "";
}

function classSectionsCompareHtml(group, entry) {
  const compare = CLASS_SECTIONS_VIEW.compare;
  if (!compare || compare.groupKey !== group.key || compare.round !== CLASS_SECTIONS_VIEW.round) return "";
  const esc = classSectionsEsc;
  const rows = compare.rows.map((row) => `<tr${row.mode === compare.recommended ? ' class="is-recommended"' : ""}>
    <th scope="row">${esc(row.label)}${row.mode === compare.recommended ? ' <span class="cs-tag">추천</span>' : ""}${row.excluded ? ' <span class="cs-tag" title="내년 반 배정표가 없어 지금 반 기준입니다. 진급 때 반이 바뀌면 효과가 없어 추천에서 뺐습니다.">추천 제외 · 지금 반 기준</span>' : ""}</th>
    <td>${row.unassigned}</td><td>${row.maxSpread}명 (평균 ${row.avgSpread})</td><td>${Math.round(row.sameHomeroomRatio * 100)}%</td><td>${row.moved === null || row.moved === undefined ? '<span title="앞 편성 결과가 없어 비교하지 않았습니다">–</span>' : row.moved}</td>
    <td><button class="button" type="button" data-cs-use-mode="${esc(row.mode)}"${(entry.mode || "move") === row.mode ? ' aria-pressed="true"' : ""}>이 방식으로 편성</button></td></tr>`).join("");
  return `<section class="cs-card" aria-label="편성 방식 비교"><h4>편성 방식 비교</h4>
    <p class="cs-note">${esc(compare.reason)}</p>
    <table class="cs-table"><thead><tr><th>방식</th><th>미배정</th><th title="같은 과목 분반들의 인원 최대 − 최소(과목 중 가장 큰 값)">분반 인원 차이(최대)</th><th title="같은 담임반 학생이 같은 분반에 모인 비율(과목·반마다 가장 많이 모인 분반 기준)">같은 반끼리 비율</th><th title="앞 편성 결과에서 분반이 바뀐 학생·과목 수">앞 편성 대비 이동</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <p class="cs-note">분반 인원 차이 = 같은 과목 분반 인원의 최대 − 최소 · 같은 반끼리 비율 = 같은 담임반 학생이 같은 분반에 모인 비율</p>
    <p class="cs-note">${compare.baselineAt ? `앞 편성 대비 이동 = ${esc(new Date(compare.baselineAt).toLocaleString("ko-KR"))}에 저장한 편성 결과에서 분반이 바뀐 학생·과목 수.` : "앞 편성 결과가 없어 이동 수는 ‘–’로 표시합니다."}</p></section>`;
}

// 결과 머리글: 시안으로 계산한 뒤 그 차수를 확정했으면, 입력이 같을 때 '확정 결과 기준(시안 때 계산 · 입력 같음)'.
function classSectionsResultBasis(round, group, entry, result) {
  if (!result.draft) return "확정 결과 기준";
  const locked = typeof isRoundLocked === "function" && isRoundLocked(round);
  if (!locked) return "확정 전 시안";
  const same = result.signature === classSectionsSignature(classSectionsBuildInput(round, group, entry));
  return same ? "확정 결과 기준(시안 때 계산 · 입력 같음)" : "확정 전 시안 · 입력 변경됨";
}

// 참고: 같은 학기 다른 그룹 결과의 그룹 간 오류(교사 부족·겹침)가 이 그룹 블록 시간과 겹치는데 원인이 그 그룹일 때.
function classSectionsOtherGroupNotes(round, group, result) {
  const store = classSectionsStore()[round] || {};
  const slots = new Set((result.blocks || []).flatMap((block) => block.times || []));
  if (!slots.size) return [];
  const notes = [];
  for (const other of classSectionsSource(round).groups) {
    if (other.key === group.key || other.semester !== group.semester) continue;
    for (const issue of store[other.key]?.sectionResult?.issues || []) {
      if (issue.severity !== "error" || !["teacher-shortage", "teacher-cross", "cohort-clash"].includes(issue.type)) continue;
      if (Array.isArray(issue.groups) && issue.groups.includes(`${round}:${group.key}`)) continue; // 이 그룹도 원인이면 이미 이 그룹 오류에 있음
      if (issue.slot && !slots.has(issue.slot)) continue;
      notes.push(`참고: 같은 시간 다른 그룹(${other.label}) — ${issue.message}`);
    }
  }
  return [...new Set(notes)];
}

function classSectionsOtherGroupNotesHtml(round, group, result) {
  const notes = classSectionsOtherGroupNotes(round, group, result);
  return notes.length ? `<details id="classSectionsOtherNotes"><summary>참고 ${notes.length}건 · 다른 그룹 교사 부족·겹침(이 그룹은 원인 아님)</summary><ul class="cs-list">${notes.slice(0, 20).map((text) => `<li>${classSectionsEsc(text)}</li>`).join("")}</ul></details>` : "";
}

// 같은 학기 다른 학년 편성이 이 결과보다 나중에 따로 바뀌었으면(블록 시간이 있을 때만 교사 겹침에 영향) 안내한다.
function classSectionsOtherChangedHtml(round, group, result) {
  const store = classSectionsStore()[round] || {};
  const source = classSectionsSource(round);
  const timed = (result.blocks || []).some((block) => block.times?.length);
  if (!timed) return "";
  const newer = source.groups.filter((other) => other.key !== group.key && other.semester === group.semester && other.grade !== group.grade)
    .filter((other) => { const saved = store[other.key]?.sectionResult; return saved && saved.batch !== result.batch && String(saved.createdAt) > String(result.createdAt); });
  if (!newer.length) return "";
  return `<p class="cs-note is-warn" id="classSectionsOtherChanged">다른 학년 편성(${classSectionsEsc(newer.map((item) => item.label).join(", "))})이 이 결과보다 나중에 바뀌어 학년 간 교사 겹침을 다시 확인해야 합니다. ‘자동 편성’을 권합니다.</p>`;
}

var CLASS_SECTIONS_UNASSIGNED_REASONS = { capacity: "정원 부족", "no-block": "같은 블록 과목", closed: "폐강", "too-many": "블록 수 초과", "class-unit-other-room": "학급 단위 과목(그 반은 이동)" };

// 내보내기 '확인 필요'·'재신청·미배정' 시트: 택n보다 적은 과목 행만 들어가는 학생(미배정·폐강 재신청·이동 반의 학급 단위 과목).
// 반환 rows는 [현 학년-반-번호, 빠진 과목, 사유] 목록, 첫 줄은 안내 문장.
function classSectionsRetakeRows(result, choice, names = new Map()) {
  const byStudent = new Map();
  for (const item of [...(result.unassigned || []), ...(result.closedRequests || [])]) {
    if (!byStudent.has(item.studentKey)) byStudent.set(item.studentKey, { courses: [], reasons: new Set() });
    const entry = byStudent.get(item.studentKey);
    const course = classSectionsDisplayName(item.courseKey);
    if (!entry.courses.includes(course)) entry.courses.push(course);
    entry.reasons.add(CLASS_SECTIONS_UNASSIGNED_REASONS[item.reason] || item.reason);
  }
  if (!byStudent.size) return null;
  const reasons = [...new Set([...byStudent.values()].flatMap((entry) => [...entry.reasons]))];
  const keys = [...byStudent.keys()].sort((a, b) => a.localeCompare(b, "ko", { numeric: true }));
  return {
    count: keys.length,
    note: `재신청이 필요한 학생 ${keys.length}명(${reasons.join(", ")}) — 이 학생들은 택${choice}보다 적은 과목 행만 들어 있습니다.`,
    header: ["현 학년-반-번호", "성명", "빠진 과목", "사유"],
    rows: keys.map((key) => { const entry = byStudent.get(key); return [key, names.get(key) || "", entry.courses.join(", "), [...entry.reasons].join(", ")]; })
  };
}

function classSectionsResultHtml(round, group, entry, result, settings) {
  const esc = classSectionsEsc;
  const explain = result.explain || {};
  const teachers = classSectionsTeacherList(settings, group.targetGrade);
  classSectionsCommonDepartmentFallback(group.courses.map((course) => ({ department: classSectionsCourseConf(settings, "courseDepartments", group.grade)[course.key] || course.department })), teachers, null);
  const issues = (result.issues || []).filter((issue) => issue.type !== "unassigned");
  // 같은 문장이 여러 번 나오지 않게(블록마다 같은 억지 배치 안내 등) 문장으로 묶는다.
  const uniq = (list) => { const seen = new Set(); return list.filter((issue) => !seen.has(issue.message) && seen.add(issue.message)); };
  const errors = uniq(issues.filter((issue) => issue.severity === "error"));
  const warnings = uniq(issues.filter((issue) => issue.severity !== "error"));
  const suggestions = (explain.suggestions || []).map((item, index) => `<li>${esc(item.message)}${item.verified ? ' <span class="cs-tag">확인됨</span>' : ""}
    ${["capacity", "sections", "more-blocks", "class-unit", "class-unit-rooms"].includes(item.type) ? `<button class="button" type="button" data-cs-apply="${index}">제안 적용</button>`
      : item.type === "recommend-times" ? `<button class="button" type="button" data-cs-apply="${index}">블록 시간 추천 실행</button>` : ""}</li>`).join("");
  const causes = (explain.causes || []).map((item) => `<li>${esc(item.message)}</li>`).join("");
  const blocks = result.blocks.map((block) => {
    const cards = block.sectionIds.map((id) => {
      const section = result.sections.find((item) => item.id === id);
      if (!section) return "";
      const department = classSectionsCourseConf(settings, "courseDepartments", group.grade)[section.courseKey] || group.courses.find((course) => course.key === section.courseKey)?.department || "";
      const eligible = teachers.filter((teacher) => teacher.departments.includes(department) || teacher.courses.includes(section.courseName));
      const pinned = entry.pins.teachers[section.id] || "";
      const teacherSelect = teachers.length ? `<select data-cs-teacher="${esc(section.id)}" data-focus-key="cs-teacher-${esc(section.id)}" aria-label="${esc(section.roomName)} 담당 교사" title="${esc(teachers.find((teacher) => teacher.id === (pinned || section.teacherId))?.name || "자동")}">
        <option value="">${section.teacherId ? `자동(${esc(teachers.find((teacher) => teacher.id === section.teacherId)?.name || section.teacherId)})` : "자동(없음)"}</option>
        ${(eligible.length ? eligible : teachers).map((teacher) => `<option value="${esc(teacher.id)}"${pinned === teacher.id ? " selected" : ""}>${esc(teacher.name)}</option>`).join("")}</select>` : "";
      const over = section.size > section.capacity;
      return `<li class="cs-section${over ? " is-over" : ""}" data-section-id="${esc(section.id)}" data-room="${esc(section.roomName)}" data-course="${esc(section.courseName)}" data-size="${section.size}" data-capacity="${section.capacity}">
        <strong title="${esc(section.courseName)}${section.roomNo ? ` ${section.roomNo}반` : ""}">${esc(section.courseName)}${section.roomNo ? ` ${classSectionsCircled(section.roomNo)}` : ""}</strong>
        <span class="cs-size" aria-label="인원">${section.size}/${section.capacity}명</span>
        <span class="cs-neis" title="나이스 개설강의실 이름(내보내기에 이 이름을 씀)">나이스 ${esc(section.roomName)}</span>
        ${typeof classSectionsRoomCardHtml === "function" ? classSectionsRoomCardHtml(round, group, section) : ""}
        <span class="cs-controls">${teacherSelect}<label class="cs-pin" title="이 분반을 ${esc(block.letter)}블록에 고정합니다. 다시 계산해도 블록이 바뀌지 않습니다."><input type="checkbox" data-cs-pin="${esc(section.id)}" data-cs-pin-block="${esc(block.id)}"${entry.pins.sections[section.id] ? " checked" : ""} aria-label="${esc(section.roomName)} 블록 고정"> 고정</label></span></li>`;
    }).join("");
    return `<div class="cs-block"><h5>${esc(block.letter)}블록 <span>${block.sectionIds.length}개${block.maxSections ? ` / 최대 ${block.maxSections}` : ""}</span>${block.times?.length ? ` <em>${esc(classSectionsTimesText(block.times))}</em>` : ""}</h5><ul>${cards}</ul></div>`;
  }).join("");
  const unassigned = result.unassigned.slice(0, 200).map((item) => `<tr><td>${esc(item.studentKey)}</td><td>${esc(item.courseKey)}</td><td>${esc(CLASS_SECTIONS_UNASSIGNED_REASONS[item.reason] || item.reason)}</td></tr>`).join("");
  const query = CLASS_SECTIONS_VIEW.search.trim();
  let lookup = "";
  if (query) {
    const keys = Object.keys(result.assign).filter((key) => key === query || key.startsWith(`${query}-`) || key.endsWith(`-${query}`)).slice(0, 12);
    lookup = keys.length ? `<ul class="cs-lookup">${keys.map((key) => `<li><strong>${esc(key)}</strong> ${result.assign[key].map((id) => esc(result.sections.find((section) => section.id === id)?.roomName || id)).join(", ")}${entry.pins.students?.[key] ? ' <span class="cs-tag">고정</span>' : ""} <button class="button button-quiet" type="button" data-cs-move-student="${esc(key)}" aria-label="${esc(key)} 옮기기">옮기기</button></li>`).join("")}</ul>`
      : '<p class="cs-note">찾는 학생이 없습니다(현학년-반-번호, 예: 1-3-12).</p>';
  }
  const metrics = result.metrics || {};
  return `<section class="cs-card" aria-label="편성 결과">
    <h4>편성 결과 <span class="cs-note">${esc(CLASS_SECTIONS_MODE_LABELS?.[result.mode] || result.mode)} · ${esc(classSectionsResultBasis(round, group, entry, result))} · ${esc(new Date(result.createdAt).toLocaleString("ko-KR"))}</span></h4>
    ${classSectionsOtherChangedHtml(round, group, result)}
    ${classSectionsOtherGroupNotesHtml(round, group, result)}
    ${classSectionsPairNoteHtml(round, group)}
    <p class="cs-summary" id="classSectionsSummary" data-feasible="${explain.feasible ? "true" : "false"}">${esc(explain.summary || "")}</p>
    <p class="cs-note" id="classSectionsMetrics">미배정 ${metrics.unassignedStudents || 0}명 · <span title="같은 과목 분반 인원의 최대 − 최소(과목 중 가장 큰 값)">분반 인원 차이 최대 ${metrics.maxSpread || 0}명</span> · <span title="같은 담임반 학생이 같은 분반에 모인 비율(과목·반마다 가장 많이 모인 분반 기준)">같은 반끼리 ${Math.round((metrics.sameHomeroomRatio || 0) * 100)}%(같은 담임반 학생이 같은 분반에 모인 비율)</span>${metrics.moved !== null && metrics.moved !== undefined ? ` · 앞 편성 대비 이동 ${metrics.moved}` : ""}</p>
    ${unassigned ? `<details open id="classSectionsUnassigned"><summary>미배정 ${result.unassigned.length}건</summary><table class="cs-table"><thead><tr><th>학생</th><th>과목</th><th>사유</th></tr></thead><tbody>${unassigned}</tbody></table></details>` : ""}
    ${causes ? `<h5>원인</h5><ul class="cs-list">${causes}</ul>` : ""}
    ${suggestions ? `<h5>제안</h5><ul class="cs-list" id="classSectionsSuggestions">${suggestions}</ul>` : ""}
    ${errors.length ? `<h5>오류 ${errors.length}건</h5><ul class="cs-list is-error">${errors.slice(0, 30).map((issue) => `<li>${esc(issue.message)}</li>`).join("")}</ul>` : ""}
    ${warnings.length ? `<details><summary>확인 ${warnings.length}건</summary><ul class="cs-list">${warnings.slice(0, 50).map((issue) => `<li>${esc(issue.message)}</li>`).join("")}</ul></details>` : ""}
    <div class="cs-blocks" data-scroll-key="cs-blocks">${blocks}</div>
    ${classSectionsTimetableCheckHtml(result)}
    ${typeof classSectionsRoomSummaryHtml === "function" ? classSectionsRoomSummaryHtml(round, group, result) : ""}

    <div class="cs-fields">
      <label>학생 찾기 <input class="cs-text" type="search" id="classSectionsStudentSearch" value="${esc(query)}" placeholder="1-3-12" data-focus-key="cs-search" aria-label="학생 찾기(현학년-반-번호)"></label>
    </div>
    ${lookup}
    <div class="cs-actions">
      <button class="button" id="classSectionsExportBlocks" type="button">블록표 엑셀</button>
      <button class="button" id="classSectionsExportRosters" type="button">분반 명렬표 엑셀</button>
      <button class="button" id="classSectionsExportNeis" type="button">나이스 편성 엑셀</button>
      <button class="button" id="classSectionsClassMapTemplate" type="button">내년 반 배정표 양식</button>
      <label class="button">내년 반 배정표 올리기<input id="classSectionsClassMap" type="file" accept=".xlsx" hidden></label>
      ${classSectionsClassMap(group.grade) ? `<button class="button" id="classSectionsClassMapClear" type="button">배정표 지우기</button>` : ""}
      <span class="cs-note">${classSectionsClassMap(group.grade) ? `내년 반 배정표 ${(group.gradeStudents || group.students).filter((student) => classSectionsClassMap(group.grade)[student.key]).length}/${(group.gradeStudents || group.students).length}명 반영` : "내년 반이 없으면 나이스 파일의 반·번호는 비우고 참고 열(현 학년-반-번호)을 붙입니다."}</span>
    </div>
    ${typeof classSectionsPrintButtonsHtml === "function" ? classSectionsPrintButtonsHtml(round, group, result) : ""}
  </section>`;
}

function classSectionsClassUnitHtml(group, entry, settings) {
  const courses = group.courses.filter((course) => classSectionsCourseModes(settings, group)[course.key] === "class");
  if (!courses.length) return "";
  const esc = classSectionsEsc;
  const split = classSectionsClassUnitPlan(group, entry, settings);
  const rows = split.homerooms.map((room) => `<tr><th scope="row">내년 ${esc(room)}반</th><td><select data-cs-unit-room="${esc(room)}" data-focus-key="cs-unit-${esc(room)}" aria-label="내년 ${esc(room)}반 학급 단위 과목">
    <option value=""${split.assign[room] ? "" : " selected"}>이동(학급 단위 아님)</option>
    ${courses.map((course) => `<option value="${esc(course.key)}"${split.assign[room] === course.key ? " selected" : ""}>${esc(course.name)}</option>`).join("")}</select></td></tr>`).join("");
  const unitRooms = split.homerooms.filter((room) => split.assign[room]).length;
  const moved = split.mapped && typeof classSectionsClassUnitStudents === "function"
    ? classSectionsClassUnitStudents({ students: classSectionsHomeroomStudents(group), choose: group.choice, unitKeys: courses.map((course) => course.key), byClass: split.assign }) : null;
  const pct = moved && moved.total ? Math.round(moved.mismatched / moved.total * 100) : 0;
  const status = moved
    ? `희망과 다른 학생 ${moved.mismatched}명(${pct}%)`
    : "과목별 반 수만 확정 · 학생 배정과 희망 비교는 내년 반 배정표를 올린 뒤";
  return `<section class="cs-card" aria-label="학급 단위 과목"><h4>학급 단위 과목 · 내년 반 배정 <span class="cs-note">비율 ${esc(split.ratio)} · 학급 단위 ${unitRooms}반 · 이동 ${split.homerooms.length - unitRooms}반</span></h4>
    <p class="cs-note${moved && moved.mismatched ? " is-warn" : ""}" id="classSectionsClassUnitMismatch">${esc(status)}${moved && moved.lost.length ? ` · 이동 과목이 빠진 학생 ${moved.lost.length}명(학급 단위 반이라 남는 칸이 없거나, 이동 반이라 학급 단위 과목을 못 들음)` : ""}</p>
    <p class="cs-note" id="classSectionsClassUnitNote">학급 단위 반의 학생은 그 반 전원이 그 과목 하나를 듣고 이동 분반에서 빠집니다(택${group.choice}${group.choice > 1 ? `이면 나머지 ${group.choice - 1}과목만 이동` : ""}). '이동' 반 학생은 이동 분반에서 고릅니다. 반 배분은 내년 ${group.targetGrade}학년 ${split.homerooms.length}학급 기준입니다${split.mapped ? "(학생 희망을 새 반 기준으로 반영)" : ". 내년 반이 정해지지 않아 학생별 과목은 아직 정하지 않습니다(오류 아님)"}.</p>
    <button class="button" type="button" id="classSectionsClassUnitReset">추천으로 되돌리기</button>
    ${entry.sectionResult ? "" : `<button class="button" id="classSectionsExportBlocks" type="button">블록표 엑셀</button>
      <button class="button" id="classSectionsExportNeis" type="button">나이스 편성 엑셀</button>
      <button class="button" id="classSectionsClassMapTemplate" type="button">내년 반 배정표 양식</button>
      <label class="button">내년 반 배정표 올리기<input id="classSectionsClassMap" type="file" accept=".xlsx" hidden></label>`}
    <table class="cs-table"><thead><tr><th>내년 반</th><th>과목</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

function classSectionsClassUnitPlan(group, entry, settings) {
  const courses = group.courses.filter((course) => classSectionsCourseModes(settings, group)[course.key] === "class").map((course) => ({ key: course.key, name: course.name,
    sections: entry.classCounts[course.key] !== undefined ? Number(entry.classCounts[course.key]) || 0 : course.classCount }));
  const count = group.nextClasses || group.rosterClasses || group.classes || 0;
  const homerooms = Array.from({ length: count }, (_, index) => String(index + 1));
  const { map } = classSectionsEffectiveClassMap(group);
  // 학생 희망은 내년 반을 알 때만 반영한다(배정표, 또는 '그대로 올라감'이면 지금 반).
  const students = map ? classSectionsHomeroomStudents(group).filter((student) => student.homeroom !== "미정") : [];
  const split = typeof classSectionsClassUnitSplit === "function"
    ? classSectionsClassUnitSplit({ courses, homerooms: homerooms.map((id) => ({ id })), students, allowMove: true }) : { assign: {}, ratio: "", mismatched: 0 };
  const manual = classSectionsPlain(entry.classUnit.assign) ? entry.classUnit.assign : {};
  const assign = { ...split.assign };
  for (const [room, key] of Object.entries(manual)) if (homerooms.includes(room)) assign[room] = key;
  return { ...split, assign, homerooms, mapped: Boolean(map) };
}

// ---- 교사·시간 설정 창 ----
function renderClassSectionsTeachers() {
  const body = document.getElementById("classSectionsTeacherBody");
  if (!body) return;
  const esc = classSectionsEsc;
  const settings = classSectionsSettings();
  const departments = typeof HOURS_DEPARTMENTS !== "undefined" ? HOURS_DEPARTMENTS : [];
  // 교사가 많으면(60명 등) 교과로 거르거나 불가 시간이 있는 교사만 보기(번호·저장 위치는 그대로).
  const filter = CLASS_SECTIONS_VIEW.teacherFilter || { department: "", unavailableOnly: false };
  const shown = (teacher) => (!filter.department || teacher.department === filter.department) && (!filter.unavailableOnly || (teacher.unavailable || []).length > 0);
  const rows = settings.teachers.map((teacher, index) => {
    if (!shown(teacher)) return "";
    const deptOptions = [`<option value="">교과 선택</option>`, ...departments.map((item) => `<option value="${esc(item.id)}"${teacher.department === item.id ? " selected" : ""}>${esc(typeof hoursDepartmentName === "function" ? hoursDepartmentName(item.id) : item.id)}</option>`)].join("");
    const open = CLASS_SECTIONS_VIEW.teacherSlot === index;
    const partial = open ? (teacher.unavailable || []).map(classSectionsUnavailableSlot).filter((slot) => slot && slot.grades.length) : [];
    const grid = open ? `<tr class="cs-grid-row"><td colspan="9"><table class="cs-grid" aria-label="${esc(teacher.name)} 불가 시간"><thead><tr><th></th>${CLASS_SECTIONS_DAY_NAMES.map((day) => `<th>${day}</th>`).join("")}</tr></thead><tbody>
      ${Array.from({ length: CLASS_SECTIONS_PERIODS }, (_, p) => `<tr><th>${p + 1}교시</th>${CLASS_SECTIONS_DAY_NAMES.map((day) => {
        const slot = `${day}${p + 1}`;
        const part = partial.find((item) => item.day === day && item.period === p + 1);
        return `<td><input type="checkbox" data-cs-t-slot="${index}|${slot}"${(teacher.unavailable || []).includes(slot) ? " checked" : ""} aria-label="${esc(teacher.name)} ${day}요일 ${p + 1}교시 불가">${part ? `<span class="cs-tag" data-cs-t-part="${slot}">${part.grades.join("·")}학년</span>` : ""}</td>`;
      }).join("")}</tr>`).join("")}</tbody></table>
      <label class="cs-note cs-partial">학년을 구분할 시간 <input class="cs-text" type="text" value="${esc(partial.map(classSectionsUnavailableText).join(","))}" placeholder="월4(3학년)" data-cs-t-partial="${index}" data-focus-key="cs-t-partial-${index}" aria-label="${esc(teacher.name)} 학년을 구분할 불가 시간"></label>
      <span class="cs-note">점심이 학년마다 달라 같은 4교시라도 시각이 다르면 '월4(3학년)'·'월4(1·2학년)'처럼 적습니다 — 그 학년 4교시 시각에만 불가(7단계 시간표에 반영). 위 표에서 고르면 두 시각 모두 불가입니다.</span></td></tr>` : "";
    return `<tr>
      <td><input class="cs-text" type="text" value="${esc(teacher.name || "")}" data-cs-t="${index}|name" data-focus-key="cs-t-name-${index}" aria-label="교사 ${index + 1} 이름">${teacher.notInList ? ' <span class="cs-tag">명단에 없음</span>' : ""}</td>
      <td><input class="cs-text" type="text" value="${esc(teacher.alias || "")}" data-cs-t="${index}|alias" data-focus-key="cs-t-alias-${index}" aria-label="교사 ${index + 1} 별칭"></td>
      <td><select data-cs-t="${index}|department" data-focus-key="cs-t-dept-${index}" aria-label="교사 ${index + 1} 담당 교과">${deptOptions}</select></td>
      <td><input class="cs-text" type="text" value="${esc(teacher.courses || "")}" placeholder="비우면 교과 전체" data-cs-t="${index}|courses" data-focus-key="cs-t-courses-${index}" aria-label="교사 ${index + 1} 담당 과목 좁히기"></td>
      <td><button class="button" type="button" data-cs-t-grid="${index}" aria-expanded="${open}">${(teacher.unavailable || []).length ? `불가 ${(teacher.unavailable || []).length}시간` : "불가 시간"}</button></td>
      <td><input class="cs-text" type="text" value="${esc(teacher.reason || "")}" placeholder="육아시간·순회" data-cs-t="${index}|reason" data-focus-key="cs-t-reason-${index}" aria-label="교사 ${index + 1} 불가 사유"></td>
      <td><input class="cs-text cs-homeroom" type="text" value="${esc(teacher.homeroom || "")}" placeholder="2-3" data-cs-t="${index}|homeroom" data-focus-key="cs-t-homeroom-${index}" aria-label="교사 ${index + 1} 담임 반(내년 학년-반)"></td>
      <td class="cs-roam"><select data-cs-t="${index}|roam" data-focus-key="cs-t-roam-${index}" aria-label="교사 ${index + 1} 순회"><option value="">아님</option><option value="in"${teacher.roam === "in" ? " selected" : ""}>오는 교사</option><option value="out"${teacher.roam === "out" ? " selected" : ""}>나가는 교사</option></select>${teacher.roam === "in" || teacher.roam === "out" ? `
        <label>주 <input class="cs-num" type="number" min="1" max="40" value="${esc(teacher.roamHours || "")}" data-cs-t="${index}|roamHours" data-focus-key="cs-t-roam-hours-${index}" aria-label="교사 ${index + 1} 순회 주당 시수">시간</label>${teacher.roam === "in" ? `
        <input class="cs-text cs-homeroom" type="text" value="${esc(teacher.roamDays || "")}" placeholder="오는 요일" title="오는 요일(예: 월,수). 비우면 모든 요일" data-cs-t="${index}|roamDays" data-focus-key="cs-t-roam-days-${index}" aria-label="교사 ${index + 1} 오는 요일">` : ""}` : ""}</td>
      <td><button class="button" type="button" data-cs-t-remove="${index}" aria-label="교사 ${index + 1} 삭제">삭제</button></td></tr>${grid}`;
  }).join("");
  const fixed = settings.fixedSlots.map((slot, index) => `<tr>
    <td><input class="cs-text" type="text" value="${esc(slot.label || "")}" data-cs-f="${index}|label" data-focus-key="cs-f-label-${index}" aria-label="고정 시간 ${index + 1} 이름"></td>
    <td><input class="cs-text cs-wide" type="text" value="${esc(slot.times || "")}" placeholder="금6,금7" data-cs-f="${index}|times" data-focus-key="cs-f-times-${index}" aria-label="고정 시간 ${index + 1} 요일·교시"></td>
    <td><label><input type="checkbox" data-cs-f="${index}|allTeachers"${slot.allTeachers ? " checked" : ""}> 모든 교사</label></td>
    <td><button class="button" type="button" data-cs-f-remove="${index}" aria-label="고정 시간 ${index + 1} 삭제">삭제</button></td></tr>`).join("");
  body.innerHTML = `
    <section><h3>교사 <span class="cs-note">${settings.teachers.length}명 · 교과 단위가 기본, 과목으로 좁힐 수 있음</span></h3>
      ${CLASS_SECTIONS_VIEW.teacherIdWarning ? `<p class="cs-note is-warn" id="classSectionsTeacherIdWarning">${esc(CLASS_SECTIONS_VIEW.teacherIdWarning)}</p>` : ""}
      ${CLASS_SECTIONS_VIEW.teacherMessage ? `<p class="cs-note is-warn" id="classSectionsTeacherMessage" role="alert">${esc(CLASS_SECTIONS_VIEW.teacherMessage)}</p>` : ""}
      <div class="cs-fields"><label>교과 거르기 <select id="classSectionsTeacherFilter" aria-label="교사 목록 교과 거르기"><option value="">전체</option>${[...new Set(settings.teachers.map((teacher) => teacher.department).filter(Boolean))].map((id) => `<option value="${esc(id)}"${filter.department === id ? " selected" : ""}>${esc(typeof hoursDepartmentName === "function" ? hoursDepartmentName(id) : id)}</option>`).join("")}</select></label>
        <label><input type="checkbox" id="classSectionsTeacherUnavailableOnly"${filter.unavailableOnly ? " checked" : ""}> 불가 시간 있는 교사만</label>
        <span class="cs-note">${settings.teachers.filter(shown).length}/${settings.teachers.length}명 보임</span></div>
      <div class="cs-actions"><button class="button" type="button" id="classSectionsTeacherAdd">교사 추가</button>
      <button class="button" type="button" id="classSectionsTeacherFromHours">5단계 교사 수로 명단 만들기</button></div>
      ${typeof classSectionsTeacherToolsHtml === "function" ? classSectionsTeacherToolsHtml() : ""}
      <div class="cs-scroll" data-scroll-key="cs-teachers"><table class="cs-table"><thead><tr><th>이름</th><th>별칭</th><th>교과</th><th>과목(선택)</th><th>불가 시간</th><th>사유</th><th title="내년에 담임을 맡을 반(예: 2-3). 7단계 시간표의 담임 규칙에 씁니다.">담임</th><th title="우리 학교로 오는 순회교사: 주당 시수까지만, 오는 요일에만 수업을 맡깁니다. 다른 학교로 나가는 교사: 나가는 시수를 그 교사 시수에 더해 셉니다(나가는 요일은 불가 시간에).">순회</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="9">교사 명단이 없습니다. 없으면 5단계 교과별 교사 수만으로 블록당 분반을 제한합니다.</td></tr>'}</tbody></table></div>
    </section>
    <section><h3>고정 시간 <span class="cs-note">창체·진로, 스포츠 + 창체 묶음 등</span></h3>
      <div class="cs-actions"><button class="button" type="button" id="classSectionsFixedAdd">고정 시간 추가</button>
      <button class="button" type="button" id="classSectionsFixedCreative">창체·진로 금 6·7교시 넣기</button></div>
      <table class="cs-table"><thead><tr><th>이름</th><th>요일·교시</th><th>대상</th><th></th></tr></thead><tbody>${fixed || '<tr><td colspan="4">없음</td></tr>'}</tbody></table>
    </section>
    <section><h3>특별실·기준</h3><div class="cs-fields">
      <label>특별실 수 <input class="cs-text cs-wide" type="text" id="classSectionsRooms" value="${esc(Object.entries(settings.rooms).map(([key, value]) => `${key}=${value}`).join(", "))}" placeholder="과학실=3, 컴퓨터실=1" data-focus-key="cs-rooms" aria-label="특별실 수(이름=수)"></label>
      <label>분반 인원 차이 경고 <input class="cs-num" type="number" min="1" max="20" id="classSectionsSpreadWarn" value="${settings.spreadWarn}" data-focus-key="cs-spread" aria-label="분반 인원 차이 경고 기준(명)">명 초과</label>
      <label><input type="checkbox" id="classSectionsUseHours"${settings.useHoursTeachers ? " checked" : ""}> 교사 명단이 없으면 5단계 교과별 교사 수로 블록 제한</label>
    </div></section>
    <section><h3>블록 시간 추천 격자</h3><div class="cs-fields">
      <label>요일 <input class="cs-text" type="text" id="classSectionsGridDays" value="${esc(settings.gridDays)}" data-focus-key="cs-grid-days" aria-label="시간 격자 요일(쉼표로 구분)"></label>
      <label>하루 교시 수 <input class="cs-num" type="number" min="1" max="12" id="classSectionsGridPeriods" value="${settings.gridPeriods}" data-focus-key="cs-grid-periods" aria-label="하루 교시 수"></label>
      ${["2", "3"].map((grade) => `<label>${grade}학년 공통 과목용 남길 시간 <input class="cs-num" type="number" min="0" max="60" data-cs-reserve="${grade}" value="${esc(settings.reserve[grade] ?? "")}" data-focus-key="cs-reserve-${grade}" aria-label="${grade}학년 공통 과목용 남길 시간(주당)"></label>`).join("")}
    </div><p class="cs-note">고정 시간(창체·진로 등)은 블록에 쓰지 않습니다. 남길 시간은 학교 지정·학급 단위 과목 수업용으로 비워 둘 주당 시간입니다.</p></section>
    ${typeof classSectionsRoomSettingsHtml === "function" ? classSectionsRoomSettingsHtml(settings) : ""}`;
}

// ---- 이벤트 ----
function classSectionsChanged(rerender = true) {
  if (typeof persistStateSoon === "function") persistStateSoon(); else if (typeof persistState === "function") persistState();
  if (rerender) renderClassSections();
}

// 확인 창: 앱 대화상자(appConfirm, #appConfirmDialog)가 있으면 그것, 없으면(테스트·옛 화면) 브라우저 confirm.
function classSectionsConfirm(text, options) {
  if (typeof appConfirm === "function") return appConfirm(text, options);
  return Promise.resolve(typeof window === "undefined" || typeof window.confirm !== "function" || window.confirm(text));
}

async function classSectionsApplySuggestion(index) {
  const context = classSectionsCurrent();
  const item = context?.entry?.sectionResult?.explain?.suggestions?.[index];
  if (!item) return;
  const { entry } = context;
  if (item.type === "capacity") {
    // 분반별 정원(과목마다 '34,35,34' 모양)으로 옮긴다.
    const byCourse = new Map();
    for (const section of item.sections) {
      if (!byCourse.has(section.courseKey)) byCourse.set(section.courseKey, []);
      byCourse.get(section.courseKey).push(section);
    }
    for (const [courseKey, list] of byCourse) {
      const all = context.entry.sectionResult.sections.filter((section) => section.courseKey === courseKey).sort((a, b) => a.ord - b.ord);
      entry.capacities[courseKey] = all.map((section) => list.find((raised) => raised.sectionId === section.id)?.to || section.capacity).join(",");
    }
    // 같은 배치에서 확인한 제안이므로 지금 배치를 고정해 다시 계산한다.
    if (item.source === "same-placement") for (const section of context.entry.sectionResult.sections) entry.pins.sections[section.id] = section.blockId;
  } else if (item.type === "sections") {
    for (const course of item.courses) {
      entry.classCounts[course.courseKey] = course.toSections;
      entry.capacities[course.courseKey] = Array(course.toSections).fill(course.capacity).join(",");
    }
  } else if (item.type === "more-blocks") {
    // 제안을 낸 뒤 같은 학년·학기의 다른 그룹 블록이 늘었을 수 있다(두 그룹 제안을 하나씩은 되지만 함께는 한 주를 넘음):
    // 적용하기 직전에 지금 남는 칸으로 다시 본다(7단계 사전 점검 P1과 같은 셈).
    const spare = classSectionsWeekSpare(classSectionsBuildInput(context.round, context.group, entry));
    const hours = Number(item.hours) || 0;
    if (spare !== null && hours > spare) {
      classSectionsSetStatus(`지금은 ${context.group.targetGrade}학년 ${context.group.semester}학기 한 주에 남는 칸이 ${spare}칸이라 ${hours}시간 블록을 더 넣으면 시간표가 나오지 않습니다(같은 학기 다른 그룹의 블록이 늘었습니다). 블록 수는 그대로 두었습니다. 다시 계산하면 지금 조건으로 제안을 다시 찾습니다.`, true, { round: context.round, group: context.group.key });
      renderClassSections();
      return;
    }
    entry.blocks = item.blocks;
  } else if (item.type === "class-unit") {
    // 희망과 다른 학생이 생기면 미리 묻는다(제안 문구에도 n명(%)을 보임).
    if (item.mismatched > 0 && !(await classSectionsConfirm(`${typeof classSectionsJosa === "function" ? classSectionsJosa(item.courseName, "을/를") : item.courseName} 학급 단위로 바꾸면 희망과 다른 학생이 ${item.estimated ? "약 " : ""}${item.mismatched}명(${item.total ? Math.round(item.mismatched / item.total * 100) : 0}%) 생깁니다${item.retake ? `(그중 이동 반이라 그 과목을 못 들어 재신청이 필요한 학생 ${item.estimated ? "약 " : ""}${item.retake}명)` : ""}. 적용할까요?`, { title: "학급 단위로 바꾸기", ok: "적용" }))) return;
    // 블록 수는 제안을 확인할 때와 같은 규칙(모든 반이 학급 단위면 택n−1, 이동 반이 남으면 택n)을 따른다.
    const modes = classSectionsCourseConf(classSectionsSettings(), "courseModes", context.group.grade);
    for (const key of item.courseKeys || [item.courseKey]) modes[key] = "class";
  } else if (item.type === "class-unit-rooms") {
    // 이동 반까지 그 과목 학급 단위로: 학급 수 = 내년 학급 수, 손으로 '이동'으로 둔 반 지정은 지운다.
    if (item.mismatched > 0 && !(await classSectionsConfirm(`이동 반까지 ${typeof classSectionsJosa === "function" ? classSectionsJosa(item.courseName, "을/를") : item.courseName} 학급 단위로 하면 그 반에서 이 과목을 고르지 않은 학생 ${item.mismatched}명이 희망과 다르게 됩니다(재신청이 필요한 학생 ${item.retake || 0}명은 없어짐). 적용할까요?`, { title: "학급 단위로 바꾸기", ok: "적용" }))) return;
    entry.classCounts[item.courseKey] = item.sections;
    if (classSectionsPlain(entry.classUnit.assign)) for (const [room, key] of Object.entries(entry.classUnit.assign)) if (!key) delete entry.classUnit.assign[room];
  } else if (item.type === "recommend-times") {
    return void classSectionsRecommendTimesCurrent();
  }
  classSectionsChanged(false);
  classSectionsSolveCurrent("solve");
}

function classSectionsHandleClick(event) {
  const target = event.target.closest("button, [data-cs-group]");
  if (!target) return;
  if (typeof classSectionsEditClick === "function" && classSectionsEditClick(target)) return;
  if (target.dataset.csGroup) { CLASS_SECTIONS_VIEW.group = target.dataset.csGroup; CLASS_SECTIONS_VIEW.search = ""; CLASS_SECTIONS_VIEW.status = null; renderClassSections(); return; }
  if (target.id === "classSectionsSolve" || target.id === "classSectionsAuto") return void classSectionsSolveCurrent("solve");
  if (target.id === "classSectionsCompare") return void classSectionsSolveCurrent("compare");
  if (target.id === "classSectionsPartial") return void classSectionsSolveCurrent("partial");
  if (target.id === "classSectionsSolveSemester") return void classSectionsSolveSemesterCurrent();
  if (target.id === "classSectionsRecommendTimes") return void classSectionsRecommendTimesCurrent();
  if (target.id === "classSectionsApplyTimes") return classSectionsApplyTimes();
  if (target.id === "classSectionsDiscardTimes") { CLASS_SECTIONS_VIEW.timesProposal = null; return renderClassSections(); }
  if (target.dataset.csUseMode) {
    const context = classSectionsCurrent();
    const compare = CLASS_SECTIONS_VIEW.compare;
    context.entry.mode = target.dataset.csUseMode;
    const picked = compare?.results?.[target.dataset.csUseMode];
    if (picked && compare.groupKey === context.group.key) {
      classSectionsSaveResult(context.entry, picked, { ...compare.input, mode: target.dataset.csUseMode }, context.group, context.source);
      classSectionsSetStatus(`${CLASS_SECTIONS_MODE_LABELS[target.dataset.csUseMode]} 결과로 바꿨습니다.`);
      return classSectionsChanged();
    }
    classSectionsChanged(false);
    return void classSectionsSolveCurrent("solve");
  }
  if (target.dataset.csApply !== undefined) return classSectionsApplySuggestion(Number(target.dataset.csApply));
  if (target.id === "classSectionsExportBlocks") return classSectionsExport("blocks");
  if (target.id === "classSectionsExportRosters") return classSectionsExport("rosters");
  if (target.id === "classSectionsExportNeis") return classSectionsExport("neis");
  if (target.id === "classSectionsClassMapTemplate") return classSectionsExport("classMapTemplate");
  if (target.id === "classSectionsClassMapClear") {
    const context = classSectionsCurrent();
    return void classSectionsConfirm(`현 ${context.group.grade}학년 내년 반 배정표를 지울까요?`, { title: "내년 반 배정표 지우기", ok: "지우기" }).then((ok) => {
      if (!ok) return;
      const maps = classSectionsStore().classMaps;
      if (classSectionsPlain(maps)) delete maps[String(context.group.grade)];
      classSectionsSetStatus(`현 ${context.group.grade}학년 내년 반 배정표를 지웠습니다.`);
      classSectionsChanged();
    });
  }
  if (target.id === "classSectionsClassUnitReset") {
    const context = classSectionsCurrent();
    context.entry.classUnit.assign = {};
    return classSectionsChanged();
  }
}

function classSectionsHandleChange(event) {
  const target = event.target;
  if (typeof classSectionsEditChange === "function" && classSectionsEditChange(target)) return;
  if (target.dataset.csMerge !== undefined) return void classSectionsMergeToggle(target.dataset.csMerge, target.checked);
  const context = classSectionsCurrent();
  if (!context?.entry) return;
  const { entry } = context;
  const settings = classSectionsSettings();
  const data = target.dataset;
  if (data.csField) {
    if (data.csField === "mode") entry.mode = target.value;
    else entry[data.csField] = target.value === "" ? undefined : Number(target.value);
  } else if (data.csSections !== undefined) entry.classCounts[data.csSections] = Math.max(0, Number(target.value) || 0);
  else if (data.csCapacities !== undefined) entry.capacities[data.csCapacities] = target.value.trim();
  else if (data.csMode !== undefined) classSectionsCourseConf(settings, "courseModes", context.group.grade)[data.csMode] = target.value === "class" ? "class" : "move";
  else if (data.csDept !== undefined) classSectionsCourseConf(settings, "courseDepartments", context.group.grade)[data.csDept] = target.value;
  else if (data.csRoom !== undefined) classSectionsCourseConf(settings, "courseRooms", context.group.grade)[data.csRoom] = target.value.trim();
  else if (data.csBlockMax !== undefined) entry.blockMax[data.csBlockMax] = target.value === "" ? undefined : Number(target.value);
  else if (data.csBlockTimes !== undefined) entry.blockTimes[data.csBlockTimes] = target.value.trim();
  else if (data.csTeacher !== undefined) { if (target.value) entry.pins.teachers[data.csTeacher] = target.value; else delete entry.pins.teachers[data.csTeacher]; }
  else if (data.csPin !== undefined) { if (target.checked) entry.pins.sections[data.csPin] = data.csPinBlock; else delete entry.pins.sections[data.csPin]; }
  else if (data.csPromotion !== undefined) settings.promotion[data.csPromotion] = ["same", "new", "unknown"].includes(target.value) ? target.value : "unknown";
  else if (data.csUnitRoom !== undefined) { if (!classSectionsPlain(entry.classUnit.assign)) entry.classUnit.assign = {}; entry.classUnit.assign[data.csUnitRoom] = target.value; }
  else if (target.id === "classSectionsStudentSearch") { CLASS_SECTIONS_VIEW.search = target.value; return renderClassSections(); }
  else if (target.id === "classSectionsClassMap") return void classSectionsReadClassMap(target.files?.[0]);
  else if (data.csProposal !== undefined) {
    // 추천안 칸 고치기: 적용 전까지 화면 메모리에만 둔다.
    const proposal = CLASS_SECTIONS_VIEW.timesProposal;
    if (proposal) proposal.edits[data.csProposal] = target.value.trim();
    return;
  }
  else return;
  classSectionsChanged();
}

function classSectionsHandleTeacherEvent(event) {
  if (typeof classSectionsTeachersEvent === "function" && classSectionsTeachersEvent(event)) return;
  const target = event.target;
  const settings = classSectionsSettings();
  if (event.type === "click") {
    const button = target.closest("button");
    if (!button) return;
    if (button.id === "classSectionsTeacherAdd") settings.teachers.push({ id: `t${Date.now().toString(36)}${settings.teachers.length}`, name: "", department: "", unavailable: [] });
    else if (button.id === "classSectionsTeacherFromHours") {
      // 교사 0명인데 수업이 있는 교과는 1명을 만든다(사용자 결정, hoursTimetableTeacherCounts — 7단계 시간표와 같은 자리 이름 t-교과-1).
      const counts = typeof hoursTimetableTeacherCounts === "function" ? hoursTimetableTeacherCounts().counts
        : typeof hoursSettings === "function" && typeof hoursTargetYear === "function" ? hoursSettings(hoursTargetYear()).teachers || {} : {};
      let made = 0;
      for (const [department, value] of Object.entries(counts)) {
        const label = typeof hoursDepartmentName === "function" ? hoursDepartmentName(department) : department;
        for (let k = settings.teachers.filter((teacher) => teacher.department === department).length; k < Number(value); k += 1) {
          const used = new Set(settings.teachers.map((teacher) => String(teacher.id)));
          let serial = k + 1;
          while (used.has(`t-${department}-${serial}`)) serial += 1;
          settings.teachers.push({ id: `t-${department}-${serial}`, name: `${label} ${serial}`, department, unavailable: [] });
          made += 1;
        }
      }
      classSectionsSetStatus(made ? `5단계 교사 수로 교사 ${made}명을 만들었습니다. 이름·불가 시간을 고치세요.` : "5단계 교과별 교사 수가 없거나 이미 명단이 있습니다.");
    } else if (button.dataset.csTGrid !== undefined) {
      const index = Number(button.dataset.csTGrid);
      CLASS_SECTIONS_VIEW.teacherSlot = CLASS_SECTIONS_VIEW.teacherSlot === index ? -1 : index;
      return renderClassSectionsTeachers();
    } else if (button.dataset.csTRemove !== undefined) settings.teachers.splice(Number(button.dataset.csTRemove), 1);
    else if (button.id === "classSectionsFixedAdd") settings.fixedSlots.push({ label: "", times: "", allTeachers: true });
    else if (button.id === "classSectionsFixedCreative") settings.fixedSlots.push({ label: "창체·진로", times: "금6,금7", allTeachers: true });
    else if (button.dataset.csFRemove !== undefined) settings.fixedSlots.splice(Number(button.dataset.csFRemove), 1);
    else if (button.id === "classSectionsTeacherClose") { document.getElementById("classSectionsTeacherDialog")?.close(); return renderClassSections(); }
    else return;
  } else {
    const data = target.dataset;
    if (target.id === "classSectionsTeacherFilter" || target.id === "classSectionsTeacherUnavailableOnly") {
      CLASS_SECTIONS_VIEW.teacherFilter = { department: document.getElementById("classSectionsTeacherFilter")?.value || "",
        unavailableOnly: Boolean(document.getElementById("classSectionsTeacherUnavailableOnly")?.checked) };
      return renderClassSectionsTeachers();
    }
    if (data.csT) {
      const [index, field] = data.csT.split("|");
      const teacher = settings.teachers[Number(index)];
      if (field === "homeroom") {
        // 담임 반은 '2-3'(내년 학년-반)으로 맞춰 적는다. 읽지 못하거나 다른 교사와 겹치면 받지 않는다.
        const value = typeof classSectionsTeacherHomeroom === "function" ? classSectionsTeacherHomeroom(target.value) : target.value.trim();
        const other = value ? settings.teachers.find((item) => item && item !== teacher && item.homeroom === value) : null;
        // 안내는 설정 창 안(교사 표 위)에 보인다.
        CLASS_SECTIONS_VIEW.teacherMessage = "";
        if (value === null) CLASS_SECTIONS_VIEW.teacherMessage = `담임 '${target.value.trim()}'를 읽지 못했습니다. '2-3'(내년 2학년 3반)처럼 적어 주세요.`;
        else if (other) CLASS_SECTIONS_VIEW.teacherMessage = `담임 ${value}은 이미 ${other.name || other.id} 교사입니다. 한 반의 담임은 한 명만 적을 수 있습니다.`;
        else if (value) teacher.homeroom = value;
        else delete teacher.homeroom;
      } else if (field === "roam" || field === "roamHours" || field === "roamDays") {
        // 순회: 오는 교사(주당 시수·오는 요일) / 나가는 교사(나가는 주당 시수). 종류를 지우면 시수·요일도 지운다.
        CLASS_SECTIONS_VIEW.teacherMessage = "";
        if (field === "roam") { if (target.value) teacher.roam = target.value; else { delete teacher.roam; delete teacher.roamHours; delete teacher.roamDays; } if (teacher.roam !== "in") delete teacher.roamDays; }
        else if (field === "roamHours") { const hours = Math.floor(Number(target.value) || 0); if (hours > 0) teacher.roamHours = Math.min(40, hours); else delete teacher.roamHours; }
        else {
          const read = typeof classSectionsTeacherRoamDays === "function" ? classSectionsTeacherRoamDays(target.value, String(settings.gridDays || "월,화,수,목,금").split(/[,\s]+/).filter(Boolean)) : { days: [], problems: [] };
          if (read.problems.length) CLASS_SECTIONS_VIEW.teacherMessage = `오는 요일 '${target.value.trim()}'를 읽지 못했습니다. '월,수'처럼 적어 주세요.`;
          else if (read.days.length) teacher.roamDays = read.days.join(","); else delete teacher.roamDays;
        }
      } else teacher[field] = target.value.trim();
    } else if (data.csTSlot) {
      const [index, slot] = data.csTSlot.split("|");
      const teacher = settings.teachers[Number(index)];
      const list = new Set(teacher.unavailable || []);
      if (target.checked) list.add(slot); else list.delete(slot);
      teacher.unavailable = classSectionsUnavailableNormalize([...list]);
    } else if (data.csTPartial !== undefined) {
      // 학년을 구분할 불가 시간('월4(3학년)'): 표에서 고른 칸(학년 구분 없음)은 그대로 두고 이 칸의 글자로 바꾼다.
      const teacher = settings.teachers[Number(data.csTPartial)];
      const grid = typeof classSectionsTeacherGrid === "function" ? classSectionsTeacherGrid() : { days: CLASS_SECTIONS_DAY_NAMES, periods: CLASS_SECTIONS_PERIODS };
      const parsed = typeof classSectionsTeacherParseSlots === "function" ? classSectionsTeacherParseSlots(target.value, grid.days, grid.periods) : { slots: [], problems: [target.value] };
      const plain = (teacher.unavailable || []).filter((slot) => !classSectionsUnavailableSlot(slot)?.grades.length);
      teacher.unavailable = classSectionsUnavailableNormalize([...plain, ...parsed.slots]);
      CLASS_SECTIONS_VIEW.teacherMessage = parsed.problems.length ? `불가 시간 '${parsed.problems.join(", ")}'를 읽지 못했습니다. '월4(3학년)'처럼 요일·교시와 학년을 적어 주세요.` : "";
    } else if (data.csF) {
      const [index, field] = data.csF.split("|");
      settings.fixedSlots[Number(index)][field] = field === "allTeachers" ? target.checked : target.value.trim();
    } else if (target.id === "classSectionsRooms") {
      settings.rooms = Object.fromEntries(target.value.split(/[,\n]+/).map((item) => item.split("=").map((part) => part.trim())).filter(([key, value]) => key && Number(value) >= 0).map(([key, value]) => [key, Number(value) || 0]));
    } else if (target.id === "classSectionsSpreadWarn") settings.spreadWarn = Math.max(1, Number(target.value) || 4);
    else if (target.id === "classSectionsUseHours") settings.useHoursTeachers = target.checked;
    else if (target.id === "classSectionsGridDays") settings.gridDays = target.value.split(/[,\s]+/).filter((day) => /^[월화수목금토]$/.test(day)).join(",") || "월,화,수,목,금";
    else if (target.id === "classSectionsGridPeriods") settings.gridPeriods = Math.max(1, Math.min(12, Number(target.value) || 7));
    else if (data.csReserve) { if (target.value === "") delete settings.reserve[data.csReserve]; else settings.reserve[data.csReserve] = Math.max(0, Number(target.value) || 0); }
    else return;
  }
  if (typeof persistStateSoon === "function") persistStateSoon(); else if (typeof persistState === "function") persistState();
  if (typeof preserveViewDuring === "function") preserveViewDuring(["#classSectionsTeacherDialog"], renderClassSectionsTeachers); else renderClassSectionsTeachers();
}

// ---- 내보내기 ----
// 학급 단위 과목 반별 명렬(내년 반을 알 때만: 배정표 또는 '그대로 올라감'). 시트 이름 '학급 단위 N반'.
function classSectionsClassUnitRosterSheets(group, entry, settings, names) {
  const effective = classSectionsEffectiveClassMap(group);
  if (!effective.map) return [];
  const plan = classSectionsClassUnitPlan(group, entry, settings);
  const nameOf = new Map(group.courses.map((course) => [course.key, course.name]));
  const byRoom = new Map(plan.homerooms.map((room) => [room, []]));
  for (const student of group.gradeStudents || group.students) {
    const info = effective.map[student.key];
    if (info?.classroom && byRoom.has(info.classroom)) byRoom.get(info.classroom).push({ key: student.key, number: info.number });
  }
  return plan.homerooms.map((room) => {
    const list = byRoom.get(room).sort((a, b) => (Number(a.number) || 999) - (Number(b.number) || 999) || a.key.localeCompare(b.key, "ko", { numeric: true }));
    return { name: `학급 단위 ${room}반`, orientation: "portrait", widths: [8, 16, 10, 14], freeze: "A3",
      rows: [[`내년 ${group.targetGrade}학년 ${room}반 · ${nameOf.get(plan.assign[room]) || "(과목 미정)"} ${list.length}명`], ["새 번호", "현 학년-반-번호", "현 반", "성명"],
        ...list.map((item) => [item.number || "", item.key, Number(item.key.split("-")[1]) || item.key.split("-")[1], names.get(item.key) || ""])] };
  });
}

// '학급 단위 과목' 시트: 내년 반 → 과목, 반별 학생 수(내년 반을 알 때만), 비고.
function classSectionsClassUnitSheet(group, entry, settings) {
  const plan = classSectionsClassUnitPlan(group, entry, settings);
  const effective = classSectionsEffectiveClassMap(group);
  const counts = new Map();
  if (effective.map) for (const student of group.gradeStudents || group.students) {
    const room = effective.map[student.key]?.classroom;
    if (room) counts.set(room, (counts.get(room) || 0) + 1);
  }
  const nameOf = new Map(group.courses.map((course) => [course.key, course.name]));
  const note = effective.basis === "map" ? "내년 반 배정표 기준" : effective.basis === "same" ? "진급 때 반 그대로(지금 반 기준)" : "학생 배정은 반 배정표를 올린 뒤";
  const rows = [[`${group.label} 학급 단위 과목 (내년 ${group.targetGrade}학년 ${plan.homerooms.length}학급, 비율 ${plan.ratio})`], ["내년 반", "과목", "학생 수", "비고"],
    ...plan.homerooms.map((room) => [`${room}반`, nameOf.get(plan.assign[room]) || "(미정)", effective.map ? (counts.get(room) || 0) : "", note])];
  return { name: "학급 단위 과목", rows, widths: [10, 22, 10, 30], merges: ["A1:D1"], freeze: "A3", orientation: "portrait" };
}

function classSectionsStudentNames(round) {
  const data = typeof roundStatusData === "function" ? roundStatusData(round) : null;
  return new Map((data?.students || []).map((student) => [classSectionsStudentKey(student.grade, student.classroom, student.number), String(student.name || "")]));
}

// 올린 배정표를 학년별 지도에 합친다(파일에 있는 학생만 갱신, 나머지 유지). 반영 수는 실제로 학생과 맞은 수.
function classSectionsMergeClassMap(map) {
  const store = classSectionsStore();
  if (!classSectionsPlain(store.classMaps)) store.classMaps = {};
  const known = new Set();
  const round = CLASS_SECTIONS_VIEW.round || classSectionsDefaultRound();
  for (const group of round ? classSectionsSource(round).groups : []) for (const student of group.gradeStudents || group.students) known.add(student.key);
  const parts = [];
  let updated = 0;
  let unmatched = 0;
  const byGrade = new Map();
  for (const [key, value] of Object.entries(map)) {
    const grade = key.split("-")[0];
    if (!byGrade.has(grade)) byGrade.set(grade, []);
    byGrade.get(grade).push([key, value]);
  }
  for (const [grade, list] of byGrade) {
    if (!classSectionsPlain(store.classMaps[grade])) store.classMaps[grade] = {};
    const target = store.classMaps[grade];
    let changed = 0;
    let missing = 0;
    // 차수 자료에 없는 학생(결과 미제출·전입 예정 등)도 저장해 둔다. 반영 인원은 화면의 'n/N명'(실제 일치 수)으로 따로 보인다.
    let notSubmitted = 0;
    const knownRooms = new Set([...known].filter((key) => key.startsWith(`${grade}-`)).map((key) => key.split("-")[1]));
    for (const [key, value] of list) {
      if (known.size && !known.has(key)) {
        // 그 학년에 있는 반·숫자 번호면 신청 결과가 없는 학생(미제출), 아니면 표기 확인이 필요한 학생.
        const [, room, number] = key.split("-");
        if (knownRooms.has(room) && /^\d+$/.test(number || "")) notSubmitted += 1;
        else missing += 1;
      }
      target[key] = { classroom: classSectionsKeyPart(value.classroom), number: classSectionsKeyPart(value.number) };
      changed += 1;
    }
    const kept = Object.keys(target).length - changed;
    updated += changed;
    unmatched += missing;
    parts.push(`현 ${grade}학년 ${list.length}명 읽음 · 갱신 ${changed}명 · 유지 ${kept}명${notSubmitted ? ` · 이 차수 결과에 없는 학생 ${notSubmitted}명(미제출 등)` : ""}${missing ? ` · 배정표에만 있는 학생 ${missing}명(반·번호 표기 확인)` : ""}`);
  }
  return { updated, unmatched, text: `내년 반 배정표: ${parts.join(" / ") || "읽은 학생 0명"}` };
}

async function classSectionsReadClassMap(file) {
  if (!file) return;
  try {
    const sheets = await parseWorkbook(await file.arrayBuffer());
    const { map, errors } = classSectionsClassMapFromRows(sheets[0]?.rows || []);
    const result = classSectionsMergeClassMap(map);
    if (typeof persistStateSoon === "function") persistStateSoon(); else if (typeof persistState === "function") persistState();
    classSectionsSetStatus(`${result.text}${errors.length ? ` · 확인 ${errors.length}건(${errors.slice(0, 2).join(" ")})` : ""}`, errors.length > 0 || !result.updated);
  } catch (error) {
    classSectionsSetStatus(`내년 반 배정표를 읽지 못했습니다: ${error?.message || error}`, true);
  }
  renderClassSections();
}

function classSectionsExport(kind) {
  const context = classSectionsCurrent();
  if (!context?.entry || typeof createWorkbookBlob !== "function" || typeof downloadBlob !== "function") return;
  const { round, group, entry } = context;
  let result = entry.sectionResult;
  const year = String((Number($("#schoolYear")?.value) || new Date().getFullYear()) + 1);
  const base = `${year}_${group.targetGrade}학년_${group.semester}학기_${String(group.category).replace(/[\\/:*?"<>|]/g, "")}`;
  if (kind === "classMapTemplate") {
    const rows = [["현 학년", "현 반", "현 번호", "새 반", "새 번호"],
      ...(group.gradeStudents || group.students).map((student) => [group.grade, student.homeroom, student.number, "", ""])];
    return downloadBlob(createWorkbookBlob([{ name: "내년 반 배정", rows, widths: [10, 10, 10, 10, 10], freeze: "A2", orientation: "portrait" }]), `${year}_현${group.grade}학년_내년반배정표.xlsx`);
  }
  const settingsForUnits = classSectionsSettings();
  const hasClassUnit = group.courses.some((course) => classSectionsCourseModes(settingsForUnits, group)[course.key] === "class");
  // 학급 단위 과목만 있는 그룹은 이동 편성 결과가 없어도 내보낼 수 있다.
  if (!result && !hasClassUnit) return;
  if (!result) result = { blocks: [], sections: [], assign: {}, unassigned: [], draft: true, explain: { summary: "이동 수업 편성 없음(학급 단위 과목만)" } };
  const unitSheet = hasClassUnit ? classSectionsClassUnitSheet(group, entry, settingsForUnits) : null;
  const names = classSectionsStudentNames(round);
  const sectionById = new Map(result.sections.map((section) => [section.id, section]));
  if (kind === "blocks") {
    const settings = classSectionsSettings();
    const teacherName = new Map(classSectionsTeacherList(settings).map((teacher) => [teacher.id, teacher.name]));
    // 실제 이름이 없는 교사(5단계 교사 수로 만든 자리 이름)가 있으면 제목 칸에 함께 알린다(표 머리 위치는 그대로).
    const nameWarnings = typeof classSectionsTeacherNameWarnings === "function" ? classSectionsTeacherNameWarnings() : [];
    const rows = [[`${group.label} 블록표 (${result.draft ? "확정 전 시안" : `${round}차 확정 결과`})${nameWarnings.length ? ` · ${nameWarnings.join(" ")}` : ""}`], ["블록", "요일·교시", "강의실", "과목", "인원", "정원", "담당 교사", "교실"]];
    for (const block of result.blocks) for (const id of block.sectionIds) {
      const section = sectionById.get(id);
      rows.push([`${block.letter}블록`, classSectionsTimesText(block.times), section.roomName, section.courseName, section.size, section.capacity, teacherName.get(section.teacherId) || "",
        typeof classSectionsRoomLabel === "function" ? classSectionsRoomLabel(round, group, section.id) : ""]);
    }
    rows.push([], ["요약", result.explain?.summary || ""]);
    return downloadBlob(createWorkbookBlob([{ name: "블록표", rows, widths: [8, 16, 18, 22, 8, 8, 14, 14], merges: ["A1:H1"], freeze: "A3", orientation: "portrait" }, ...(unitSheet ? [unitSheet] : [])]), `${base}_블록표.xlsx`);
  }
  if (kind === "rosters") {
    const members = new Map(result.sections.map((section) => [section.id, []]));
    for (const [key, ids] of Object.entries(result.assign)) for (const id of ids) members.get(id)?.push(key);
    const ordered = result.sections.slice().sort((a, b) => a.blockLetter.localeCompare(b.blockLetter) || a.courseName.localeCompare(b.courseName, "ko") || (a.roomNo || 0) - (b.roomNo || 0) || a.ord - b.ord);
    const sheets = ordered.map((section) => {
      const list = (members.get(section.id) || []).sort((a, b) => a.localeCompare(b, "ko", { numeric: true }));
      return { name: section.roomName, orientation: "portrait", widths: [6, 16, 8, 8, 14], freeze: "A3",
        rows: [[`${section.roomName} (${section.courseName}) ${list.length}명`], ["번호", "현 학년-반-번호", "현 반", "현 번호", "성명"],
          ...list.map((key, index) => { const [, classroom, number] = key.split("-"); return [index + 1, key, Number(classroom) || classroom, Number(number) || number, names.get(key) || ""]; })] };
    });
    // '학급 단위 과목' 시트는 맨 뒤(분반 시트는 앞에 분반마다 하나). 내년 반을 알면 반별 학생 명렬 시트도 붙인다.
    const unitRosters = unitSheet ? classSectionsClassUnitRosterSheets(group, entry, settingsForUnits, names) : [];
    const retake = classSectionsRetakeRows(result, group.choice, names);
    const retakeSheet = retake ? [{ name: "재신청·미배정", orientation: "portrait", widths: [16, 10, 30, 28], freeze: "A3",
      rows: [[retake.note], retake.header, ...retake.rows] }] : [];
    const all = [...retakeSheet, ...sheets, ...(unitSheet ? [unitSheet] : []), ...unitRosters];
    return downloadBlob(createWorkbookBlob(all.length ? all : [{ name: "분반 없음", rows: [["이 그룹에는 이동 분반이 없습니다."]] }]), `${base}_분반명렬표.xlsx`);
  }
  if (kind === "neis") {
    const settings = classSectionsSettings();
    const courses = Object.fromEntries(group.courses.map((course) => {
      const department = classSectionsCourseConf(settings, "courseDepartments", group.grade)[course.key] || course.department;
      return [course.key, { family: classSectionsNeisFamily(course.area, department), credits: course.credits }];
    }));
    const effective = classSectionsEffectiveClassMap(group);
    const map = effective.map || {};
    const students = (group.gradeStudents || group.students).map((student) => ({ key: student.key, classroom: map[student.key]?.classroom || "", number: map[student.key]?.number || "", name: names.get(student.key) || "" }));
    const unitCourses = group.courses.filter((course) => classSectionsCourseModes(settings, group)[course.key] === "class");
    const classUnit = unitCourses.length ? { byClass: classSectionsClassUnitPlan(group, entry, settings).assign,
      courses: Object.fromEntries(unitCourses.map((course) => [course.key, { name: course.name, ...courses[course.key] }])) } : null;
    const { rows, warnings } = classSectionsNeisExport(result, { year, semester: group.semester, targetGrade: group.targetGrade, courses, students, classUnit });
    const retake = classSectionsRetakeRows(result, group.choice, names);
    // 같은 그룹에서 학생별 과목 수(이동 + 학급 단위)가 택n을 넘으면(이중 배정) 알린다.
    if (classUnit) {
      const perStudent = new Map();
      for (const row of rows.slice(2)) { const key = row[10] || ""; if (key) perStudent.set(key, (perStudent.get(key) || 0) + 1); }
      const over = [...perStudent.entries()].filter(([, count]) => count > group.choice);
      if (over.length) warnings.unshift(`오류: 한 그룹에서 택${group.choice}보다 많은 과목 행이 있는 학생 ${over.length}명(예: ${over.slice(0, 3).map(([key]) => key).join(", ")}) — 학급 단위로 바꾼 뒤 다시 계산하세요.`);
    }
    if (result.roomRenames?.length) warnings.push(`강의실 이름이 바뀐 분반 ${result.roomRenames.length}개(번호 없던 과목이 한 블록에 2개가 됨 등): ${result.roomRenames.map((item) => `${item.from} → ${item.to}`).join(", ")}. 이미 나이스에 올렸으면 바뀐 이름을 확인하세요.`);
    if (effective.basis === "same") warnings.push("진급 때 반이 그대로 올라감으로 설정해 반은 지금 반으로 넣고 번호는 비웠습니다(진급 때 번호를 다시 매길 수 있음). 내년 반 배정표를 올리면 반·번호를 채웁니다.");
    const sheets = [{ name: "수강학생 편성", rows, widths: [8, 6, 6, 18, 22, 18, 12, 6, 6, 10, 16], merges: ["A1:F1", "G1:J1"], freeze: "A3" },
      { name: "확인 필요", orientation: "portrait", widths: retake ? [16, 10, 30, 44] : [100], rows: [["확인 필요"],
        ...(retake ? [[retake.note], retake.header, ...retake.rows, [""]] : []), ...warnings.map((text) => [text]),
        ["개설강의실 번호: 어느 블록에서든 그 과목 분반이 2개 이상이면 모든 분반에 번호, 교사가 배정돼 있으면 같은 교사는 같은 번호(사용자 나이스 파일에서 추정)."]] }];
    classSectionsSetStatus([...(retake ? [retake.note] : []), ...warnings].join(" "));
    return downloadBlob(createWorkbookBlob(sheets), `${base}_나이스_수강학생편성.xlsx`);
  }
}

function initClassSections() {
  const panel = document.getElementById("workflowStep8Panel");
  if (!panel || panel.dataset.ready) return;
  panel.dataset.ready = "1";
  const content = document.getElementById("classSectionsContent");
  content.addEventListener("click", classSectionsHandleClick);
  content.addEventListener("change", classSectionsHandleChange);
  // '직접 조정' 접기 상태를 다시 그려도 지킨다(toggle은 거품이 없어 잡기 단계에서 받음).
  // 이 PC에서 연 적이 있으면 다음에도 펼쳐 둔다(보기 편의만, 작업 자료 아님).
  try { CLASS_SECTIONS_VIEW.manualOpen = localStorage.getItem(CLASS_SECTIONS_MANUAL_KEY) === "1"; } catch { /* 저장소를 못 쓰면 접힌 채로 */ }
  content.addEventListener("toggle", (event) => {
    if (event.target?.id !== "classSectionsManual") return;
    CLASS_SECTIONS_VIEW.manualOpen = event.target.open;
    try { localStorage.setItem(CLASS_SECTIONS_MANUAL_KEY, event.target.open ? "1" : "0"); } catch { /* 보기 편의만 */ }
  }, true);
  document.getElementById("classSectionsTeachersOpen")?.addEventListener("click", () => {
    renderClassSectionsTeachers();
    document.getElementById("classSectionsTeacherDialog")?.showModal();
  });
  const dialog = document.getElementById("classSectionsTeacherDialog");
  dialog?.addEventListener("click", classSectionsHandleTeacherEvent);
  dialog?.addEventListener("change", classSectionsHandleTeacherEvent);
  dialog?.addEventListener("close", () => renderClassSections());
  // 다른 단계(5단계 등)의 상태 문구가 6단계에 남지 않게 들어올 때 지운다.
  document.getElementById("workflowSteps")?.addEventListener("click", (event) => {
    if (!event.target.closest?.('[data-workflow-step="8"]')) return;
    const line = document.getElementById("status");
    if (line) line.textContent = "";
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initClassSections);
  else initClassSections();
}
