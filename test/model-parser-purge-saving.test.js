const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DOMParser } = require("@xmldom/xmldom");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "model-parser.js"), "utf8");
global.window = global;
global.DOMParser = DOMParser;
new Function(source)();

const { applyPurgeSaving } = window.Wisky3D.ModelParser;

const PROFILE = { flush_into_infill: "0", flush_into_objects: "0", flush_into_support: "1" };

function project() {
  return { flush_into_infill: "0", flush_into_objects: "0", flush_into_support: "1", layer_height: "0.16" };
}

test("applyPurgeSaving liga a purga no preenchimento e nas peças", () => {
  const result = applyPurgeSaving(project(), PROFILE);
  assert.equal(result.flush_into_infill, "1");
  assert.equal(result.flush_into_objects, "1");
});

test("applyPurgeSaving não mexe nas demais opções", () => {
  const result = applyPurgeSaving(project(), PROFILE);
  assert.equal(result.flush_into_support, "1");
  assert.equal(result.layer_height, "0.16");
});

test("applyPurgeSaving só liga o que o perfil de destino tem", () => {
  const result = applyPurgeSaving(project(), { flush_into_infill: "0" });
  assert.equal(result.flush_into_infill, "1");
  assert.equal(result.flush_into_objects, "0");
});

test("applyPurgeSaving não cria a opção quando o perfil de destino não a tem", () => {
  const config = { layer_height: "0.2" };
  assert.deepEqual(applyPurgeSaving(config, {}), config);
});

test("applyPurgeSaving não altera o objeto original", () => {
  const original = project();
  applyPurgeSaving(original, PROFILE);
  assert.equal(original.flush_into_infill, "0");
});
