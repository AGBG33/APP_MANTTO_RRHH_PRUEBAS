import React, { useEffect, useRef, useState } from "react";
import { View, Text, ActivityIndicator, Pressable, StyleSheet } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useAuth } from "../src/core/auth/index";
import { useSapModuleAccess } from "../src/shell/modules/SapModuleAccessContext";

export default function AuthCallbackScreen() {
  const params = useLocalSearchParams();
  const { finishSSO, logout, user, loading: authLoading } = useAuth();
  const { settled, loading } = useSapModuleAccess();
  const iniciado = useRef(false);
  const navegando = useRef(false);
  const [completado, setCompletado] = useState(false);
  const [error, setError] = useState("");
  const [saliendo, setSaliendo] = useState(false);

  useEffect(() => {
    if (iniciado.current) return;
    iniciado.current = true;
    (async () => {
      try {
        const resultado = await finishSSO(params);
        if (resultado?.ok === true) setCompletado(true);
        else if (!resultado?.cancelled) setError("No se pudo completar el inicio de sesion.");
      } catch (e) {
        setError(e?.message || "No se pudo completar el inicio de sesion.");
      }
    })();
  }, [params, finishSSO]);

  useEffect(() => {
    if (navegando.current || error || saliendo || !completado || authLoading) return;
    if (!user) {
      setError("La sesion ya no esta disponible. Vuelve a iniciar sesion.");
      return;
    }
    if (!settled || loading) return;
    navegando.current = true;
    router.replace("/inicio");
  }, [completado, authLoading, user, settled, loading, error, saliendo]);

  return (
    <View style={styles.container}>
      {error ? (
        <>
          <Text style={styles.errorTitle}>No se pudo iniciar sesión</Text>
          <Text style={styles.message}>{error}</Text>
          <Pressable disabled={saliendo} style={styles.button} onPress={async () => {
            setSaliendo(true);
            try { await logout({ cancelSso: true }); }
            catch (e) { setError(e?.message || "No se pudo limpiar la sesion."); }
            finally { setSaliendo(false); }
          }}>
            <Text style={styles.buttonText}>Volver al inicio de sesión</Text>
          </Pressable>
        </>
      ) : (
        <>
          <ActivityIndicator size="large" color="#0B1F3B" />
          <Text style={styles.message}>Iniciando sesión...</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#F3F5F8", padding: 24 },
  message: { marginTop: 14, fontSize: 14, fontWeight: "500", color: "#64748B", textAlign: "center" },
  errorTitle: { fontSize: 18, fontWeight: "700", color: "#0B1F3B", textAlign: "center" },
  button: { marginTop: 24, backgroundColor: "#0B1F3B", paddingVertical: 14, paddingHorizontal: 22, borderRadius: 10 },
  buttonText: { color: "#FFFFFF", fontWeight: "600" },
});
