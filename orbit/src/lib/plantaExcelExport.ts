import type { PlantaPerson } from '@/src/types';
import { getRoleBand, type RoleBand } from '@/src/lib/roleHierarchy';
import {
  teamComposition,
  type OrganizationForest,
  type OrganizationNode,
} from '@/src/lib/organizationTree';

type ExportOptions = {
  people: readonly PlantaPerson[];
  /** Árbol completo de la pestaña: de aquí salen jerarquía y equipos. */
  forest: OrganizationForest;
  status: 'active' | 'inactive';
  /** Texto corto sobre los filtros aplicados; se escribe en el resumen. */
  filterNote?: string | null;
  /** Versión del árbol base, p. ej. "Versión actual (Agosto 2026)". */
  versionLabel?: string | null;
};

type Worksheet = import('exceljs').Worksheet;

const HEADER_FILL = 'FF6D28D9';
const SECTION_FILL = 'FFEDE9FE';

const BAND_LABEL: Record<RoleBand, string> = {
  coordinator: 'Coordinación',
  leader: 'Líder',
  professional: 'Profesional',
  analyst: 'Analista',
  auxiliary: 'Auxiliar',
  faculty: 'Docente',
  other: 'Otro',
};

type TreeInfo = {
  node: OrganizationNode;
  /** Responsables desde la cima hasta el jefe directo. */
  chain: string[];
  /** Jefe directo en el árbol (el mismo que muestran la rueda y la lista). */
  parent: PlantaPerson | null;
  /** Nodos responsables desde la cima hasta el jefe directo. */
  ancestors: OrganizationNode[];
};

function todayStamp() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const collator = new Intl.Collator('es', { sensitivity: 'base' });
const byText = (a: string, b: string) => collator.compare(a, b);
const byName = (a: PlantaPerson, b: PlantaPerson) => byText(a.name, b.name);

function hasEduEmail(p: PlantaPerson) {
  return Boolean(p.edu_email?.trim());
}

/** Indexa cada persona del árbol con su nodo y su cadena de responsables. */
function indexForest(forest: OrganizationForest): Map<string, TreeInfo> {
  const index = new Map<string, TreeInfo>();
  const walk = (node: OrganizationNode, ancestors: OrganizationNode[]) => {
    if (!index.has(node.person.id)) {
      index.set(node.person.id, {
        node,
        chain: ancestors.map((a) => a.person.name),
        parent: ancestors[ancestors.length - 1]?.person ?? null,
        ancestors,
      });
    }
    const next = [...ancestors, node];
    for (const child of node.children) walk(child, next);
  };
  for (const area of forest.areas) {
    for (const school of area.schools) {
      for (const root of school.roots) walk(root, []);
    }
  }
  return index;
}

function styleHeader(sheet: Worksheet, headerRow = 1) {
  const header = sheet.getRow(headerRow);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 30;
  sheet.views = [{ state: 'frozen', ySplit: headerRow, xSplit: 1 }];
  sheet.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: headerRow, column: sheet.columnCount },
  };
}

type Tally = {
  people: number;
  coordinators: number;
  leaders: number;
  collaborators: number;
  noEmail: number;
  seconds: number;
  notInTree: number;
  schools: Set<string>;
  programs: Set<string>;
  coordinatorNames: string[];
};

function newTally(): Tally {
  return {
    people: 0,
    coordinators: 0,
    leaders: 0,
    collaborators: 0,
    noEmail: 0,
    seconds: 0,
    notInTree: 0,
    schools: new Set(),
    programs: new Set(),
    coordinatorNames: [],
  };
}

function addToTally(t: Tally, p: PlantaPerson, band: RoleBand, inTree: boolean) {
  t.people += 1;
  if (band === 'coordinator') {
    t.coordinators += 1;
    t.coordinatorNames.push(p.name);
  } else if (band === 'leader') t.leaders += 1;
  else t.collaborators += 1;
  if (!hasEduEmail(p)) t.noEmail += 1;
  if (p.second_in_command_scopes?.length) t.seconds += 1;
  if (!inTree) t.notInTree += 1;
  if (p.school?.trim()) t.schools.add(p.school.trim());
  if (p.program?.trim()) t.programs.add(p.program.trim());
}

/**
 * Descarga Planta Activa en Excel con toda la información disponible:
 * resumen general, planta completa (con jerarquía y equipo a cargo),
 * resumen por área, por escuela y programa, equipos, segundos al mando y
 * personas sin responsable. exceljs se carga solo al exportar.
 */
