const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { DOMParser } = require("@xmldom/xmldom");

const source = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "model-parser.js"), "utf8");
global.window = global;
global.DOMParser = DOMParser;
new Function(source)();

const {
  mapPaintColor,
  collectPaintStates,
  remapPaintColors,
  usedFilamentsInModelSettings,
  planFilamentPruning,
  pruneConfigFilaments,
  remapModelSettings,
  usedFilamentsInColorChanges,
  remapColorChanges
} = window.Wisky3D.ModelParser;

const shift = (state) => (state > 2 ? state - 1 : state);

test("mapPaintColor renumbers the painted extruder like the slicer does", () => {
  assert.equal(mapPaintColor("0C", shift), "8");
  assert.equal(mapPaintColor("1C", shift), "0C");
  assert.equal(mapPaintColor("5C", shift), "4C");
  assert.equal(mapPaintColor("4", shift), "4");
  assert.equal(mapPaintColor("8", shift), "8");
});

test("mapPaintColor handles states above 18 that use the 15 carry nibble", () => {
  const to20 = () => 20;
  assert.equal(mapPaintColor("2FC", to20), "2FC");
  assert.equal(mapPaintColor("4", to20), "2FC");
  assert.equal(
    mapPaintColor("2FC", () => 1),
    "4"
  );
});

test("mapPaintColor keeps the split structure and only changes leaf states", () => {
  const swap = (state) => (state === 1 ? 2 : state === 2 ? 1 : state);
  assert.equal(mapPaintColor("4843", swap), "8483");
  assert.equal(mapPaintColor("zz", swap), "zz");
});

test("collectPaintStates lists the states used by the triangles", () => {
  const mesh =
    '<triangle v1="0" v2="1" v3="2" paint_color="0C"/><triangle v1="0" v2="1" v3="2" paint_color="4"/>' +
    '<triangle v1="0" v2="1" v3="2" paint_seam="4"/>';
  const used = new Set();
  collectPaintStates(mesh, used);
  assert.deepEqual([...used].sort(), [1, 3]);
});

test("remapPaintColors only touches paint_color", () => {
  const mesh = '<triangle v1="0" paint_color="1C" paint_seam="1C"/>';
  assert.equal(remapPaintColors(mesh, shift), '<triangle v1="0" paint_color="0C" paint_seam="1C"/>');
});

const SETTINGS = `<config>
  <object id="1">
    <metadata key="extruder" value="1"/>
    <part id="2"><metadata key="extruder" value="4"/></part>
  </object>
  <object id="3">
    <part id="4"/>
  </object>
  <plate>
    <metadata key="filament_maps" value="1 1 1 1"/>
    <metadata key="filament_volume_maps" value="0 0 0 0"/>
  </plate>
</config>`;

test("usedFilamentsInModelSettings counts objects and parts, and extruder 1 for objects without one", () => {
  assert.deepEqual([...usedFilamentsInModelSettings(SETTINGS)].sort(), [1, 4]);
  const noDefault = '<object id="1"><metadata key="extruder" value="3"/><part id="2"/></object>';
  assert.deepEqual([...usedFilamentsInModelSettings(noDefault)], [3]);
});

function config() {
  return {
    filament_colour: ["#1", "#2", "#3", "#4"],
    filament_type: ["PLA", "PLA", "PETG", "PLA"],
    nozzle_temperature: ["1", "2", "3", "4"],
    nozzle_diameter: ["0.4", "0.4", "0.4", "0.4"],
    flush_volumes_vector: ["a", "b", "c", "d", "e", "f", "g", "h"],
    flush_volumes_matrix: ["0", "1", "2", "3", "4", "0", "5", "6", "7", "8", "0", "9", "10", "11", "12", "0"],
    different_settings_to_system: ["process", "f1", "f2", "f3", "f4", "printer"],
    wipe_tower_x: ["1", "2", "3", "4"],
    support_filament: "4",
    wall_filament: "0"
  };
}

test("planFilamentPruning keeps the used filaments, including the ones options point to", () => {
  const plan = planFilamentPruning(config(), new Set([1, 3]));
  assert.deepEqual(plan.keep, [0, 2, 3]);
  assert.equal(plan.mapState(3), 2);
  assert.equal(plan.mapState(4), 3);
  assert.equal(planFilamentPruning(config(), new Set([1, 2, 3, 4])), null);
  assert.equal(planFilamentPruning({ filament_colour: ["#1"] }, new Set([1])), null);
});

