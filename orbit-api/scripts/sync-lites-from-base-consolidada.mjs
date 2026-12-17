/**
 * Sincroniza los LITEs con la hoja "Base Lite" de "Base Consolidada Entrega FC.xlsx":
 * programas y línea (person_program_assignments), estado, escuela y coordinador.
 * Los programas definen qué ve cada LITE en Carga académica (programIds).
 *
 * Reglas (decididas dic-2026):
 *   - Programas: la base es la fuente de verdad y REEMPLAZA los programas del
 *     LITE activo. Si un programa de la base no cruza con el catálogo, se
 *     conservan los programas actuales (solo se agregan los que sí cruzan) y se
 *     reporta.
 *   - Línea académica: Orbit guarda una por LITE → la del programa 1. Los LITEs
 *     con líneas distintas entre programas se reportan.
 *   - Estado: columna ACTIVO ("Activo" / "Inactivo"; vacío = sin cambio). Solo
 *     se cambia en personas con rol LITE / LIDER.
 *   - Rol: quien la base trata como LITE y en Orbit es DOCENTE pasa a LITE si
 *     está activo en la base.
 *   - Coordinador (manager_id) por "CC COORDINADOR" y escuela por "ESCUELA",
 *     cuando existen en Orbit.
 *   - El Excel es la base de LITEs: todo LITE (rol "LITE") activo en Orbit que
 *     no está en "Base Lite" se inactiva.
 *   - Crea los LITEs ACTIVOS de la base que no existen en Orbit (dic-2026). Los
 *     inactivos que no existen y los programas sin cruce solo se reportan.
 *
 * Uso (desde orbit-api):
 *   node scripts/sync-lites-from-base-consolidada.mjs            # dry-run
 *   node scripts/sync-lites-from-base-consolidada.mjs --apply    # escribe (1 transacción)
 *   (opcional) --excel "../otro.xlsx"
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import XLSX from "xlsx";
import { createPool, DEFAULT_EXCEL, digits, norm, normKey, str } from "./audit-docentes-vs-base-consolidada.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPLY = process.argv.includes("--apply");
const today = new Date().toISOString().slice(0, 10);
const OUT_DIR = path.resolve(__dirname, `../../outputs/lites-vs-base-consolidada-${today}`);

const ROLE_DOCENTE = 2;
const HIERARCHY_LITE = 4;
const AREA_OPERACION_ACADEMICA = 1;
const AREA_ESPECIALIZACIONES = 9;
const VALID_EMAIL = /^[a-z0-9._-]+@cun\.edu\.co$/;

/** Columnas de "Base Lite" por posición (los encabezados LINEA se repiten). */
const COL = {
  escuela: 0,
  coordCc: 1,
  coordNombre: 2,
  documento: 3,
  nombre: 4,
  correo: 5,
  programas: [
    [6, 7],
    [8, 9],
    [10, 11],
  ],
  activo: 12,
};

const clean = (v) => str(v).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
const isLiteLike = (p) => /^(LITE|LIDER)\b/.test(norm(p.role));

/** Palabras que no distinguen un programa de otro al cruzar por nombre. */
const STOP = new Set(["ESPECIALIZACION", "EN", "DE", "DEL", "LA", "LAS", "LOS", "EL", "Y", "E", "PARA"]);
const tokens = (name) => new Set(norm(name).replace(/[^A-Z0-9 ]/g, " ").split(" ").filter((t) => t && !STOP.has(t)));

/**
 * Programa por nombre: exacto (sin tildes/espacios) o, si no, el único con las
 * mismas palabras significativas ("ESPECIALIZACION EN IA" no cruza con nada
 * distinto a un programa cuyas palabras sean exactamente {IA}).
 */
function matchProgram(programs, name) {
  const key = normKey(name);
  const exact = programs.find((p) => normKey(p.name) === key);
  if (exact) return exact;
  const want = tokens(name);
  if (!want.size) return null;
  const same = programs.filter((p) => {
    const t = tokens(p.name);
    return t.size === want.size && [...want].every((w) => t.has(w));
  });
  return same.length === 1 ? same[0] : null;
}

