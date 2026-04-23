/**
 * Build-time backend URL for release APKs/AABs.
 * Set EAS secret or env var MONEYMAP_PUBLIC_BACKEND_URL to your deployed API
 * (HTTPS, no trailing slash), e.g. https://moneymap-api.onrender.com
 *
 * Local dev: unset → uses app.json extra.backendUrl ("auto").
 */
module.exports = ({ config }) => {
  const fromEnv =
    process.env.MONEYMAP_PUBLIC_BACKEND_URL?.trim() ||
    process.env.EXPO_PUBLIC_MONEYMAP_BACKEND_URL?.trim();

  const backendUrl = fromEnv ? fromEnv.replace(/\/+$/, "") : config.extra?.backendUrl ?? "auto";

  return {
    ...config,
    extra: {
      ...(config.extra || {}),
      backendUrl
    }
  };
};
