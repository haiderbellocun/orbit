/**
 * Semestres del POV histórico de Planta Activa.
 *
 * Cada año se parte en dos: `AAAA-1` (1-ene a 30-jun) y `AAAA-2`
 * (1-jul a 31-dic). La serie arranca en 2020-1 y llega al semestre de hoy.
 */

export const HISTORY_FIRST_YEAR = 2020;

export type Semester = {
  /** '2023-2' */
  code: string;
  year: number;
  half: 1 | 2;
  /** 'YYYY-MM-DD' inclusive */
  start: string;
  /** 'YYYY-MM-DD' inclusive */
  end: string;
};

export function semesterOf(year: number, half: 1 | 2): Semester {
  return {
    code: `${year}-${half}`,
    year,
    half,
    start: half === 1 ? `${year}-01-01` : `${year}-07-01`,
    end: half === 1 ? `${year}-06-30` : `${year}-12-31`,
  };
}

/** Semestre que contiene la fecha (calendario local). */
export function semesterForDate(date: Date): Semester {
  return semesterOf(date.getFullYear(), date.getMonth() < 6 ? 1 : 2);
}

/** 2020-1 … semestre actual, del más antiguo al más reciente. */
export function listSemesters(today: Date = new Date()): Semester[] {
  const current = semesterForDate(today);
  const out: Semester[] = [];
  for (let y = HISTORY_FIRST_YEAR; y <= current.year; y++) {
    for (const h of [1, 2] as const) {
      if (y === current.year && h > current.half) break;
      out.push(semesterOf(y, h));
    }
  }
  return out;
}

/** '2023-2' → Semestre, o `null` si el código no es válido o está fuera de rango. */
export function parseSemesterCode(
  raw: unknown,
  today: Date = new Date()
): Semester | null {
  const m = String(raw ?? "").trim().match(/^(\d{4})-([12])$/);
  if (!m) return null;
  const code = `${m[1]}-${m[2]}`;
  return listSemesters(today).find((s) => s.code === code) ?? null;
}
