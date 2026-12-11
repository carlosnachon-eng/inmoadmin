# Recuperación incremental Respond.io — DEV

El primer ensayo DEV de noviembre utilizó temporalmente un RPC de cuatro argumentos con `p_not_before`, pero ese archivo **no forma parte del release** porque habría eliminado la firma productiva de tres argumentos. La migración candidata `20261201010000_respond_recovery_pilot_allowlist.sql` conserva esa firma y añade un overload de cinco argumentos con lista obligatoria de hasta diez Contact IDs. La cola existente distingue ambos carriles por `recovery_pilot`; no se activaron webhooks externos ni workers reales del piloto.

## Regla temporal

Un evento es elegible únicamente cuando **ambas** marcas `received_at` y `event_occurred_at` son mayores o iguales a `p_not_before` (UTC). El límite es inclusivo. `received_at` acredita que ingresó después del corte; `event_occurred_at` impide habilitar un evento histórico entregado tarde. Si falta `event_occurred_at`, se excluye sin modificar su estado. No se utiliza `next_attempt_at` como prueba de novedad, porque los reintentos antiguos pueden tener fecha futura.

El worker piloto requiere `SUPABASE_ENVIRONMENT=dev`, `VERCEL_ENV=preview|development` y `RESPOND_RECOVERY_NOT_BEFORE` ISO UTC válido. El worker ordinario conserva su propia llamada de tres argumentos y no requiere el corte piloto. La lectura de snapshots recientes en Mi Trabajo/Mi Gerencia requiere además `RESPOND_RECOVERY_READ_ENABLED=true`; por defecto permanece apagada. Ninguna de estas opciones levanta `RESPOND_COMMERCIAL_HOLD` ni habilita handoffs, mensajes o SLA comerciales.

El corte real deberá fijarse **después** de certificar la migración y antes de autorizar nuevos eventos, con una hora UTC documentada. No se debe usar el corte histórico del 11 de octubre. Mantener desactivado el ingreso piloto hasta la certificación de permisos. Nunca reconciliar todos los contactos. La migración no toca los trabajos del backlog comercial ni modifica filas históricas de `gv_respond_webhook_events`.

## Pruebas realizadas y pendientes

En DEV se insertaron temporalmente cinco eventos del mismo Contact ID: antiguo, nuevo, retrasado, exacto en el límite y sin hora de origen. El claim devolvió exclusivamente nuevo y exacto; los otros tres quedaron pendientes con `attempts=0`. La transacción de prueba se revirtió; quedaron cero eventos de prueba. La firma nueva quedó con `EXECUTE` sólo para `service_role`.

Antes de conectar eventos reales faltan: certificar la API con cuentas QA temporales de roles `gerente_ventas` y `admin` en Supabase DEV; duplicados/reintentos y respuestas/cierres reales en un piloto autorizado. No se requieren sesiones personales de Guillermo ni de Dirección. No se han usado tokens de Respond.io ni se han enviado mensajes.

## Certificación previa con cuentas QA DEV

Pendiente por falta de sesiones QA ordinarias reutilizables. Dirección indicó no crear nuevas credenciales ni usuarios en esta fase. El detalle de casos HTTP y el gate están en `docs/respond-recovery-permissions-and-pilot-gate.md`; no sustituirlos por pruebas de fixtures.

Intento del 30 de noviembre de 2026: el archivo local de configuración apuntó inequívocamente a `inmoadmin-dev`, pero `auth.admin.createUser` respondió HTTP 401 `Legacy API keys are disabled` con la clave de servicio heredada. El primer usuario no se creó; una comprobación posterior confirmó **cero** usuarios, perfiles, relaciones y snapshots con el prefijo QA de este intento. Por ello, los casos autenticados 200/403 y la visibilidad de sin asignar siguen **pendientes**; no se sustituyen por simulaciones. En la API local del código actual sí se verificó HTTP 401 para Mi Gerencia sin bearer y HTTP 410 para la reconciliación histórica por POST. La revisión posterior de variables Preview y entorno local no encontró credenciales QA ordinarias reutilizables ni una cuenta QA `gerente_ventas`; Dirección decidió no generar nuevas credenciales. No se insistirá en crear cuentas en esta fase ni se levantará el bloqueo comercial.

