import cors from "cors";
import express from "express";
import { verifyConnection } from "./db/connection";
import { runStartupSchemaPatches } from "./db/startupSchemaPatches";
import reinstatementsRouter from "./routes/reinstatements";
import vacanciesRouter from "./routes/vacancies";
import academicLoadRouter from "./routes/academic_load";
import substantiveHoursRouter from "./routes/substantive_hours";
import dashboardRouter from "./routes/dashboard";
import authRouter from "./routes/auth";
import catalogRouter from "./routes/catalog";
import personalRouter from "./routes/personal";
import plantaActivaRouter from "./routes/plantaActiva";
import plantaHistoricoRouter from "./routes/plantaHistorico";
import workforceEventsRouter from "./routes/workforce_events";
import notificationsRouter from "./routes/notifications";
import informationManagementRouter from "./routes/information_management";
import rolesRouter from "./routes/roles";
import managedCatalogRouter from "./routes/managedCatalog";
import personPhotosRouter from "./routes/personPhotos";
import {
  orbitAuthMiddleware,
  orbitCapabilityByPathMiddleware,
} from "./middleware/orbitAuth";
import { orbitTeamScopeMiddleware } from "./lib/liteScope";

const app = express();
const port = Number.parseInt(process.env.PORT ?? "4000", 10);

const configuredOrigins = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedOrigins =
  configuredOrigins.length > 0
    ? configuredOrigins
    : ["http://localhost:3000", "http://127.0.0.1:3000"];

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error("Origin not allowed by CORS"));
    },
    credentials: true,
  })
);
app.use(express.json());

app.use("/api", authRouter);
// Fotos con URL firmada: van antes de la sesión porque <img> no manda token.
app.use("/api", personPhotosRouter);
app.use("/api", orbitAuthMiddleware);
app.use("/api", orbitTeamScopeMiddleware);
app.use("/api", orbitCapabilityByPathMiddleware);
app.use("/api", dashboardRouter);
app.use("/api", catalogRouter);
app.use("/api", personalRouter);
// Antes de plantaActiva: /planta-activa/:id capturaría /planta-activa/historico.
app.use("/api", plantaHistoricoRouter);
app.use("/api", plantaActivaRouter);
app.use("/api", workforceEventsRouter);
app.use("/api", notificationsRouter);
app.use("/api", vacanciesRouter);
app.use("/api", reinstatementsRouter);
app.use("/api", academicLoadRouter);
app.use("/api", substantiveHoursRouter);
app.use("/api", informationManagementRouter);
app.use("/api", rolesRouter);
app.use("/api", managedCatalogRouter);

app.get("/health", async (_req, res) => {
  try {
    const connected = await verifyConnection();
    if (connected) {
      res.json({ status: "ok", db: "connected" });
      return;
    }
    res.status(503).json({ status: "error", db: "disconnected" });
  } catch {
    res.status(503).json({ status: "error", db: "disconnected" });
  }
});

async function start(): Promise<void> {
  try {
    await runStartupSchemaPatches();
  } catch (e) {
    console.error("Startup schema patches failed:", e);
  }

  app.listen(port, () => {
    console.log(`Servidor escuchando en el puerto ${port}`);
  });
}

void start();
