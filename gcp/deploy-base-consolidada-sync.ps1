# Job de Cloud Run que sincroniza docentes y LITEs con el Google Sheet
# "Base Consolidada Entrega FC" (orbit-api/scripts/sync-base-consolidada-job.mjs).
# Ejecutar desde la raiz del repo:
#   .\gcp\deploy-base-consolidada-sync.ps1 -DryRun     # job en solo lectura, sin horario
#   .\gcp\deploy-base-consolidada-sync.ps1             # job que escribe + horario
#
# Toma la conexion a la BD del servicio orbit-backend ya desplegado.
# El Sheet debe ser legible para la cuenta de servicio $SA.

param([switch]$DryRun)

$ErrorActionPreference = "Stop"

$PROJECT = "it-fab-contenido-edu-6"
$REGION = "us-central1"
$SERVICE = "orbit-backend"
$JOB = "base-consolidada-sync"
$SA = "526995286786-compute@developer.gserviceaccount.com"
# La BD se enciende a las 7:00 de lunes a viernes y se apaga el fin de semana.
$CRON = "0 8,17 * * 1-5"

$ApiDir = Join-Path (Split-Path -Parent $PSScriptRoot) "orbit-api"

$svc = gcloud run services describe $SERVICE --project $PROJECT --region $REGION --format=json | Out-String | ConvertFrom-Json
if (-not $svc) { throw "No se pudo leer el servicio $SERVICE" }
$template = $svc.spec.template
$sql = $template.metadata.annotations.'run.googleapis.com/cloudsql-instances'

$lines = @("--set-env-vars:")
foreach ($name in "DB_HOST", "DB_NAME", "DB_SCHEMA", "DB_USERNAME", "DB_PASSWORD") {
  $var = $template.spec.containers[0].env | Where-Object { $_.name -eq $name }
  if (-not $var.value) { throw "$SERVICE no tiene $name como variable de entorno" }
  $lines += "  ${name}: '" + $var.value.Replace("'", "''") + "'"
}

$jobArgs = "scripts/sync-base-consolidada-job.mjs"
if (-not $DryRun) { $jobArgs += ",--apply" }

# Archivo temporal: evita dejar la clave en la linea de comandos.
$flags = [IO.Path]::GetTempFileName()
try {
  [IO.File]::WriteAllLines($flags, $lines)
  gcloud run jobs deploy $JOB `
    --source $ApiDir `
    --project $PROJECT `
    --region $REGION `
    --service-account $SA `
    --set-cloudsql-instances $sql `
    --command node `
    --args $jobArgs `
    --max-retries 1 `
    --task-timeout 15m `
    --flags-file $flags `
    --quiet
  if ($LASTEXITCODE -ne 0) { throw "Fallo el despliegue del job" }
} finally {
  [IO.File]::Delete($flags)
}

if ($DryRun) {
  Write-Host "Job en simulacion. Probar: gcloud run jobs execute $JOB --project $PROJECT --region $REGION --wait"
  return
}

$exists = gcloud scheduler jobs list --project $PROJECT --location $REGION --filter "name~/$JOB$" --format "value(name)"
$action = if ($exists) { "update" } else { "create" }
gcloud scheduler jobs $action http $JOB `
  --project $PROJECT `
  --location $REGION `
  --schedule $CRON `
  --time-zone "America/Bogota" `
  --uri "https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/${JOB}:run" `
  --http-method POST `
  --oauth-service-account-email $SA
if ($LASTEXITCODE -ne 0) { throw "Fallo la programacion del horario" }
Write-Host "Listo: $JOB corre de lunes a viernes a las 8:00 y 17:00 (Bogota)."
