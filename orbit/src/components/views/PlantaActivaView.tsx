import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import {
  MagnifyingGlassIcon,
  FunnelIcon,
  XMarkIcon,
  ChevronDownIcon,
  PlusIcon,
  ArrowDownTrayIcon,
  ChevronLeftIcon,
} from '@heroicons/react/24/solid';
import { Header } from '@/src/components/layout/Header';
import { cn } from '@/src/lib/utils';
import type { OrgChartGraphPayload, PlantaPerson, Vacancy, Teacher, Coordinator } from '@/src/types';
import {
  getPlantaActiva,
  getPlantaHistory,
  listPlantaSemesters,
  getPlantaPerson,
  createPlantaPerson,
  updatePlantaPerson,
  updatePlantaOrgParent,
  getCatalogAreas,
  getCatalogSchools,
  getCatalogPrograms,
  getCatalogRoles,
  getStoredPlantaActivaAccess,
  getStoredOrbitAccess,
  isStoredUserPlantaHistoryViewer,
  type CatalogArea,
  type CatalogSchool,
  type CatalogProgram,
  type CatalogRole,
} from '@/src/lib/api';
import {
  clearPlantaPendingFilters,
  peekPlantaPendingFilters,
} from '@/src/lib/plantaPendingFilters';
import {
  canEditPlantaPersonArea,
  shouldExcludeLiteAndDocenteFromPlantaView,
  isDocenteRoleName,
  isLiteOrDocenteRoleName,
} from '@/src/lib/plantaActivaAccess';
import { mapPlantaFromApi, PLANTA_SELECT_CLASS } from '@/src/lib/plantaMappers';
import {
  buildOrganizationHierarchy,
  collectExpandableIds,
  filterOrganizationForest,
  overlayOrgParents,
  parseOrgChartGraph,
  personMatchesQuery,
  teamComposition,
} from '@/src/lib/organizationTree';
import { OrganizationHierarchy } from '@/src/components/planta/OrganizationHierarchy';
import { OrganizationBreadcrumb } from '@/src/components/planta/radial/OrganizationBreadcrumb';
import { RadialNavigation } from '@/src/components/planta/radial/RadialNavigation';
import { usePlantaRadial } from '@/src/components/planta/radial/usePlantaRadial';
import { PlantaWheelProvider } from '@/src/components/planta/radial/PlantaWheelContext';
import { TeamLevelView } from '@/src/components/planta/TeamLevelView';
import { PlantaSearchResults } from '@/src/components/planta/PlantaSearchResults';
import { indexOrganizationNodes } from '@/src/components/planta/radial/radialModel';
import {
  PersonManagementDrawer,
  EMPTY_CONTRACT_FIELDS,
  contractFormFields,
  type PlantaEditForm,
} from '@/src/components/planta/PersonManagementDrawer';
import { AssignCollaboratorModal } from '@/src/components/planta/AssignCollaboratorModal';
import { ChangeManagerModal } from '@/src/components/planta/ChangeManagerModal';

const EMPTY_EDIT_FORM: PlantaEditForm = {
  second_in_command_scopes: [],
  full_name: '',
  document: '',
  email: '',
  edu_email: '',
  phone: '',
  address: '',
  cv_url: '',
  area_id: '',
  school_id: '',
  program_id: '',
  role_id: '',
  is_active: true,
  create_vacancy: true,
  ...EMPTY_CONTRACT_FIELDS,
};

const HIERARCHY_PAGE_SIZE = 5000;

interface PlantaActivaViewProps {
  searchQuery?: string;
  setSearchQuery?: (q: string) => void;
  searchResults?: {
    teachers: Teacher[];
    vacancies: Vacancy[];
    coordinators: Coordinator[];
  } | null;
  onOpenVacancyFromNotification?: (vacancyId: string) => void;
}

type Filters = {
  search: string;
  areaId: string;
  schoolId: string;
  programId: string;
  roleId: string;
  withoutSchool: boolean;
  withoutProgram: boolean;
  withoutRole: boolean;
  withoutEduEmail: boolean;
  withoutDocument: boolean;
};

const EMPTY_FILTERS: Filters = {
  search: '',
  areaId: '',
  schoolId: '',
  programId: '',
  roleId: '',
  withoutSchool: false,
  withoutProgram: false,
  withoutRole: false,
  withoutEduEmail: false,
  withoutDocument: false,
};

/** Actual · Histórico (áreas retiradas) · Por semestre. Las dos últimas, solo con acceso al histórico. */
type PlanView = 'current' | 'historic' | 'semesters';

