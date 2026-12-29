/* global JSZip */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteDir = path.join(root, "_site");
const fixture = path.join(root, "test", "fixtures", "process-settings-bambu-a1.3mf");
const targetSearch = process.argv[2] || "Creator 5";

if (!fs.existsSync(path.join(siteDir, "conversor-3mf", "index.html"))) {
  console.error("_site/conversor-3mf/index.html not found. Run `bundle exec jekyll build` first.");
  process.exit(1);
}

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json"
};

// Pages come from the Jekyll build, scripts and data from the source tree, so the
// check always runs the current code.
function resolveFile(urlPath) {
  let clean;
  try {
    clean = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const base = clean.startsWith("/assets/") ? path.join(root, "assets") : siteDir;
  const relative = clean.startsWith("/assets/") ? clean.slice("/assets".length) : clean;
  let file = path.join(base, relative);
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  return fs.existsSync(file) ? file : null;
}

const server = http.createServer(function (req, res) {
  const file = resolveFile(req.url);
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

const browser = await chromium.launch();
let failed = false;
// Converts the fixture in a fresh page and returns the generated project_settings.config.
async function convert({ compactTower }) {
  const page = await browser.newPage({ acceptDownloads: true });
  page.on("pageerror", (err) => console.error("pageerror:", err.message));
  try {
    await page.goto(`http://127.0.0.1:${port}/conversor-3mf/index.html`, { waitUntil: "networkidle" });
    await page.setInputFiles("#convert3mf-upload", fixture);
    await page.waitForSelector(".convert3mf-target", { timeout: 30000 });
    await page.fill("#convert3mf-search", targetSearch);
    await page.locator(".convert3mf-target", { hasText: targetSearch }).first().click();
    await page.setChecked("#convert3mf-compact-tower", compactTower);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 120000 }),
      page.click("#convert3mf-generate")
    ]);
    const base64 = fs.readFileSync(await download.path()).toString("base64");
    const text = await page.evaluate(async (data) => {
      const zip = await JSZip.loadAsync(data, { base64: true });
      return zip.file("Metadata/project_settings.config").async("string");
    }, base64);
    return JSON.parse(text);
  } finally {
    await page.close();
  }
}

try {
  const config = await convert({ compactTower: false });
  const different = config.different_settings_to_system[0].split(";");
  assert.equal(config.layer_height, "0.16", "layer_height");
  assert.equal(config.initial_layer_print_height, "0.2", "initial_layer_print_height");
  assert.equal(config.top_shell_layers, "6", "top_shell_layers");
  assert.equal(config.outer_wall_speed, "60", "outer_wall_speed is a plain value");
  ["layer_height", "initial_layer_print_height", "top_shell_layers", "outer_wall_speed"].forEach((key) => {
    assert.ok(different.includes(key), `${key} listed in different_settings_to_system`);
  });
  console.log("OK: the conversion keeps the project's process settings");

  const compact = await convert({ compactTower: true });
  const expected = (value) => (Number(value) > 0 ? String(Math.max(1, Math.round(Number(value) * 0.6))) : value);
  assert.deepEqual(compact.flush_volumes_matrix, config.flush_volumes_matrix.map(expected), "flush_volumes_matrix");
  assert.deepEqual(compact.flush_volumes_vector, config.flush_volumes_vector.map(expected), "flush_volumes_vector");
  assert.ok(
    compact.flush_volumes_matrix.some((value, i) => value !== config.flush_volumes_matrix[i]),
    "the purge volumes actually changed"
  );
  assert.equal(compact.flush_into_infill, config.flush_into_infill, "flush_into_infill is not touched");
  const compactDifferent = compact.different_settings_to_system[0].split(";");
  ["flush_volumes_matrix", "flush_volumes_vector"].forEach((key) => {
    assert.ok(!compactDifferent.includes(key), `${key} is project data, not a preset difference`);
  });
  assert.equal(compact.layer_height, "0.16", "layer_height with the compact tower");
  console.log("OK: the compact tower scales the purge volumes to 60%");
} catch (err) {
  failed = true;
  console.error(err.message);
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
