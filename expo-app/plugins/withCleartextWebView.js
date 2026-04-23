const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const NETWORK_XML = "moneymap_network_security_config.xml";

/**
 * Ensures WebView can load http:// LAN URLs on release APKs (Android 9+).
 * app.json android.usesCleartextTraffic alone is not always applied as expected.
 */
module.exports = function withCleartextWebView(config) {
  config = withDangerousMod(config, [
    "android",
    async (cfg) => {
      const root = path.join(cfg.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
      fs.mkdirSync(root, { recursive: true });
      const xmlPath = path.join(root, NETWORK_XML);
      const body = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;
      fs.writeFileSync(xmlPath, body, "utf8");
      return cfg;
    },
  ]);

  config = withAndroidManifest(config, (cfg) => {
    const application = cfg.modResults.manifest?.application?.[0];
    if (!application) return cfg;
    application.$ = application.$ || {};
    application.$["android:usesCleartextTraffic"] = "true";
    application.$["android:networkSecurityConfig"] = `@xml/${NETWORK_XML.replace(".xml", "")}`;
    return cfg;
  });

  return config;
};
