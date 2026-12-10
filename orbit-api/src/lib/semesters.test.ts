import assert from "node:assert/strict";
import {
  listSemesters,
  parseSemesterCode,
  semesterForDate,
  semesterOf,
} from "./semesters";

assert.deepEqual(semesterOf(2023, 2), {
  code: "2023-2",
  year: 2023,
  half: 2,
  start: "2023-07-01",
  end: "2023-12-31",
});

assert.equal(semesterForDate(new Date(2024, 5, 30)).code, "2024-1");
assert.equal(semesterForDate(new Date(2024, 6, 1)).code, "2024-2");

const dec2026 = new Date(2026, 11, 10);
const all = listSemesters(dec2026);
assert.equal(all.length, 14);
assert.equal(all[0].code, "2020-1");
assert.equal(all[all.length - 1].code, "2026-2");

const mar2026 = listSemesters(new Date(2026, 2, 1));
assert.equal(mar2026[mar2026.length - 1].code, "2026-1");

assert.equal(parseSemesterCode("2021-1", dec2026)?.start, "2021-01-01");
assert.equal(parseSemesterCode(" 2021-2 ", dec2026)?.end, "2021-12-31");
assert.equal(parseSemesterCode("2019-2", dec2026), null);
assert.equal(parseSemesterCode("2027-1", dec2026), null);
assert.equal(parseSemesterCode("2021-3", dec2026), null);
assert.equal(parseSemesterCode(undefined, dec2026), null);

console.log("semesters tests OK");