test("pruneConfigFilaments drops the unused filaments from every per-filament list", () => {
  const plan = planFilamentPruning(config(), new Set([1, 3]));
  const pruned = pruneConfigFilaments(config(), plan);
  assert.deepEqual(pruned.filament_colour, ["#1", "#3", "#4"]);
  assert.deepEqual(pruned.filament_type, ["PLA", "PETG", "PLA"]);
  assert.deepEqual(pruned.nozzle_temperature, ["1", "3", "4"]);
  assert.deepEqual(pruned.flush_volumes_vector, ["a", "b", "e", "f", "g", "h"]);
  assert.deepEqual(pruned.flush_volumes_matrix, ["0", "2", "3", "7", "0", "9", "10", "12", "0"]);
  assert.deepEqual(pruned.different_settings_to_system, ["process", "f1", "f3", "f4", "printer"]);
  assert.equal(pruned.support_filament, "3");
  assert.equal(pruned.wall_filament, "0");
});

test("pruneConfigFilaments leaves lists that are not per filament alone, even with the same length", () => {
  const plan = planFilamentPruning(config(), new Set([1, 3]));
  const pruned = pruneConfigFilaments(config(), plan);
  assert.deepEqual(pruned.nozzle_diameter, ["0.4", "0.4", "0.4", "0.4"]);
  assert.deepEqual(pruned.wipe_tower_x, ["1", "2", "3", "4"]);
});

test("pruneConfigFilaments repeats the pruning for each nozzle block of the flush matrix", () => {
  const plan = planFilamentPruning({ filament_colour: ["#1", "#2", "#3"] }, new Set([1, 3]));
  const matrix = ["0", "1", "2", "3", "0", "4", "5", "6", "0", "0", "7", "8", "9", "0", "a", "b", "c", "0"];
  const pruned = pruneConfigFilaments({ filament_colour: ["#1", "#2", "#3"], flush_volumes_matrix: matrix }, plan);
  assert.deepEqual(pruned.flush_volumes_matrix, ["0", "2", "5", "0", "0", "8", "b", "0"]);
});

test("remapModelSettings renumbers extruders and trims the per-filament plate lists", () => {
  const plan = planFilamentPruning(config(), new Set([1, 4]));
  const out = remapModelSettings(SETTINGS, plan);
  assert.match(out, /key="extruder" value="1"/);
  assert.match(out, /key="extruder" value="2"/);
  assert.doesNotMatch(out, /key="extruder" value="4"/);
  assert.match(out, /key="filament_maps" value="1 1"/);
  assert.match(out, /key="filament_volume_maps" value="0 0"/);
});

test("planFilamentPruning declines when something points past the last filament", () => {
  assert.equal(planFilamentPruning(config(), new Set([1, 8])), null);
});

test("pruneConfigFilaments renumbers filament_self_index", () => {
  const plan = planFilamentPruning({ filament_colour: ["#1", "#2", "#3"] }, new Set([1, 3]));
  const pruned = pruneConfigFilaments(
    { filament_colour: ["#1", "#2", "#3"], filament_self_index: ["1", "2", "3"] },
    plan
  );
  assert.deepEqual(pruned.filament_self_index, ["1", "2"]);
});

test("usedFilamentsInModelSettings ignores keys after the object it is reading", () => {
  const text = '<object id="1"><part id="2"/></object><plate><metadata key="extruder" value="3"/></plate>';
  assert.deepEqual([...usedFilamentsInModelSettings(text)].sort(), [1, 3]);
  const noDefault = '<object id="1"><part id="2"/></object><plate><metadata key="extruder" value="3"/></plate>';
  assert.ok(usedFilamentsInModelSettings(noDefault).has(1));
});

test("colour changes count as using their filament and are renumbered with the rest", () => {
  const xml =
    '<custom_gcode_per_layer><plate><layer top_z="4" type="2" extruder="3" color="#FF0000"/></plate></custom_gcode_per_layer>';
  assert.deepEqual([...usedFilamentsInColorChanges(xml)], [3]);
  const plan = planFilamentPruning({ filament_colour: ["#1", "#2", "#3"] }, new Set([1, 3]));
  assert.match(remapColorChanges(xml, plan), /extruder="2"/);
});

test("wipe tower and print sequence filaments count as used and are renumbered", () => {
  const base = { filament_colour: ["#1", "#2", "#3", "#4"] };
  const cfg = Object.assign({}, base, {
    wipe_tower_filament: "3",
    other_layers_print_sequence: ["4", "0", "1"],
    filament_dev_value_count: ["a", "b", "c", "d"]
  });
  const plan = planFilamentPruning(cfg, new Set([1]));
  assert.deepEqual(plan.keep, [0, 2, 3]);
  const pruned = pruneConfigFilaments(cfg, plan);
  assert.equal(pruned.wipe_tower_filament, "2");
  assert.deepEqual(pruned.other_layers_print_sequence, ["3", "0", "1"]);
  assert.deepEqual(pruned.filament_dev_value_count, ["a", "b", "c", "d"]);
});
