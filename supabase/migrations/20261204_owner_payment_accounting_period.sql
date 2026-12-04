-- Cobros recibidos fuera del mes de renta que Direccion decide presentar
-- en la liquidacion del mes al que corresponden. Conservar payment_date real.
alter table public.payments
  add column if not exists owner_liquidation_period text;
alter table public.payments
  add column if not exists owner_liquidation_note text;
alter table public.payments
  drop constraint if exists payments_owner_liquidation_period_format;
alter table public.payments
  add constraint payments_owner_liquidation_period_format
  check (owner_liquidation_period is null
    or owner_liquidation_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
comment on column public.payments.owner_liquidation_period is
  'Periodo de liquidacion del propietario excepcional; payment_date conserva la fecha real de cobro.';
comment on column public.payments.owner_liquidation_note is
  'Justificacion de Direccion para imputacion a periodo diferente del cobro real.';