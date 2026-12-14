const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DOMParser } = require("@xmldom/xmldom");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "model-parser.js"), "utf8");
global.window = global;
global.DOMParser = DOMParser;
new Function(source)();

const { applyTargetFilamentPresets, pruneToProfile } = window.Wisky3D.ModelParser;

const PROFILE = {
  print_settings_id: "0.20mm Standard @FF C5",
  filament_colour: ["#FFFFFF", "#00C1AE"],
  filament_type: ["PLA", "PLA"],
  filament_settings_id: ["Generic PLA @FF C5", "Generic PLA @FF C5"],
  filament_ids: ["GFL99", "GFL99"],
  filament_vendor: ["Generic", "Generic"],
  filament_density: ["1.24", "1.24"],
  nozzle_temperature: ["210", "210"],
  machine_max_speed_x: ["500", "500"]
};

function project(types) {
  return {
    print_settings_id: "0.12mm High Quality @BBL A1",
    filament_colour: ["#111111", "#222222"],
    filament_type: types,
    filament_settings_id: ["Bambu PLA Lite @BBL A1", "Bambu PETG HF @BBL A1"],
    filament_ids: ["GFA18", "GFG02"],
    filament_vendor: ["Bambu Lab", "Bambu Lab"],
    filament_density: ["1.4", "1.27"],
    nozzle_temperature: ["220", "255"],
    machine_max_speed_x: ["300", "400"]
  };
}

test("applyTargetFilamentPresets troca processo e filamentos pelos do destino e mantém cor e tipo", () => {
  const result = applyTargetFilamentPresets(project(["PLA", "PLA"]), PROFILE);
  assert.equal(result.print_settings_id, "0.20mm Standard @FF C5");
  assert.deepEqual(result.filament_settings_id, ["Generic PLA @FF C5", "Generic PLA @FF C5"]);
  assert.deepEqual(result.filament_ids, ["GFL99", "GFL99"]);
  assert.deepEqual(result.filament_vendor, ["Generic", "Generic"]);
  assert.deepEqual(result.filament_density, ["1.24", "1.24"]);
  assert.deepEqual(result.nozzle_temperature, ["210", "210"]);
  assert.deepEqual(result.filament_colour, ["#111111", "#222222"]);
  assert.deepEqual(result.filament_type, ["PLA", "PLA"]);
});

test("applyTargetFilamentPresets repete o valor do perfil para os filamentos a mais do projeto", () => {
  const original = project(["PLA", "PLA"]);
  ["filament_colour", "filament_type", "filament_settings_id", "filament_ids", "filament_vendor"].forEach((k) => {
    original[k] = original[k].concat(original[k][0]);
  });
  original.filament_density = ["1.4", "1.4", "1.4"];
  original.nozzle_temperature = ["220", "220", "220"];
  const result = applyTargetFilamentPresets(original, PROFILE);
  assert.deepEqual(result.filament_ids, ["GFL99", "GFL99", "GFL99"]);
  assert.deepEqual(result.nozzle_temperature, ["210", "210", "210"]);
});

test("applyTargetFilamentPresets mantém os parâmetros de um filamento de outro material e troca só a identidade", () => {
  const result = applyTargetFilamentPresets(project(["PLA", "PETG"]), PROFILE);
  assert.deepEqual(result.nozzle_temperature, ["210", "255"]);
  assert.deepEqual(result.filament_density, ["1.24", "1.27"]);
  assert.deepEqual(result.filament_ids, ["GFL99", "GFL99"]);
  assert.deepEqual(result.filament_settings_id, ["Generic PLA @FF C5", "Generic PLA @FF C5"]);
});

test("applyTargetFilamentPresets não mexe em opções de máquina que têm o tamanho da lista de filamentos", () => {
  const result = applyTargetFilamentPresets(project(["PLA", "PLA"]), PROFILE);
  assert.deepEqual(result.machine_max_speed_x, ["300", "400"]);
});

test("applyTargetFilamentPresets devolve uma cópia sem alterar o projeto", () => {
  const original = project(["PLA", "PLA"]);
  applyTargetFilamentPresets(original, PROFILE);
  assert.equal(original.print_settings_id, "0.12mm High Quality @BBL A1");
  assert.deepEqual(original.filament_ids, ["GFA18", "GFG02"]);
});

test("pruneToProfile tira as opções que o perfil não tem, menos as pedidas em keep", () => {
  const config = { layer_height: "0.2", conformal_infill: "1", different_settings_to_system: ["a"] };
  const result = pruneToProfile(config, { layer_height: "0.2" }, ["different_settings_to_system"]);
  assert.deepEqual(Object.keys(result).sort(), ["different_settings_to_system", "layer_height"]);
});
