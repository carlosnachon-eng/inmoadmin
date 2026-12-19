import { assertSupabaseEnvironment, authHeaderToken, getServerSupabase } from "../../../lib/ejecutivo/workCenter";

const ROLES = new Set(["admin", "gerente_ventas", "consultora_negocios"]);
const FINANCIAL_CLOSE_COLUMNS = "id,anio,mes,propiedad,fecha_cierre,operacion,precio,comision,vendedor,notas,advisor_profile_id";
const OPERATIONAL_CLOSE_COLUMNS = "id,anio,mes,propiedad,fecha_cierre,operacion,vendedor,advisor_profile_id";
const DIRECTION_FINANCIALS = { monthlyGoal: 380000, historicValidation: { "2026-04": 304450, "2026-05": 101000, "2026-06": 206600, "2026-07": 232750 } };

export function closeColumnsForRole(role) {
  return role === "admin" ? FINANCIAL_CLOSE_COLUMNS : OPERATIONAL_CLOSE_COLUMNS;
}

function monthRange(raw) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(raw || "")) return null;
  const [year, month] = raw.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${raw}-${String(lastDay).padStart(2, "0")}`;
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return { year, start: `${raw}-01`, end, next };
}

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ ok: false });
  const token = authHeaderToken(req);
  if (!token) return res.status(401).json({ ok: false });
  const range = monthRange(req.query.month);
  if (!range) return res.status(400).json({ ok: false, error: "Mes inválido." });
  try {
    assertSupabaseEnvironment();
    const scoped = getServerSupabase(token);
    const { data: { user }, error: authError } = await scoped.auth.getUser();
    if (authError || !user) return res.status(401).json({ ok: false });
    const { data: profile, error: profileError } = await scoped.from("profiles")
      .select("role_id,active").eq("id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile?.active || !ROLES.has(profile.role_id)) return res.status(403).json({ ok: false });

    const from = `${range.start}T00:00:00-06:00`;
    const through = range.end < "2026-07-31" ? "2026-07-31" : range.end;
    const [profiles, partners, cierres, citas, clientes, seguimientos, directory] = await Promise.all([
      scoped.from("profiles").select("id,email,full_name,role_id,active,participa_kpis,created_at"),
      scoped.from("partner_users").select("email"),
      scoped.from("cierres").select(closeColumnsForRole(profile.role_id))
        .eq("estado", "activo").gte("fecha_cierre", `${range.year}-01-01`).lte("fecha_cierre", through),
      scoped.from("citas").select("id,cliente_id,propiedad_id,asesor_id,fecha_hora,estado,created_at,updated_at")
        .gte("fecha_hora", from).lt("fecha_hora", `${range.next}T00:00:00-06:00`),
      scoped.from("clientes").select("id,nombre,etapa_interes,asesor_id,created_at,updated_at"),
      scoped.from("seguimientos_cliente").select("id,cliente_id,asesor_id,tipo,created_at").gte("created_at", from),
      scoped.from("v_sales_team_directory").select("team_id,team_name,plaza_id,plaza_name,advisor_profile_id,email,full_name,participa_kpis"),
    ]);
    const failed = [profiles, partners, cierres, citas, clientes, seguimientos, directory].find((item) => item.error);
    if (failed) throw failed.error;
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).json({ ok: true, financialAccess: profile.role_id === "admin",
      ...(profile.role_id === "admin" ? { financials: DIRECTION_FINANCIALS } : {}),
      profiles: profiles.data || [], partners: partners.data || [], cierres: cierres.data || [],
      citas: citas.data || [], clientes: clientes.data || [], seguimientos: seguimientos.data || [],
      teamDirectory: directory.data || [] });
  } catch (error) {
    console.error("[gerencia-ventas]", error?.code || "read_error");
    return res.status(503).json({ ok: false, error: "Lectura gerencial no disponible." });
  }
}