function readBaseLite(excelPath) {
  if (!fs.existsSync(excelPath)) throw new Error(`No existe el Excel: ${excelPath}`);
  const wb = XLSX.readFile(excelPath);
  const sheet = wb.Sheets["Base Lite"];
  if (!sheet) throw new Error('El Excel no tiene la hoja "Base Lite"');
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });

  // Una cédula puede venir en varias filas: se unen sus programas, en orden.
  const byDoc = new Map();
  matrix.slice(1).forEach((r, i) => {
    const doc = digits(r[COL.documento]);
    if (!doc) return;
    const progs = COL.programas
      .map(([p, l]) => ({ programa: clean(r[p]), linea: clean(r[l]) }))
      .filter((x) => x.programa);
    const estado = norm(r[COL.activo]);
    const activo = estado === "ACTIVO" ? true : estado === "INACTIVO" ? false : null;
    const prev = byDoc.get(doc);
    if (!prev) {
      byDoc.set(doc, {
        filas: [i + 2],
        cedula: doc,
        nombre: clean(r[COL.nombre]),
        correo: clean(r[COL.correo]).toLowerCase(),
        escuela: /^#?N\/?A$/i.test(clean(r[COL.escuela])) ? "" : clean(r[COL.escuela]),
        coord_cc: digits(r[COL.coordCc]),
        coord_nombre: clean(r[COL.coordNombre]),
        programas: progs,
        activo,
      });
      return;
    }
    prev.filas.push(i + 2);
    for (const p of progs) if (!prev.programas.some((x) => normKey(x.programa) === normKey(p.programa))) prev.programas.push(p);
    // Activo en cualquiera de sus filas = activo.
    if (activo === true || prev.activo == null) prev.activo = activo ?? prev.activo;
  });
  // Misma línea escrita con y sin tilde ("PROGRAMA ACADEMICO" / "ACADÉMICO"):
  // se guarda la escritura más frecuente en la base.
  const spellings = new Map();
  for (const x of byDoc.values()) {
    for (const pr of x.programas) {
      if (!pr.linea) continue;
      const k = norm(pr.linea);
      const m = spellings.get(k) ?? new Map();
      m.set(pr.linea, (m.get(pr.linea) ?? 0) + 1);
      spellings.set(k, m);
    }
  }
  const canonical = (l) => {
    const m = spellings.get(norm(l));
    return m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : l;
  };
  for (const x of byDoc.values()) for (const pr of x.programas) if (pr.linea) pr.linea = canonical(pr.linea);
  return [...byDoc.values()];
}

async function loadDb(client) {
  const q = async (sql, params) => (await client.query(sql, params)).rows;
  const liteRole = (await q(`SELECT id FROM core.role WHERE UPPER(TRIM(name)) = 'LITE' ORDER BY id LIMIT 1`))[0];
  if (!liteRole) throw new Error('No existe el rol "LITE" en core.role');
  const persons = await q(`
    SELECT p.id, regexp_replace(COALESCE(p.document,''),'\\D','','g') AS doc, p.full_name,
           LOWER(NULLIF(TRIM(p.email),'')) AS email, LOWER(NULLIF(TRIM(p.edu_email),'')) AS edu_email,
           p.is_active, p.role_id, r.name AS role, p.manager_id, p.school_id,
           COALESCE(ppa.programs_id, ARRAY[]::int[]) AS programs_id, ppa.academic_line,
           ppa.person_id IS NOT NULL AS has_ppa
      FROM core.person p
      LEFT JOIN core.role r ON r.id = p.role_id
      LEFT JOIN core.person_program_assignments ppa ON ppa.person_id = p.id`);
  const byDoc = new Map();
  for (const p of persons) if (p.doc && !byDoc.has(p.doc)) byDoc.set(p.doc, p);
  const schools = new Map((await q(`SELECT id, name FROM core.school`)).map((s) => [normKey(s.name), s.id]));
  const programs = await q(`SELECT id, name FROM core.program`);
  const usedEmails = new Set(persons.flatMap((p) => [p.email, p.edu_email]).filter(Boolean));
  return { usedEmails, liteRoleId: Number(liteRole.id), persons, byDoc, schools, programs };
}

/** Fila nueva de core.person (y sus programas) para un LITE activo que no existe. */
function newLite(x, db, report) {
  const who = { cedula: x.cedula, nombre: x.nombre };
  const schoolId = x.escuela ? db.schools.get(normKey(x.escuela)) ?? null : null;
  if (x.escuela && !schoolId) report.escuela_sin_cruce.push({ ...who, escuela: x.escuela });
  const hasCoord = x.coord_cc && x.coord_cc !== x.cedula;
  const coord = hasCoord ? db.byDoc.get(x.coord_cc) : null;
  if (hasCoord && !coord) report.coordinador_no_en_orbit.push({ ...who, coordinador: `${x.coord_cc} ${x.coord_nombre}` });
  const emailOk = VALID_EMAIL.test(x.correo) && !db.usedEmails.has(x.correo);
  if (emailOk) db.usedEmails.add(x.correo);
  else report.lite_creado_sin_correo.push({ ...who, correo: x.correo });

  const hits = x.programas.map((pr) => ({ name: pr.programa, hit: matchProgram(db.programs, pr.programa) }));
  const missing = hits.filter((h) => !h.hit).map((h) => h.name);
  if (missing.length) report.programas_sin_cruce.push({ ...who, programas: missing.join(" | ") });
  return {
    ...who,
    row: {
      document: x.cedula, type_document: "CC", full_name: x.nombre,
      email: emailOk ? x.correo : null, edu_email: emailOk ? x.correo : null,
      role_id: db.liteRoleId, hierarchy_id: HIERARCHY_LITE,
      area_id: normKey(x.escuela) === "ESPECIALIZACIONES" ? AREA_ESPECIALIZACIONES : AREA_OPERACION_ACADEMICA,
      school_id: schoolId, manager_id: coord?.id ?? null, is_active: true,
    },
    ppa: x.programas.length
      ? { programs_id: [...new Set(hits.filter((h) => h.hit).map((h) => Number(h.hit.id)))], academic_line: x.programas[0].linea || null }
      : null,
  };
}

