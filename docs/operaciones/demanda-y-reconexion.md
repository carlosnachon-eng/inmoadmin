# Demanda y reconexión comercial — incremento controlado

- Corrige presupuestos nulos/ inválidos: deben permanecer nulos, no cero.
- La sincronización comercial existente observa la página de mensajes que ya
  leyó, sin ampliar solicitudes, lotes ni cron. Las observaciones deterministas
  se guardan como metadata estructurada de la misma instantánea. No copia texto,
  teléfonos, ni correo; no cambia reputación, responsables, campos de Respond,
  oportunidades, citas, comisiones, cobros ni trabajos históricos.
- El flag de servidor `COMMERCIAL_DEMAND_CAPTURE_ENABLED=true` habilita tanto
  la observación como el endpoint. Desactivado por defecto. La sección está
  reservada a Dirección (admin activo, comprobado en servidor).
- El endpoint consulta solo Supabase, pagina de forma acotada y cruza contra
  el inventario publicado de Puebla actual en cada lectura. No se integra a la cola de
  mensajes ni activa envíos. Los botones únicamente copian borradores y abren
  la conversación; `RESPOND_IO_WORKSPACE_ID` (o el override
  `COMMERCIAL_DEMAND_RESPOND_WORKSPACE_ID`) configura los enlaces.
- Cobertura: conversaciones abiertas, comerciales según clasificación existente,
  no bloqueadas, actividad de 30 días, última sincronización de hasta 2 horas.
  La extracción usa una página reciente (no historial completo); no certifica
  que un contacto siga interesado ni que una coincidencia no se compartiera
  antes. Zonas explícitas reconocidas, importes declarados y condiciones
  simples; si falta evidencia o se detectan correcciones, verificar.
- Las cifras son señales de captación, no calificación ni pronóstico. Una
  observación puede desaparecer por relectura incompleta o escritura por otro
  flujo; la vista no presenta observación anterior como confirmada. No se
  incorporan prospectos que la clasificación comercial canónica excluye.
- Antes de activar: revisar build y entorno preview, contrastar 20 conversaciones
  reales con revisión humana, inspeccionar permisos del snapshot, verificar
  que se mantienen el volumen de llamados y el estado del cron. Probar bandera
  apagada y encendida en un ciclo real; confirmar que no cambia Respond ni se
  escribe texto de mensajes. Si falla, apagar la bandera; no hace falta migración.
- No se reejecuta histórico: el ciclo normal poblará las observaciones. La
  primera lectura no implica exhaustividad. La interfaz muestra cobertura.
- Verificar en la conversación que la ventana del canal permita el contacto, que
  no exista opt-out y que la disponibilidad y criterios sigan vigentes.
