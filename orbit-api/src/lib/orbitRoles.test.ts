import assert from "node:assert/strict";
import { isLiteTeachingRole } from "./orbitRoles";

for (const role of [
  "LITE",
  " lite ",
  "LIDER DE INNOVACION Y TRANSFORMACION EDUCATIVA",
  "LIDER DE INNOVACION Y TRANSFORMACION EDU . ESP. ALTA GERENCIA",
  "LIDER • ESPECIALIZACION DE ANALITICA DE DATOS",
  "LÍDER DE INNOVACIÓN Y TRANSFORMACIÓN EDUCATIVA",
]) {
  assert.equal(isLiteTeachingRole(role), true, role);
}
for (const role of [
  "DOCENTE",
  "LIDER DE SERVICIO",
  "LIDER AUDIOVISUAL",
  "LIDER DE CONTENIDOS ACADEMICOS",
  "COORDINADOR DE OPERACIÓN ACADEMICA",
  "",
  null,
]) {
  assert.equal(isLiteTeachingRole(role), false, String(role));
}
console.log("orbitRoles tests OK");
