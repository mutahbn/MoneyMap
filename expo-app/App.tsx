import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import { useMemo, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StatusBar as RNStatusBar, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";

const DEFAULT_BACKEND_URL = "http://10.0.2.2:4000";
const AUTO_BACKEND = "auto";

function deriveLanBackendFromExpoHost() {
  const hostCandidate =
    // Expo Go debugger host can look like "192.168.1.9:8081"
    (Constants.expoGoConfig as { debuggerHost?: string } | null)?.debuggerHost ||
    (Constants.expoConfig as { hostUri?: string } | null)?.hostUri ||
    "";
  if (!hostCandidate) return null;
  const host = hostCandidate.split(":")[0];
  if (!host) return null;
  return `http://${host}:4000`;
}

function subtitleForBackend(url: string) {
  if (/^https:\/\//i.test(url)) return "Online server (HTTPS)";
  if (/localhost|127\.0\.0\.1|10\.0\.2\.2/i.test(url)) return "Local / emulator backend";
  return "LAN backend (your Wi‑Fi)";
}

export default function App() {
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const backendUrl = useMemo(() => {
    const configured = (Constants.expoConfig?.extra?.backendUrl as string | undefined)?.trim();
    if (configured && configured !== AUTO_BACKEND) {
      return configured.replace(/\/+$/, "");
    }
    const fromHost = deriveLanBackendFromExpoHost();
    return (fromHost || DEFAULT_BACKEND_URL).replace(/\/+$/, "");
  }, []);

  const appUrl = `${backendUrl}/app/`;
  const injectedApiBase = `window.MONEYMAP_API_BASE = '${backendUrl}/api'; true;`;
  const subtitle = subtitleForBackend(backendUrl);
  const showLocalDevHint = !/^https:\/\//i.test(backendUrl);

  return (
    <View style={styles.container}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <Text style={styles.title}>MoneyMap AI</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
      </View>

      {isLoading && (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#1a56db" />
          <Text style={styles.loadingText}>Connecting to {backendUrl}</Text>
        </View>
      )}

      {loadError ? (
        <View style={styles.errorWrap}>
          <Text style={styles.errorTitle}>Could not load app</Text>
          <Text style={styles.errorBody}>{loadError}</Text>
          {showLocalDevHint ? (
            <Text style={styles.errorBody}>
              Same Wi‑Fi as your PC, backend running: <Text style={styles.code}>npm run backend</Text>
            </Text>
          ) : (
            <Text style={styles.errorBody}>
              Check that your deployed server is up and reachable at this URL. Your PC can be off if you use a cloud
              URL and set <Text style={styles.code}>MONEYMAP_PUBLIC_BACKEND_URL</Text> for EAS builds.
            </Text>
          )}
          <Pressable onPress={() => {
            setLoadError(null);
            setIsLoading(true);
            setReloadTick((v) => v + 1);
          }} style={styles.retryBtn}>
            <Text style={styles.retryLabel}>Retry</Text>
          </Pressable>
        </View>
      ) : (
        <WebView
          key={reloadTick}
          source={{ uri: appUrl }}
          style={styles.webview}
          onLoadEnd={() => setIsLoading(false)}
          onError={(event) => {
            setIsLoading(false);
            setLoadError(event.nativeEvent.description || "Unknown network error");
          }}
          injectedJavaScriptBeforeContentLoaded={injectedApiBase}
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f1f5f9"
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: Platform.OS === "android" ? (RNStatusBar.currentHeight || 0) + 8 : 8,
    paddingBottom: 10
  },
  title: {
    fontSize: 20,
    fontWeight: "700",
    color: "#0f172a"
  },
  subtitle: {
    marginTop: 2,
    fontSize: 12,
    color: "#64748b"
  },
  webview: {
    flex: 1,
    backgroundColor: "#ffffff"
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "rgba(241,245,249,0.88)"
  },
  loadingText: {
    fontSize: 12,
    color: "#334155"
  },
  errorWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 8
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#0f172a"
  },
  errorBody: {
    textAlign: "center",
    color: "#475569",
    fontSize: 13
  },
  code: {
    fontFamily: "monospace",
    color: "#1e3a8a"
  },
  retryBtn: {
    marginTop: 8,
    backgroundColor: "#1a56db",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10
  },
  retryLabel: {
    color: "#fff",
    fontWeight: "600"
  }
});
