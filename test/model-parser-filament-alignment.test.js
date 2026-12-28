const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DOMParser } = require("@xmldom/xmldom");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "model-parser.js"), "utf8");
global.window = global;
global.DOMParser = DOMParser;
new Function(source)();

const { alignFilamentsToProfile } = window.Wisky3D.ModelParser;

const PROFILE = {
  filament_type: ["PLA"],
  filament_density: ["1.24"],
  nozzle_temperature: ["210"],
  filament_settings_id: ["Generic PLA @FF C5"]
};

function project() {
  return {
    filament_colour: ["#111111", "#222222"],
    filament_type: ["PLA", "PETG"],
    filament_density: ["1.24", "1.27"],
    nozzle_temperature: ["210", "255"],
    filament_settings_id: ["Generic PLA @FF C5", "Generic PLA @FF C5"],
    different_settings_to_system: ["layer_height", "", "", "machine_max_speed_x"]
  };
}

test("alignFilamentsToProfile lista os parâmetros do filamento de tipo diferente do perfil", () => {
  const result = alignFilamentsToProfile(project(), PROFILE);
  assert.equal(result.different_settings_to_system[2], "filament_density;nozzle_temperature");
});

test("alignFilamentsToProfile deixa vazio o filamento igual ao preset de destino", () => {
  const result = alignFilamentsToProfile(project(), PROFILE);
  assert.equal(result.different_settings_to_system[1], "");
});

test("alignFilamentsToProfile mantém as entradas de processo e de impressora", () => {
  const result = alignFilamentsToProfile(project(), PROFILE);
  assert.equal(result.different_settings_to_system[0], "layer_height");
  assert.equal(result.different_settings_to_system[3], "machine_max_speed_x");
});

test("alignFilamentsToProfile não lista identidade, cor nem tipo do filamento", () => {
  const config = Object.assign(project(), { filament_settings_id: ["Other A", "Other B"] });
  const result = alignFilamentsToProfile(config, PROFILE);
  const listed = result.different_settings_to_system.join(";");
  assert.ok(!listed.includes("filament_settings_id"));
  assert.ok(!listed.includes("filament_colour"));
  assert.ok(!listed.includes("filament_type"));
});

test("alignFilamentsToProfile devolve a config igual quando a lista não tem uma entrada por filamento", () => {
  const config = project();
  config.different_settings_to_system = ["layer_height"];
  assert.deepEqual(alignFilamentsToProfile(config, PROFILE), config);
});

test("alignFilamentsToProfile não altera o objeto original", () => {
  const original = project();
  alignFilamentsToProfile(original, PROFILE);
  assert.equal(original.different_settings_to_system[2], "");
});