function plan(base, db) {
  const updates = [];
  const creates = [];
  const report = {
    lite_creado_sin_correo: [],
    lite_no_en_orbit: [],
    rol_no_lite: [],
    programas_sin_cruce: [],
    varias_lineas: [],
    coordinador_no_en_orbit: [],
    escuela_sin_cruce: [],
    lites_orbit_no_en_base: [],
  };
  const sameIds = (a, b) => [...a].map(Number).sort((x, y) => x - y).join(",") === [...b].map(Number).sort((x, y) => x - y).join(",");

  for (const x of base) {
    const p = db.byDoc.get(x.cedula);
    if (!p && x.activo === true) {
      creates.push(newLite(x, db, report));
      continue;
    }
    if (!p) {
      report.lite_no_en_orbit.push({ cedula: x.cedula, nombre: x.nombre, activo_en_base: x.activo });
      continue;
    }

    const set = {};
    const cambios = [];
    let ppa = null;
    const change = (col, val, campo, antes, despues) => {
      set[col] = val;
      cambios.push(`${campo}: "${antes ?? ""}" → "${despues ?? ""}"`);
    };

    // Rol
    let liteLike = isLiteLike(p);
    if (!liteLike) {
      if (Number(p.role_id) === ROLE_DOCENTE && x.activo === true) {
        change("role_id", db.liteRoleId, "rol", p.role, "LITE");
        set.hierarchy_id = HIERARCHY_LITE;
        liteLike = true;
      } else {
        report.rol_no_lite.push({ cedula: x.cedula, nombre: x.nombre, rol_orbit: p.role ?? "", activo_en_base: x.activo });
        continue;
      }
    }

    // Estado
    if (x.activo != null && p.is_active !== x.activo) change("is_active", x.activo, "activo", p.is_active, x.activo);

    // Escuela y coordinador
    if (x.escuela) {
      const schoolId = db.schools.get(normKey(x.escuela));
      if (!schoolId) report.escuela_sin_cruce.push({ cedula: x.cedula, nombre: x.nombre, escuela: x.escuela });
      else if (String(schoolId) !== String(p.school_id ?? "")) change("school_id", schoolId, "escuela", p.school_id, x.escuela);
    }
    if (x.coord_cc && x.coord_cc !== x.cedula) {
      const coord = db.byDoc.get(x.coord_cc);
      if (!coord) report.coordinador_no_en_orbit.push({ cedula: x.cedula, nombre: x.nombre, coordinador: `${x.coord_cc} ${x.coord_nombre}` });
      else if (String(coord.id) !== String(p.manager_id ?? "")) change("manager_id", coord.id, "coordinador", p.manager_id, `${x.coord_cc} ${x.coord_nombre}`);
    }

    // Programas y línea (solo LITEs activos en la base o sin estado)
    if (x.activo !== false && x.programas.length) {
      const matched = [];
      const missing = [];
      for (const prog of x.programas) {
        const hit = matchProgram(db.programs, prog.programa);
        if (hit) {
          if (!matched.includes(Number(hit.id))) matched.push(Number(hit.id));
        } else missing.push(prog.programa);
      }
      if (missing.length) report.programas_sin_cruce.push({ cedula: x.cedula, nombre: x.nombre, programas: missing.join(" | ") });
      const current = (p.programs_id ?? []).map(Number);
      const target = missing.length ? [...new Set([...current, ...matched])] : matched;
      const lines = [...new Set(x.programas.map((pr) => pr.linea).filter(Boolean))];
      if (lines.length > 1) report.varias_lineas.push({ cedula: x.cedula, nombre: x.nombre, lineas: lines.join(" | "), se_guarda: x.programas[0].linea || "(sin cambio)" });
      const line = x.programas[0].linea || p.academic_line || null;
      const progChanged = target.length > 0 && !sameIds(target, current);
      // Solo tildes/mayúsculas distintas no cuenta como cambio.
      const lineChanged = norm(line) !== norm(p.academic_line);
      if (progChanged || lineChanged || (!p.has_ppa && target.length)) {
        ppa = { programs_id: target.length ? target : current, academic_line: line };
        if (progChanged) {
          const name = (id) => db.programs.find((pr) => Number(pr.id) === id)?.name ?? id;
          cambios.push(`programas: [${current.map(name).join(", ")}] → [${target.map(name).join(", ")}]`);
        }
        if (lineChanged) cambios.push(`línea: "${p.academic_line ?? ""}" → "${line ?? ""}"`);
      }
    }

    if (cambios.length) updates.push({ person_id: p.id, cedula: x.cedula, nombre: x.nombre, set, ppa, cambios });
  }

  const baseDocs = new Set(base.map((x) => x.cedula));
  for (const p of db.persons) {
    if (Number(p.role_id) === db.liteRoleId && p.is_active !== false && (!p.doc || !baseDocs.has(p.doc))) {
      report.lites_orbit_no_en_base.push({ cedula: p.doc, nombre: p.full_name });
    }
    if (Number(p.role_id) === db.liteRoleId && p.is_active !== false && (!p.doc || !baseDocs.has(p.doc))) {
      updates.push({
        person_id: p.id,
        cedula: p.doc,
        nombre: p.full_name,
        set: { is_active: false },
        ppa: null,
        cambios: [`activo: "true" → "false" (no está en Base Lite)`],
      });
    }
  }
  return { updates, creates, report };
}

