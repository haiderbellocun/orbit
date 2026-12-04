import assert from "node:assert/strict";
import {
  getRetiredAreaIds,
  hiddenAreaIdsFor,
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

// El resto no ve las áreas retiradas, ni pidiendo la vista histórica.
assert.equal(isOrbitDev("sara_murillofo@cun.edu.co"), false);
assert.deepEqual(hiddenAreaIdsFor("sara_murillofo@cun.edu.co"), [6, 7]);
assert.deepEqual(
  hiddenAreaIdsFor("sara_murillofo@cun.edu.co", { includeRetired: true }),
  [6, 7]
);
assert.equal(isAreaHiddenFor("sara_murillofo@cun.edu.co", 6), true);
assert.equal(isAreaHiddenFor("sara_murillofo@cun.edu.co", 7), true);
assert.equal(isAreaHiddenFor("sara_murillofo@cun.edu.co", 1), false);
assert.equal(isAreaHiddenFor("sara_murillofo@cun.edu.co", null), false);
assert.equal(isAreaHiddenFor(null, 7), true);

// Overrides por entorno.
process.env.ORBIT_RETIRED_AREA_IDS = "none";
assert.deepEqual(hiddenAreaIdsFor("sara_murillofo@cun.edu.co"), []);
process.env.ORBIT_RETIRED_AREA_IDS = "3; 5";
assert.deepEqual(getRetiredAreaIds(), [3, 5]);
process.env.ORBIT_DEV_EMAILS = "otro@cun.edu.co";
assert.equal(isOrbitDev("camilo_quintero@cun.edu.co"), false);
assert.equal(isOrbitDev("otro@cun.edu.co"), true);

delete process.env.ORBIT_RETIRED_AREA_IDS;
delete process.env.ORBIT_DEV_EMAILS;

console.log("retiredAreas tests passed");
