const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DOMParser } = require("@xmldom/xmldom");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "model-parser.js"), "utf8");
global.window = global;
global.DOMParser = DOMParser;
new Function(source)();

const { applyCompactTower } = window.Wisky3D.ModelParser;

function project() {
  return {
    flush_volumes_matrix: ["0", "139", "147", "608", "0", "2"],
    flush_volumes_vector: ["140", "140"],
    flush_multiplier: ["1"],
    layer_height: "0.16"
  };
}

test("applyCompactTower escala a matriz de purga pelo fator", () => {
  const result = applyCompactTower(project(), 0.6);
  assert.deepEqual(result.flush_volumes_matrix, ["0", "83", "88", "365", "0", "1"]);
});

test("applyCompactTower escala o vetor de purga por filamento", () => {
  const result = applyCompactTower(project(), 0.6);
  assert.deepEqual(result.flush_volumes_vector, ["84", "84"]);
});

test("applyCompactTower mantém zero e nunca arredonda um volume positivo para zero", () => {
  const result = applyCompactTower({ flush_volumes_matrix: ["0", "1", "2"] }, 0.1);
  assert.deepEqual(result.flush_volumes_matrix, ["0", "1", "1"]);
});

test("applyCompactTower não mexe nas demais opções, nem no flush_multiplier", () => {
  const result = applyCompactTower(project(), 0.6);
  assert.deepEqual(result.flush_multiplier, ["1"]);
  assert.equal(result.layer_height, "0.16");
});

test("applyCompactTower ignora fator inválido", () => {
  [0, -1, 1.5, NaN, undefined].forEach((factor) => {
    assert.deepEqual(applyCompactTower(project(), factor), project());
  });
});

test("applyCompactTower não falha quando o projeto não tem a matriz", () => {
  assert.deepEqual(applyCompactTower({ layer_height: "0.2" }, 0.6), { layer_height: "0.2" });
});

test("applyCompactTower não altera o objeto original", () => {
  const original = project();
  applyCompactTower(original, 0.6);
  assert.deepEqual(original.flush_volumes_matrix, ["0", "139", "147", "608", "0", "2"]);
});
