/**
 * Copy root web assets into www/ so Docker and production deploys match dev.
 */
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const www = path.join(root, "www");
const files = ["index.html", "app.js", "styles.css"];

for (const name of files) {
  const from = path.join(root, name);
  const to = path.join(www, name);
  if (!fs.existsSync(from)) {
    console.error("Missing:", from);
    process.exit(1);
  }
  fs.copyFileSync(from, to);
  console.log("Copied", name, "-> www/");
}
