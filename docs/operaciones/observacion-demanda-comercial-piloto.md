# Piloto de observación de demanda comercial

## Alcance
Este primer incremento no sustituye al agente de atención, no crea oportunidades,
no envía mensajes, no modifica responsables ni usa la cola de trabajos comerciales.
No modifica el cron existente ni su cobertura. No hay migraciones ni escrituras en
Supabase o Respond.io. La nueva ruta sólo existe como prueba administrativa,
desactivada por defecto con `COMMERCIAL_DEMAND_OBSERVATION_PILOT_ENABLED`.
No activar ni desplegar a producción sin revisión y autorización de Dirección.

## Qué certifica
- Interpretación conservadora de mensajes entrantes: tipo, operación, zonas
  declaradas, rangos de precio en MXN, límites condicionados a recámaras y algunos
  requisitos (crédito, muebles, estacionamiento y patio). El monto de un crédito
  no constituye automáticamente un presupuesto total.
- Las salidas no incluyen el texto completo del chat. Evidencia referenciada por
  ID/fecha del mensaje. No inferir solvencia o aprobación crediticia.
- Cruce determinista con propiedades publicadas, moneda, precio, ubicación,
  recámaras, fecha de disponibilidad y requisitos explícitos. Publicado no
  garantiza disponibilidad real: el asesor deberá confirmarla.
- Si faltan criterios o la evidencia es antigua, se requiere verificación.
  Un inventario incompleto no permite declarar falta de oferta.
- Casos de prueba sintéticos, sin datos ni identificadores reales de clientes.

## Uso de prueba
`GET /api/ejecutivo/commercial-demand-observation?page=0` requiere sesión
autenticada con perfil activo `admin`. Devuelve hasta 10 contactos comerciales
abiertos con actividad de los últimos 30 días y una página de mensajes por
contacto. La paginación es operativa, no un recorrido transaccional de un
histórico congelado. Contactos sin clasificación comercial (incluyendo agentes
IA sin campos de área) quedan fuera; no extrapolar esta muestra a todo Respond.io.
La lista de ubicaciones inicial es deliberadamente acotada; un nombre ausente
de esas zonas no equivale a una demanda o coincidencia inexistente.
No habilitar una rutina de llamadas repetidas a la API de Respond.io.

## Prueba local
`node --test tests/commercialDemandObservation.test.mjs`

El piloto usa reglas deterministas; aún no es un extractor semántico de IA ni
una sincronización permanente. Antes de una activación real, contrastar al menos
19 conversaciones con revisión humana; incluir las que el snapshot excluye por
asignación a agentes IA. Medir cobertura y falsos positivos/negativos por campo
y por recomendación, especialmente negaciones/correcciones y ubicaciones no
registradas. Conservar la evidencia más reciente y revisable, no copiar chats
completos a tablas o logs.

## Siguiente incremento (no implementado)
- Extraer demanda en modo observación del lote ya leído por el cron existente,
  sin duplicar llamadas, usando una cola aislada, deduplicación por contacto y
  versión de evidencia, y un almacenamiento separado con RLS y permisos
  explícitos.
- Evaluar extracción semántica estructurada asistida por IA con evidencia por
  campo, minimización de datos personales y límites de costo y volumen.
- Incorporar al alcance comercial los casos de IA de Ventas verificados y
  excluir administración, propietarios, pruebas y casos cerrados.
- Reconstruir diciembre por lotes, nunca reactivar el backlog de envíos.
- Recalcular coincidencias al publicar/cambiar estado de una propiedad.
- Exponer demanda insatisfecha y acciones sugeridas en Mi Gerencia conservando
  los permisos actuales de Dirección/Gerencia y sin mandar mensajes.

## Incremento de reconexión comercial (DEV)
La sección Reconexión comercial de Mi Gerencia se muestra sólo para Dirección,
en DEV/PREVIEW, con `NEXT_PUBLIC_COMMERCIAL_DEMAND_OBSERVATION_PILOT_ENABLED=true`.
La API exige además `COMMERCIAL_DEMAND_OBSERVATION_PILOT_ENABLED=true`,
`SUPABASE_ENVIRONMENT=dev` y `VERCEL_ENV=preview|development`, y valida sesión
y perfil. `COMMERCIAL_DEMAND_RESPOND_WORKSPACE_ID` configura enlaces directos;
si falta, no se inventa un destino. No se habilitan esas variables automáticamente.
La lectura se realiza bajo demanda (hasta diez contactos por página); no hay
cron ni almacenamiento nuevo, ni envíos, reasignaciones o cambios en Respond.io.
Se generan textos conservadores para visitas, coincidencias publicadas no
compartidas en la página leída, aclaración de criterios o reconexión después
de 24 horas desde una salida. Se bloquean borradores por salida reciente,
evidencia inconsistente/antigua, opt-out detectado o casos no comerciales.
No se ofrecen propiedades de coincidencias pendientes de verificación. La
ventana parcial no certifica el historial completo ni preferencias de contacto;
el usuario comprueba conversación, canal y disponibilidad antes de enviar.
El botón de copiar exige una lectura de los últimos cinco minutos. No marca
la oportunidad como atendida ni genera un envío. El módulo sigue dejando fuera
contactos no clasificados comercialmente; no se mide cobertura global.
Pruebas: `node --test tests/commercialDemandObservation.test.mjs tests/commercialReconnect.test.mjs`.
Pendientes: build completo, sesión DEV autenticada, validación visual y
comparación de casos reales antes de cualquier propuesta de activación.
