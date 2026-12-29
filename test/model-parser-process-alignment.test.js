const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DOMParser } = require("@xmldom/xmldom");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "model-parser.js"), "utf8");
global.window = global;
global.DOMParser = DOMParser;
new Function(source)();

const { alignProcessToProfile } = window.Wisky3D.ModelParser;

const PROFILE = {
  layer_height: "0.2",
  initial_layer_print_height: "0.25",
  top_shell_layers: "5",
  outer_wall_speed: "200",
  wall_loops: "2",
  filament_type: ["PLA"],
  nozzle_temperature: ["210"],
  filename_format: "{input_filename_base}.gcode"
};

function project() {
  return {
    layer_height: "0.16",
    initial_layer_print_height: "0.2",
    top_shell_layers: "6",
    outer_wall_speed: ["60"],
    wall_loops: "2",
    filament_colour: ["#111111", "#222222"],
    filament_type: ["PETG"],
    nozzle_temperature: ["250"],
    filename_format: "{other}.gcode",
    different_settings_to_system: ["enable_support;wall_loops", "", "", ""]
  };
}

test("alignProcessToProfile lista em different_settings_to_system o que difere do preset de destino", () => {
  const result = alignProcessToProfile(project(), PROFILE);
  assert.equal(
    result.different_settings_to_system[0],
    "initial_layer_print_height;layer_height;outer_wall_speed;top_shell_layers"
  );
});

test("alignProcessToProfile mantém as demais entradas de different_settings_to_system", () => {
  const result = alignProcessToProfile(project(), PROFILE);
  assert.deepEqual(result.different_settings_to_system.slice(1), ["", "", ""]);
});

test("alignProcessToProfile mantém os valores do projeto e troca lista de um item por valor simples", () => {
  const result = alignProcessToProfile(project(), PROFILE);
  assert.equal(result.layer_height, "0.16");
  assert.equal(result.initial_layer_print_height, "0.2");
  assert.equal(result.top_shell_layers, "6");
  assert.equal(result.outer_wall_speed, "60");
});

test("alignProcessToProfile ignora filamento e opções que não são do preset de processo", () => {
  const result = alignProcessToProfile(project(), PROFILE);
  assert.deepEqual(result.filament_type, ["PETG"]);
  assert.deepEqual(result.nozzle_temperature, ["250"]);
  assert.ok(!result.different_settings_to_system[0].includes("filename_format"));
  assert.ok(!result.different_settings_to_system[0].includes("nozzle_temperature"));
});

test("alignProcessToProfile não altera o print_settings_id nem o objeto original", () => {
  const original = project();
  original.print_settings_id = "0.16mm High Quality @BBL A1";
  const result = alignProcessToProfile(original, PROFILE);
  assert.equal(result.print_settings_id, "0.16mm High Quality @BBL A1");
  assert.deepEqual(original.outer_wall_speed, ["60"]);
  assert.equal(original.different_settings_to_system[0], "enable_support;wall_loops");
});

test("alignProcessToProfile não lista chaves de identidade nem de impressora", () => {
  const profile = Object.assign({}, PROFILE, {
    print_settings_id: "0.20mm Standard @FF C5",
    curr_bed_type: "Cool Plate"
  });
  const config = Object.assign(project(), { print_settings_id: "0.16mm High Quality @BBL A1", curr_bed_type: "PEI" });
  const result = alignProcessToProfile(config, profile);
  assert.ok(!result.different_settings_to_system[0].includes("print_settings_id"));
  assert.ok(!result.different_settings_to_system[0].includes("curr_bed_type"));
});

test("alignProcessToProfile trata lista por extrusor com itens iguais como valor simples", () => {
  const config = Object.assign(project(), { outer_wall_speed: ["200", "200"] });
  const result = alignProcessToProfile(config, PROFILE);
  assert.equal(result.outer_wall_speed, "200");
  assert.ok(!result.different_settings_to_system[0].includes("outer_wall_speed"));
});

test("alignProcessToProfile compara números sem depender da escrita (0.20 e 0.2)", () => {
  const config = Object.assign(project(), { layer_height: "0.20" });
  const result = alignProcessToProfile(config, PROFILE);
  assert.ok(!result.different_settings_to_system[0].includes("layer_height"));
});

test("alignProcessToProfile cria a lista quando o projeto não tem different_settings_to_system", () => {
  const config = project();
  delete config.different_settings_to_system;
  const result = alignProcessToProfile(config, PROFILE);
  assert.equal(result.different_settings_to_system.length, 4);
  assert.equal(
    result.different_settings_to_system[0],
    "initial_layer_print_height;layer_height;outer_wall_speed;top_shell_layers"
  );
  assert.deepEqual(result.different_settings_to_system.slice(1), ["", "", ""]);
});

test("alignProcessToProfile mantém a entrada da impressora quando a lista tem entradas a mais", () => {
  const config = Object.assign(project(), {
    different_settings_to_system: ["enable_support", "", "", "", "machine_max_speed_x"]
  });
  const result = alignProcessToProfile(config, PROFILE);
  assert.equal(result.different_settings_to_system.length, 4);
  assert.equal(result.different_settings_to_system[3], "machine_max_speed_x");
});

test("alignProcessToProfile não confunde a entrada de um filamento com a da impressora quando falta uma entrada", () => {
  const config = Object.assign(project(), {
    different_settings_to_system: ["enable_support", "", "filament_flow_ratio"]
  });
  const result = alignProcessToProfile(config, PROFILE);
  assert.equal(result.different_settings_to_system.length, 4);
  assert.ok(!result.different_settings_to_system.slice(1).includes("filament_flow_ratio"));
});

test("alignProcessToProfile não lista os volumes de purga, que são dados do projeto", () => {
  const profile = Object.assign({}, PROFILE, { flush_volumes_vector: ["140", "140"] });
  const config = Object.assign(project(), { flush_volumes_vector: ["84", "84"] });
  const result = alignProcessToProfile(config, profile);
  assert.ok(!result.different_settings_to_system[0].includes("flush_volumes_vector"));
});

test("alignProcessToProfile refaz a lista quando ela não tem uma entrada por filamento", () => {
  const config = Object.assign(project(), { different_settings_to_system: ["enable_support"] });
  const result = alignProcessToProfile(config, PROFILE);
  assert.equal(result.different_settings_to_system.length, 4);
  assert.ok(result.different_settings_to_system[0].includes("layer_height"));
});
