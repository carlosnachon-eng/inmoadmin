# Recuperación comercial — prueba funcional aislada en DEV

Fecha: 30 de noviembre de 2026. Rama: `codex/recover-commercial-work-center`. Alcance: fixtures locales sintéticos; sin Supabase Auth, token de Respond.io, webhook externo, worker real, escrituras remotas, merge ni despliegue. Se reutilizan el constructor de snapshots, clasificador de recuperación, lista de trabajo, resumen y consolidación que consume `WorkCenterView`.

## Pruebas funcionales aprobadas

La prueba reproducible es `node --test tests/respondRecoveryFunctionalFlow.test.mjs`.

| Caso | Resultado comprobado |
| --- | --- |
| Entrante nuevo | Snapshot abierto y reciente con una página de mensajes genera `atencion_pendiente_verificada`; Mi Trabajo del asesor y la lista gerencial reciben una prioridad con responsable y siguiente acción. |
| Respuesta humana posterior | Se registra `respond_last_human_outbound_at`, la señal pasa a `resuelta` y desaparece de la lista y del conteo de espera. |
| Cierre | El snapshot limpia `respond_unanswered_since`, la señal queda `resuelta` y desaparece el pendiente. |
| Cambio de asesor | Un entrante posterior a la respuesta previa se atribuye al asesor nuevo; deja de aparecer en Mi Trabajo del anterior y aparece en el nuevo y en la lista gerencial. |
| Evento repetido | El fixture conserva Contact ID e ID estable de snapshot; la consolidación de la vista presenta una sola prioridad. La suite existente `respondWebhookMultiHmac.test.mjs` comprueba además que el receiver reconoce un `event_id` repetido y responde `duplicate: true` sin segundo insert. |
| Histórico | `RESPOND_COMMERCIAL_HOLD` sigue en `true`; la migración selecciona sólo eventos con `received_at` y `event_occurred_at` posteriores o iguales a `p_not_before`. El ensayo anterior del RPC en DEV verificó el límite atómico. Esta prueba no cuenta ni procesa el backlog remoto. |
| Vistas existentes | `/mi-trabajo` y `/ejecutivo/mi-gerencia` usan `WorkCenterView` con sus modos respectivos; la lista consume `data.workList`, consolida contactos y muestra responsable, razón y siguiente acción. No se agregó otra pantalla. Los indicadores agregados de Respond siguen mostrando “sin dato actual” para no extrapolar una cobertura parcial. |

La prueba funcional cubre la transformación de datos y el enlace de componentes mediante el código real, pero **no es una captura visual de una sesión autenticada ni una prueba de extremo a extremo con Respond.io**. No demuestra la calidad del contenido de mensajes, resultados comerciales ni exhaustividad del historial.

## Seguridad autenticada pendiente

No se certificaron mediante sesiones reales los HTTP 200/403 para gerente/admin, la aplicación efectiva de relaciones vigentes/vencidas/futuras, el aislamiento de contactos sin asignar ni las políticas RLS. Esas pruebas siguen siendo obligatorias antes de activar el flujo productivo. La prueba local sin credenciales sí obtuvo HTTP 401 para Mi Gerencia y HTTP 410 para `POST /api/ejecutivo/respond-sync`.

La clave de servicio local DEV heredada fue rechazada por Supabase con HTTP 401 `Legacy API keys are disabled`; no se creó ninguna identidad QA. No se deben reinterpretar fixtures como certificación de permisos. Reanudar esta comprobación sólo cuando exista un mecanismo seguro y vigente de autenticación DEV, sin usar cuentas personales ni alterar Producción.

## Condición para el piloto real posterior

Antes de permitir eventos reales: completar la certificación autenticada, fijar y registrar `RESPOND_RECOVERY_NOT_BEFORE` en UTC, verificar el backlog inalterado y mantener `RESPOND_COMMERCIAL_HOLD`. La muestra inicial será de hasta 10 Contact IDs, con entrada, respuesta humana, cierre y reasignación observables. Ningún fixture de esta prueba se dejó en Supabase ni Respond.io.
