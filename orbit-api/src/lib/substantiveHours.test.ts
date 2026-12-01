import assert from "node:assert/strict";
import {
  DEFAULT_CLASS_PREPARATION_HOURS,
  assignmentLoadHours,
  countsInWeeklyLoad,
  defaultPreparationHours,
  sqlCountsInWeeklyLoad,
  isNearEnrollmentThreshold,
  isSpecializationAssignment,
  specializationEnrollmentFactor,
  specializationRealCredits,
  sqlAssignmentLoadHours,
  sqlIsSpecialization,
} from "./substantiveHours";
import {
  findHoursBalanceIssues,
  findSpecializationScheduleIssues,
  isMonday,
} from "./academicLoadValidation";

function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok: ${name}`);
  } catch (e) {
    console.error(`fail: ${name}`);
    throw e;
  }
}

/* Informe técnico de Especializaciones — Anexo A y §6.3 */

test("créditos reales: tramos de 50 inscritos (2 créditos)", () => {
  assert.equal(specializationRealCredits(2, 50), 2);
  assert.equal(specializationRealCredits(2, 51), 4);
  assert.equal(specializationRealCredits(2, 100), 4);
  assert.equal(specializationRealCredits(2, 101), 6);
  assert.equal(specializationRealCredits(2, 0), 0);
  assert.equal(specializationRealCredits(2, null), 0);
});

test("créditos reales: 3 créditos", () => {
  assert.equal(specializationRealCredits(3, 50), 3);
  assert.equal(specializationRealCredits(3, 51), 6);
  assert.equal(specializationRealCredits(3, 120), 9);
});

test("factor de matrícula", () => {
  assert.equal(specializationEnrollmentFactor(1), 1);
  assert.equal(specializationEnrollmentFactor(50), 1);
  assert.equal(specializationEnrollmentFactor(51), 2);
  assert.equal(specializationEnrollmentFactor(150), 3);
  assert.equal(specializationEnrollmentFactor(151), 4);
});

test("assignmentLoadHours: especialización ignora la modalidad", () => {
  assert.equal(assignmentLoadHours({ isSpecialization: true, isVirtual: true, enrolled: 59, credits: 2 }), 4);
  assert.equal(assignmentLoadHours({ isSpecialization: true, isVirtual: false, enrolled: 34, credits: 3 }), 3);
  // Pregrado sin cambios
  assert.equal(assignmentLoadHours({ isVirtual: true, enrolled: 50, credits: 3 }), 2);
  assert.equal(assignmentLoadHours({ isVirtual: false, enrolled: 80, credits: 3 }), 3);
});

test("detección de nivel especialización", () => {
  assert.equal(isSpecializationAssignment({ periodCode: "26ES5" }), true);
  assert.equal(isSpecializationAssignment({ periodCode: "26ET3" }), true);
  assert.equal(isSpecializationAssignment({ periodCode: "26P05", programName: "INGENIERIA DE SISTEMAS" }), false);
  assert.equal(isSpecializationAssignment({ periodCode: "26V05" }), false);
  assert.equal(
    isSpecializationAssignment({ periodCode: "X", programName: "OPCIONES DE GRADO ESPECIALIZACIONES" }),
    true
  );
  assert.equal(
    isSpecializationAssignment({ programName: "ESPECIALIZACIÓN EN ALTA GERENCIA" }),
    true
  );
});

test("SQL de especialización incluido en el cálculo de horas", () => {
  assert.match(sqlIsSpecialization("al"), /\^\[0-9\]\{2\}E/);
  assert.match(sqlAssignmentLoadHours("al", "s", "cg"), /CEIL\(/);
});

test("umbral de matrícula: recién pasó un tramo (51–52, 101–102…)", () => {
  for (const n of [51, 52, 101, 102, 151]) assert.equal(isNearEnrollmentThreshold(n), true, String(n));
  // 100 exactos (cupo típico) y valores lejos del salto no alertan
  for (const n of [0, 2, 10, 48, 49, 50, 53, 75, 98, 100, 103]) assert.equal(isNearEnrollmentThreshold(n), false, String(n));
});

test("carga semanal: en especialización solo cuentan los bloques vigentes", () => {
  const today = "2026-12-01";
  // Bloque terminado, vigente y futuro del mismo periodo
  assert.equal(countsInWeeklyLoad({ isSpecialization: true, startDate: "2026-09-28", endDate: "2026-11-22" }, today), false);
  assert.equal(countsInWeeklyLoad({ isSpecialization: true, startDate: "2026-11-23", endDate: "2027-01-17" }, today), true);
  assert.equal(countsInWeeklyLoad({ isSpecialization: true, startDate: "2027-01-25", endDate: "2027-04-04" }, today), false);
  // Sin fechas o pregrado: siempre cuenta
  assert.equal(countsInWeeklyLoad({ isSpecialization: true, startDate: null, endDate: null }, today), true);
  assert.equal(countsInWeeklyLoad({ isSpecialization: false, startDate: "2026-09-28", endDate: "2026-11-22" }, today), true);
  assert.match(sqlCountsInWeeklyLoad("al", "cg"), /CURRENT_DATE BETWEEN cg\.start_date AND cg\.end_date/);
});

test("preparación por defecto: 2 h por ACA de especialización", () => {
  assert.equal(defaultPreparationHours({ specializationAcaCount: 0, hasUndergradAca: true }), DEFAULT_CLASS_PREPARATION_HOURS);
  assert.equal(defaultPreparationHours({ specializationAcaCount: 0, hasUndergradAca: false }), 2);
  assert.equal(defaultPreparationHours({ specializationAcaCount: 4, hasUndergradAca: false }), 8);
  assert.equal(defaultPreparationHours({ specializationAcaCount: 3, hasUndergradAca: true }), 8);
});

test("balance de import: preparación por ACA si no está registrada", () => {
  const base = {
    personId: 1, document: "1", periodCode: "26ES5", groupCode: "55ES1", enrolledQuantity: null,
    capacity: null, startDate: null, endDate: null, startMinutes: null, endMinutes: null, block: null,
    isSpecialization: true, subjectHours: 0,
  };
  // 4 ACA × 9 créditos reales = 36 h + 8 h preparación = 44 > 42 → sobrecarga
  const rows = [0, 1, 2, 3].map((i) => ({ ...base, index: i, subjectCode: `S${i}`, loadHours: 9 }));
  const ctx = (registered: boolean) =>
    new Map([[1, { personId: 1, preparationHours: 2, preparationRegistered: registered, substantiveAssigned: 0, workSchedule: "DOCENTES TIEMPO COMPLETO" }]]);
  assert.equal(findHoursBalanceIssues(rows, ctx(false)).filter((x) => x.code === "hours_overload").length, 1);
  // Con preparación registrada (2 h) se respeta: 36 + 2 = 38 → sin sobrecarga
  assert.equal(findHoursBalanceIssues(rows, ctx(true)).filter((x) => x.code === "hours_overload").length, 0);
});

test("validaciones de horario de especialización", () => {
  assert.equal(isMonday("LUNES"), true);
  assert.equal(isMonday("Martes"), false);
  const base = {
    index: 0, personId: 1, document: "1", periodCode: "26ES5", subjectCode: "ESP56", groupCode: "55ES2",
    subjectHours: 0, enrolledQuantity: 30, capacity: 100, startDate: null, endDate: null, block: null,
    isSpecialization: true,
  };
  const ok = findSpecializationScheduleIssues([
    { ...base, credits: 3, dayOfWeek: "Martes", startMinutes: 18 * 60, endMinutes: 18 * 60 + 135 },
  ]);
  assert.equal(ok.length, 0);
  const bad = findSpecializationScheduleIssues([
    { ...base, credits: 2, dayOfWeek: "Lunes", startMinutes: 18 * 60, endMinutes: 20 * 60 },
  ]);
  assert.deepEqual(bad.map((x) => x.code).sort(), ["encounter_duration", "monday_schedule"]);
  // Sin día ni hora (datos actuales): no hay alertas
  assert.equal(
    findSpecializationScheduleIssues([{ ...base, credits: 2, dayOfWeek: null, startMinutes: null, endMinutes: null }]).length,
    0
  );
  // Pregrado no se evalúa
  assert.equal(
    findSpecializationScheduleIssues([{ ...base, isSpecialization: false, credits: 2, dayOfWeek: "Lunes", startMinutes: 0, endMinutes: 60 }]).length,
    0
  );
});
