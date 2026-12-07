/**
 * Contrato de una persona (core.person.contract_type_id → core.contract_type).
 *
 * `core.contract_type` funciona como catálogo de plantillas compartidas: la
 * importación deduplica por (tipo, inicio, fin, jornada, modalidad), así que
 * cientos de docentes apuntan a la misma fila. Por eso aquí NUNCA se edita una
 * fila existente: se busca la combinación exacta y, si no existe, se crea, y
 * solo se mueve el puntero de la persona.
 *
 * La jornada se elige entre dos valores (tiempo completo / medio tiempo) y de
 * ella salen las horas semanales (42 / 21) con weeklyContractHoursFromLabels.
 */
import { randomBytes } from "crypto";
import type { Pool, PoolClient } from "pg";
import { weeklyContractHoursFromLabels } from "./substantiveHours";

export type ContractSchedule = "full_time" | "half_time";

export const CONTRACT_SCHEDULE_HOURS: Record<ContractSchedule, number> = {
  full_time: 42,
  half_time: 21,
};

/** Tipos de contrato conocidos (columna `name`). */
export const CONTRACT_TYPE_CODES = ["F", "I", "L"] as const;
export const CONTRACT_MODALITIES = ["PRESENCIAL", "VIRTUAL"] as const;

export type ContractInput = {
  schedule: ContractSchedule;
  /** F / I / L u otro código ya existente; null = sin indicar. */
  type: string | null;
  modality: (typeof CONTRACT_MODALITIES)[number] | null;
  startDate: string | null;
  endDate: string | null;
};

/**
 * - `{ provided: false }` → el body no trae `contract` (no tocar).
 * - `{ provided: true, value: null }` → quitar contrato (Sin contrato).
 */
export type ParsedContract =
  | { ok: true; provided: false }
  | { ok: true; provided: true; value: ContractInput | null }
  | { ok: false; error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(raw: unknown, label: string): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" || !DATE_RE.test(raw.trim())) {
    return { ok: false, error: `${label} debe tener formato AAAA-MM-DD` };
  }
  const value = raw.trim();
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    return { ok: false, error: `${label} no es una fecha válida` };
  }
  return { ok: true, value };
}

export function parseContractBody(body: Record<string, unknown>): ParsedContract {
  if (!("contract" in body)) return { ok: true, provided: false };
  const raw = body.contract;
  if (raw == null) return { ok: true, provided: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "contract debe ser un objeto o null" };
  }
  const c = raw as Record<string, unknown>;

  const schedule = c.schedule;
  if (schedule !== "full_time" && schedule !== "half_time") {
    return {
      ok: false,
      error: "El tipo de contrato es obligatorio: tiempo completo o medio tiempo",
    };
  }

  let type: string | null = null;
  if (c.type != null && c.type !== "") {
    if (typeof c.type !== "string") return { ok: false, error: "Tipo de contrato inválido" };
    const t = c.type.trim().toUpperCase();
    if (!/^[A-Z]{1,3}$/.test(t)) return { ok: false, error: "Tipo de contrato inválido" };
    type = t;
  }

  let modality: ContractInput["modality"] = null;
  if (c.modality != null && c.modality !== "") {
    const m = typeof c.modality === "string" ? c.modality.trim().toUpperCase() : "";
    if (!(CONTRACT_MODALITIES as readonly string[]).includes(m)) {
      return { ok: false, error: "La modalidad debe ser presencial o virtual" };
    }
    modality = m as ContractInput["modality"];
  }

  const start = parseDate(c.start_date, "La fecha de inicio");
  if (!start.ok) return start;
  const end = parseDate(c.end_date, "La fecha de fin");
  if (!end.ok) return end;
  if (start.value && end.value && end.value < start.value) {
    return { ok: false, error: "La fecha de fin no puede ser anterior a la de inicio" };
  }

  return {
    ok: true,
    provided: true,
    value: { schedule, type, modality, startDate: start.value, endDate: end.value },
  };
}

/**
 * Texto guardado en `work_schedule`. Los docentes conservan el formato de la
 * importación ("DOCENTES TIEMPO COMPLETO") para reutilizar sus plantillas.
 */
export function workScheduleLabel(schedule: ContractSchedule, isDocente: boolean): string {
  const base = schedule === "full_time" ? "TIEMPO COMPLETO" : "MEDIO TIEMPO";
  return isDocente ? `DOCENTES ${base}` : base;
}

/** Jornada normalizada a partir de lo guardado (null = no reconocible). */
export function contractScheduleFromLabels(
  workSchedule: string | null | undefined,
  contractName: string | null | undefined
): ContractSchedule | null {
  const hours = weeklyContractHoursFromLabels(workSchedule, contractName);
  if (hours === 42) return "full_time";
  if (hours === 21) return "half_time";
  return null;
}

type Queryable = Pool | PoolClient;

/** Busca la plantilla exacta o la crea. Devuelve su id. */
export async function resolveContractTypeId(
  db: Queryable,
  prefix: string,
  input: ContractInput,
  isDocente: boolean
): Promise<number> {
  const workSchedule = workScheduleLabel(input.schedule, isDocente);
  const params = [input.type, workSchedule, input.modality, input.startDate, input.endDate];

  const found = await db.query(
    `SELECT id FROM ${prefix}contract_type
      WHERE name IS NOT DISTINCT FROM $1
        AND work_schedule IS NOT DISTINCT FROM $2
        AND modality IS NOT DISTINCT FROM $3
        AND start_date IS NOT DISTINCT FROM $4::date
        AND end_date IS NOT DISTINCT FROM $5::date
      ORDER BY id
      LIMIT 1`,
    params
  );
  if (found.rows.length > 0) return Number(found.rows[0].id);

  // `code` es UNIQUE y sigue el formato de la importación (CT-XXXXXX).
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = `CT-${randomBytes(4).toString("hex").slice(0, 6).toUpperCase()}`;
    try {
      const inserted = await db.query(
        `INSERT INTO ${prefix}contract_type
           (code, name, work_schedule, modality, start_date, end_date, is_active, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::date, $6::date, true, NOW(), NOW())
         RETURNING id`,
        [code, ...params]
      );
      return Number(inserted.rows[0].id);
    } catch (e: unknown) {
      if ((e as { code?: string })?.code !== "23505") throw e;
    }
  }
  throw new Error("No se pudo generar un código único de contrato");
}
