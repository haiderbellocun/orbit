import type { PlantaContract, PlantaPerson } from '@/src/types';
import { apiAssetUrl } from '@/src/lib/api';

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function mapPlantaFromApi(row: Record<string, unknown>): PlantaPerson {
  const st = String(row.status ?? 'active');
  return {
    second_in_command_scopes: Array.isArray(row.second_in_command_scopes)
      ? row.second_in_command_scopes.map(String)
      : [],
    id: String(row.id ?? ''),
    document: String(row.document ?? ''),
    type_document: row.type_document ? String(row.type_document) : undefined,
    name: String(row.name ?? ''),
    email: String(row.email ?? ''),
    edu_email: String(row.edu_email ?? ''),
    phone: String(row.phone ?? ''),
    address: row.address ? String(row.address) : undefined,
    cv_url: row.cv_url ? String(row.cv_url) : null,
    photo_url: row.photo_url ? apiAssetUrl(String(row.photo_url)) : null,
    area_id: numOrNull(row.area_id),
    area: String(row.area ?? ''),
    school_id: numOrNull(row.school_id),
    school: String(row.school ?? ''),
    program_id: numOrNull(row.program_id),
    program: String(row.program ?? ''),
    role_id: numOrNull(row.role_id),
    role_name: String(row.role_name ?? ''),
    role_code: row.role_code ? String(row.role_code) : undefined,
    status: st === 'inactive' ? 'inactive' : 'active',
    manager_id: numOrNull(row.manager_id),
    manager_name: row.manager_name ? String(row.manager_name) : null,
    manager_role_name: row.manager_role_name
      ? String(row.manager_role_name)
      : null,
    manager_document: row.manager_document
      ? String(row.manager_document)
      : null,
    emergency_contact_name: row.emergency_contact_name
      ? String(row.emergency_contact_name)
      : null,
    emergency_contact_phone: row.emergency_contact_phone
      ? String(row.emergency_contact_phone)
      : null,
    emergency_contact_relationship: row.emergency_contact_relationship
      ? String(row.emergency_contact_relationship)
      : null,
    contract: mapContract(row),
    can_edit:
      typeof row.can_edit === 'boolean' ? row.can_edit : undefined,
  };
}

function strOrNull(v: unknown): string | null {
  return v == null || v === '' ? null : String(v);
}

/** undefined = la fila no trae datos de contrato (listados); null = sin contrato. */
function mapContract(row: Record<string, unknown>): PlantaContract | null | undefined {
  if (!('contract_type_id' in row)) return undefined;
  if (row.contract_type_id == null) return null;
  const schedule = row.contract_schedule;
  return {
    schedule: schedule === 'full_time' || schedule === 'half_time' ? schedule : null,
    work_schedule: strOrNull(row.contract_work_schedule),
    type: strOrNull(row.contract_type),
    modality: strOrNull(row.contract_modality),
    start_date: strOrNull(row.contract_start_date),
    end_date: strOrNull(row.contract_end_date),
  };
}

export const PLANTA_SELECT_CLASS =
  'w-full min-w-0 max-w-full rounded-xl border border-orbit-border/80 bg-orbit-bg-secondary px-3 py-2.5 text-sm text-orbit-text shadow-sm focus:outline-none focus:ring-2 focus:ring-orbit-primary/30';

export function roleSkipsAutoVacancy(roleName: string | undefined): boolean {
  const n = (roleName ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ');
  if (!n) return false;
  if (n === 'LITE' || n === 'LIDER') return true;
  return n === 'DOCENTE' || n === 'DOCENTES' || n.startsWith('DOCENTES ');
}