export const PlantaActivaView: React.FC<PlantaActivaViewProps> = ({
  onOpenVacancyFromNotification,
}) => {
  const plantaAccess = useMemo(() => getStoredPlantaActivaAccess(), []);
  // LITE: ve su equipo directo; edita datos, pero no crea ni mueve estructura.
  // LITE y coordinador académico: datos recortados a su equipo.
  const isLiteUser = useMemo(() => {
    const access = getStoredOrbitAccess();
    return access === 'lite' || access === 'coordinator';
  }, []);
  const editableAreaIds = plantaAccess?.editAreaIds ?? null;
  // Áreas del acceso más las de solo consulta (coordinadores académicos).
  const catalogAreaIds = useMemo(() => {
    if (plantaAccess?.viewAreaIds == null) return null;
    return [
      ...new Set([
        ...plantaAccess.viewAreaIds,
        ...(plantaAccess.plantaOnlyViewAreaIds ?? []),
      ]),
    ];
  }, [plantaAccess]);
  const lockedAreaId =
    catalogAreaIds != null && catalogAreaIds.length === 1
      ? String(catalogAreaIds[0])
      : '';

  const [filters, setFilters] = useState<Filters>(() => {
    const pending = peekPlantaPendingFilters();
    return {
      ...EMPTY_FILTERS,
      areaId: lockedAreaId,
      withoutEduEmail: Boolean(pending?.withoutEduEmail),
      withoutDocument: Boolean(pending?.withoutDocument),
    };
  });
  const [applied, setApplied] = useState<Filters>(() => {
    const pending = peekPlantaPendingFilters();
    return {
      ...EMPTY_FILTERS,
      areaId: lockedAreaId,
      withoutEduEmail: Boolean(pending?.withoutEduEmail),
      withoutDocument: Boolean(pending?.withoutDocument),
    };
  });
  const [filtersOpen, setFiltersOpen] = useState(() => {
    const pending = peekPlantaPendingFilters();
    return Boolean(pending?.withoutEduEmail || pending?.withoutDocument);
  });
  const [listStatus, setListStatus] = useState<'active' | 'inactive'>('active');
  // Vistas históricas (devs + Iron, Raúl y analistas): áreas retiradas de
  // ORBIT y planta por semestre.
  const canSeeHistory = useMemo(() => isStoredUserPlantaHistoryViewer(), []);
  const [planView, setPlanView] = useState<PlanView>('current');
  // El histórico por semestre también puede apuntar a áreas retiradas.
  const includeRetired = canSeeHistory && planView !== 'current';
  const isSemesterView = canSeeHistory && planView === 'semesters';
  const semesterOptions = useMemo(() => listPlantaSemesters(), []);
  const [semester, setSemester] = useState(() => semesterOptions[0]);
  const [rows, setRows] = useState<PlantaPerson[]>([]);
  const [orgGraph, setOrgGraph] = useState<OrgChartGraphPayload | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [userExpanded, setUserExpanded] = useState<Set<string>>(new Set());

  const [areas, setAreas] = useState<CatalogArea[]>([]);
  const [schools, setSchools] = useState<CatalogSchool[]>([]);
  const [programs, setPrograms] = useState<CatalogProgram[]>([]);
  const [roles, setRoles] = useState<CatalogRole[]>([]);

  const [editing, setEditing] = useState<PlantaPerson | null>(null);
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [editForm, setEditForm] = useState<PlantaEditForm>({ ...EMPTY_EDIT_FORM });
  const [editSchools, setEditSchools] = useState<CatalogSchool[]>([]);
  const [editPrograms, setEditPrograms] = useState<CatalogProgram[]>([]);
  const [saving, setSaving] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const [assignFor, setAssignFor] = useState<PlantaPerson | null>(null);
  const [changeManagerFor, setChangeManagerFor] = useState<PlantaPerson | null>(
    null
  );
  const [removeTarget, setRemoveTarget] = useState<PlantaPerson | null>(null);
  const formOpenerRef = useRef<HTMLElement | null>(null);

  const resolveCanEdit = useCallback(
    (row: PlantaPerson) => {
      if (typeof row.can_edit === 'boolean') return row.can_edit;
      return canEditPlantaPersonArea(plantaAccess, row.area_id, row.role_name);
    },
    [plantaAccess]
  );

  useEffect(() => {
    clearPlantaPendingFilters();
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [areasResult, rolesResult] = await Promise.allSettled([
        getCatalogAreas({ includeRetired }),
        getCatalogRoles(),
      ]);
      if (!cancelled) {
        setAreas(
          areasResult.status === 'fulfilled' && Array.isArray(areasResult.value)
            ? areasResult.value
            : []
        );
        setRoles(
          rolesResult.status === 'fulfilled' && Array.isArray(rolesResult.value)
            ? rolesResult.value
            : []
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [includeRetired]);

  useEffect(() => {
    let cancelled = false;
    const areaId = filters.areaId ? Number(filters.areaId) : undefined;
    (async () => {
      try {
        let list: CatalogSchool[] = [];
        if (areaId != null && Number.isFinite(areaId)) {
          if (catalogAreaIds != null && !catalogAreaIds.includes(areaId)) {
            list = [];
          } else {
            const s = await getCatalogSchools({ area_id: areaId });
            list = Array.isArray(s) ? s : [];
          }
        } else if (catalogAreaIds != null && catalogAreaIds.length > 0) {
          const chunks = await Promise.all(
            catalogAreaIds.map((id) => getCatalogSchools({ area_id: id }))
          );
          const byId = new Map<number, CatalogSchool>();
          for (const chunk of chunks) {
            for (const school of Array.isArray(chunk) ? chunk : []) {
              byId.set(school.id, school);
            }
          }
          list = [...byId.values()].sort((a, b) =>
            a.name.localeCompare(b.name, 'es')
          );
        } else {
          const s = await getCatalogSchools();
          list = Array.isArray(s) ? s : [];
        }
        if (!cancelled) {
          setSchools(list);
          setFilters((f) => {
            if (!f.schoolId) return f;
            const sid = Number(f.schoolId);
            if (list.some((s) => s.id === sid)) return f;
            return { ...f, schoolId: '', programId: '' };
          });
        }
      } catch {
        if (!cancelled) setSchools([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [filters.areaId, catalogAreaIds]);

  useEffect(() => {
    let cancelled = false;
    const schoolId = filters.schoolId ? Number(filters.schoolId) : undefined;
    (async () => {
      try {
        let list: CatalogProgram[] = [];
        if (schoolId != null && Number.isFinite(schoolId)) {
          const p = await getCatalogPrograms({ school_id: schoolId });
          list = Array.isArray(p) ? p : [];
        } else if (catalogAreaIds != null && catalogAreaIds.length === 1) {
          const p = await getCatalogPrograms({ area_id: catalogAreaIds[0] });
          list = Array.isArray(p) ? p : [];
        } else if (catalogAreaIds != null && catalogAreaIds.length > 1) {
          const chunks = await Promise.all(
            catalogAreaIds.map((id) => getCatalogPrograms({ area_id: id }))
          );
          const byId = new Map<number, CatalogProgram>();
          for (const chunk of chunks) {
            for (const prog of Array.isArray(chunk) ? chunk : []) {
              byId.set(prog.id, prog);
            }
          }
          list = [...byId.values()].sort((a, b) =>
            a.name.localeCompare(b.name, 'es')
          );
        } else {
          const p = await getCatalogPrograms();
          list = Array.isArray(p) ? p : [];
        }
        if (!cancelled) {
          setPrograms(list);
          setFilters((f) => {
            if (!f.programId) return f;
            const pid = Number(f.programId);
            if (list.some((p) => p.id === pid)) return f;
            return { ...f, programId: '' };
          });
        }
      } catch {
        if (!cancelled) setPrograms([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [filters.schoolId, catalogAreaIds]);

  const loadList = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setLoadError(null);
    try {
      if (isSemesterView) {
        // Misma rueda y áreas; las personas son las del semestre (solo lectura,
        // sin organigrama: se agrupan por área y escuela).
        const res = await getPlantaHistory(semester);
        const list = (Array.isArray(res.data) ? res.data : []).map((r) => ({
          ...mapPlantaFromApi(r),
          can_edit: false,
        }));
        setOrgGraph(null);
        setRows(list);
        setTotal(list.length);
        return;
      }
      const collected: PlantaPerson[] = [];
      let page = 1;
      let totalCount = 0;
      let graph: OrgChartGraphPayload | null = null;
      for (;;) {
        const includeOrg = listStatus === 'active' && page === 1;
        const res = await getPlantaActiva({
          status: listStatus,
          page,
          limit: HIERARCHY_PAGE_SIZE,
          include_org: includeOrg,
          include_retired: includeRetired,
        });
        if (includeOrg) {
          graph = parseOrgChartGraph(res.org);
        }
        const list = Array.isArray(res.data)
          ? res.data.map((r) => {
              const mapped = mapPlantaFromApi(r as Record<string, unknown>);
              return { ...mapped, can_edit: resolveCanEdit(mapped) };
            })
          : [];
        collected.push(...list);
        totalCount = res.pagination?.total ?? collected.length;
        if (collected.length >= totalCount || list.length === 0) break;
        page += 1;
        if (page > 20) break;
      }
      setOrgGraph(graph);
      setRows(overlayOrgParents(collected, graph));
      setTotal(totalCount);
    } catch (e) {
      setLoadError(
        e instanceof Error ? e.message : 'No se pudo cargar la planta activa'
      );
      setRows([]);
      setOrgGraph(null);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [listStatus, includeRetired, resolveCanEdit, isSemesterView, semester]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    setEditing((prev) => {
      if (!prev) return prev;
      const next = rows.find((p) => p.id === prev.id);
      if (!next) return prev;
      if (
        next.manager_id === prev.manager_id &&
        next.manager_name === prev.manager_name
      ) {
        return prev;
      }
      return {
        ...prev,
        manager_id: next.manager_id,
        manager_name: next.manager_name,
        manager_role_name: next.manager_role_name,
      };
    });
  }, [rows]);

  useEffect(() => {
    if (filters.search === applied.search) return;
    const t = setTimeout(() => {
      setApplied((prev) => ({ ...prev, search: filters.search }));
    }, 300);
    return () => clearTimeout(t);
  }, [filters.search, applied.search]);

  // Los selectores y casillas filtran en el cliente: se aplican al instante.
  // El texto conserva el retraso de 300 ms del efecto anterior.
  useEffect(() => {
    setApplied((prev) => {
      const next = { ...filters, search: prev.search };
      const changed = (Object.keys(next) as (keyof Filters)[]).some(
        (k) => next[k] !== prev[k]
      );
      return changed ? next : prev;
    });
  }, [filters]);

  const applyFilters = () => {
    setApplied({ ...filters });
  };

  const removeFilter = (key: Exclude<keyof Filters, 'search'>) => {
    setFilters((f) => {
      const next: Filters = { ...f, [key]: EMPTY_FILTERS[key] };
      if (key === 'areaId') {
        next.schoolId = '';
        next.programId = '';
      }
      if (key === 'schoolId') next.programId = '';
      return next;
    });
  };

  const clearFilters = () => {
    const next: Filters = { ...EMPTY_FILTERS, areaId: lockedAreaId };
    setFilters(next);
    setApplied(next);
  };

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (applied.areaId) n++;
    if (applied.schoolId) n++;
    if (applied.programId) n++;
    if (applied.roleId) n++;
    if (applied.withoutSchool) n++;
    if (applied.withoutProgram) n++;
    if (applied.withoutRole) n++;
    if (applied.withoutEduEmail) n++;
    if (applied.withoutDocument) n++;
    return n;
  }, [applied]);

  // El área fija de un acceso acotado no es una búsqueda: el API ya devuelve
  // solo esa área. Si contara, la lista dejaría de seguir a la rueda.
  const lockedAreaApplied = Boolean(lockedAreaId) && applied.areaId === lockedAreaId;
  const hasActiveQuery =
    Boolean(applied.search.trim()) ||
    activeFilterCount - (lockedAreaApplied ? 1 : 0) > 0;

  const forest = useMemo(
    () => buildOrganizationHierarchy(rows, orgGraph),
    [rows, orgGraph]
  );

  const canMutateOrg = orgGraph?.can_mutate === true;

  const matchesFilters = useCallback(
    (person: PlantaPerson) => {
      if (!personMatchesQuery(person, applied.search)) return false;
      if (applied.areaId && String(person.area_id ?? '') !== applied.areaId) {
        return false;
      }
      if (
        applied.schoolId &&
        String(person.school_id ?? '') !== applied.schoolId
      ) {
        return false;
      }
      if (
        applied.programId &&
        String(person.program_id ?? '') !== applied.programId
      ) {
        return false;
      }
      if (applied.roleId && String(person.role_id ?? '') !== applied.roleId) {
        return false;
      }
      if (applied.withoutSchool && person.school_id != null) return false;
      if (applied.withoutProgram && person.program_id != null) return false;
      if (applied.withoutRole && person.role_id != null) return false;
      if (applied.withoutEduEmail && person.edu_email?.trim()) return false;
      if (applied.withoutDocument && person.document?.trim()) return false;
      return true;
    },
    [applied]
  );

  const visibleForest = useMemo(
    () => (hasActiveQuery ? filterOrganizationForest(forest, matchesFilters) : forest),
    [forest, matchesFilters, hasActiveQuery]
  );

  const [exporting, setExporting] = useState(false);
  const [exportingKind, setExportingKind] = useState<'planta' | 'docentes' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const handleExportExcel = async (kind: 'planta' | 'docentes') => {
    setExportingKind(kind);
    setExporting(true);
    setExportError(null);
    try {
      const { downloadPlantaExcel, downloadDocentesExcel } = await import('@/src/lib/plantaExcelExport');
      const people = hasActiveQuery ? rows.filter(matchesFilters) : rows;
      const notes = [
        applied.search.trim() && `Búsqueda: "${applied.search.trim()}"`,
        ...activeFilterChips.map((chip) => chip.label),
      ].filter(Boolean);
      const filterNote = notes.length ? notes.join(' · ') : null;
      if (kind === 'docentes') {
        const count = await downloadDocentesExcel({ people, forest, status: listStatus, filterNote });
        if (count === 0) setExportError('No hay docentes en la vista actual para descargar.');
        return;
      }
      await downloadPlantaExcel({
        people,
        forest,
        status: listStatus,
        filterNote,
        versionLabel: orgGraph
          ? `${orgGraph.version.name}${orgGraph.version.period_label ? ` (${orgGraph.version.period_label})` : ''}`
          : null,
      });
    } catch (err) {
      setExportError(
        err instanceof Error ? `No se pudo generar el Excel: ${err.message}` : 'No se pudo generar el Excel.'
      );
    } finally {
      setExporting(false);
    }
  };

  const autoExpanded = useMemo(
    () => (hasActiveQuery ? collectExpandableIds(visibleForest) : new Set<string>()),
    [hasActiveQuery, visibleForest]
  );

  const expandedIds = useMemo(() => {
    const next = new Set(userExpanded);
    for (const id of autoExpanded) next.add(id);
    return next;
  }, [userExpanded, autoExpanded]);

  // LITE: la rueda arranca en él y muestra directamente a su equipo.
  const radial = usePlantaRadial(
    forest,
    isLiteUser && orgGraph ? String(orgGraph.root_person_id) : null
  );
  // Con búsqueda o filtros la lista muestra coincidencias en toda la planta;
  // sin ellos, la rama elegida en la rueda.
  const listForest = hasActiveQuery ? visibleForest : radial.panelForest;

  // Con búsqueda activa, clic en una persona abre su equipo (cards de
  // coordinaciones, colaboradores y docentes) además de centrar la rueda.
  const [searchFocusKey, setSearchFocusKey] = useState<string | null>(null);
  const forestIndex = useMemo(() => indexOrganizationNodes(forest), [forest]);
  const searchFocusNode =
    hasActiveQuery && searchFocusKey ? forestIndex.get(searchFocusKey) ?? null : null;
  useEffect(() => {
    setSearchFocusKey(null);
  }, [applied, listStatus]);
  const focusFromSearch = useCallback(
    (nodeKey: string) => {
      setSearchFocusKey(nodeKey);
      radial.focusNode(nodeKey);
    },
    [radial.focusNode]
  );
  const displayedTeamLabel = useMemo(() => {
    const node = radial.displayedNode;
    if (!node) return null;
    const team = teamComposition(node);
    if (team.total === 0) return null;
    const parts = [
      team.coordinators > 0 &&
        `${team.coordinators} ${team.coordinators === 1 ? 'coordinación' : 'coordinaciones'}`,
      team.leaders > 0 && `${team.leaders} ${team.leaders === 1 ? 'líder' : 'líderes'}`,
      team.collaborators > 0 &&
        `${team.collaborators.toLocaleString('es-CO')} ${team.collaborators === 1 ? 'colaborador' : 'colaboradores'}`,
    ].filter(Boolean);
    return `Equipo a cargo: ${parts.join(' · ')}`;
  }, [radial.displayedNode]);
  const wheelContext = useMemo(
    () => ({
      currentKey: radial.displayedNode?.nodeKey ?? null,
      focus: radial.focusNode,
    }),
    [radial.displayedNode?.nodeKey, radial.focusNode]
  );
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const key = radial.displayedNode?.nodeKey;
    if (!key) return;
    setUserExpanded((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, [radial.displayedNode?.nodeKey]);

  const toggleExpanded = useCallback((id: string) => {
    setUserExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAll = () => {
    setUserExpanded(collectExpandableIds(radial.panelForest));
  };

  const collapseAll = () => {
    setUserExpanded(new Set());
  };

  const areasForEdit = useMemo(() => {
    if (editableAreaIds == null) return areas;
    return areas.filter((area) =>
      editableAreaIds.some((allowedId) => String(allowedId) === String(area.id))
    );
  }, [areas, editableAreaIds]);

  const areasForFilter = useMemo(() => {
    if (catalogAreaIds == null) return areas;
    return areas.filter((a) => catalogAreaIds.includes(a.id));
  }, [areas, catalogAreaIds]);

  const rolesForPlanta = useMemo(() => {
    if (!shouldExcludeLiteAndDocenteFromPlantaView(plantaAccess)) return roles;
    return roles.filter((r) => !isLiteOrDocenteRoleName(r.name));
  }, [roles, plantaAccess]);

  const activeFilterChips = useMemo(() => {
    const nameOf = (list: { id: number | string; name: string }[], id: string) =>
      list.find((item) => String(item.id) === id)?.name ?? id;
    const chips: { key: Exclude<keyof Filters, 'search'>; label: string }[] = [];
    if (filters.areaId && !lockedAreaId) {
      chips.push({ key: 'areaId', label: `Área: ${nameOf(areasForFilter, filters.areaId)}` });
    }
    if (filters.schoolId) {
      chips.push({ key: 'schoolId', label: `Escuela: ${nameOf(schools, filters.schoolId)}` });
    }
    if (filters.programId) {
      chips.push({ key: 'programId', label: `Programa: ${nameOf(programs, filters.programId)}` });
    }
    if (filters.roleId) {
      chips.push({ key: 'roleId', label: `Rol: ${nameOf(rolesForPlanta, filters.roleId)}` });
    }
    const flags = [
      ['withoutSchool', 'Sin escuela'],
      ['withoutProgram', 'Sin programa'],
      ['withoutRole', 'Sin rol'],
      ['withoutEduEmail', 'Sin correo CUN'],
      ['withoutDocument', 'Sin identificación'],
    ] as const;
    for (const [key, label] of flags) {
      if (filters[key]) chips.push({ key, label });
    }
    return chips;
  }, [filters, lockedAreaId, areasForFilter, schools, programs, rolesForPlanta]);

  const canCreate =
    !isLiteUser && (editableAreaIds == null || editableAreaIds.length > 0);

  const rememberFormOpener = () => {
    formOpenerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };

  const openCreate = () => {
    rememberFormOpener();
    setFormError(null);
    setSaveNotice(null);
    setEditing(null);
    setFormMode('create');
    const defaultArea =
      lockedAreaId ||
      (editableAreaIds != null && editableAreaIds.length === 1
        ? String(editableAreaIds[0])
        : '');
    setEditForm({
      ...EMPTY_EDIT_FORM,
      area_id: defaultArea,
      is_active: true,
      create_vacancy: true,
    });
  };

  const openEdit = async (row: PlantaPerson | string) => {
    rememberFormOpener();
    const person =
      typeof row === 'string' ? rows.find((p) => p.id === row) ?? null : row;
    if (!person) return;
    // Histórico por semestre: filas de solo lectura, no son personas de planta.
    if (isSemesterView) return;
    if (!resolveCanEdit(person) && formMode !== 'edit') {
      /* still allow opening for read-only hierarchy */
    }
    setFormError(null);
    setSaveNotice(null);
    setEditing(person);
    setFormMode('edit');
    setEditForm({
      second_in_command_scopes: person.second_in_command_scopes ?? [],
      full_name: person.name,
      document: person.document,
      email: person.email,
      edu_email: person.edu_email,
      phone: person.phone,
      address: person.address ?? '',
      cv_url: person.cv_url ?? '',
      area_id: person.area_id != null ? String(person.area_id) : '',
      school_id: person.school_id != null ? String(person.school_id) : '',
      program_id: person.program_id != null ? String(person.program_id) : '',
      role_id: person.role_id != null ? String(person.role_id) : '',
      is_active: person.status === 'active',
      create_vacancy: true,
      ...contractFormFields(person.contract),
    });
    try {
      const detail = await getPlantaPerson(Number(person.id));
      const mapped = mapPlantaFromApi(detail as Record<string, unknown>);
      mapped.can_edit = resolveCanEdit(mapped);
      setEditing({
        ...person,
        ...mapped,
        manager_id: person.manager_id,
        manager_name: person.manager_name,
        manager_role_name: person.manager_role_name,
      });
      setEditForm({
        second_in_command_scopes: mapped.second_in_command_scopes ?? [],
        full_name: mapped.name,
        document: mapped.document,
        email: mapped.email,
        edu_email: mapped.edu_email,
        phone: mapped.phone,
        address: mapped.address ?? '',
        cv_url: mapped.cv_url ?? '',
        area_id: mapped.area_id != null ? String(mapped.area_id) : '',
        school_id: mapped.school_id != null ? String(mapped.school_id) : '',
        program_id: mapped.program_id != null ? String(mapped.program_id) : '',
        role_id: mapped.role_id != null ? String(mapped.role_id) : '',
        is_active: mapped.status === 'active',
        create_vacancy: true,
        ...contractFormFields(mapped.contract),
      });
    } catch {
      /* keep list row data */
    }
  };

  useEffect(() => {
    if (!formMode) return;
    let cancelled = false;
    const areaId = editForm.area_id ? Number(editForm.area_id) : undefined;
    (async () => {
      try {
        const s = await getCatalogSchools(
          areaId != null && Number.isFinite(areaId) ? { area_id: areaId } : undefined
        );
        if (!cancelled) setEditSchools(Array.isArray(s) ? s : []);
      } catch {
        if (!cancelled) setEditSchools([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formMode, editForm.area_id]);

  useEffect(() => {
    if (!formMode) return;
    let cancelled = false;
    const schoolId = editForm.school_id ? Number(editForm.school_id) : undefined;
    (async () => {
      try {
        const p = await getCatalogPrograms(
          schoolId != null && Number.isFinite(schoolId)
            ? { school_id: schoolId }
            : undefined
        );
        if (!cancelled) setEditPrograms(Array.isArray(p) ? p : []);
      } catch {
        if (!cancelled) setEditPrograms([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formMode, editForm.school_id]);

  const closeEdit = () => {
    setEditing(null);
    setFormMode(null);
    setFormError(null);
    const back = formOpenerRef.current;
    formOpenerRef.current = null;
    requestAnimationFrame(() => back?.focus());
  };

  const switchListStatus = (next: 'active' | 'inactive') => {
    if (next === listStatus) return;
    setListStatus(next);
    setSaveNotice(null);
    setUserExpanded(new Set());
    radial.reset();
  };

  const switchSemester = (next: string) => {
    if (next === semester) return;
    setSemester(next);
    setUserExpanded(new Set());
    radial.reset();
  };

  const switchPlanView = (next: PlanView) => {
    if (next === planView) return;
    setPlanView(next);
    if (next === 'semesters') setListStatus('active');
    setSaveNotice(null);
    setUserExpanded(new Set());
    // Un área retirada elegida en el filtro deja de existir en la vista actual.
    if (next === 'current') {
      const clearArea = (f: Filters): Filters =>
        f.areaId ? { ...f, areaId: '', schoolId: '', programId: '' } : f;
      setFilters(clearArea);
      setApplied(clearArea);
    }
    radial.reset();
  };

  useEffect(() => {
    if (!formMode && !assignFor && !changeManagerFor && !removeTarget) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (removeTarget) {
        setRemoveTarget(null);
        return;
      }
      if (changeManagerFor) {
        setChangeManagerFor(null);
        return;
      }
      if (assignFor) {
        setAssignFor(null);
        return;
      }
      if (formMode) closeEdit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assignFor, changeManagerFor, formMode, removeTarget]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formMode) return;
    setFormError(null);
    setSaveNotice(null);
    if (!editForm.full_name.trim()) {
      setFormError('El nombre es obligatorio');
      return;
    }
    if (editForm.cv_url.trim() && !/^https?:\/\/\S+$/i.test(editForm.cv_url.trim())) {
      setFormError('El enlace de la hoja de vida debe empezar por http:// o https://');
      return;
    }
    if (formMode === 'create' && !editForm.document.trim()) {
      setFormError('La identificación es obligatoria');
      return;
    }
    if (formMode === 'create' && !editForm.edu_email.trim()) {
      setFormError('El correo institucional es obligatorio');
      return;
    }
    if (formMode === 'create' && !editForm.area_id) {
      setFormError('El área es obligatoria');
      return;
    }
    // Áreas administrativas sin escuelas: ahí la escuela no se exige.
    if (formMode === 'create' && !editForm.school_id && editSchools.length > 0) {
      setFormError('La escuela es obligatoria');
      return;
    }
    // Solo los docentes necesitan contrato; LITE y demás roles pueden ir sin él.
    const selectedRole = roles.find((r) => String(r.id) === editForm.role_id);
    if (
      formMode === 'create' &&
      isDocenteRoleName(selectedRole?.name) &&
      !editForm.contract_schedule
    ) {
      setFormError('Elige el tipo de contrato: tiempo completo o medio tiempo');
      return;
    }
    if (
      editForm.contract_start &&
      editForm.contract_end &&
      editForm.contract_end < editForm.contract_start
    ) {
      setFormError('La fecha de fin del contrato no puede ser anterior a la de inicio');
      return;
    }
    const contractPayload = editForm.contract_schedule
      ? {
          schedule: editForm.contract_schedule,
          type: editForm.contract_type || null,
          modality: editForm.contract_modality || null,
          start_date: editForm.contract_start || null,
          end_date: editForm.contract_end || null,
        }
      : null;
    setSaving(true);
    try {
      if (formMode === 'create') {
        await createPlantaPerson({
          full_name: editForm.full_name.trim(),
          document: editForm.document.trim(),
          email: editForm.email.trim() || null,
          edu_email: editForm.edu_email.trim() || null,
          phone: editForm.phone.trim() || null,
          address: editForm.address.trim() || null,
          cv_url: editForm.cv_url.trim() || null,
          area_id: editForm.area_id ? Number(editForm.area_id) : null,
          school_id: editForm.school_id ? Number(editForm.school_id) : null,
          program_id: editForm.program_id ? Number(editForm.program_id) : null,
          role_id: editForm.role_id ? Number(editForm.role_id) : null,
          is_active: editForm.is_active,
          contract: contractPayload,
        });
        closeEdit();
        setSaveNotice('Persona creada correctamente.');
        if (listStatus !== 'active' && editForm.is_active) {
          setListStatus('active');
        } else {
          await loadList({ silent: true });
        }
        return;
      }

      if (!editing) return;
      const wasActive = editing.status === 'active';
      const becameInactive = wasActive && !editForm.is_active;
      const result = (await updatePlantaPerson(Number(editing.id), {
        second_in_command_scopes: editForm.second_in_command_scopes,
        full_name: editForm.full_name.trim(),
        document: editForm.document.trim() || undefined,
        email: editForm.email.trim() || null,
        edu_email: editForm.edu_email.trim() || null,
        phone: editForm.phone.trim() || null,
        address: editForm.address.trim() || null,
        cv_url: editForm.cv_url.trim() || null,
        area_id: editForm.area_id ? Number(editForm.area_id) : null,
        school_id: editForm.school_id ? Number(editForm.school_id) : null,
        program_id: editForm.program_id ? Number(editForm.program_id) : null,
        role_id: editForm.role_id ? Number(editForm.role_id) : null,
        is_active: editForm.is_active,
        ...(becameInactive ? { create_vacancy: editForm.create_vacancy } : {}),
        ...(editForm.contract_dirty ? { contract: contractPayload } : {}),
      })) as Record<string, unknown>;

      const createdVacancyId =
        result?.created_vacancy_id != null
          ? String(result.created_vacancy_id)
          : null;

      closeEdit();

      if (becameInactive && createdVacancyId) {
        setSaveNotice('Persona inactivada y vacante creada automáticamente.');
      } else if (becameInactive) {
        setSaveNotice('Persona inactivada.');
      } else if (!wasActive && editForm.is_active) {
        setSaveNotice('Persona reactivada.');
      }

      await loadList({ silent: true });
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'No se pudo guardar los cambios'
      );
    } finally {
      setSaving(false);
    }
  };

  const patchManager = async (
    personId: string,
    managerId: number | null,
    followOrganigrama = false
  ) => {
    setMutating(true);
    setFormError(null);
    try {
      await updatePlantaOrgParent(Number(personId), managerId, {
        followOrganigrama,
      });
      await loadList({ silent: true });
      setSaveNotice(
        followOrganigrama
          ? 'Se restauró la posición del organigrama (solo en Planta Activa).'
          : 'Jerarquía actualizada en Planta Activa. El Organigrama no se modificó.'
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'No se pudo actualizar el responsable'
      );
      throw err;
    } finally {
      setMutating(false);
    }
  };

  const handleAssign = async (personIds: string[]) => {
    if (!assignFor) return;
    const managerId = Number(assignFor.id);
    setMutating(true);
    try {
      for (const id of personIds) {
        await updatePlantaOrgParent(Number(id), managerId);
      }
      await loadList({ silent: true });
      setAssignFor(null);
      setSaveNotice(
        personIds.length === 1
          ? 'Colaborador asignado en Planta Activa. El Organigrama no se modificó.'
          : `${personIds.length} colaboradores asignados en Planta Activa. El Organigrama no se modificó.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'No se pudo asignar el colaborador'
      );
    } finally {
      setMutating(false);
    }
  };

  const openAssign = (personId: string) => {
    if (!canMutateOrg) return;
    const person = rows.find((p) => p.id === personId);
    if (!person || !resolveCanEdit(person)) return;
    setAssignFor(person);
  };

  const personCanEditDrawer =
    formMode === 'create' || (editing != null && resolveCanEdit(editing));

  const planViewToggle = canSeeHistory ? (
    <div
      role="group"
      aria-label="Vista de planta"
      className="flex gap-1 p-1 rounded-2xl bg-orbit-interactive/80 w-fit"
    >
      {(
        [
          ['current', 'Actual', 'Planta como la ve todo el mundo'],
          [
            'historic',
            'Histórico',
            'Incluye áreas retiradas de ORBIT',
          ],
          [
            'semesters',
            'Por semestre',
            'Planta por semestre desde 2020, según el histórico de contratos',
          ],
        ] as const
      ).map(([key, label, desc]) => (
        <button
          key={key}
          type="button"
          onClick={() => switchPlanView(key)}
          aria-pressed={planView === key}
          title={desc}
          className={cn(
            'px-4 py-2 rounded-xl text-sm font-bold transition-colors',
            planView === key
              ? key !== 'current'
                ? 'bg-orbit-warning/20 text-orbit-text shadow-sm'
                : 'bg-orbit-elevated text-orbit-text shadow-sm'
              : 'text-orbit-muted hover:text-orbit-text-secondary'
          )}
        >
          {label}
        </button>
      ))}
    </div>
  ) : null;

  const semesterSelect = isSemesterView ? (
    <label className="inline-flex items-center gap-2 rounded-2xl bg-orbit-interactive/80 p-1 pl-3">
      <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
        Semestre
      </span>
      <select
        value={semester}
        onChange={(e) => switchSemester(e.target.value)}
        className="cursor-pointer rounded-xl bg-orbit-elevated px-3 py-2 text-sm font-bold text-orbit-text shadow-sm focus:outline-none focus:ring-2 focus:ring-orbit-primary/30"
      >
        {semesterOptions.map((code) => (
          <option key={code} value={code}>
            {code} · {code.endsWith('-1') ? 'ene–jun' : 'jul–dic'}
          </option>
        ))}
      </select>
    </label>
  ) : null;

  return (
    <div className="space-y-8 min-w-0">
      <Header
        title="Planta Activa"
        subtitle={
          isSemesterView
            ? `Personas con contrato en el semestre ${semester}`
            : listStatus === 'active'
            ? 'Personas con estado activo en el sistema'
            : 'Personas inactivas en el sistema'
        }
        onOpenVacancyFromNotification={onOpenVacancyFromNotification}
      />

      {includeRetired && !isSemesterView && (
        <div className="rounded-2xl border border-orbit-warning/40 bg-orbit-warning/10 px-4 py-3 text-sm text-orbit-text">
          <span className="font-bold">Vista histórica.</span> Incluye las áreas
          retiradas de ORBIT.
        </div>
      )}

      {listStatus === 'active' && !isSemesterView && !loading && orgGraph == null && (
        <div className="rounded-2xl border border-orbit-warning/40 bg-orbit-warning/10 px-4 py-3 text-sm text-orbit-text">
          No se pudo cargar el organigrama. Las personas aparecen sin
          responsable visual.
        </div>
      )}

      {/* La columna de la rueda mide lo que ocupa el aro (≈1.1 × 0.44 × alto
          + halo), así la tabla gana el espacio que antes quedaba en blanco. */}
      <div className="grid items-start gap-3 md:grid-cols-[300px_minmax(0,1fr)] lg:grid-cols-[350px_minmax(0,1fr)] xl:grid-cols-[390px_minmax(0,1fr)]">
        <div className="md:sticky md:top-4 md:self-start md:-ml-6 lg:-ml-8">
          <RadialNavigation
            entries={radial.entries}
            activeKey={radial.activeKey}
            centerNode={radial.centerNode}
            centerTitle={radial.centerTitle}
            centerSubtitle={radial.centerSubtitle}
            centerArea={radial.centerArea}
            canGoBack={radial.canGoBack || listStatus === 'inactive'}
            loading={loading}
            onSelect={radial.selectEntry}
            onHighlight={radial.highlightEntry}
            onBack={() => {
              if (radial.canGoBack) radial.goBack();
              else switchListStatus('active');
            }}
          />
        </div>
        {/* En md+ la columna mide lo mismo que la rueda (RadialNavigation) y la
            lista hace scroll dentro de su recuadro en vez de alargar la página. */}
        <div className="min-w-0 space-y-4 md:flex md:flex-col md:h-[540px] lg:h-[640px] xl:h-[720px]">

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
        {!isSemesterView && (
        <div
          data-tutorial="planta-status"
          className="flex gap-1 p-1 rounded-2xl bg-orbit-interactive/80 w-fit"
        >
          {(
            [
              ['active', 'Activos'],
              ['inactive', 'Inactivos'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => switchListStatus(key)}
              className={cn(
                'px-4 py-2 rounded-xl text-sm font-bold transition-colors',
                listStatus === key
                  ? 'bg-orbit-elevated text-orbit-text shadow-sm'
                  : 'text-orbit-muted hover:text-orbit-text-secondary'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        )}

        {planViewToggle}
        {semesterSelect}
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <div
            role="group"
            aria-label="Descargar Excel"
            className="inline-flex flex-wrap items-center gap-2"
          >
            <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
              Descargar Excel
            </span>
            {(
              [
                [
                  'planta',
                  'Planta general',
                  'Toda la planta con jerarquía, equipos y resúmenes',
                ],
                ['docentes', 'Docentes', 'Solo docentes, con el enlace a su hoja de vida'],
              ] as const
            ).map(([kind, label, desc]) => (
              <button
                key={kind}
                type="button"
                onClick={() => void handleExportExcel(kind)}
                disabled={exporting || loading || rows.length === 0}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-orbit-border bg-orbit-elevated px-4 py-2 text-sm font-bold text-orbit-text shadow-sm transition-all hover:-translate-y-px hover:border-orbit-primary hover:bg-orbit-primary hover:text-white hover:shadow-md active:translate-y-0 disabled:pointer-events-none disabled:opacity-40"
                title={`${desc}${hasActiveQuery ? ' (solo lo que coincide con la búsqueda y los filtros)' : ''}`}
              >
                <ArrowDownTrayIcon className="h-4 w-4" />
                {exporting && exportingKind === kind ? 'Generando…' : label}
              </button>
            ))}
          </div>
        {canCreate && !isSemesterView && (
          <button
            type="button"
            onClick={openCreate}
            data-tutorial="planta-create"
            className="glass-button-primary inline-flex items-center gap-2 px-4 py-2.5 text-sm font-bold"
          >
            <PlusIcon className="h-4 w-4" />
            Nueva persona
          </button>
        )}
        </div>
      </div>

      {exportError && (
        <div className="rounded-2xl border border-orbit-danger/40 bg-orbit-danger/10 px-5 py-3 text-sm text-orbit-danger">
          {exportError}
        </div>
      )}

      {saveNotice && (
        <div className="rounded-2xl border border-orbit-success/30 bg-orbit-success/10 px-5 py-3 text-sm text-orbit-success flex items-center justify-between gap-3">
          <span>{saveNotice}</span>
          <button
            type="button"
            onClick={() => setSaveNotice(null)}
            className="text-orbit-success hover:text-orbit-success shrink-0"
            aria-label="Cerrar aviso"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      <div data-tutorial="planta-filters" className="glass-panel p-4 space-y-3 min-w-0">
        <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-orbit-muted" />
            <input
              value={filters.search}
              onChange={(e) =>
                setFilters((f) => ({ ...f, search: e.target.value }))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyFilters();
              }}
              placeholder="Buscar por nombre, correo o cédula…"
              className={cn(PLANTA_SELECT_CLASS, 'pl-10')}
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFiltersOpen((o) => !o)}
              className={cn(
                'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold border transition-colors',
                filtersOpen || activeFilterCount > 0
                  ? 'bg-orbit-primary/10 border-orbit-primary/30 text-orbit-primary'
                  : 'bg-orbit-bg-secondary border-orbit-border/80 text-orbit-text-secondary hover:bg-orbit-bg-secondary'
              )}
              aria-expanded={filtersOpen}
            >
              <FunnelIcon className="h-4 w-4" />
              Filtros
              {activeFilterCount > 0 && (
                <span className="min-w-5 h-5 px-1.5 rounded-md bg-orbit-primary text-white text-[10px] flex items-center justify-center">
                  {activeFilterCount}
                </span>
              )}
              <ChevronDownIcon
                className={cn(
                  'h-4 w-4 transition-transform',
                  filtersOpen && 'rotate-180'
                )}
              />
            </button>
          </div>
        </div>

        {activeFilterChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {activeFilterChips.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-orbit-primary/30 bg-orbit-primary/10 py-1 pl-3 pr-1 text-xs font-semibold text-orbit-primary"
              >
                <span className="truncate">{chip.label}</span>
                <button
                  type="button"
                  onClick={() => removeFilter(chip.key)}
                  className="rounded-full p-0.5 hover:bg-orbit-primary/15"
                  aria-label={`Quitar filtro ${chip.label}`}
                >
                  <XMarkIcon className="h-3.5 w-3.5" />
                </button>
              </span>
            ))}
            {activeFilterChips.length > 1 && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs font-bold text-orbit-muted hover:text-orbit-text"
              >
                Quitar todos
              </button>
            )}
          </div>
        )}

        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden min-w-0"
            >
              <div className="pt-3 border-t border-orbit-border space-y-4 min-w-0">
                <div className="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-4 gap-3 min-w-0">
                  <label className="space-y-1.5 min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                      Área
                    </span>
                    <select
                      value={filters.areaId}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          areaId: e.target.value,
                          schoolId: '',
                          programId: '',
                        }))
                      }
                      disabled={Boolean(lockedAreaId)}
                      className={cn(
                        PLANTA_SELECT_CLASS,
                        lockedAreaId && 'opacity-70 cursor-not-allowed'
                      )}
                    >
                      {!lockedAreaId && <option value="">Todas</option>}
                      {areasForFilter.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1.5 min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                      Escuela
                    </span>
                    <select
                      value={filters.schoolId}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          schoolId: e.target.value,
                          programId: '',
                        }))
                      }
                      className={PLANTA_SELECT_CLASS}
                    >
                      <option value="">Todas</option>
                      {schools.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1.5 min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                      Programa
                    </span>
                    <select
                      value={filters.programId}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, programId: e.target.value }))
                      }
                      className={PLANTA_SELECT_CLASS}
                    >
                      <option value="">Todos</option>
                      {programs.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1.5 min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-orbit-muted">
                      Rol
                    </span>
                    <select
                      value={filters.roleId}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, roleId: e.target.value }))
                      }
                      className={PLANTA_SELECT_CLASS}
                    >
                      <option value="">Todos</option>
                      {rolesForPlanta.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap gap-4">
                  {(
                    [
                      ['withoutSchool', 'Sin escuela'],
                      ['withoutProgram', 'Sin programa'],
                      ['withoutRole', 'Sin rol'],
                      ['withoutEduEmail', 'Sin correo CUN'],
                      ['withoutDocument', 'Sin identificación'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="inline-flex items-center gap-2 text-sm text-orbit-text-secondary cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={filters[key]}
                        onChange={(e) =>
                          setFilters((f) => ({ ...f, [key]: e.target.checked }))
                        }
                        className="rounded border-orbit-border text-orbit-primary focus:ring-violet-400"
                      />
                      {label}
                    </label>
                  ))}
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      clearFilters();
                      setFiltersOpen(false);
                    }}
                    className="glass-button-secondary px-4 py-2 text-sm font-bold"
                  >
                    Limpiar
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="text-sm text-orbit-muted">
            {loading ? (
              <span className="inline-block h-4 w-40 animate-pulse rounded bg-orbit-interactive align-middle" />
            ) : listStatus === 'active'
                ? `${total.toLocaleString('es-CO')} persona${total === 1 ? '' : 's'} activa${total === 1 ? '' : 's'}`
                : `${total.toLocaleString('es-CO')} persona${total === 1 ? '' : 's'} inactiva${total === 1 ? '' : 's'}`}
          </p>
          {!loading && (
            <p className="text-xs text-orbit-muted">
              {forest.counts.coordinators} coordinadores · {forest.counts.leaders}{' '}
              líderes · {forest.counts.collaborators} colaboradores
              {listStatus === 'active' && orgGraph && (
                <span
                  title="Los cambios hechos aquí se guardan en Planta Activa y no modifican el Organigrama."
                >
                  {' '}· Árbol base: {orgGraph.version.name}
                  {orgGraph.version.period_label
                    ? ` (${orgGraph.version.period_label})`
                    : ''}
                </span>
              )}
            </p>
          )}
        </div>
        {/* En la vista por niveles no hay nada que expandir. */}
        {!loading && !hasActiveQuery && !radial.displayedNode && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={expandAll}
            disabled={loading}
            className="glass-button-secondary px-3 py-1.5 text-xs font-bold disabled:opacity-40"
          >
            Expandir todos
          </button>
          <button
            type="button"
            onClick={collapseAll}
            disabled={loading}
            className="glass-button-secondary px-3 py-1.5 text-xs font-bold disabled:opacity-40"
          >
            Contraer todos
          </button>
        </div>
        )}
      </div>

      {loadError && (
        <div className="rounded-2xl border border-orbit-danger/40 bg-orbit-danger/10 px-5 py-4 text-sm text-orbit-danger">
          {loadError}
        </div>
      )}

      {formError && !formMode && (
        <div className="rounded-2xl border border-orbit-danger/40 bg-orbit-danger/10 px-5 py-4 text-sm text-orbit-danger">
          {formError}
        </div>
      )}

          <div className="flex min-h-[260px] flex-col rounded-2xl border border-orbit-border bg-orbit-surface md:flex-1">
          <div className="shrink-0 border-b border-orbit-border px-4 py-2">
            {hasActiveQuery ? (
              <p className="text-xs font-bold uppercase tracking-widest text-orbit-muted">
                Resultados en toda la planta
              </p>
            ) : (
              <>
                <OrganizationBreadcrumb
                  crumbs={radial.crumbs}
                  onNavigate={radial.goToCrumb}
                />
                {/* Fijo arriba del scroll: de quién es el equipo que se ve abajo. */}
                {displayedTeamLabel && (
                  <p className="px-2 pt-0.5 text-[11px] text-orbit-muted">
                    {displayedTeamLabel}
                  </p>
                )}
              </>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-4">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={
                hasActiveQuery
                  ? searchFocusNode
                    ? `search:${searchFocusNode.nodeKey}`
                    : 'search'
                  : radial.contentKey
              }
              initial={reducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? undefined : { opacity: 0, transition: { duration: 0.15 } }}
              transition={{ duration: reducedMotion ? 0 : 0.3, ease: 'easeOut' }}
            >
              {loading ? (
                // Esqueleto con la forma de las cards: se lee como "cargando",
                // no como cajas vacías.
                <div className="space-y-4" role="status" aria-label="Cargando personas">
                  <div className="h-3 w-48 animate-pulse rounded bg-orbit-interactive" />
                  <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
                    {Array.from({ length: 6 }, (_, i) => (
                      <div
                        key={i}
                        className="flex items-start gap-2.5 rounded-xl border border-orbit-border bg-orbit-surface p-2.5"
                        style={{ animationDelay: `${i * 90}ms` }}
                      >
                        <div className="h-9 w-9 shrink-0 animate-pulse rounded-lg bg-orbit-interactive" />
                        <div className="min-w-0 flex-1 space-y-2 pt-0.5">
                          <div className="h-2.5 w-1/3 animate-pulse rounded bg-orbit-interactive" />
                          <div className="h-3.5 w-2/3 animate-pulse rounded bg-orbit-interactive" />
                          <div className="h-2.5 w-1/2 animate-pulse rounded bg-orbit-interactive" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : searchFocusNode ? (
                // Persona elegida en los resultados: su equipo, como en Activos.
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => setSearchFocusKey(null)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-orbit-primary hover:bg-orbit-primary/10"
                  >
                    <ChevronLeftIcon className="h-4 w-4" />
                    Volver a los resultados
                  </button>
                  <TeamLevelView
                    node={searchFocusNode}
                    onManage={(id) => void openEdit(id)}
                    onAssign={openAssign}
                    onEnter={focusFromSearch}
                    canMutate={canMutateOrg}
                  />
                </div>
              ) : hasActiveQuery ? (
                // Con búsqueda o filtros: lista plana de mayor a menor jerarquía.
                <PlantaSearchResults
                  forest={forest}
                  matches={matchesFilters}
                  onManage={(id) => void openEdit(id)}
                  onAssign={openAssign}
                  onFocus={focusFromSearch}
                  canMutate={canMutateOrg}
                />
              ) : radial.displayedNode ? (
                // Sin búsqueda: solo el nivel que muestra la rueda, sin anidar.
                <TeamLevelView
                  node={radial.displayedNode}
                  onManage={(id) => void openEdit(id)}
                  onAssign={openAssign}
                  onEnter={radial.focusNode}
                  canMutate={canMutateOrg}
                />
              ) : (
                <PlantaWheelProvider value={wheelContext}>
                <OrganizationHierarchy
                  forest={listForest}
                  expandedIds={expandedIds}
                  onToggle={toggleExpanded}
                  onManage={(id) => void openEdit(id)}
                  onAssign={openAssign}
                  canMutate={canMutateOrg}
                  emptyMessage={
                    isSemesterView && rows.length === 0
                      ? 'Sin planta activa registrada'
                      : 'No hay personas que coincidan con los filtros.'
                  }
                  openUnassigned={
                    radial.mode === 'unassigned' ||
                    (hasActiveQuery && listForest.unassigned.length > 0)
                  }
                  unassignedHeading={
                    listStatus === 'inactive' ? 'Sin área' : 'Sin responsable asignado'
                  }
                  unassignedHint={
                    listStatus === 'inactive'
                      ? `${listForest.unassigned.length.toLocaleString('es-CO')} persona${
                          listForest.unassigned.length === 1 ? '' : 's'
                        } inactiva${
                          listForest.unassigned.length === 1 ? '' : 's'
                        } sin área registrada`
                      : undefined
                  }
                  unassignedTone={listStatus === 'inactive' ? 'muted' : 'warning'}
                  unassignedIcon={listStatus === 'inactive' ? 'sin_area.png' : undefined}
                />
                </PlantaWheelProvider>
              )}
            </motion.div>
          </AnimatePresence>
          </div>
          </div>
        </div>
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {formMode && (
              <PersonManagementDrawer
                key="planta-person-drawer"
                mode={formMode}
                  person={editing}
                  people={rows}
                  form={editForm}
                  setForm={setEditForm}
                  areas={areasForEdit}
                  schools={editSchools}
                  programs={editPrograms}
                  roles={rolesForPlanta}
                  areaRequired={editableAreaIds != null}
                  showEmptyAreaOption={editableAreaIds == null}
                  saving={saving}
                  formError={formError}
                  onClose={closeEdit}
                  onSave={handleSave}
                  onAssign={() => editing && openAssign(editing.id)}
                  onChangeManager={() =>
                    canMutateOrg && editing && setChangeManagerFor(editing)
                  }
                  onManageReport={(id) => void openEdit(id)}
                  onRemoveReport={setRemoveTarget}
                  canEditPerson={personCanEditDrawer}
                  graph={orgGraph}
                  canMutateOrg={canMutateOrg}
                  lockStructure={isLiteUser}
                />
            )}
            {assignFor && (
              <AssignCollaboratorModal
                open
                manager={assignFor}
                people={rows}
                graph={orgGraph}
                loading={mutating}
                onClose={() => setAssignFor(null)}
                onAssign={handleAssign}
              />
            )}
            {changeManagerFor && (
              <ChangeManagerModal
                open
                person={changeManagerFor}
                people={rows}
                graph={orgGraph}
                loading={mutating}
                onClose={() => setChangeManagerFor(null)}
                onConfirm={async (managerId, followOrganigrama) => {
                  await patchManager(
                    changeManagerFor.id,
                    managerId,
                    followOrganigrama
                  );
                  setChangeManagerFor(null);
                }}
              />
            )}
            {removeTarget && (
              <div className="fixed inset-0 z-[220] flex items-center justify-center p-4">
                <button
                  type="button"
                  className="absolute inset-0 bg-black/70"
                  onClick={() => setRemoveTarget(null)}
                />
                <div className="relative glass-panel max-w-md w-full p-6 space-y-4">
                  <h2 className="text-lg font-display font-bold text-orbit-text">
                    Quitar colaborador
                  </h2>
                  <p className="text-sm text-orbit-text-secondary">
                    {removeTarget.name} dejará de estar asignado
                    {editing?.name ? ` a ${editing.name}` : ''}.
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      className="glass-button-secondary px-4 py-2 text-sm font-bold"
                      onClick={() => setRemoveTarget(null)}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={mutating}
                      className="glass-button-primary px-4 py-2 text-sm font-bold disabled:opacity-50"
                      onClick={async () => {
                        await patchManager(removeTarget.id, null);
                        setRemoveTarget(null);
                      }}
                    >
                      {mutating ? 'Quitando…' : 'Quitar'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
};
