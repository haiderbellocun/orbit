/**
 * Sincroniza core.person (docentes) con "Base Consolidada Entrega FC.xlsx".
 * Usa el mismo lector y criterios que audit-docentes-vs-base-consolidada.mjs.
 *
 * Grupos de cambios (decididos con Operaciones, dic-2026):
 *   1. Completar vacíos: edu_email, email, sede (campus), regional, ciudad.
 *      Nunca sobrescribe un valor existente.
 *   2. Contratos: si (tipo, inicio, fin, jornada, modalidad) del Excel difiere,
 *      reasigna contract_type_id a uno existente con esos valores o lo crea
 *      (no modifica contract_type compartidos).
 *   3. LITE (manager_id por CEDU), estado (is_active por la columna Q
 *      "Revision Datos": "Ok" = activo), escuela y nombre.
 *      La jornada del contrato sale de "Horas Contrato" (42 / 21), que es la
 *      que usa Balance carga para las horas de contrato.
 *   4. Crea los docentes del Excel que no existen en core.person.
 *
 * Avisa de los docentes que pasan a inactivo y tienen carga en periodos
 * vigentes: Carga académica y Balance carga solo muestran activos, así que esa
 * carga dejaría de verse (hay que reasignarla).
 *
 * El Excel es la base de docentes: todo DOCENTE (role_id 2) activo en DB que no
 * está en "Base Docente" se inactiva (dic-2026), salvo Investigación CUN, que
 * no viene en la Base Docente (su carga se ve en la pestaña Investigación). Los LITEs los maneja
 * sync-lites-from-base-consolidada.mjs con "Base Lite". Correos que ya usa otra persona o con formato inválido se
 * omiten y se reportan.
 *
 * Uso (desde orbit-api):
 *   node scripts/sync-docentes-from-base-consolidada.mjs           # dry-run
 *   node scripts/sync-docentes-from-base-consolidada.mjs --apply   # escribe (1 transacción)
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createPool, readExcel, norm, normKey, email as normEmail, str } from "./audit-docentes-vs-base-consolidada.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPLY = process.argv.includes("--apply");
const today = new Date().toISOString().slice(0, 10);
const OUT_DIR = path.resolve(__dirname, `../../outputs/docentes-vs-base-consolidada-${today}`);

const ROLE_DOCENTE = 2;
const HIERARCHY_DOCENTE = 5;
const AREA_OPERACION_ACADEMICA = 1;
const AREA_ESPECIALIZACIONES = 9;
const VALID_CONTRACT = new Set(["F", "I", "L"]);
const VALID_EMAIL = /^[a-z0-9._-]+@cun\.edu\.co$/;

const isDocente = (p) => String(p.role_id) === String(ROLE_DOCENTE) || /DOCENTE/i.test(p.role_eval ?? "");

async function loadDb(client) {
  const q = async (sql) => (await client.query(sql)).rows;
  const persons = await q(`
    SELECT p.id, regexp_replace(COALESCE(p.document,''),'\\D','','g') AS doc, p.full_name,
           LOWER(NULLIF(TRIM(p.email),'')) AS email, LOWER(NULLIF(TRIM(p.edu_email),'')) AS edu_email,
           p.is_active, p.role_id, p.role_eval, p.manager_id, p.school_id, p.program_id,
           p.campus_id, p.region_id, p.city_id, p.contract_type_id,
           ct.name AS ct_name, ct.start_date::text AS ct_start, ct.end_date::text AS ct_end,
           ct.work_schedule, ct.modality,
           s.name AS school_name, a.name AS area_name
      FROM core.person p
      LEFT JOIN core.contract_type ct ON ct.id = p.contract_type_id
      LEFT JOIN core.school s ON s.id = p.school_id
      LEFT JOIN core.area a ON a.id = COALESCE(p.area_id, s.area_id)`);
  const catalog = async (table) => {
    const m = new Map();
    for (const r of await q(`SELECT id, name FROM core.${table}`)) m.set(normKey(r.name), r.id);
    return m;
  };
  const programs = await q(`SELECT id, name, school_id FROM core.program`);
  const byDoc = new Map();
  for (const p of persons) if (p.doc && !byDoc.has(p.doc)) byDoc.set(p.doc, p);
  const emailOwner = new Map();
  for (const p of persons) for (const e of [p.email, p.edu_email]) if (e && !emailOwner.has(e)) emailOwner.set(e, p.id);
  return {
    persons,
    byDoc,
    emailOwner,
    schools: await catalog("school"),
    campus: await catalog("campus"),
    regions: await catalog("region"),
    cities: await catalog("city"),
    programs,
  };
}

function findProgram(db, schoolId, centroCosto) {
  const key = normKey(centroCosto);
  if (!key) return null;
  const inSchool = db.programs.filter((p) => String(p.school_id) === String(schoolId));
  const hit = inSchool.find((p) => normKey(p.name) === key) ?? inSchool.find((p) => normKey(p.name).includes(key) || key.includes(normKey(p.name)));
  return hit?.id ?? null;
}

function main_plan(excel, db) {
  const updates = []; // { person_id, cedula, nombre, set: {col: val}, contract: tuple|null, cambios: [...] }
  const creates = [];
  const skipped = [];
  /** Correos asignados en este mismo plan, para no repetir uno entre dos personas. */
  const claimed = new Map();
  const emailUsable = (e, personId) => {
    if (!e || !VALID_EMAIL.test(e)) return false;
    const owner = db.emailOwner.get(e) ?? claimed.get(e);
    return owner == null || String(owner) === String(personId ?? "");
  };

  for (const x of excel.byDoc.values()) {
    const p = db.byDoc.get(x.cedula);
    const managerId = x.lite_cc ? db.byDoc.get(x.lite_cc)?.id ?? null : null;
    if (x.lite_cc && !managerId) skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `LITE ${x.lite_cc} ${x.lite_nombre} no existe en DB` });
    const schoolId = x.escuela ? db.schools.get(normKey(x.escuela)) ?? null : null;
    const campusId = x.sede ? db.campus.get(normKey(x.sede)) ?? null : null;
    const regionId = x.regional ? db.regions.get(normKey(x.regional)) ?? null : null;
    const cityId = x.ciudad ? db.cities.get(normKey(x.ciudad)) ?? null : null;
    const correo = normEmail(x.correo);

    if (!p) {
      const ok = emailUsable(correo, null);
      if (correo && !ok) skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `correo ${correo} inválido o ya usado por otra persona; se crea sin correo` });
      if (ok) claimed.set(correo, `new:${x.cedula}`);
      creates.push({
        cedula: x.cedula,
        nombre: x.nombre,
        row: {
          document: x.cedula, type_document: "CC", full_name: x.nombre,
          email: ok ? correo : null, edu_email: ok ? correo : null,
          role_id: ROLE_DOCENTE, role_eval: "DOCENTE", hierarchy_id: HIERARCHY_DOCENTE,
          area_id: normKey(x.escuela) === "ESPECIALIZACIONES" ? AREA_ESPECIALIZACIONES : AREA_OPERACION_ACADEMICA,
          school_id: schoolId, program_id: findProgram(db, schoolId, x.centro_costo),
          campus_id: campusId, region_id: regionId, city_id: cityId,
          manager_id: managerId, is_active: x.activo,
        },
        contract: VALID_CONTRACT.has(x.tipo_contrato) && x.jornada
          ? [x.tipo_contrato, x.fecha_inicio || null, x.fecha_fin || null, x.jornada, x.modalidad || null]
          : null,
      });
      continue;
    }

    const set = {};
    const cambios = [];
    const change = (col, val, campo, antes, despues) => { set[col] = val; cambios.push(`${campo}: "${antes ?? ""}" → "${despues ?? ""}"`); };

    // 1. Completar vacíos
    if (!p.edu_email && correo) {
      if (emailUsable(correo, p.id)) { change("edu_email", correo, "edu_email", "", correo); claimed.set(correo, p.id); }
      else skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `edu_email ${correo} inválido o ya usado por otra persona` });
    }
    if (!p.email && correo) {
      if (emailUsable(correo, p.id)) { change("email", correo, "email", "", correo); claimed.set(correo, p.id); }
      else skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `email ${correo} inválido o ya usado por otra persona` });
    }
    if (p.campus_id == null && campusId) change("campus_id", campusId, "sede", "", x.sede);
    if (p.region_id == null && regionId) change("region_id", regionId, "regional", "", x.regional);
    if (p.city_id == null && cityId) change("city_id", cityId, "ciudad", "", x.ciudad);
    if (x.sede && !campusId) skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `sede "${x.sede}" no existe en catálogo` });
    if (x.ciudad && !cityId && p.city_id == null) skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `ciudad "${x.ciudad}" no existe en catálogo` });

    // 2. Contrato
    let contract = null;
    const cur = [p.ct_name, p.ct_start, p.ct_end, p.work_schedule, p.modality];
    const tipo = VALID_CONTRACT.has(x.tipo_contrato) ? x.tipo_contrato : p.ct_name;
    const target = [
      tipo,
      x.fecha_inicio || p.ct_start,
      tipo === "I" ? x.fecha_fin || null : x.fecha_fin || p.ct_end,
      x.jornada || p.work_schedule,
      x.modalidad || p.modality,
    ];
    if (target[0] && target[3] && target.some((v, i) => norm(v) !== norm(cur[i]))) {
      contract = target;
      cambios.push(`contrato: ${cur.map((v) => v ?? "∅").join(" / ")} → ${target.map((v) => v ?? "∅").join(" / ")}`);
    }

    // 3. LITE, estado, escuela, nombre
    if (managerId && String(managerId) === String(p.id)) {
      skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: "CEDU del Excel es el mismo docente; se conserva el LITE actual" });
    } else if (managerId && String(managerId) !== String(p.manager_id ?? "")) change("manager_id", managerId, "lite", p.manager_id, `${x.lite_cc} ${x.lite_nombre}`);
    if (isDocente(p) && p.is_active !== x.activo) change("is_active", x.activo, "activo", p.is_active, x.activo);
    if (!isDocente(p) && p.is_active !== x.activo) skipped.push({ cedula: x.cedula, nombre: x.nombre, motivo: `rol no docente en DB (${p.role_id}); no se cambia el estado` });
    if (schoolId && String(schoolId) !== String(p.school_id ?? "")) {
      change("school_id", schoolId, "escuela", p.school_id, x.escuela);
      const prog = findProgram(db, schoolId, x.centro_costo);
      if (prog) change("program_id", prog, "programa", p.program_id, x.centro_costo);
      if (normKey(x.escuela) === "ESPECIALIZACIONES") set.area_id = AREA_ESPECIALIZACIONES;
      else if (normKey(x.escuela) !== "INVESTIGACIONCUN") set.area_id = AREA_OPERACION_ACADEMICA;
    }
    if (norm(x.nombre) !== norm(p.full_name)) change("full_name", x.nombre, "nombre", p.full_name, x.nombre);

    if (cambios.length) updates.push({ person_id: p.id, cedula: x.cedula, nombre: x.nombre, set, contract, cambios });
  }
  // Docentes activos en DB que no están en el Excel → inactivos.
  for (const p of db.persons) {
    if (String(p.role_id) !== String(ROLE_DOCENTE) || p.is_active === false) continue;
    if (p.doc && excel.byDoc.has(p.doc)) continue;
    if (/INVESTIGA/.test(`${norm(p.school_name)} ${norm(p.area_name)}`)) continue;
    updates.push({
      person_id: p.id,
      cedula: p.doc,
      nombre: p.full_name,
      set: { is_active: false },
      contract: null,
      cambios: [`activo: "${p.is_active ?? true}" → "false" (no está en el Excel${p.doc ? "" : ", sin cédula"})`],
      fuera_del_excel: true,
    });
  }
  return { updates, creates, skipped };
}