/** Lee "Base Lite" y calcula los cambios contra la BD. No escribe. */
export async function planLites(client, excelPath = DEFAULT_EXCEL) {
  const base = readBaseLite(excelPath);
  const db = await loadDb(client);
  const { updates, creates, report } = plan(base, db);
  const count = (re) => updates.filter((u) => u.cambios.some((c) => re.test(c))).length;
  const resumen = {
    lites_en_base: base.length,
    lites_a_crear: creates.length,
    lites_a_actualizar: updates.length,
    "  programas": count(/^programas/),
    "  línea": count(/^línea/),
    "  activo": count(/^activo/),
    "  rol DOCENTE → LITE": count(/^rol/),
    "  escuela": count(/^escuela/),
    "  coordinador": count(/^coordinador/),
    ...Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.length])),
  };
  const activos_db = db.persons.filter((p) => Number(p.role_id) === db.liteRoleId && p.is_active !== false).length;
  return { resumen, updates, creates, report, activos_db };
}

async function savePrograms(client, personId, ppa) {
  await client.query(
    `INSERT INTO core.person_program_assignments (person_id, programs_id, academic_line, created_at, updated_at)
     VALUES ($1, $2::int[], $3, now(), now())
     ON CONFLICT (person_id) DO UPDATE
       SET programs_id = EXCLUDED.programs_id,
           academic_line = EXCLUDED.academic_line,
           updated_at = now()`,
    [personId, ppa.programs_id, ppa.academic_line]
  );
}

/** Escribe el plan. Quien llama abre y cierra la transacción. */
export async function applyLites(client, { updates, creates }) {
  for (const u of updates) {
    const cols = Object.keys(u.set);
    if (cols.length) {
      await client.query(
        `UPDATE core.person SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`,
        [u.person_id, ...cols.map((c) => u.set[c])]
      );
    }
    if (u.ppa) await savePrograms(client, u.person_id, u.ppa);
  }
  const createdIds = [];
  for (const c of creates) {
    const cols = Object.keys(c.row);
    const ins = await client.query(
      `INSERT INTO core.person (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})
       ON CONFLICT (document) DO NOTHING RETURNING id`,
      cols.map((k) => c.row[k])
    );
    if (!ins.rowCount) continue;
    if (c.ppa) await savePrograms(client, ins.rows[0].id, c.ppa);
    createdIds.push({ id: ins.rows[0].id, cedula: c.cedula });
  }
  return { updated: updates.length, createdIds };
}

async function main() {
  const pool = createPool({ readOnly: !APPLY });
  const client = await pool.connect();
  try {
    const litePlan = await planLites(client);
    const { resumen, updates, creates, report } = litePlan;
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const out = path.join(OUT_DIR, `sync-lites-plan${APPLY ? "-applied" : ""}.json`);
    fs.writeFileSync(out, JSON.stringify({ resumen, updates, creates, ...report }, null, 2));
    console.table({ modo: APPLY ? "APPLY" : "DRY-RUN", ...resumen });
    for (const [k, v] of Object.entries(report)) {
      if (v.length) {
        console.log(`\n${k}:`);
        console.table(v.slice(0, 30));
      }
    }

    if (!APPLY) {
      console.log(`\nDry-run. Plan: ${out}`);
      return;
    }

    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await applyLites(client, litePlan);
    await client.query("COMMIT");
    console.log(`\n${updates.length} LITEs actualizados, ${creates.length} creados. Plan aplicado: ${out}`);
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
