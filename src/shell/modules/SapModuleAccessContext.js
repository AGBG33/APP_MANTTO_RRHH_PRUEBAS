// Autorizaciones SAP: conservar solo la ultima confirmacion vigente de la misma identidad.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { useAuth } from "../../core/auth/index";
import { correoAutenticadoRH } from "../../core/employee/identity";
import { useSapEmployee } from "../../apps/rrhh/context/SapEmployeeContext";
import { consultarModulosAutorizadosSAP } from "./sapModuleCatalogService";
import { VIGENCIA_SAP_MS, REINTENTO_SAP_MS, esFalloTemporalSAP } from "../../apps/rrhh/services/rhEmployees";

const Context = createContext(null);
const CACHE_KEY = "sap:module-authorizations:v1";
const CACHE_MAX_MS = VIGENCIA_SAP_MS;
const inicial = { key: "", loading: false, refreshing: false, moduleCodes: [], verifiedAt: null,
  error: "", warning: "", source: null, retryable: false };
const texto = x => String(x ?? "").trim();
const permitidos = new Set(["Z001", "Z002"]);
let colaCache = Promise.resolve();

export function identidadAccesoSAP(user, employee) {
  const correo = correoAutenticadoRH(user);
  if (!user || !correo || employee?.numeroConfirmadoEnSAP !== true ||
      texto(employee?.email).toLowerCase() !== correo || texto(employee?.status) !== "3") return "";
  const nomina = texto(employee?.personalNumber);
  const area = texto(employee?.personalArea);
  const puesto = texto(employee?.positionCode);
  if (!nomina || !area || !puesto) return "";
  return JSON.stringify([correo, nomina, area, puesto, texto(user?.id ?? user?.oid ?? user?.azure_oid)]);
}

function vigente(dato, key) {
  const edad = Date.now() - Number(dato?.verifiedAt);
  return Boolean(key && dato?.key === key && Number(dato.verifiedAt) > 0 &&
    Number.isFinite(edad) && edad >= 0 && edad < CACHE_MAX_MS &&
    Array.isArray(dato.moduleCodes) && dato.moduleCodes.every(x => permitidos.has(x)));
}

async function escribirCache(dato) {
  const tarea = colaCache.then(async () => {
    if (dato) await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(dato));
    else await AsyncStorage.removeItem(CACHE_KEY);
  });
  colaCache = tarea.catch(() => { console.warn("[SAP][MODULOS] No se pudo actualizar cache."); });
  await colaCache;
}

async function leerCache(key) {
  try {
    await colaCache;
    const crudo = await AsyncStorage.getItem(CACHE_KEY);
    const dato = crudo ? JSON.parse(crudo) : null;
    return vigente(dato, key) ? dato : null;
  } catch (_) { return null; }
}