export async function downloadPlantaExcel({
  people,
  forest,
  status,
  filterNote,
  versionLabel,
}: ExportOptions): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();

  const tree = indexForest(forest);
  const sorted = [...people].sort(byName);
  const bandOf = (p: PlantaPerson): RoleBand =>
    tree.get(p.id)?.node.band ?? getRoleBand({ roleName: p.role_name, roleCode: p.role_code });
  const statusLabel = status === 'active' ? 'Planta activa' : 'Planta inactiva';

  // ── Totales ────────────────────────────────────────────────────────────
  const total = newTally();
  const byArea = new Map<string, Tally>();
  const bySchoolProgram = new Map<
    string,
    { area: string; school: string; program: string; tally: Tally }
  >();
  for (const p of sorted) {
    const band = bandOf(p);
    const inTree = tree.has(p.id);
    addToTally(total, p, band, inTree);
    const area = p.area?.trim() || 'Sin área';
    if (!byArea.has(area)) byArea.set(area, newTally());
    addToTally(byArea.get(area)!, p, band, inTree);
    const school = p.school?.trim() || 'Sin escuela';
    const program = p.program?.trim() || 'Sin programa';
    const key = `${area}|${school}|${program}`;
    if (!bySchoolProgram.has(key)) {
      bySchoolProgram.set(key, { area, school, program, tally: newTally() });
    }
    addToTally(bySchoolProgram.get(key)!.tally, p, band, inTree);
  }

  // ── Hoja: Resumen ──────────────────────────────────────────────────────
  const summary = wb.addWorksheet('Resumen');
  summary.columns = [
    { key: 'k', width: 38 },
    { key: 'v', width: 60 },
  ];
  summary.addRow([statusLabel]).font = { bold: true, size: 14 };
  summary.addRow([]);
  const info: Array<[string, string | number]> = [
    ['Generado', new Date().toLocaleString('es-CO')],
    ['Árbol base', versionLabel || '—'],
    ['Filtros aplicados', filterNote || 'Ninguno (planta completa)'],
    ['Personas', total.people],
    ['Coordinaciones', total.coordinators],
    ['Líderes', total.leaders],
    ['Colaboradores', total.collaborators],
    ['Segundos al mando', total.seconds],
    ['Áreas', byArea.size],
    ['Escuelas', new Set(sorted.map((p) => p.school?.trim()).filter(Boolean)).size],
    ['Programas', new Set(sorted.map((p) => p.program?.trim()).filter(Boolean)).size],
    ['Sin correo CUN', total.noEmail],
    ['Sin responsable en el árbol', total.notInTree],
  ];
  for (const [k, v] of info) {
    const row = summary.addRow({ k, v });
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { horizontal: 'left', wrapText: true };
  }
  summary.addRow([]);
  summary.addRow(['Hojas del archivo']).font = { bold: true };
  for (const [name, desc] of [
    ['Planta', 'Una fila por persona con todos sus datos, responsable, ruta jerárquica y equipo a cargo.'],
    ['Por área', 'Totales por área: coordinaciones, líderes, colaboradores, escuelas, programas y alertas.'],
    ['Por escuela y programa', 'Totales por área, escuela y programa.'],
    ['Equipos', 'Cada persona con gente a cargo y la composición de su equipo.'],
    ['Segundos al mando', 'Una fila por unidad con su segundo al mando.'],
    ['Sin responsable', 'Personas que todavía no están ubicadas en el árbol.'],
  ]) {
    summary.addRow({ k: name, v: desc }).getCell(2).alignment = { wrapText: true };
  }

  // ── Hoja: Planta ───────────────────────────────────────────────────────
  const planta = wb.addWorksheet('Planta');
  planta.columns = [
    { header: 'Nombre', key: 'name', width: 36 },
    { header: 'Tipo doc.', key: 'type_document', width: 10 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Cargo', key: 'role', width: 36 },
    { header: 'Nivel del cargo', key: 'band', width: 16 },
    { header: 'Área', key: 'area', width: 32 },
    { header: 'Escuela', key: 'school', width: 28 },
    { header: 'Programa', key: 'program', width: 32 },
    { header: 'Correo CUN', key: 'edu_email', width: 34 },
    { header: 'Correo personal', key: 'email', width: 34 },
    { header: 'Teléfono', key: 'phone', width: 16 },
    { header: 'Dirección', key: 'address', width: 32 },
    { header: 'Contacto de emergencia', key: 'emergency_name', width: 32 },
    { header: 'Parentesco del contacto', key: 'emergency_relationship', width: 18 },
    { header: 'Teléfono del contacto', key: 'emergency_phone', width: 18 },
    { header: 'Responsable', key: 'manager', width: 36 },
    { header: 'Documento del responsable', key: 'manager_doc', width: 18 },
    { header: 'Cargo del responsable', key: 'manager_role', width: 32 },
    { header: 'Ruta jerárquica', key: 'chain', width: 70 },
    { header: 'A cargo directo', key: 'direct', width: 10 },
    { header: 'A cargo en total', key: 'reports', width: 10 },
    { header: 'Coordinaciones a cargo', key: 'team_coord', width: 14 },
    { header: 'Líderes a cargo', key: 'team_leaders', width: 10 },
    { header: 'Colaboradores a cargo', key: 'team_collab', width: 14 },
    { header: 'Segundo al mando de', key: 'second', width: 36 },
    { header: 'Ubicado en el árbol', key: 'in_tree', width: 12 },
    { header: 'Estado', key: 'status', width: 10 },
  ];
  for (const p of sorted) {
    const entry = tree.get(p.id);
    const team = entry ? teamComposition(entry.node) : null;
    planta.addRow({
      name: p.name,
      type_document: p.type_document ?? '',
      document: p.document ?? '',
      role: p.role_name ?? '',
      band: BAND_LABEL[bandOf(p)],
      area: p.area ?? '',
      school: p.school ?? '',
      program: p.program ?? '',
      edu_email: p.edu_email ?? '',
      email: p.email ?? '',
      phone: p.phone ?? '',
      address: p.address ?? '',
      emergency_name: p.emergency_contact_name ?? '',
      emergency_relationship: p.emergency_contact_relationship ?? '',
      emergency_phone: p.emergency_contact_phone ?? '',
      // Responsable del árbol (lo que se ve en Planta); si no está en el
      // árbol, el guardado en la ficha.
      manager: entry?.parent?.name ?? p.manager_name ?? '',
      manager_doc: entry?.parent ? entry.parent.document ?? '' : p.manager_document ?? '',
      manager_role: entry?.parent ? entry.parent.role_name ?? '' : p.manager_role_name ?? '',
      chain: entry ? [...entry.chain, p.name].join(' › ') : '',
      direct: entry ? entry.node.children.length : 0,
      reports: team?.total ?? 0,
      team_coord: team?.coordinators ?? 0,
      team_leaders: team?.leaders ?? 0,
      team_collab: team?.collaborators ?? 0,
      second: (p.second_in_command_scopes ?? []).join(', '),
      in_tree: entry ? 'Sí' : 'No',
      status: p.status === 'active' ? 'Activo' : 'Inactivo',
    });
  }
  styleHeader(planta);

  // ── Hoja: Por área ─────────────────────────────────────────────────────
  const areas = wb.addWorksheet('Por área');
  areas.columns = [
    { header: 'Área', key: 'area', width: 36 },
    { header: 'Personas', key: 'people', width: 11 },
    { header: 'Coordinaciones', key: 'coord', width: 14 },
    { header: 'Líderes', key: 'leaders', width: 10 },
    { header: 'Colaboradores', key: 'collab', width: 14 },
    { header: 'Escuelas', key: 'schools', width: 10 },
    { header: 'Programas', key: 'programs', width: 11 },
    { header: 'Segundos al mando', key: 'seconds', width: 12 },
    { header: 'Sin correo CUN', key: 'no_email', width: 12 },
    { header: 'Sin responsable en el árbol', key: 'not_in_tree', width: 14 },
    { header: 'Coordinaciones (nombres)', key: 'coord_names', width: 70 },
  ];
  const tallyRow = (t: Tally) => ({
    people: t.people,
    coord: t.coordinators,
    leaders: t.leaders,
    collab: t.collaborators,
    schools: t.schools.size,
    programs: t.programs.size,
    seconds: t.seconds,
    no_email: t.noEmail,
    not_in_tree: t.notInTree,
  });
  for (const [area, t] of [...byArea.entries()].sort((a, b) => byText(a[0], b[0]))) {
    areas.addRow({
      area,
      ...tallyRow(t),
      coord_names: [...t.coordinatorNames].sort(byText).join(', '),
    });
  }
  const areaTotal = areas.addRow({ area: 'TOTAL', ...tallyRow(total) });
  areaTotal.font = { bold: true };
  areaTotal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SECTION_FILL } };
  styleHeader(areas);

  // ── Hoja: Por escuela y programa ───────────────────────────────────────
  const programs = wb.addWorksheet('Por escuela y programa');
  programs.columns = [
    { header: 'Área', key: 'area', width: 32 },
    { header: 'Escuela', key: 'school', width: 32 },
    { header: 'Programa', key: 'program', width: 40 },
    { header: 'Personas', key: 'people', width: 11 },
    { header: 'Coordinaciones', key: 'coord', width: 14 },
    { header: 'Líderes', key: 'leaders', width: 10 },
    { header: 'Colaboradores', key: 'collab', width: 14 },
    { header: 'Segundos al mando', key: 'seconds', width: 12 },
    { header: 'Sin correo CUN', key: 'no_email', width: 12 },
  ];
  for (const g of [...bySchoolProgram.values()].sort(
    (a, b) => byText(a.area, b.area) || byText(a.school, b.school) || byText(a.program, b.program)
  )) {
    const { people: count, coord, leaders, collab, seconds, no_email } = tallyRow(g.tally);
    programs.addRow({
      area: g.area,
      school: g.school,
      program: g.program,
      people: count,
      coord,
      leaders,
      collab,
      seconds,
      no_email,
    });
  }
  styleHeader(programs);

  // ── Hoja: Equipos ──────────────────────────────────────────────────────
  const teams = wb.addWorksheet('Equipos');
  teams.columns = [
    { header: 'Responsable', key: 'name', width: 36 },
    { header: 'Cargo', key: 'role', width: 36 },
    { header: 'Nivel del cargo', key: 'band', width: 16 },
    { header: 'Área', key: 'area', width: 32 },
    { header: 'Escuela', key: 'school', width: 28 },
    { header: 'Su responsable', key: 'manager', width: 36 },
    { header: 'A cargo directo', key: 'direct', width: 10 },
    { header: 'A cargo en total', key: 'total', width: 10 },
    { header: 'Coordinaciones', key: 'coord', width: 14 },
    { header: 'Líderes', key: 'leaders', width: 10 },
    { header: 'Colaboradores', key: 'collab', width: 14 },
    { header: 'Equipo directo', key: 'members', width: 90 },
  ];
  for (const p of sorted) {
    const entry = tree.get(p.id);
    if (!entry || entry.node.children.length === 0) continue;
    const team = teamComposition(entry.node);
    teams.addRow({
      name: p.name,
      role: p.role_name ?? '',
      band: BAND_LABEL[entry.node.band],
      area: p.area ?? '',
      school: p.school ?? '',
      manager: entry.chain[entry.chain.length - 1] ?? '',
      direct: entry.node.children.length,
      total: team.total,
      coord: team.coordinators,
      leaders: team.leaders,
      collab: team.collaborators,
      members: entry.node.children
        .map((c) => c.person.name)
        .sort(byText)
        .join(', '),
    });
  }
  styleHeader(teams);

  // ── Hoja: Segundos al mando ────────────────────────────────────────────
  const seconds = wb.addWorksheet('Segundos al mando');
  seconds.columns = [
    { header: 'Unidad', key: 'scope', width: 36 },
    { header: 'Segundo al mando', key: 'name', width: 36 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Cargo', key: 'role', width: 36 },
    { header: 'Área', key: 'area', width: 32 },
    { header: 'Escuela', key: 'school', width: 28 },
    { header: 'Correo CUN', key: 'edu_email', width: 34 },
    { header: 'Teléfono', key: 'phone', width: 16 },
    { header: 'Responsable', key: 'manager', width: 36 },
    { header: 'Cargo del responsable', key: 'manager_role', width: 32 },
  ];
  const secondRows = sorted
    .flatMap((p) => (p.second_in_command_scopes ?? []).map((scope) => ({ scope, p })))
    .sort((a, b) => byText(a.scope, b.scope) || byName(a.p, b.p));
  for (const { scope, p } of secondRows) {
    seconds.addRow({
      scope,
      name: p.name,
      document: p.document ?? '',
      role: p.role_name ?? '',
      area: p.area ?? '',
      school: p.school ?? '',
      edu_email: p.edu_email ?? '',
      phone: p.phone ?? '',
      manager: p.manager_name ?? '',
      manager_role: p.manager_role_name ?? '',
    });
  }
  styleHeader(seconds);

  // ── Hoja: Sin responsable ──────────────────────────────────────────────
  const loose = wb.addWorksheet('Sin responsable');
  loose.columns = [
    { header: 'Nombre', key: 'name', width: 36 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Cargo', key: 'role', width: 36 },
    { header: 'Área', key: 'area', width: 32 },
    { header: 'Escuela', key: 'school', width: 28 },
    { header: 'Programa', key: 'program', width: 32 },
    { header: 'Correo CUN', key: 'edu_email', width: 34 },
  ];
  for (const p of sorted) {
    if (tree.has(p.id)) continue;
    loose.addRow({
      name: p.name,
      document: p.document ?? '',
      role: p.role_name ?? '',
      area: p.area ?? '',
      school: p.school ?? '',
      program: p.program ?? '',
      edu_email: p.edu_email ?? '',
    });
  }
  styleHeader(loose);

  await saveWorkbook(wb, `planta-${status === 'active' ? 'activa' : 'inactiva'}-${todayStamp()}.xlsx`);
}

async function saveWorkbook(wb: import('exceljs').Workbook, fileName: string) {
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Excel solo de docentes, pensado para Operaciones: cada docente con su LITE,
 * su coordinador, área, escuela, programa, datos de contacto y enlace a la
 * hoja de vida. LITE y coordinador salen del árbol de Planta (el mismo que ve
 * la rueda): el primer responsable hacia arriba con nivel Líder y el primero
 * con nivel Coordinación. Si el docente no está en el árbol, el LITE es el
 * responsable guardado en su ficha.
 *
 * El enlace (cv_url) se cargó solo para docentes activos de la Base
 * Consolidada (Viviana / Tania) o se escribió a mano en la ficha.
 */
export async function downloadDocentesExcel({
  people,
  forest,
  status,
  filterNote,
}: Omit<ExportOptions, 'versionLabel'>): Promise<number> {
  const tree = indexForest(forest);
  const bandOf = (p: PlantaPerson): RoleBand =>
    tree.get(p.id)?.node.band ?? getRoleBand({ roleName: p.role_name, roleCode: p.role_code });
  const docentes = people.filter((p) => bandOf(p) === 'faculty').sort(byName);
  if (docentes.length === 0) return 0;

  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();

  // ── Datos de cada docente ──────────────────────────────────────────────
  type Boss = { id: string; name: string; document: string; email: string; phone: string; role: string };
  const boss = (p: PlantaPerson | null | undefined): Boss | null =>
    p
      ? {
          id: p.id,
          name: p.name,
          document: p.document ?? '',
          email: p.edu_email?.trim() || p.email?.trim() || '',
          phone: p.phone ?? '',
          role: p.role_name ?? '',
        }
      : null;
  const nearest = (ancestors: OrganizationNode[], band: RoleBand) => {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (ancestors[i].band === band) return ancestors[i].person;
    }
    return null;
  };

  type Row = {
    p: PlantaPerson;
    lite: Boss | null;
    /** LITE tomado de la ficha (no del árbol). */
    liteFromRecord: boolean;
    coord: Boss | null;
    direct: Boss | null;
    cvUrl: string;
    issues: string[];
  };
  const rows: Row[] = docentes.map((p) => {
    const entry = tree.get(p.id);
    // Docente fuera del árbol: se usa el LITE de su ficha y, si ese LITE sí
    // está en el árbol, sus responsables (coordinador) desde ahí.
    const liteEntry = !entry && p.manager_id != null ? tree.get(String(p.manager_id)) : undefined;
    const ancestors = entry?.ancestors ?? (liteEntry ? [...liteEntry.ancestors, liteEntry.node] : []);
    let lite = boss(nearest(ancestors, 'leader'));
    let liteFromRecord = false;
    if (!lite && !entry && p.manager_name && p.manager_name !== 'Fuera de tu alcance') {
      lite = {
        id: `record:${p.manager_id ?? p.manager_name}`,
        name: p.manager_name,
        document: p.manager_document ?? '',
        email: '',
        phone: '',
        role: p.manager_role_name ?? '',
      };
      liteFromRecord = true;
    }
    const coord = boss(nearest(ancestors, 'coordinator'));
    const cvUrl = p.cv_url?.trim() || '';
    const issues = [
      !cvUrl && 'Sin hoja de vida',
      !lite && 'Sin LITE',
      !coord && 'Sin coordinador',
      !p.edu_email?.trim() && 'Sin correo CUN',
      !p.program?.trim() && 'Sin programa',
      !p.school?.trim() && 'Sin escuela',
    ].filter((x): x is string => Boolean(x));
    return {
      p,
      lite,
      liteFromRecord,
      coord,
      direct: boss(entry?.parent ?? null),
      cvUrl,
      issues,
    };
  });

  const count = (pred: (r: Row) => boolean) => rows.filter(pred).length;
  const uniq = (values: Array<string | undefined | null>) =>
    new Set(values.map((v) => v?.trim()).filter(Boolean)).size;
  const withCv = count((r) => Boolean(r.cvUrl));
  const linkCell = (url: string) =>
    url ? { text: 'Ver hoja de vida', hyperlink: url } : 'Sin hoja de vida';
  const styleLink = (cell: import('exceljs').Cell, url: string) => {
    cell.font = url
      ? { color: { argb: 'FF2563EB' }, underline: true }
      : { color: { argb: 'FF9CA3AF' }, italic: true };
  };

  // ── Hoja: Resumen ──────────────────────────────────────────────────────
  const summary = wb.addWorksheet('Resumen');
  summary.columns = [
    { key: 'k', width: 38 },
    { key: 'v', width: 70 },
  ];
  summary.addRow([`Docentes — ${status === 'active' ? 'planta activa' : 'planta inactiva'}`]).font = {
    bold: true,
    size: 14,
  };
  summary.addRow([]);
  const info: Array<[string, string | number]> = [
    ['Generado', new Date().toLocaleString('es-CO')],
    ['Filtros aplicados', filterNote || 'Ninguno'],
    ['Docentes', rows.length],
    ['Coordinadores', uniq(rows.map((r) => r.coord?.id))],
    ['LITEs', uniq(rows.map((r) => r.lite?.id))],
    ['Áreas', uniq(rows.map((r) => r.p.area))],
    ['Escuelas', uniq(rows.map((r) => r.p.school))],
    ['Programas', uniq(rows.map((r) => r.p.program))],
    ['Con hoja de vida', withCv],
    ['Sin hoja de vida', rows.length - withCv],
    ['Sin LITE', count((r) => !r.lite)],
    ['Sin coordinador', count((r) => !r.coord)],
    ['Sin correo CUN', count((r) => !r.p.edu_email?.trim())],
  ];
  for (const [k, v] of info) {
    const row = summary.addRow({ k, v });
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { horizontal: 'left', wrapText: true };
  }
  summary.addRow([]);
  summary.addRow(['Cómo se calcula']).font = { bold: true };
  for (const [k, v] of [
    ['LITE', 'Primer responsable con nivel Líder hacia arriba en el árbol de Planta. Si el docente no está en el árbol, el LITE guardado en su ficha.'],
    ['Coordinador', 'Primer responsable con nivel Coordinación hacia arriba en el árbol de Planta (normalmente el coordinador de escuela). Si el docente no está en el árbol, el coordinador de su LITE.'],
    ['Hoja de vida', 'Cargada para docentes activos según la Base Consolidada (Operaciones) o escrita a mano en la ficha de la persona.'],
  ]) {
    summary.addRow({ k, v }).getCell(2).alignment = { wrapText: true };
  }
  summary.addRow([]);
  summary.addRow(['Hojas del archivo']).font = { bold: true };
  for (const [k, v] of [
    ['Docentes', 'Una fila por docente: datos personales, área, escuela, programa, LITE, coordinador, jefe directo y hoja de vida.'],
    ['Por coordinador', 'Cada coordinador con sus LITEs, docentes y hojas de vida faltantes.'],
    ['Por LITE', 'Cada LITE con su coordinador, programas y la lista de sus docentes.'],
    ['Por programa', 'Totales por área, escuela y programa.'],
    ['Pendientes', 'Docentes con algún dato por completar (hoja de vida, LITE, coordinador, correo, programa).'],
  ]) {
    summary.addRow({ k, v }).getCell(2).alignment = { wrapText: true };
  }

  // ── Hoja: Docentes ─────────────────────────────────────────────────────
  const sheet = wb.addWorksheet('Docentes');
  sheet.columns = [
    { header: 'Nombre', key: 'name', width: 36 },
    { header: 'Tipo doc.', key: 'type_document', width: 10 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Estado', key: 'status', width: 10 },
    { header: 'Cargo', key: 'role', width: 30 },
    { header: 'Área', key: 'area', width: 28 },
    { header: 'Escuela', key: 'school', width: 28 },
    { header: 'Programa', key: 'program', width: 34 },
    { header: 'Correo CUN', key: 'edu_email', width: 34 },
    { header: 'Correo personal', key: 'email', width: 34 },
    { header: 'Teléfono', key: 'phone', width: 16 },
    { header: 'Dirección', key: 'address', width: 32 },
    { header: 'LITE', key: 'lite', width: 36 },
    { header: 'Documento LITE', key: 'lite_doc', width: 16 },
    { header: 'Correo LITE', key: 'lite_email', width: 34 },
    { header: 'Teléfono LITE', key: 'lite_phone', width: 16 },
    { header: 'Coordinador', key: 'coord', width: 36 },
    { header: 'Documento coordinador', key: 'coord_doc', width: 16 },
    { header: 'Correo coordinador', key: 'coord_email', width: 34 },
    { header: 'Teléfono coordinador', key: 'coord_phone', width: 16 },
    { header: 'Jefe directo', key: 'direct', width: 36 },
    { header: 'Cargo del jefe directo', key: 'direct_role', width: 30 },
    { header: 'Hoja de vida', key: 'cv', width: 20 },
    { header: 'Enlace hoja de vida', key: 'cv_url', width: 60 },
    { header: 'Pendientes', key: 'issues', width: 50 },
  ];
  for (const r of rows) {
    const { p } = r;
    const row = sheet.addRow({
      name: p.name,
      type_document: p.type_document ?? '',
      document: p.document ?? '',
      status: p.status === 'active' ? 'Activo' : 'Inactivo',
      role: p.role_name ?? '',
      area: p.area ?? '',
      school: p.school ?? '',
      program: p.program ?? '',
      edu_email: p.edu_email ?? '',
      email: p.email ?? '',
      phone: p.phone ?? '',
      address: p.address ?? '',
      lite: r.lite ? `${r.lite.name}${r.liteFromRecord ? ' (según ficha)' : ''}` : 'Sin LITE',
      lite_doc: r.lite?.document ?? '',
      lite_email: r.lite?.email ?? '',
      lite_phone: r.lite?.phone ?? '',
      coord: r.coord?.name ?? 'Sin coordinador',
      coord_doc: r.coord?.document ?? '',
      coord_email: r.coord?.email ?? '',
      coord_phone: r.coord?.phone ?? '',
      direct: r.direct?.name ?? '',
      direct_role: r.direct?.role ?? '',
      cv: linkCell(r.cvUrl),
      cv_url: r.cvUrl,
      issues: r.issues.join(', '),
    });
    styleLink(row.getCell('cv'), r.cvUrl);
    for (const key of ['lite', 'coord'] as const) {
      if (!(key === 'lite' ? r.lite : r.coord)) {
        row.getCell(key).font = { color: { argb: 'FFDC2626' }, italic: true };
      }
    }
  }
  styleHeader(sheet);

  // ── Hoja: Por coordinador ──────────────────────────────────────────────
  type Group = { rows: Row[] };
  const groupBy = (keyOf: (r: Row) => string) => {
    const m = new Map<string, Group>();
    for (const r of rows) {
      const k = keyOf(r);
      if (!m.has(k)) m.set(k, { rows: [] });
      m.get(k)!.rows.push(r);
    }
    return m;
  };
  const joinUniq = (values: Array<string | undefined | null>) =>
    [...new Set(values.map((v) => v?.trim()).filter((v): v is string => Boolean(v)))]
      .sort(byText)
      .join(', ');

  const byCoord = wb.addWorksheet('Por coordinador');
  byCoord.columns = [
    { header: 'Coordinador', key: 'name', width: 36 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Correo', key: 'email', width: 34 },
    { header: 'Teléfono', key: 'phone', width: 16 },
    { header: 'Escuelas', key: 'schools', width: 36 },
    { header: 'Programas', key: 'programs', width: 50 },
    { header: 'LITEs', key: 'lites_n', width: 8 },
    { header: 'Docentes', key: 'docentes', width: 10 },
    { header: 'Con hoja de vida', key: 'cv', width: 12 },
    { header: 'Sin hoja de vida', key: 'no_cv', width: 12 },
    { header: 'Nombres de los LITEs', key: 'lites', width: 80 },
  ];
  for (const g of [...groupBy((r) => r.coord?.id ?? '~').values()]
    .filter((g) => g.rows[0].coord)
    .sort((a, b) => byText(a.rows[0].coord!.name, b.rows[0].coord!.name))) {
    const c = g.rows[0].coord!;
    const cv = g.rows.filter((r) => r.cvUrl).length;
    byCoord.addRow({
      name: c.name,
      document: c.document,
      email: c.email,
      phone: c.phone,
      schools: joinUniq(g.rows.map((r) => r.p.school)),
      programs: joinUniq(g.rows.map((r) => r.p.program)),
      lites_n: uniq(g.rows.map((r) => r.lite?.id)),
      docentes: g.rows.length,
      cv,
      no_cv: g.rows.length - cv,
      lites: joinUniq(g.rows.map((r) => r.lite?.name)),
    });
  }
  styleHeader(byCoord);

  // ── Hoja: Por LITE ─────────────────────────────────────────────────────
  const byLite = wb.addWorksheet('Por LITE');
  byLite.columns = [
    { header: 'LITE', key: 'name', width: 36 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Correo', key: 'email', width: 34 },
    { header: 'Teléfono', key: 'phone', width: 16 },
    { header: 'Coordinador', key: 'coord', width: 36 },
    { header: 'Escuela', key: 'schools', width: 30 },
    { header: 'Programas', key: 'programs', width: 50 },
    { header: 'Docentes', key: 'docentes', width: 10 },
    { header: 'Con hoja de vida', key: 'cv', width: 12 },
    { header: 'Sin hoja de vida', key: 'no_cv', width: 12 },
    { header: 'Docentes a cargo', key: 'members', width: 100 },
  ];
  for (const g of [...groupBy((r) => r.lite?.id ?? '~').values()].sort(
    (a, b) =>
      byText(a.rows[0].coord?.name ?? '~', b.rows[0].coord?.name ?? '~') ||
      byText(a.rows[0].lite?.name ?? '~', b.rows[0].lite?.name ?? '~')
  )) {
    const l = g.rows[0].lite;
    const cv = g.rows.filter((r) => r.cvUrl).length;
    const row = byLite.addRow({
      name: l ? `${l.name}${g.rows[0].liteFromRecord ? ' (según ficha)' : ''}` : 'Sin LITE',
      document: l?.document ?? '',
      email: l?.email ?? '',
      phone: l?.phone ?? '',
      coord: joinUniq(g.rows.map((r) => r.coord?.name)) || 'Sin coordinador',
      schools: joinUniq(g.rows.map((r) => r.p.school)),
      programs: joinUniq(g.rows.map((r) => r.p.program)),
      docentes: g.rows.length,
      cv,
      no_cv: g.rows.length - cv,
      members: g.rows.map((r) => r.p.name).join(', '),
    });
    row.getCell('members').alignment = { wrapText: true, vertical: 'top' };
    if (!l) row.font = { italic: true, color: { argb: 'FFDC2626' } };
  }
  styleHeader(byLite);

  // ── Hoja: Por programa ─────────────────────────────────────────────────
  const byProgram = wb.addWorksheet('Por programa');
  byProgram.columns = [
    { header: 'Área', key: 'area', width: 30 },
    { header: 'Escuela', key: 'school', width: 30 },
    { header: 'Programa', key: 'program', width: 40 },
    { header: 'Docentes', key: 'docentes', width: 10 },
    { header: 'Con hoja de vida', key: 'cv', width: 12 },
    { header: 'Sin hoja de vida', key: 'no_cv', width: 12 },
    { header: 'LITEs', key: 'lites', width: 60 },
    { header: 'Coordinadores', key: 'coords', width: 50 },
  ];
  const programKey = (r: Row) =>
    [r.p.area?.trim() || 'Sin área', r.p.school?.trim() || 'Sin escuela', r.p.program?.trim() || 'Sin programa'].join('|');
  for (const [key, g] of [...groupBy(programKey).entries()].sort((a, b) => byText(a[0], b[0]))) {
    const [area, school, program] = key.split('|');
    const cv = g.rows.filter((r) => r.cvUrl).length;
    byProgram.addRow({
      area,
      school,
      program,
      docentes: g.rows.length,
      cv,
      no_cv: g.rows.length - cv,
      lites: joinUniq(g.rows.map((r) => r.lite?.name)),
      coords: joinUniq(g.rows.map((r) => r.coord?.name)),
    });
  }
  const programTotal = byProgram.addRow({
    area: 'TOTAL',
    docentes: rows.length,
    cv: withCv,
    no_cv: rows.length - withCv,
  });
  programTotal.font = { bold: true };
  programTotal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SECTION_FILL } };
  styleHeader(byProgram);

  // ── Hoja: Pendientes ───────────────────────────────────────────────────
  const pending = wb.addWorksheet('Pendientes');
  pending.columns = [
    { header: 'Nombre', key: 'name', width: 36 },
    { header: 'Documento', key: 'document', width: 16 },
    { header: 'Escuela', key: 'school', width: 28 },
    { header: 'Programa', key: 'program', width: 34 },
    { header: 'LITE', key: 'lite', width: 36 },
    { header: 'Coordinador', key: 'coord', width: 36 },
    { header: 'Pendientes', key: 'issues', width: 60 },
  ];
  for (const r of rows) {
    if (r.issues.length === 0) continue;
    pending.addRow({
      name: r.p.name,
      document: r.p.document ?? '',
      school: r.p.school ?? '',
      program: r.p.program ?? '',
      lite: r.lite?.name ?? '',
      coord: r.coord?.name ?? '',
      issues: r.issues.join(', '),
    });
  }
  styleHeader(pending);

  await saveWorkbook(wb, `docentes-${status === 'active' ? 'activos' : 'inactivos'}-${todayStamp()}.xlsx`);
  return rows.length;
}
