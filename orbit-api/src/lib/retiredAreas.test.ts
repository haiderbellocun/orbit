import assert from "node:assert/strict";
import {
  getRetiredAreaIds,
  hiddenAreaIdsFor,
  canViewPlantaHistory,
  isAreaHiddenFor,
  isOrbitDev,
  wantsRetiredAreas,
} from "./retiredAreas";

assert.equal(wantsRetiredAreas("1"), true);
assert.equal(wantsRetiredAreas("true"), true);
assert.equal(wantsRetiredAreas(undefined), false);
assert.equal(wantsRetiredAreas("0"), false);

delete process.env.ORBIT_RETIRED_AREA_IDS;
delete process.env.ORBIT_DEV_EMAILS;
delete process.env.ORBIT_PLANTA_HISTORY_EMAILS;

// Por defecto: Proyección Social (6) y Prácticas / Desarrollo Profesional (7).
assert.deepEqual(getRetiredAreaIds(), [6, 7]);

// Devs: vista actual por defecto; histórica solo si la piden.
for (const dev of [
  "camilo_quintero@cun.edu.co",
  "JOHAN_DAZASAR@cun.edu.co",
  " zuany_acuna@cun.edu.co ",
  "jose_camachoc@cun.edu.co",
]) {
  assert.equal(isOrbitDev(dev), true, dev);
  assert.deepEqual(hiddenAreaIdsFor(dev), [6, 7]);
  assert.deepEqual(hiddenAreaIdsFor(dev, { includeRetired: true }), []);
  assert.equal(isAreaHiddenFor(dev, 6), false);
}

// Allowlist histórica (Iron, Raúl, analistas): no son devs, pero ven lo retirado.
for (const viewer of [
  "iron_fuentes@cun.edu.co",
  "raul_valencia@cun.edu.co",
  "SARA_MURILLOFO@cun.edu.co",
  "lorena_gomez@cun.edu.co",
  "maria_ballen@cun.edu.co",
  "cindy_russi@cun.edu.co",
]) {
  assert.equal(isOrbitDev(viewer), false, viewer);
  assert.equal(canViewPlantaHistory(viewer), true, viewer);
  assert.deepEqual(hiddenAreaIdsFor(viewer), [6, 7]);
  assert.deepEqual(hiddenAreaIdsFor(viewer, { includeRetired: true }), []);
  assert.equal(isAreaHiddenFor(viewer, 6), false);
}
assert.equal(canViewPlantaHistory("camilo_quintero@cun.edu.co"), true);

// El resto no ve las áreas retiradas, ni pidiendo la vista histórica.
const other = "leidy_bernal@cun.edu.co";
assert.equal(canViewPlantaHistory(other), false);
assert.deepEqual(hiddenAreaIdsFor(other), [6, 7]);
assert.deepEqual(hiddenAreaIdsFor(other, { includeRetired: true }), [6, 7]);
assert.equal(isAreaHiddenFor(other, 6), true);
assert.equal(isAreaHiddenFor(other, 7), true);
assert.equal(isAreaHiddenFor(other, 1), false);
assert.equal(isAreaHiddenFor(other, null), false);
assert.equal(isAreaHiddenFor(null, 7), true);
assert.equal(canViewPlantaHistory(null), false);

// Overrides por entorno.
process.env.ORBIT_RETIRED_AREA_IDS = "none";
assert.deepEqual(hiddenAreaIdsFor(other), []);
process.env.ORBIT_RETIRED_AREA_IDS = "3; 5";
assert.deepEqual(getRetiredAreaIds(), [3, 5]);
process.env.ORBIT_DEV_EMAILS = "otro@cun.edu.co";
assert.equal(isOrbitDev("camilo_quintero@cun.edu.co"), false);
assert.equal(isOrbitDev("otro@cun.edu.co"), true);
process.env.ORBIT_PLANTA_HISTORY_EMAILS = "nueva@cun.edu.co";
assert.equal(canViewPlantaHistory("nueva@cun.edu.co"), true);
assert.equal(canViewPlantaHistory("iron_fuentes@cun.edu.co"), false);

delete process.env.ORBIT_RETIRED_AREA_IDS;
delete process.env.ORBIT_DEV_EMAILS;
delete process.env.ORBIT_PLANTA_HISTORY_EMAILS;

console.log("retiredAreas tests passed");
