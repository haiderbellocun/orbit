# Despliegue frontend Orbit en Cloud Run (desde orbit/).
# Ejecutar desde la raíz del repo:  .\gcp\deploy-orbit-frontend.ps1
#
# Las VITE_* se embeben en el BUILD (Dockerfile → npm run build) y salen de
# orbit/.env.production. Para cambiar URL de API, client ID o login local,
# edita ese archivo; la allowlist por defecto vive en orbit/src/lib/api.ts.

$ErrorActionPreference = "Stop"

$PROJECT = "it-fab-contenido-edu-6"
$REGION = "us-central1"
$SERVICE = "orbit-frontend"

$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $RepoRoot "orbit")

gcloud config set project $PROJECT

gcloud run deploy $SERVICE `
  --source . `
  --project $PROJECT `
  --region $REGION `
  --platform managed `
  --allow-unauthenticated `
  --port 8080

Write-Host ""
Write-Host "Frontend: https://orbit-frontend-526995286786.us-central1.run.app"
