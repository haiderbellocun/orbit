export type View = 
  | 'login' 
  | 'home' 
  | 'vacancies' 
  | 'vacancy-detail'
  | 'vacancy-informative-panel'
  | 'reinstatements' 
  | 'news' 
  | 'academic-load'
  | 'substantive-hours'
  | 'audit' 
  | 'export'
  | 'programs'
  | 'planta-activa'
  | 'information-management'
  | 'roles';

export interface PlantaPerson {
  second_in_command_scopes?: string[];
  id: string;
  document: string;
  type_document?: string;
  name: string;
  email: string;
  edu_email: string;
  phone: string;
  address?: string;
  area_id: number | null;
  area: string;
  school_id: number | null;
  school: string;
  program_id: number | null;
  program: string;
  role_id: number | null;
  role_name: string;
  role_code?: string;
  status: 'active' | 'inactive';
  /** Responsable visual (arista de Organigrama). No dibuja el árbol. */
  manager_id: number | null;
  manager_name?: string | null;
  manager_role_name?: string | null;
  manager_document?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  emergency_contact_relationship?: string | null;
  /** Enlace (Drive) a la hoja de vida: docentes (Base Consolidada) y planta (organigrama.person_cv). */
  cv_url?: string | null;
  /** Foto de perfil (Organigrama: Google o subida). */
  photo_url?: string | null;
  /** Contrato (core.contract_type). Solo viene en el detalle de la persona. */
  contract?: PlantaContract | null;
  /** Si el usuario actual puede editar esta persona (API). */
  can_edit?: boolean;
}

export type ContractSchedule = 'full_time' | 'half_time';

export type PlantaContract = {
  /** null = hay contrato pero la jornada guardada no se reconoce. */
  schedule: ContractSchedule | null;
  work_schedule: string | null;
  /** F (término fijo), I (indefinido), L (obra o labor) u otro código. */
  type: string | null;
  modality: string | null;
  start_date: string | null;
  end_date: string | null;
};

export type OrgChartGraphPayload = {
  version: {
    id: number;
    code: string;
    name: string;
    period_label: string | null;
    is_locked: boolean;
  };
  root_person_id: number;
  can_mutate: boolean;
  relations: Array<{
    id: number;
    parent_person_id: number;
    child_person_id: number;
    visual_level: number | null;
  }>;
  position_children: Array<{
    parent_relation_id: number;
    child_person_id: number;
    visual_level: number | null;
  }>;
  person_overrides: Array<{
    person_id: number;
    role_id_override: number | null;
    display_name_override: string | null;
  }>;
  relation_overrides: Array<{
    relation_id: number;
    role_id_override: number | null;
    assignment_status: string | null;
    assignment_label: string | null;
  }>;
  planta_overrides: Array<{
    person_id: number;
    parent_person_id: number | null;
  }>;
};

export type PlantaDirectReport = {
  id: string;
  document: string;
  name: string;
  edu_email?: string;
  role_name: string;
  role_code?: string;
  program?: string;
  status: 'active' | 'inactive';
  can_edit?: boolean;
};

export type PlantaAssignedProgram = {
  id: number;
  name: string;
};

export interface Teacher {
  id: string;
  name: string;
  document: string;
  email: string;
  phone: string;
  status: 'active' | 'inactive' | 'on-leave';
  program: string;
  campus: string;
  joinDate: string;
  avatar?: string;
  lite_name?: string;
  lite_document?: string;
}

export type VacancyOperationStatus =
  | 'open'
  | 'selected'
  | 'requisition_sent'
  | 'internal_movement'
  | 'hired'
  | 'closed'
  | 'cancelled'
  | 'cancelled_by_capital';

/** One append-only operation comment on a vacancy (from vacancy_operation_note). */
export interface VacancyOperationNoteEntry {
  id: string;
  text: string;
  createdAt: string;
  createdByPersonId: number | null;
  /** Present when API joined person.full_name. */
  createdByName?: string | null;
}

