import { pool } from "./connection";

/**
 * Histórico de contratos por persona (POV semestral de Planta Activa).
 *
 * `core.contract_type` es un catálogo de plantillas compartidas y
 * `person.contract_type_id` solo guarda el contrato vigente, así que no sirve
 * como histórico. Esta tabla guarda una fila por persona y contrato, con un
 * snapshot de cómo estaba la persona en ese momento (área, programa, rol, sede).
 *
 * `person_id` es opcional: la gente que ya no está en la institución no se crea
 * en `person`; se identifica por `document`. Los snapshots guardan el nombre en
 * texto además del id, para que el histórico se lea aunque el catálogo cambie.
 *
 * Se crea en `core` si existe `core.person`; si no, en `public`.
 */
async function migratePersonContractHistory(): Promise<void> {
  const { rows } = await pool.query<{ core: string | null }>(
    `SELECT to_regclass('core.person')::text AS core`
  );
  const schema = rows[0]?.core ? "core" : "public";
  const t = `${schema}.person_contract_history`;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${t} (
      id bigserial PRIMARY KEY,
      person_id bigint NULL REFERENCES ${schema}.person(id) ON DELETE SET NULL,
      document varchar(50) NOT NULL,
      full_name varchar(255) NOT NULL,
      contract_type varchar(150) NULL,
      work_schedule varchar(50) NULL,
      modality varchar(50) NULL,
      start_date date NOT NULL,
      end_date date NULL,
      area_id bigint NULL,
      area_name varchar(255) NULL,
      program_id bigint NULL,
      program_name varchar(255) NULL,
      role_id bigint NULL,
      role_name varchar(255) NULL,
      campus_id bigint NULL,
      campus_name varchar(255) NULL,
      source varchar(30) NOT NULL DEFAULT 'import',
      source_file varchar(255) NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT person_contract_history_dates_chk
        CHECK (end_date IS NULL OR end_date >= start_date)
    )
  `);

  // Llave natural para re-ejecutar el importador sin duplicar (NULL = '').
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS person_contract_history_natural_key
      ON ${t} (document, start_date, (COALESCE(contract_type, '')), (COALESCE(work_schedule, '')))
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS person_contract_history_document_idx ON ${t} (document)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS person_contract_history_person_idx ON ${t} (person_id)`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS person_contract_history_dates_idx ON ${t} (start_date, end_date)`
  );

  console.log(`Migración ${t} completada`);
  await pool.end();
}

migratePersonContractHistory().catch((err) => {
  console.error(err);
  void pool.end();
  process.exit(1);
});