export function SapModuleAccessProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const { employee, loading: employeeLoading, origenPerfil, perfilVerificadoEn,
    error: employeeError, retryable: profileRetryable, refreshing: employeeRefreshing, refresh: refreshEmployee } = useSapEmployee();
  const key = identidadAccesoSAP(user, employee);
  const cuenta = user ? JSON.stringify([correoAutenticadoRH(user), texto(user.id ?? user.oid ?? user.azure_oid)]) : "";
  const [state, setState] = useState(inicial);
  const [revision, setRevision] = useState(0);
  const perfilEnValidacion = origenPerfil === "cache" && employeeRefreshing;
  const consultaPerfil = JSON.stringify([
    cuenta, key, origenPerfil, perfilVerificadoEn, perfilEnValidacion, revision,
  ]);
  const [, setClock] = useState(0);
  const ultimoIntento = useRef(0);
  const actualRef = useRef(inicial);
  const bloqueados = useRef(new Set());
  const cuentaRef = useRef("");
  const publicar = useCallback(dato => { actualRef.current = dato; setState(dato); }, []);
  // Reintentar tambien EmployeeSet si el origen del problema es el perfil.
  const refresh = useCallback(() => refreshEmployee({ soloPermisos: true }), [refreshEmployee]);

  useEffect(() => {
    let activo = true;
    const anterior = actualRef.current;
    const cambioCuenta = cuentaRef.current && cuentaRef.current !== cuenta;
    cuentaRef.current = cuenta;
    if (cambioCuenta || !cuenta && !authLoading) {
      if (anterior.key) bloqueados.current.add(anterior.key);
      publicar(inicial);
      escribirCache(null);
    }
    if (authLoading || employeeLoading || !cuenta) return () => { activo = false; };
    const publicarConsulta = dato => publicar({ ...dato, consulta: consultaPerfil });

    if (!key) {
      if (perfilEnValidacion) {
        publicarConsulta({ ...inicial, loading: true });
        return () => { activo = false; };
      }
      if (!profileRetryable) {
        if (anterior.key) bloqueados.current.add(anterior.key);
        escribirCache(null);
      }
      publicarConsulta({ ...inicial, error: employeeError || "El perfil SAP no tiene estatus, area o puesto validos." });
      return () => { activo = false; };
    }
    if (anterior.key && anterior.key !== key) {
      bloqueados.current.add(anterior.key);
      escribirCache(null);
    }
    const previo = !cambioCuenta && !bloqueados.current.has(key) && vigente(anterior, key) ? anterior : null;
    ultimoIntento.current = Date.now();
    publicarConsulta(previo ? { ...previo, loading: false, refreshing: true, error: "" }
      : { ...inicial, key, loading: true });

    const usarUltima = async mensaje => {
      const dato = bloqueados.current.has(key) ? null :
        (vigente(actualRef.current, key) ? actualRef.current : await leerCache(key));
      if (!activo) return;
      if (vigente(dato, key) && !bloqueados.current.has(key)) {
        publicarConsulta({ ...inicial, key, moduleCodes: dato.moduleCodes,
          verifiedAt: dato.verifiedAt, source: "cache", warning: mensaje, retryable: true });
      } else {
        publicarConsulta(perfilEnValidacion
          ? { ...inicial, key, loading: true }
          : { ...inicial, key, error: mensaje + " Sin permisos guardados vigentes.", retryable: true });
      }
    };

    (async () => {
      try {
        // Mostrar cache valido desde el arranque, sin esperar la respuesta remota.
        if (!previo && !bloqueados.current.has(key)) {
          const copia = await leerCache(key);
          if (!activo) return;
          if (vigente(copia, key)) publicarConsulta({ ...inicial, ...copia, source: "cache", refreshing: true });
        }
        const red = await NetInfo.fetch();
        if (!activo) return;
        if (red?.isConnected === false || red?.isInternetReachable === false || origenPerfil !== "sap") {
          await usarUltima("No fue posible revalidar el perfil y los modulos en linea.");
          return;
        }
        const codes = await consultarModulosAutorizadosSAP(employee);
        if (!activo) return;
        if (!Array.isArray(codes) || !codes.every(x => permitidos.has(x))) throw Error("Autorizacion SAP invalida");
        const dato = { key, verifiedAt: Date.now(), moduleCodes: codes };
        bloqueados.current.delete(key);
        // Una lista vacia confirmada tambien reemplaza la autorizacion anterior.
        publicarConsulta({ ...inicial, ...dato, source: "sap" });
        await escribirCache(dato);
      } catch (error) {
        if (!activo) return;
        if (esFalloTemporalSAP(error)) {
          await usarUltima("Fallo temporal al consultar autorizaciones SAP.");
        } else {
          // 401/403 definitivos, formato invalido u otros fallos no recuperables.
          bloqueados.current.add(key);
          publicarConsulta({ ...inicial, key, error: "No fue posible validar los modulos autorizados en SAP." });
          await escribirCache(null);
        }
        console.warn("[SAP][MODULOS] Consulta no completada:", {
          status: error?.response?.status ?? null, temporal: esFalloTemporalSAP(error),
        });
      }
    })();
    return () => { activo = false; };
  }, [authLoading, employeeLoading, cuenta, key, employee, origenPerfil, perfilVerificadoEn, employeeError, profileRetryable, revision, publicar, perfilEnValidacion, consultaPerfil]);

  // Reintentar solo el catalogo si el perfil ya fue confirmado.
  useEffect(() => {
    if (!cuenta || !key || authLoading || employeeLoading || origenPerfil !== "sap") return;
    let activo = true;
    let comprobando = false;
    const comprobar = async () => {
      const dato = actualRef.current;
      if (!activo || comprobando || AppState.currentState !== "active" ||
          !dato.retryable || dato.loading || dato.refreshing ||
          Date.now() - ultimoIntento.current < REINTENTO_SAP_MS) return;
      comprobando = true;
      try {
        const red = await NetInfo.fetch();
        if (activo && red.isConnected === true && red.isInternetReachable !== false &&
            AppState.currentState === "active" && !actualRef.current.refreshing) {
          ultimoIntento.current = Date.now();
          setRevision(n => n + 1);
        }
      } catch (_) {} finally { comprobando = false; }
    };
    const timer = setInterval(comprobar, 60000);
    const sub = AppState.addEventListener("change", estado => { if (estado === "active") comprobar(); });
    return () => { activo = false; clearInterval(timer); sub.remove(); };
  }, [cuenta, key, authLoading, employeeLoading, origenPerfil]);

  // Comprobar caducidad tambien en memoria y al volver del segundo plano.
  useEffect(() => {
    if (!state.verifiedAt || !perfilVerificadoEn) return;
    const vence = Math.min(state.verifiedAt, perfilVerificadoEn) + CACHE_MAX_MS;
    const actualizar = () => setClock(n => n + 1);
    const timer = setTimeout(actualizar, Math.max(0, vence - Date.now()));
    const sub = AppState.addEventListener("change", estado => { if (estado === "active") actualizar(); });
    return () => { clearTimeout(timer); sub.remove(); };
  }, [state.verifiedAt, perfilVerificadoEn]);

  const actual = Boolean(key && state.key === key);
  const consultaVigente = state.consulta === consultaPerfil;
  const edadPerfil = Date.now() - Number(perfilVerificadoEn);
  const autorizado = actual && !authLoading && !employeeLoading && vigente(state, key) &&
    Number(perfilVerificadoEn) > 0 && edadPerfil >= 0 && edadPerfil < CACHE_MAX_MS;
  // Para el login: esperar resultado final, incluido el uso definitivo de cache.
  const settled = Boolean(user) && !authLoading && !employeeLoading &&
    !perfilEnValidacion && consultaVigente && !state.loading && !state.refreshing;
  // En una sesion activa no ocultar autorizaciones vigentes durante revalidaciones.
  const loading = Boolean(user) && (authLoading || employeeLoading || (!autorizado && !settled));
  const error = settled && !autorizado
    ? state.error || employeeError || (state.verifiedAt
        ? "La autorizacion local ha vencido. Reintenta la consulta."
        : "No fue posible validar tus permisos. Reintenta la consulta.")
    : "";
  const value = useMemo(() => ({
    loading, settled,
    moduleCodes: autorizado ? state.moduleCodes : [],
    error,
    source: autorizado ? state.source : null,
    refreshing: actual && state.refreshing,
    warning: autorizado ? state.warning : "",
    refresh,
  }), [loading, settled, autorizado, actual, state, error, refresh]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSapModuleAccess() {
  const value = useContext(Context);
  if (!value) throw new Error("useSapModuleAccess requiere SapModuleAccessProvider");
  return value;
}
