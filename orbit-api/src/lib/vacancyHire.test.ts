import assert from "node:assert/strict";
import {
  statusAfterHire,
  vacancyMatchesStatus,
  vacancySeatsByStatus,
} from "./vacancyHire";

// 1 de 2: conserva el estado previo.
assert.equal(
  statusAfterHire({ hired: 1, quantity: 2, currentStatus: "requisition_sent" }),
  "requisition_sent"
);
assert.equal(statusAfterHire({ hired: 1, quantity: 2, currentStatus: "open" }), "open");
// 2 de 2: contratado.
assert.equal(
  statusAfterHire({ hired: 2, quantity: 2, currentStatus: "requisition_sent" }),
  "hired"
);
// Ya estaba en un estado final: historial, luego requisición, luego abierta.
assert.equal(
  statusAfterHire({
    hired: 1,
    quantity: 2,
    currentStatus: "hired",
    lastOpenStatus: "selected",
    hasRequisition: true,
  }),
  "selected"
);
assert.equal(
  statusAfterHire({ hired: 1, quantity: 2, currentStatus: "hired", hasRequisition: true }),
  "requisition_sent"
);
assert.equal(statusAfterHire({ hired: 1, quantity: 2, currentStatus: "cancelled" }), "open");

assert.deepEqual(
  vacancySeatsByStatus({ operationStatus: "requisition_sent", quantity: 2, hiredQuantity: 1 }),
  [
    { status: "hired", seats: 1 },
    { status: "requisition_sent", seats: 1 },
  ]
);
assert.deepEqual(
  vacancySeatsByStatus({ operationStatus: "hired", quantity: 2, hiredQuantity: 2 }),
  [{ status: "hired", seats: 2 }]
);

const partial = { operationStatus: "requisition_sent", hiredQuantity: 1 };
assert.equal(vacancyMatchesStatus(partial, "hired"), true);
assert.equal(vacancyMatchesStatus(partial, "requisition_sent"), true);
assert.equal(vacancyMatchesStatus(partial, "open"), false);

console.log("vacancyHire tests OK");
