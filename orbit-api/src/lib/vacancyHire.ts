/**
 * Contratación parcial: una solicitud puede pedir varias vacantes (plazas).
 * Solo pasa a «Contratado» cuando se cubren todas; si faltan, conserva su
 * estado previo y `hired_quantity` dice cuántas ya se contrataron.
 */

const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "hired",
  "closed",
  "cancelled",
  "cancelled_by_capital",
]);

export function isTerminalVacancyStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** Estado que queda al registrar `hired` contratados de `quantity`. */
export function statusAfterHire(input: {
  hired: number;
  quantity: number;
  currentStatus: string;
  /** Último estado abierto según el historial (si el actual ya es terminal). */
  lastOpenStatus?: string | null;
  hasRequisition?: boolean;
}): string {
  if (input.hired >= input.quantity) return "hired";
  if (!isTerminalVacancyStatus(input.currentStatus)) return input.currentStatus;
  if (input.lastOpenStatus && !isTerminalVacancyStatus(input.lastOpenStatus)) {
    return input.lastOpenStatus;
  }
  return input.hasRequisition ? "requisition_sent" : "open";
}

/** Reparte las plazas: las contratadas en «Contratado», el resto en su estado. */
export function vacancySeatsByStatus(v: {
  operationStatus: string;
  quantity: number;
  hiredQuantity: number;
}): { status: string; seats: number }[] {
  const quantity = v.quantity ?? 0;
  const hired = Math.min(v.hiredQuantity ?? 0, quantity);
  if (v.operationStatus === "hired" || hired <= 0) {
    return [{ status: v.operationStatus, seats: quantity }];
  }
  return [
    { status: "hired", seats: hired },
    { status: v.operationStatus, seats: quantity - hired },
  ];
}

/** Filtro por estado: «Contratado» incluye las contrataciones parciales. */
export function vacancyMatchesStatus(
  v: { operationStatus: string; hiredQuantity: number },
  status: string
): boolean {
  return (
    v.operationStatus === status || (status === "hired" && (v.hiredQuantity ?? 0) > 0)
  );
}