/** List row from GET /vacancies (joined with CORE + optional requisition). */
export interface Vacancy {
  id: string;
  areaId: number;
  /** Present when response includes CORE joins (list/detail); bare POST/PATCH may omit. */
  areaName?: string;
  schoolId: number | null;
  schoolName?: string;
  programId: number | null;
  programName?: string | null;
  positionName: string;
  curricularLine: string | null;
  /** Nombre del jefe inmediato; opcional e inmutable tras el primer guardado. */
  directManagerIdentification?: string | null;
  quantity: number;
  /** Personas efectivamente contratadas (≤ quantity). */
  hiredQuantity: number;
  operationStatus: VacancyOperationStatus;
  operationNotes: VacancyOperationNoteEntry[];
  /**
   * Notas de capital humano desde la requisición asociada (solo si existe REQ).
   * En detalle, preferir `requisition.capitalNotes`.
   */
  capitalNotes?: string | null;
  shortlistComplied: boolean | null;
  pdaComplied: boolean | null;
  contractConditionsComplied: boolean | null;
  preInterviewCvComplied: boolean | null;
  createdAt: string;
  updatedAt?: string;
  closedAt?: string | null;
  reqNumber?: string | null;
  reqAssignedAt?: string | null;
  sentToCapitalAt?: string | null;
}

export type VacancyRequisitionDetail = {
  id: string;
  reqNumber: string | null;
  assignedAt: string;
  sentToCapitalAt: string | null;
  capitalNotes: string | null;
  shortlistComplied: boolean | null;
  pdaComplied: boolean | null;
  contractConditionsComplied: boolean | null;
  preInterviewCvComplied: boolean | null;
};

export type VacancyStatusHistoryEntry = {
  id: string;
  previousOperationStatus: string | null;
  newOperationStatus: string;
  changedAt: string;
  changedByPersonId: number | null;
};

export type VacancyDetail = Vacancy & {
  requisition: VacancyRequisitionDetail | null;
  statusHistory: VacancyStatusHistoryEntry[];
};

export type OrbitNotification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  payload: {
    vacancyId?: string;
    positionName?: string;
    schoolName?: string | null;
    programName?: string | null;
  } | null;
  createdAt: string;
  readAt: string | null;
};

export interface Reinstatement {
  id: string;
  teacherId: string;
  teacherName: string;
  period: string;
  status: 'pending' | 'approved' | 'rejected';
  date: string;
  reason: string;
}

export interface NewsItem {
  id: string;
  teacherName: string;
  type: 'incapacity' | 'license' | 'resignation' | 'other';
  severity: 'low' | 'medium' | 'high';
  date: string;
  description: string;
}

export interface StaffMember {
  id: string;
  document: string;
  name: string;
  /** Correo personal (columna email en CORE). */
  email: string;
  /** Correo institucional; solo lectura en UI. */
  edu_email?: string;
  phone: string;
  school: string;
  program: string;
  program_id?: number | null;
  role_id?: number;
  role_name?: string;
  status: 'active' | 'inactive';
}

export interface Coordinator {
  id: string;
  document: string;
  name: string;
  email: string;
  phone: string;
  campus: string;
  school: string;
  assignments: number;
  status: 'active' | 'inactive';
}

export interface AuditEvent {
  id: string;
  user: string;
  action: string;
  module: string;
  date: string;
  details: string;
}

export interface BrandConfig {
  name: string;
  logoLogin: {
    type: 'svg' | 'png';
    content: string | React.FC<React.SVGProps<SVGSVGElement>>;
  };
  logoMenu: {
    type: 'svg' | 'png';
    content: string | React.FC<React.SVGProps<SVGSVGElement>>;
  };
  colors: {
    primary: string;
    secondary: string;
    accent: string;
    gradient: string;
  };
}

export const NAV_ITEMS = [
  { id: 'home', label: 'Command Center', iconKey: 'dashboard' },
  { id: 'planta-activa', label: 'Planta Activa', iconKey: 'planta-activa' },
  { id: 'academic-load', label: 'Carga Académica', iconKey: 'academic-load' },
  {
    id: 'substantive-hours',
    label: 'Balance carga',
    iconKey: 'substantive-hours',
  },
  { id: 'vacancies', label: 'Vacantes', iconKey: 'vacancies' },
  {
    id: 'vacancy-informative-panel',
    label: 'Panel informativo',
    iconKey: 'audit',
  },
  { id: 'news', label: 'Novedades', iconKey: 'news' },
  { id: 'information-management', label: 'Gestión de información', iconKey: 'information-management' },
  { id: 'roles', label: 'Gestión de roles', iconKey: 'roles' },
] as const;

export type NavItem = (typeof NAV_ITEMS)[number];
