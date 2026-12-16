# Mi Gerencia: lectura comercial directa

La ruta `/api/cron/respond-commercial-live` utiliza `POST /contact/list` sólo
para filtrar y paginar contactos, y `GET` sólo para leer fichas y mensajes. No
envía mensajes ni modifica contactos en Respond.io. Actualiza los snapshots
canónicos `gv_respond_contact_snapshots`. No utiliza la
cola `respond_commercial_jobs`, no habilita webhooks, no envía mensajes y no
modifica responsables.

## Operación

- Vercel Cron invoca la ruta cada cinco minutos con el `CRON_SECRET` existente.
- `RESPOND_COMMERCIAL_LIVE_POLL_ENABLED=true` habilita la lectura únicamente en
  el despliegue de Producción enlazado al Supabase productivo. Ausente o distinto
  de `true` deja el cron inerte (HTTP 200, sin lecturas ni escrituras).
- Cada ejecución reclama un único lote de hasta 100 contactos mediante el índice
  único de `gv_respond_sync_runs` sobre `status='running'`. Un fallo conserva el
  cursor del último lote completo; la siguiente ejecución repite ese lote con
  upsert por `respond_contact_id`, sin duplicar contactos.
- El filtro de Respond.io exige conversación `open`; si la API lo ignora o
  devuelve otros estados, el lote falla antes de escribir snapshots.
- Sólo se muestran conversaciones abiertas clasificadas como Ventas/Rentas.
  Áreas explícitas de Administración se excluyen. Los casos sin evidencia de
  área comercial no se convierten artificialmente en prospectos de Ventas.
- El panel muestra fecha de lectura por contacto. Tras dos horas sin nueva
  lectura, la señal pasa a `datos_insuficientes`; no se interpreta como atendido.
  El primer recorrido puede ser parcial hasta agotar el cursor.
- La vista actual permanece restringida a `admin`. El alcance de Guillermo no
  cambia en este despliegue.

## Pausa y reversión

Para detener nuevas lecturas, cambiar el indicador productivo
`RESPOND_COMMERCIAL_LIVE_POLL_ENABLED` a `false` y redeplegar el mismo commit.
El cron responderá 200 sin ejecutar llamadas ni escrituras. La vista conserva
los snapshots fechados y los marca insuficientes al superar dos horas. Si el
despliegue causa regresión, restaurar el deployment anterior.

Comprobar después de cada liberación: último lote en `gv_respond_sync_runs`,
conteo de snapshots con `metadata.sync_mode='direct_poll_live'`, respuestas
401/403 del endpoint de lectura, y que `respond_commercial_jobs` permanezca con
1,524 trabajos `pending` antes y después. No imprimir mensajes ni secretos en
logs o reportes.