## Piloto futuro, sujeto a autorización separada

1. Elegir hasta 10 Contact IDs actuales, de asesores bajo supervisión vigente, con consentimiento operativo y sin conversaciones sensibles. Registrar la muestra por IDs y estado inicial en un archivo de acceso restringido fuera del repositorio.
2. Confirmar que la migración de lista permitida está instalada en DEV, que la firma ordinaria de tres argumentos excluye eventos piloto y que la de cinco sólo admite eventos piloto posteriores al corte. Verificar el conteo/estado del backlog antes del corte, sin reclamarlo.
3. Fijar un instante UTC **futuro** `T` después de la última comprobación; registrar `T`, responsable y hora local equivalente. Configurar sólo DEV: `RESPOND_RECOVERY_NOT_BEFORE=T`, `RESPOND_RECOVERY_PILOT_ENABLED=true`, `RESPOND_RECOVERY_CONTACT_IDS` como JSON de 1–10 IDs autorizados, flags incrementales y lectura DEV. No cambiar `RESPOND_COMMERCIAL_HOLD` ni habilitar lanes, handoffs, SLA, watchdogs o envíos.
4. Sólo con nueva autorización, habilitar el ingreso controlado de eventos de esos contactos. Observar un nuevo entrante, respuesta humana, cierre y reasignación. Para cada evento comparar `event_occurred_at`, `received_at`, evento reclamado, snapshot y señal. La selección SQL excluye eventos anteriores a `T`; el nuevo guard de ingreso preparado en rama separada los reconoce y confirma sin persistirlos. Un evento sin hora de origen tampoco se persiste durante el piloto.
5. Verificar cero duplicados por `event_id` y Contact ID; confirmar que una respuesta humana, cierre, bloqueo o reasignación retira o ajusta la señal. Si la API falla, mostrar cobertura desactualizada, no un cero o una acusación.
6. Confirmar cero solicitudes POST/PUT/PATCH/DELETE a Respond.io y cero mensajes enviados. El worker permitido es GET de contacto/mensajes y escritura exclusiva del snapshot/estado de evento en DEV.
7. Desactivar el ingreso de prueba, conservar evidencia mínima y comparar el backlog histórico antes/después. No promover ni configurar Producción en esta etapa.

La clasificación muestra atención pendiente sólo con mensaje entrante posterior al corte, conversación abierta, responsable humano vinculado, snapshot fresco y al menos una página de mensajes consultada. Sin responsable se pide revisión. Cierre o respuesta humana posterior retira la señal. No se deduce abandono ni resultado comercial de inactividad; el resultado de una intervención debe registrarse y comprobarse en el flujo gerencial existente.

## Filtro de entrada previo a un webhook global

El guard de ingreso se prepara fuera del release inicial de recuperación. Mientras `RESPOND_RECOVERY_PILOT_ENABLED=true`, primero verifica firma y Contact ID: un ID ajeno a la lista recibe HTTP 200 con `skipped=outside_recovery_pilot`, sin escritura ni reintento. Para un ID autorizado exige `event_occurred_at >= RESPOND_RECOVERY_NOT_BEFORE`; una hora ausente o anterior recibe HTTP 200 con `skipped=outside_recovery_window`. La lista admite de uno a diez IDs únicos. Con el piloto apagado, el receptor conserva el comportamiento previo. Esto significa que, durante el piloto, la ruta compartida suspende la persistencia ordinaria de eventos ajenos a la muestra; Dirección debe aceptar expresamente ese efecto antes de activar un webhook global.

La prueba productiva queda pendiente: comprobar con hasta diez IDs aprobados que un evento reciente entra una sola vez en `recovery_pilot=true`, que uno ajeno y uno anterior al corte no dejan filas, que los 1,524 trabajos comerciales históricos no cambian, y que respuesta humana/cierre/reasignación actualizan o retiran la señal en Mi Gerencia. El rollback consiste en desactivar primero el ingreso del webhook y `RESPOND_RECOVERY_PILOT_ENABLED`, dejar de invocar el worker piloto y conservar filas para auditoría; no borrar ni reintentar el backlog. No hay autorización para ejecutar esta prueba ni para activar el webhook.