/** Carga en periodos vigentes (misma regla que src/sql/currentPeriods.ts). */
async function currentLoadByPerson(client, personIds) {
  if (!personIds.length) return new Map();
  const { rows } = await client.query(
    `SELECT al.person_id, COUNT(*)::int AS asignaciones,
            string_agg(DISTINCT al.period_code, ', ' ORDER BY al.period_code) AS periodos
       FROM academic_workload.academic_load al
      WHERE al.person_id = ANY($1::bigint[])
        AND al.period_code NOT IN (
          SELECT x.period_code
            FROM academic_workload.academic_load x
            JOIN academic_workload.class_group cg
              ON cg.subject_code = x.subject_code AND cg.group_code = x.group_code
           WHERE x.period_code IS NOT NULL
           GROUP BY x.period_code
          HAVING MAX(cg.end_date) < CURRENT_DATE - 15)
      GROUP BY al.person_id`,
    [personIds]
  );
  return new Map(rows.map((r) => [String(r.person_id), r]));
}

async function contractId(client, tuple, created) {
  const found = await client.query(
    `SELECT id FROM core.contract_type
      WHERE name = $1 AND start_date IS NOT DISTINCT FROM $2::date AND end_date IS NOT DISTINCT FROM $3::date
        AND work_schedule IS NOT DISTINCT FROM $4 AND modality IS NOT DISTINCT FROM $5
      ORDER BY id LIMIT 1`,
    tuple
  );
  if (found.rowCount) return found.rows[0].id;
  const ins = await client.query(
    `INSERT INTO core.contract_type (code, name, start_date, end_date, work_schedule, modality, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
    [`CT-${crypto.randomUUID()}`, ...tuple]
  );
  created.push(ins.rows[0].id);
  return ins.rows[0].id;
}

/** Lee el Excel y calcula los cambios contra la BD. No escribe. */
export async function planDocentes(client, excelPath) {
  const excel = readExcel(excelPath);
  const db = await loadDb(client);
  const plan = main_plan(excel, db);
  const deactivated = plan.updates.filter((u) => u.set.is_active === false);
  const loads = await currentLoadByPerson(client, deactivated.map((u) => u.person_id));
  plan.inactivos_con_carga = deactivated
    .filter((u) => loads.has(String(u.person_id)))
    .map((u) => ({ cedula: u.cedula, nombre: u.nombre, ...loads.get(String(u.person_id)) }));
  plan.problemas_excel = excel.problems;
  plan.activos_db = db.persons.filter((p) => String(p.role_id) === String(ROLE_DOCENTE) && p.is_active !== false).length;

  const count = (re) => plan.updates.filter((u) => u.cambios.some((c) => re.test(c))).length;
  const resumen = {
    docentes_a_actualizar: plan.updates.length,
    "  edu_email (vacío)": count(/^edu_email/),
    "  email (vacío)": count(/^email/),
    "  sede (vacía)": count(/^sede/),
    "  regional (vacía)": count(/^regional/),
    "  ciudad (vacía)": count(/^ciudad/),
    "  contrato": count(/^contrato/),
    "  lite": count(/^lite/),
    "  activo": count(/^activo/),
    "    de ellos, inactivados por no estar en el Excel": plan.updates.filter((u) => u.fuera_del_excel).length,
    "  escuela": count(/^escuela/),
    "  nombre": count(/^nombre/),
    docentes_a_crear: plan.creates.length,
    "  activos": plan.creates.filter((c) => c.row.is_active).length,
    "  sin correo": plan.creates.filter((c) => !c.row.edu_email).length,
    omitidos_o_avisos: plan.skipped.length,
    "pasan a inactivo CON carga vigente": plan.inactivos_con_carga.length,
    problemas_excel: excel.problems.length,
  };
  return { resumen, ...plan };
}

/** Escribe el plan. Quien llama abre y cierra la transacción. */
export async function applyDocentes(client, plan) {
  const contractsCreated = [];
  for (const u of plan.updates) {
    const set = { ...u.set };
    if (u.contract) set.contract_type_id = await contractId(client, u.contract, contractsCreated);
    const cols = Object.keys(set);
    if (!cols.length) continue;
    await client.query(
      `UPDATE core.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`,
      [u.person_id, ...cols.map((c) => set[c])]
    );
  }
  const createdIds = [];
  for (const c of plan.creates) {
    const row = { ...c.row };
    if (c.contract) row.contract_type_id = await contractId(client, c.contract, contractsCreated);
    const cols = Object.keys(row);
    const ins = await client.query(
      `INSERT INTO core.person (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})
       ON CONFLICT (document) DO NOTHING RETURNING id`,
      cols.map((k) => row[k])
    );
    if (ins.rowCount) createdIds.push({ id: ins.rows[0].id, cedula: c.cedula });
  }
  return { updated: plan.updates.length, created: createdIds.length, contract_types_created: contractsCreated.length, createdIds };
}

async function main() {
  const pool = createPool({ readOnly: !APPLY });
  const client = await pool.connect();
  try {
    const plan = await planDocentes(client);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const out = path.join(OUT_DIR, `sync-plan${APPLY ? "-applied" : ""}.json`);
    fs.writeFileSync(out, JSON.stringify(plan, null, 2));
    console.table({ modo: APPLY ? "APPLY" : "DRY-RUN", ...plan.resumen });
    if (plan.inactivos_con_carga.length) {
      console.log("\nPasan a inactivo y tienen carga vigente (dejaría de verse en Balance carga):");
      console.table(plan.inactivos_con_carga.slice(0, 40));
    }
    if (!APPLY) {
      console.log(`\nDry-run. Plan: ${out}`);
      return;
    }

    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    const result = await applyDocentes(client, plan);
    await client.query("COMMIT");
    fs.writeFileSync(path.join(OUT_DIR, "sync-result.json"), JSON.stringify(result, null, 2));
    console.log(result.updated, "actualizados ·", result.created, "creados ·", result.contract_types_created, "contract_type nuevos");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
