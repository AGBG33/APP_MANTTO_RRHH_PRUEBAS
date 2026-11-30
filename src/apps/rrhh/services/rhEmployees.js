// src/services/rhEmployees.js
// Consulta de EmployeeSet en SAP QAS mediante api.js (token Azure de la app).
import api from "../../../core/api/index";
const EMPLOYEE_SET = "/api/odata/ZHMC_ATTENDANCE_MONITORING_SRV/EmployeeSet";
const RH_QAS_BASE = "https://my-node-api-qas-01.cfapps.us10-001.hana.ondemand.com";

export function prepararBusquedaEmpleadoRH(identificador) {
  const texto = String(identificador ?? "").trim();
  if (!texto) throw Error("Ingresa un número de empleado o correo.");
  if (/^\d{1,8}$/.test(texto)) return { tipo: "numero", propiedad: "PersonalNumber", valor: texto.padStart(8, "0") };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texto) && texto.length <= 241)
    return { tipo: "correo", propiedad: "Email", valor: texto };
  throw Error("Ingresa una nómina de hasta 8 dígitos o un correo válido.");
}
const escapar = s => String(s).replace(/'/g, "''");
const str = (item, key) => String(item?.[key] ?? "").trim();

export function mapearEmpleadoRH(item) {
  return {
    personalNumber: str(item, "PersonalNumber"),
    fullName: str(item, "FullName"),
    email: str(item, "Email"),
    shift: str(item, "Shift"),
    personalArea: str(item, "PersonalArea"),
    personalAreaDescription: str(item, "PersonalAreaDescription"),
    positionCode: str(item, "PositionCode"),
    position: str(item, "Position"),
    zone: str(item, "Zone"),
    hourly: str(item, "Hourly"),
    base: str(item, "Base"),
    centerOffice: str(item, "CenterOffice"),
    status: str(item, "Status"),
    descriptionStatus: str(item, "DescriptionStatus"),
    registerType: str(item, "RegisterType"),
    authorisedRegister: str(item, "AuthorisedRegister"),
    centerCode: str(item, "CenterCode"),
    scheduleCode: str(item, "ScheduleCode"),
    scheduleDetail: str(item, "ScheduleDetail"),
    role: str(item, "Role"),
    groupPerson: str(item, "GroupPerson"),
    groupPersonDescription: str(item, "GroupPersonDescription"),
    // Sólo los códigos 02/04 intervienen por ahora en estas reglas.
    // Los demás códigos SAP se conservan sin interpretar.
    relationJob: str(item, "RelationJob"),
    relationJobDescription: str(item, "RelationJobDescription"),
    // Horario y tiempo de comida. SAP es la única fuente; sin valor fijo en la app.
    timeFoodSchedule: str(item, "TimeFoodSchedule"),
    timeFood: str(item, "TimeFood"),
  };
}

export async function obtenerEmpleadoRH(identificador) {
  const filtro = prepararBusquedaEmpleadoRH(identificador);
  // SAP Gateway puede comparar Email distinguiendo mayúsculas/minúsculas.
  // No ampliamos la búsqueda a todo EmployeeSet ni permitimos tomar otro empleado.
  const consultas = filtro.tipo === "numero"
    ? [`PersonalNumber eq '${escapar(filtro.valor)}'`]
    : [...new Set([filtro.valor.toUpperCase(), filtro.valor, filtro.valor.toLowerCase()])]
        .map(email => `Email eq '${escapar(email)}'`);
  if (filtro.tipo === "correo") {
    // Opcional: algunos Gateway soportan funciones OData; si no, se omite el intento.
    consultas.push(`tolower(Email) eq '${escapar(filtro.valor.toLowerCase())}'`);
  }
  try {
    for (let i = 0; i < consultas.length; i++) {
      let response;
      try {
        response = await api.get(EMPLOYEE_SET, {
          baseURL: RH_QAS_BASE,
          params: { $filter: consultas[i], $format: "json" },
          timeout: 45000,
        });
      } catch (e) {
        const optional = consultas[i].startsWith("tolower(");
        if (optional && [400, 405, 501].includes(e?.response?.status)) break;
        throw e;
      }
      const items = response?.data?.d?.results;
      if (!Array.isArray(items)) throw Error("No pudimos interpretar la información de tu perfil laboral.");
      const match = items.find(item => filtro.tipo === "numero"
        ? str(item, "PersonalNumber").padStart(8, "0") === filtro.valor
        : str(item, "Email").toLowerCase() === filtro.valor.toLowerCase());
      if (match) return { ...mapearEmpleadoRH(match), numeroConfirmadoEnSAP: true };
    }
    return null;
  } catch (error) {
    const status = error?.response?.status;
    // Conservar response.status y code para clasificar el fallo sin cambiar los mensajes.
    if (status === 401) error.message = "Tu sesión expiró. Inicia sesión nuevamente.";
    if (status === 403) error.message = "No tienes permiso para consultar este perfil laboral.";
    if (status === 404) error.message = "La información del empleado no está disponible temporalmente.";
    if (status >= 500) error.message = "No pudimos consultar tu perfil laboral. Inténtalo después.";
    throw error;
  }
}
// Politica compartida del perfil laboral y autorizaciones locales.
export const VIGENCIA_SAP_MS = 15 * 24 * 60 * 60 * 1000;
export const INTERVALO_PERMISOS_MS = 8 * 60 * 60 * 1000;
export const REINTENTO_SAP_MS = 5 * 60 * 1000;
export function esFalloTemporalSAP(error) {
  const status = Number(error?.response?.status);
  if (status) return [408, 429, 500, 502, 503, 504].includes(status);
  return /ERR_NETWORK|ECONNABORTED|ETIMEDOUT|ENETUNREACH|ENOTFOUND|network error|network request failed|fetch failed|timeout|timed out|sin conexi[oó]n/i.test(
    String(error?.code ?? "") + " " + String(error?.message ?? ""));
}

export default obtenerEmpleadoRH;