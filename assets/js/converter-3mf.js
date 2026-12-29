(function () {
  // ---------------------------------------------------------------------------
  // BLOCK: 3MF Converter. Swaps the machine profile of an already sliced 3MF project
  // (Bambu Studio/Orca Slicer) for another printer's, keeping every process setting
  // the user chose (support, infill, walls, speeds, filament etc.) and overwriting only
  // the fields that describe the target printer's hardware. Profiles come from
  // assets/data/printer-profiles.json.
  // ---------------------------------------------------------------------------

  const root = document.getElementById("convert3mf");
  if (!root) return;

  const ModelParser = window.Wisky3D && window.Wisky3D.ModelParser;
  const ToolUtils = window.Wisky3D && window.Wisky3D.ToolUtils;

  const dropzone = document.getElementById("convert3mf-dropzone");
  const upload = document.getElementById("convert3mf-upload");
  const loadingEl = document.getElementById("convert3mf-loading");
  const errorEl = document.getElementById("convert3mf-error");
  const panel = document.getElementById("convert3mf-panel");
  const sourceNameEl = document.getElementById("convert3mf-source-name");
  const sourceSubEl = document.getElementById("convert3mf-source-sub");
  const sourcePaletteEl = document.getElementById("convert3mf-source-palette");
  const targetsEl = document.getElementById("convert3mf-targets");
  const targetsCountEl = document.getElementById("convert3mf-targets-count");
  const noResultEl = document.getElementById("convert3mf-no-result");
  const searchEl = document.getElementById("convert3mf-search");
  const warningEl = document.getElementById("convert3mf-warning");
  const selectedEl = document.getElementById("convert3mf-selected");
  const generateBtn = document.getElementById("convert3mf-generate");
  const compactTowerEl = document.getElementById("convert3mf-compact-tower");
  const outEl = document.getElementById("convert3mf-out");

  if (!ModelParser || !ToolUtils) {
    errorEl.textContent = "Não foi possível carregar o conversor. Recarregue a página e tente novamente.";
    errorEl.hidden = false;
    return;
  }

  const loads = ToolUtils.createSequencer();

  // Keeps the data of the last processed file so the target grid can be re-rendered
  // when the user types in the search box, without re-reading the 3MF.
  let targetsData = null; // { profiles, detectedKey, bbox, plateBoxes }

  // Prefixes of fields that describe the target printer's hardware (bed, extruders,
  // machine G-code, AMS), the only ones overwritten by the target profile. Everything
  // else in the user's original project is kept.
  const TARGET_FIELD_PREFIXES = ["printer_", "machine_", "extruder_", "bed_", "printable_", "ams_"];

  // Standalone fields (no common prefix) that also describe the target printer's
  // hardware: nozzle, bed, machine G-code and compatibility.
  const TARGET_FIELDS = [
    "nozzle_diameter",
    "nozzle_type",
    "nozzle_height",
    "nozzle_volume",
    "nozzle_volume_type",
    "nozzle_hrc",
    "required_nozzle_HRC",
    "nozzle_flush_dataset",
    "thumbnails",
    "thumbnails_format",
    "host_type",
    "gcode_flavor",
    "silent_mode",
    "print_compatible_printers",
    "upward_compatible_machine",
    "compatible_machine_expression_group",
    "default_filament_profile",
    "default_print_profile",
    "scan_first_layer",
    "color_bed_exclude_area",
    "curr_bed_type",
    "default_bed_type",
    "best_object_pos",
    "head_wrap_detect_zone",
    "wrapping_exclude_area",
    "wrapping_detection_gcode",
    "before_layer_change_gcode",
    "layer_change_gcode",
    "change_filament_gcode",
    "time_lapse_gcode",
    "version"
  ];

  // Other printer options of Bambu Studio and OrcaSlicer
  // (Preset::printer_options() in each one's Preset.cpp: retraction, z-hop,
  // wipe, fans, filament change, input shaping...), the ones the slicer itself swaps
  // when the user changes the printer in a project. Left out are the ones already
  // covered by the prefixes and the list above, and "inherits", which is also a
  // process option.
  const SLICER_PRINTER_OPTIONS = [
    "adaptive_bed_mesh_margin",
    "auxiliary_fan",
    "bbl_use_printhost",
    "belt_frame_tilt_angle",
    "belt_frame_tilt_decouple",
    "belt_printer",
    "belt_printer_infinite_y",
    "belt_slice_rotation",
    "belt_slice_rotation_angle",
    "belt_support_floor_offset",
    "build_plate_tilt_x",
    "build_plate_tilt_y",
    "change_extrusion_role_gcode",
    "cooling_filter_enabled",
    "cooling_tube_length",
    "cooling_tube_retraction",
    "default_ams_type",
    "default_nozzle_volume_type",
    "deretract_speed_extruder_change",
    "deretraction_speed",
    "disable_m73",
    "emit_machine_limits_to_gcode",
    "enable_belt_purge_tower",
    "enable_filament_ramming",
    "enable_long_retraction_when_cut",
    "enable_power_loss_recovery",
    "enable_pre_heating",
    "extra_loading_move",
    "fan_direction",
    "fan_kickstart",
    "fan_speedup_overhangs",
    "fan_speedup_time",
    "farthest_point_timelapse",
    "file_start_gcode",
    "flashforge_serial_number",
    "gcode_remap_x",
    "gcode_remap_y",
    "gcode_remap_z",
    "gcode_skip_config_block",
    "grab_length",
    "group_algo_with_time",
    "high_current_on_filament_swap",
    "hotend_cooling_rate",
    "hotend_heating_rate",
    "imex_carriage_margin",
    "imex_firmware_managed_zones",
    "imex_gantry_count",
    "imex_mode_active_tools",
    "imex_mode_gcodes",
    "imex_mode_names",
    "imex_nozzle_clearance_x",
    "imex_nozzle_clearance_y",
    "imex_tool_layout",
    "imex_tools_per_gantry",
    "imex_viz_theme",
    "input_shaping_damp_x",
    "input_shaping_damp_y",
    "input_shaping_emit",
    "input_shaping_freq_x",
    "input_shaping_freq_y",
    "input_shaping_type",
    "is_imex",
    "long_retractions_when_cut",
    "manual_filament_change",
    "master_extruder_id",
    "max_layer_height",
    "max_resonance_avoidance_speed",
    "min_layer_height",
    "min_resonance_avoidance_speed",
    "parallel_printheads_bed_exclude_areas",
    "parallel_printheads_count",
    "parking_pos_retraction",
    "part_cooling_fan_min_pwm",
    "pellet_modded_printer",
    "physical_extruder_map",
    "preferred_orientation",
    "print_host",
    "print_host_webui",
    "print_in_clockwise",
    "printhost_apikey",
    "printhost_authorization_type",
    "printhost_cafile",
    "printhost_password",
    "printhost_port",
    "printhost_ssl_ignore_revoke",
    "printhost_user",
    "printing_by_object_gcode",
    "purge_in_prime_tower",
    "resonance_avoidance",
    "retract_after_wipe",
    "retract_before_wipe",
    "retract_length_toolchange",
    "retract_lift_above",
    "retract_lift_below",
    "retract_lift_enforce",
    "retract_restart_extra",
    "retract_restart_extra_toolchange",
    "retract_when_changing_layer",
    "retraction_distances_when_cut",
    "retraction_length",
    "retraction_minimum_travel",
    "retraction_speed",
    "single_extruder_multi_material",
    "support_air_filtration",
    "support_chamber_temp_control",
    "support_cooling_filter",
    "support_fast_purge_mode",
    "support_multi_bed_types",
    "support_object_skip_flush",
    "support_parallel_printheads",
    "template_custom_gcode",
    "thumbnail_size",
    "time_cost",
    "tool_change_on_wipe_tower",
    "travel_slope",
    "use_3mf",
    "use_firmware_retraction",
    "use_relative_e_distances",
    "wait_for_temp_on_wipe_tower",
    "wipe",
    "wipe_distance",
    "wipe_tower_type",
    "wrapping_detection_layers",
    "z_hop",
    "z_hop_types",
    "z_offset"
  ];

  // Process options that depend on the printer's heads: on a multi-head printer
  // (Flashforge Creator 5), ooze_prevention and preheating warm the next head before
  // the switch; with the values of a single-nozzle printer it stays cold and does not
  // extrude the other colour. exclude_object depends on the firmware.
  const TOOLHEAD_CHANGE_OPTIONS = [
    "ooze_prevention",
    "standby_temperature_delta",
    "preheat_time",
    "preheat_steps",
    "enable_tower_interface_features",
    "exclude_object"
  ];

  // Each slicer reads the project version from <metadata name="Application"> in
  // 3dmodel.model and warns that the software is outdated when it is greater than
  // its own. We write the same value the target brand's slicer writes on export
  // ({v} = markerVersion). The same value goes to X-BBL-Client-Version in
  // slice_info.config and, except for the brands in MARKER_VERSION_BY_BRAND, to the
  // "version" of project_settings.config.
  const APPLICATION_BY_BRAND = {
    "Bambu Lab": "BambuStudio-{v}",
    Flashforge: "BambuStudio-{v}",
    WonderMaker: "OrcaSlicer-{v}",
    Anycubic: "BambuStudio-{v}",
    Creality: "Creality_Print V{v} Release",
    Elegoo: "ElegooSlicer-{v}",
    Snapmaker: "Snapmaker_Orca-{v}",
    Qidi: "QIDIStudio-{v}"
  };

  // Brands whose slicer refuses projects with presets from another slicer (Flash
  // Studio does not extract a .3mf with Bambu filaments). For them the project uses
  // the target profile's presets, only carries the options the profile has and comes
  // out without the filaments no part uses, as the slicer exports it.
  const MATCH_TARGET_PRESET_BRANDS = ["Flashforge"];

  // Share of the purge volumes kept by the "compact purge tower" option.
  const COMPACT_TOWER_FACTOR = 0.6;

  // Flash Studio warns that the project is newer than itself when Application is
  // above its version (2.4.0.2); the profile's "version" (01.10.x) belongs to the
  // profile package, not to the slicer.
  const MARKER_VERSION_BY_BRAND = {
    Flashforge: "2.3.0"
  };

  function matchesTargetPresets(profile) {
    return MATCH_TARGET_PRESET_BRANDS.indexOf(profile.marca) !== -1;
  }

  function slicerVersion(profile) {
    return profile.base.version;
  }

  function markerVersion(profile) {
    return MARKER_VERSION_BY_BRAND[profile.marca] || slicerVersion(profile);
  }

  // The same option has different values in each slicer family. Each map takes a
  // value from any family to the equivalent in its own family; the target profile's
  // value says which family it uses. Without the translation the target slicer swaps
  // the unknown value for its own default, which can be the opposite of the one
  // chosen (Bambu "disabled" became "ensure_all" in Orca).
  const VALUES_BY_FAMILY = {
    ensure_vertical_shell_thickness: [
      // Bambu Studio, QIDI Studio
      { none: "disabled", ensure_critical_only: "partial", ensure_moderate: "partial", ensure_all: "enabled" },
      // OrcaSlicer derivatives
      { disabled: "none", partial: "ensure_moderate", enabled: "ensure_all" }
    ]
  };

  function translateValuesByFamily(config, targetProfile) {
    Object.keys(VALUES_BY_FAMILY).forEach(function (field) {
      VALUES_BY_FAMILY[field].forEach(function (map) {
        const familyValues = Object.keys(map).map(function (k) {
          return map[k];
        });
        if (familyValues.indexOf(targetProfile.base[field]) === -1) return;
        if (Object.prototype.hasOwnProperty.call(map, config[field])) config[field] = map[config[field]];
      });
    });
  }

  // Filament options (one value per filament) that depend on the machine: Bambu's
  // filament G-code turns on its auxiliary fan (M106 P3), the Creality K one controls
  // the nozzle temperature, the required nozzle hardness (required_nozzle_HRC) is the
  // target's nozzles' and the rest describe the machine's head or filament change.
  // They come from the target profile, repeated for each filament of the project (the
  // profile only has its own number of filaments).
  const TARGET_FILAMENT_FIELDS = [
    "filament_start_gcode",
    "filament_end_gcode",
    "required_nozzle_HRC",
    "idle_temperature",
    "filament_toolchange_delay",
    "filament_multitool_ramming",
    "filament_multitool_ramming_flow",
    "filament_multitool_ramming_volume",
    "filament_change_length"
  ];

  function applyFilamentFields(result, originalConfig, targetProfile) {
    const hasColours = Array.isArray(originalConfig.filament_colour);
    TARGET_FILAMENT_FIELDS.forEach(function (field) {
      if (!Object.prototype.hasOwnProperty.call(targetProfile.base, field)) return;
      const targetValue = targetProfile.base[field];
      if (!Array.isArray(targetValue)) {
        result[field] = targetValue;
        return;
      }
      const count = hasColours
        ? originalConfig.filament_colour.length
        : Array.isArray(originalConfig[field])
          ? originalConfig[field].length
          : 1;
      const value = targetValue.length ? targetValue[0] : "";
      result[field] = [];
      for (let i = 0; i < count; i++) result[field].push(value);
    });
  }

  function isTargetField(field) {
    if (
      TARGET_FIELDS.indexOf(field) !== -1 ||
      SLICER_PRINTER_OPTIONS.indexOf(field) !== -1 ||
      TOOLHEAD_CHANGE_OPTIONS.indexOf(field) !== -1
    )
      return true;
    return TARGET_FIELD_PREFIXES.some(function (prefix) {
      return field.indexOf(prefix) === 0;
    });
  }

  let profilesPromise = null;
  let state = null; // { file, zip, projectConfig, projectConfigPath, modelText, modelPath, sliceInfoText, sliceInfoPath, sliced, geometry, targetKeys }
  // Each generation rewrites project_settings.config in the same shared zip; two
  // simultaneous generations would mix one printer's config into the other's file.
  let generating = false;
  const DIACRITICS_REGEX = /[̀-ͯ]/g;

  function loadProfiles() {
    if (!profilesPromise) {
      profilesPromise = fetch(root.dataset.profilesUrl).then(function (r) {
        if (!r.ok) throw new Error("falha ao carregar perfis");
        return r.json();
      });
    }
    return profilesPromise;
  }

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.hidden = !msg;
  }

  function showLoading(active) {
    loadingEl.hidden = !active;
  }

  function printerBaseName(name) {
    // "Bambu Lab A1 — bico 0.4" -> "Bambu Lab A1"
    return name.split(" — ")[0].trim();
  }

  function parsePrintableArea(printableArea) {
    const points = [];
    (printableArea || []).forEach(function (segment) {
      segment.split(",").forEach(function (pair) {
        const xy = pair.split("x");
        if (xy.length === 2) {
          const x = parseFloat(xy[0]);
          const y = parseFloat(xy[1]);
          if (!isNaN(x) && !isNaN(y)) points.push([x, y]);
        }
      });
    });
    if (!points.length) return null;
    const xs = points.map(function (p) {
      return p[0];
    });
    const ys = points.map(function (p) {
      return p[1];
    });
    return {
      width: Math.max.apply(null, xs) - Math.min.apply(null, xs),
      depth: Math.max.apply(null, ys) - Math.min.apply(null, ys)
    };
  }

  function firstValue(field) {
    if (Array.isArray(field)) return field[0];
    return field;
  }

  // Matches the exact printer_model (unique per profile) and printer_settings_id
  // first. Failing that, takes the profile with the longest name that is a prefix of
  // the model: "Bambu Lab A1 mini" must not land on "Bambu Lab A1". Qidi writes the
  // model without the brand ("Q1 Pro"), which is why the exact match comes before
  // the name.
  function detectSourceProfile(config, profiles) {
    const model = String(config.printer_model || "").toLowerCase();
    const settingsId = String(config.printer_settings_id || "").toLowerCase();
    const target = model || settingsId;
    if (!target) return null;
    const keys = Object.keys(profiles);
    const fields = [
      ["printer_model", model],
      ["printer_settings_id", settingsId]
    ];
    for (let c = 0; c < fields.length; c++) {
      if (!fields[c][1]) continue;
      for (let i = 0; i < keys.length; i++) {
        if (String(profiles[keys[i]].base[fields[c][0]] || "").toLowerCase() === fields[c][1]) return keys[i];
      }
    }
    let best = null;
    let bestLength = 0;
    keys.forEach(function (key) {
      const base = printerBaseName(profiles[key].nome).toLowerCase();
      if (base.length > bestLength && target.indexOf(base) === 0) {
        best = key;
        bestLength = base.length;
      }
    });
    return best;
  }

  function renderPalette(el, colours) {
    el.innerHTML = "";
    (colours || []).forEach(function (colour) {
      const span = document.createElement("span");
      span.className = "convert3mf-swatch";
      span.style.background = colour;
      span.title = colour;
      el.appendChild(span);
    });
  }

  function renderSource(config, profiles, bbox, plateBoxes) {
    const detectedKey = detectSourceProfile(config, profiles);
    const detectedName = detectedKey
      ? profiles[detectedKey].nome
      : config.printer_model || config.printer_settings_id || "Impressora não identificada";
    sourceNameEl.textContent = detectedName;

    const nozzle = firstValue(config.nozzle_diameter);
    const nozzleTemp = firstValue(config.nozzle_temperature);
    const parts = [];
    if (nozzle) parts.push("Bico " + nozzle + "mm");
    if (nozzleTemp) parts.push(nozzleTemp + "°C");
    if (plateBoxes) {
      // Several independent plates: the combined bbox does not represent any real bed,
      // so we show the count and the size of the largest plate.
      const largest = plateBoxes.reduce(function (a, b) {
        const areaA = (a.bbox.maxX - a.bbox.minX) * (a.bbox.maxY - a.bbox.minY);
        const areaB = (b.bbox.maxX - b.bbox.minX) * (b.bbox.maxY - b.bbox.minY);
        return areaB > areaA ? b : a;
      });
      parts.push(plateBoxes.length + " chapas");
      parts.push(
        "maior chapa " +
          (largest.bbox.maxX - largest.bbox.minX).toFixed(0) +
          " × " +
          (largest.bbox.maxY - largest.bbox.minY).toFixed(0) +
          " × " +
          (largest.bbox.maxZ - largest.bbox.minZ).toFixed(0) +
          "mm"
      );
    } else if (bbox) {
      const width = (bbox.maxX - bbox.minX).toFixed(0);
      const depth = (bbox.maxY - bbox.minY).toFixed(0);
      const height = (bbox.maxZ - bbox.minZ).toFixed(0);
      parts.push(width + " × " + depth + " × " + height + "mm");
    }
    sourceSubEl.textContent = parts.join(" · ");

    renderPalette(sourcePaletteEl, config.filament_colour);
    return detectedKey;
  }

  function normalizeSearch(text) {
    return (text || "").toLowerCase().normalize("NFD").replace(DIACRITICS_REGEX, "");
  }

  function toggleTarget(key) {
    if (!state) return;
    const idx = state.targetKeys.indexOf(key);
    if (idx === -1) state.targetKeys.push(key);
    else state.targetKeys.splice(idx, 1);

    const btn = targetsEl.querySelector('[data-key="' + key + '"]');
    const selected = state.targetKeys.indexOf(key) !== -1;
    if (btn) {
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
    }
    updateSelectionUI();
  }

  function updateSelectionUI() {
    const keys = state.targetKeys;
    const n = keys.length;
    generateBtn.disabled = generating || n === 0;
    generateBtn.textContent = n > 1 ? "Gerar " + n + " projetos convertidos (.zip)" : "Gerar projeto convertido";

    if (n === 0) {
      selectedEl.hidden = true;
    } else {
      selectedEl.hidden = false;
      const names = keys.map(function (key) {
        return printerBaseName(targetsData.profiles[key].nome);
      });
      selectedEl.textContent =
        n === 1 ? "Destino selecionado: " + names[0] : n + " destinos selecionados: " + names.join(", ");
    }

    updateMultiWarning();
  }

  function updateMultiWarning() {
    const bbox = targetsData && targetsData.bbox;
    const plateBoxes = targetsData && targetsData.plateBoxes;
    const notFitting = [];

    state.targetKeys.forEach(function (key) {
      const profile = targetsData.profiles[key];
      const area = parsePrintableArea(profile.base.printable_area);
      const height = parseFloat(profile.base.printable_height);
      if (!area || (!bbox && !plateBoxes)) return;
      const fits = plateBoxes
        ? plateBoxes.every(function (plateBox) {
            return fitsOnPlate(plateBox.bbox, area, height);
          })
        : fitsOnPlate(bbox, area, height);
      if (!fits) notFitting.push(printerBaseName(profile.nome));
    });

    if (!notFitting.length) {
      warningEl.hidden = true;
      return;
    }
    warningEl.hidden = false;
    warningEl.textContent =
      "O modelo pode não caber na mesa de: " +
      notFitting.join(", ") +
      ". O(s) projeto(s) será(ão) gerado(s) do mesmo jeito. Reposicione as peças no fatiador de destino se precisar.";
  }

  function renderTargets(profiles, detectedKey, bbox, plateBoxes, filter) {
    targetsEl.innerHTML = "";
    const term = normalizeSearch(filter);

    const keys = Object.keys(profiles).filter(function (key) {
      if (!term) return true;
      const profile = profiles[key];
      const target = normalizeSearch(profile.marca + " " + profile.nome);
      return target.indexOf(term) !== -1;
    });

    keys.sort(function (a, b) {
      const pa = profiles[a],
        pb = profiles[b];
      return (pa.marca + pa.nome).localeCompare(pb.marca + pb.nome);
    });

    targetsCountEl.textContent = keys.length + (keys.length === 1 ? " impressora" : " impressoras");
    noResultEl.hidden = keys.length > 0;

    let currentBrand = null;
    keys.forEach(function (key) {
      const profile = profiles[key];
      if (profile.marca !== currentBrand) {
        currentBrand = profile.marca;
        const group = document.createElement("div");
        group.className = "convert3mf-group";
        group.textContent = currentBrand;
        targetsEl.appendChild(group);
      }

      const alreadySelected = !!(state && state.targetKeys.indexOf(key) !== -1);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "convert3mf-target";
      btn.setAttribute("aria-pressed", alreadySelected ? "true" : "false");
      btn.dataset.key = key;
      if (key === detectedKey) btn.classList.add("is-current");
      if (alreadySelected) btn.classList.add("is-selected");

      const name = document.createElement("span");
      name.className = "convert3mf-target-name";
      name.textContent = printerBaseName(profile.nome);
      const brand = document.createElement("span");
      brand.className = "convert3mf-target-brand";
      brand.textContent = profile.marca;

      btn.appendChild(name);
      btn.appendChild(brand);
      btn.addEventListener("click", function () {
        toggleTarget(key);
      });

      targetsEl.appendChild(btn);
    });
  }

  function fitsOnPlate(bbox, area, height) {
    const width = bbox.maxX - bbox.minX;
    const depth = bbox.maxY - bbox.minY;
    const modelHeight = bbox.maxZ - bbox.minZ;
    return width <= area.width && depth <= area.depth && (!height || modelHeight <= height);
  }

  // `geometry` ({ items, plates }, see processFile) allows placing the purge tower
  // in a free spot of each bed (see placeTowers).
  function buildNewConfig(originalConfig, targetProfile, geometry, filamentPlan, options) {
    const adjusted = ModelParser.adjustFlushPerNozzle(
      ModelParser.adjustNozzleVariants(originalConfig, targetProfile.base),
      targetProfile.base
    );
    const result = {};
    // Hardware fields the target profile does not have belong to another printer (a
    // Bambu's AMS on an Ender-3, an H2D's second nozzle...).
    Object.keys(adjusted).forEach(function (k) {
      if (isTargetField(k) && !Object.prototype.hasOwnProperty.call(targetProfile.base, k)) return;
      result[k] = adjusted[k];
    });
    Object.keys(targetProfile.base).forEach(function (k) {
      if (isTargetField(k)) result[k] = targetProfile.base[k];
    });
    if (slicerVersion(targetProfile)) result.version = slicerVersion(targetProfile);
    translateValuesByFamily(result, targetProfile);
    applyFilamentFields(result, originalConfig, targetProfile);
    Object.assign(result, ModelParser.fillMissingFromProfile(result, targetProfile.base));
    if (options && options.compactTower)
      Object.assign(result, ModelParser.applyCompactTower(result, COMPACT_TOWER_FACTOR));
    if (matchesTargetPresets(targetProfile)) {
      let matched = ModelParser.alignFilamentsToProfile(
        ModelParser.alignProcessToProfile(
          ModelParser.pruneToProfile(
            ModelParser.applyTargetFilamentPresets(result, targetProfile.base),
            targetProfile.base,
            ["different_settings_to_system"]
          ),
          targetProfile.base
        ),
        targetProfile.base
      );
      if (filamentPlan) matched = ModelParser.pruneConfigFilaments(matched, filamentPlan);
      Object.keys(result).forEach(function (k) {
        delete result[k];
      });
      Object.assign(result, matched);
    }
    let towers = null;
    if (geometry && geometry.items) {
      const plateCount = [].concat(originalConfig.wipe_tower_x == null ? [] : originalConfig.wipe_tower_x).length;
      const footprints = ModelParser.footprintsByPlate(
        geometry.items,
        geometry.plates,
        originalConfig.printable_area,
        result.printable_area,
        plateCount
      );
      towers = ModelParser.placeTowers(originalConfig, result, targetProfile.base, footprints);
    }
    if (!towers)
      towers = ModelParser.repositionTowers(
        originalConfig,
        originalConfig.printable_area,
        targetProfile.base.printable_area
      );
    if (towers) {
      result.wipe_tower_x = towers.wipe_tower_x;
      result.wipe_tower_y = towers.wipe_tower_y;
    }
    return result;
  }

  function buildNewModel(modelText, sourcePrintableArea, targetProfile) {
    let result =
      ModelParser.repositionByPlate(modelText, sourcePrintableArea, targetProfile.base.printable_area) || modelText;
    const format = APPLICATION_BY_BRAND[targetProfile.marca];
    if (!format || !markerVersion(targetProfile)) return result;
    const application = format.replace("{v}", markerVersion(targetProfile));
    // OrcaSlicer and Elegoo Slicer prioritise the version in <metadata
    // name="OrcaSlicer"> over the one in Application; the original project's would
    // trigger the same warning.
    result = result.replace(/\s*<metadata\s+name="OrcaSlicer"\s*>[^<]*<\/metadata>/g, "");
    const tag = /(<metadata\s+name="Application"\s*>)[^<]*(<\/metadata>)/;
    if (tag.test(result)) return result.replace(tag, "$1" + application + "$2");
    return result.replace(/(<model\b[^>]*>)/, '$1\n <metadata name="Application">' + application + "</metadata>");
  }

  function buildNewSliceInfo(sliceInfoText, targetProfile, sliced) {
    // In a sliced project, the <plate> elements describe the source's slicing (time,
    // weight, printer model): see removeSlicedGcode.
    const result = sliced ? sliceInfoText.replace(/\s*<plate\b[^>]*>[\s\S]*?<\/plate>/g, "") : sliceInfoText;
    const version = markerVersion(targetProfile);
    if (!version) return result;
    return result.replace(/(<header_item\s+key="X-BBL-Client-Version"\s+value=")[^"]*(")/, "$1" + version + "$2");
  }

  function targetFileName(originalName, targetProfile) {
    const base = originalName.replace(/(\.gcode)?\.3mf$/i, "");
    const slug = printerBaseName(targetProfile.nome)
      .toLowerCase()
      .normalize("NFD")
      .replace(DIACRITICS_REGEX, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");
    return base + "_" + slug + ".3mf";
  }

  const downloadBlob = ModelParser.downloadBlob;

  // A .gcode.3mf (an already sliced project) carries the G-code of each bed, made for
  // the source printer. The converted project comes out as an unsliced project:
  // without the plate_N.gcode files, without the gcode_file reference of the beds and
  // without the relationship that points to them; the target slicer generates its
  // own. Returns (in a promise) whether the project was sliced.
  function removeSlicedGcode(pkg) {
    const zip = pkg.zip;
    const gcodes = zip.file(/(^|\/)plate_\d+\.gcode(\.md5)?$/i);
    if (!gcodes.length) return Promise.resolve(false);
    gcodes.forEach(function (entry) {
      zip.remove(entry.name);
    });
    if (pkg.modelSettingsText && pkg.modelSettingsPath) {
      const settings = pkg.modelSettingsText.replace(
        /[ \t]*<metadata\s+key="gcode_file"\s+value="[^"]*"\s*\/>\r?\n?/g,
        ""
      );
      if (settings !== pkg.modelSettingsText) zip.file(pkg.modelSettingsPath, settings);
    }
    const rels = ModelParser.findUniqueFile(zip, "model_settings.config.rels");
    if (!rels) return Promise.resolve(true);
    return rels.async("text").then(
      function (text) {
        const withoutGcode = text.replace(/\s*<Relationship\b[^>]*\bTarget="[^"]*\.gcode"[^>]*\/>/g, "");
        if (!/<Relationship\b/.test(withoutGcode)) zip.remove(rels.name);
        else if (withoutGcode !== text) zip.file(rels.name, withoutGcode);
        return true;
      },
      function () {
        // The relationship only points to the G-code: unreadable, it does not stop the conversion.
        return true;
      }
    );
  }

  function zipFileName(originalName) {
    return originalName.replace(/(\.gcode)?\.3mf$/i, "") + "-convertidos.zip";
  }

  function readText(zip, path) {
    const entry = path && zip.file(path);
    return entry ? entry.async("string") : Promise.resolve("");
  }

  function colorChangesPath(zip) {
    const entries = zip.file(/(^|\/)custom_gcode_per_layer\.xml$/i);
    return entries.length ? entries[0].name : null;
  }

  // Filament numbers (1-based) that some part, paint, colour change or option
  // refers to; null when the project paints with a format we do not rewrite.
  // Reading every mesh is slow, so it runs once per project.
  function scanUsedFilaments(project) {
    if (!project.usedFilaments) {
      const used = new Set();
      let unsupported = project.zip.file(/layer_config_ranges/i).length > 0;
      project.usedFilaments = project.zip
        .file(/\.model$/i)
        .reduce(function (promise, entry) {
          return promise.then(function () {
            return entry.async("string").then(function (text) {
              if (text.indexOf("mmu_segmentation=") !== -1) unsupported = true;
              ModelParser.collectPaintStates(text, used);
            });
          });
        }, Promise.resolve())
        .then(function () {
          return readText(project.zip, project.modelSettingsPath);
        })
        .then(function (settings) {
          ModelParser.usedFilamentsInModelSettings(settings).forEach(function (n) {
            used.add(n);
          });
          return readText(project.zip, colorChangesPath(project.zip));
        })
        .then(function (colorChanges) {
          ModelParser.usedFilamentsInColorChanges(colorChanges).forEach(function (n) {
            used.add(n);
          });
          return unsupported ? null : used;
        })
        .catch(function (err) {
          project.usedFilaments = null;
          throw err;
        });
    }
    return project.usedFilaments;
  }

  // Rewrites the filament numbers in model_settings and the meshes. Returns
  // the original entries, to put back once the zip is generated: the zip is
  // shared by every target and the next one starts from the original project.
  function applyFilamentPlan(project, plan) {
    const zip = project.zip;
    const saved = [];
    function replaceEntry(name, text) {
      saved.push([name, zip.files[name]]);
      zip.file(name, text);
    }
    return readText(zip, project.modelSettingsPath)
      .then(function (settings) {
        if (settings) replaceEntry(project.modelSettingsPath, ModelParser.remapModelSettings(settings, plan));
        const changesPath = colorChangesPath(zip);
        return readText(zip, changesPath).then(function (changes) {
          if (changes) replaceEntry(changesPath, ModelParser.remapColorChanges(changes, plan));
        });
      })
      .then(function () {
        return zip.file(/\.model$/i).reduce(function (promise, entry) {
          return promise.then(function () {
            return entry.async("string").then(function (text) {
              if (text.indexOf("paint_color=") === -1) return;
              const remapped = ModelParser.remapPaintColors(text, plan.mapState);
              if (remapped !== text) replaceEntry(entry.name, remapped);
            });
          });
        }, Promise.resolve());
      })
      .then(
        function () {
          return saved;
        },
        function (err) {
          restoreEntries(zip, saved);
          throw err;
        }
      );
  }

  function restoreEntries(zip, saved) {
    saved.forEach(function (pair) {
      zip.files[pair[0]] = pair[1];
    });
  }

  function generateSingleProject(project, targetProfile, compressionLevel, options) {
    const planPromise = matchesTargetPresets(targetProfile)
      ? scanUsedFilaments(project).then(function (used) {
          return used ? ModelParser.planFilamentPruning(project.projectConfig, used) : null;
        })
      : Promise.resolve(null);
    return planPromise.then(function (plan) {
      const newConfig = buildNewConfig(project.projectConfig, targetProfile, project.geometry, plan, options);
      project.zip.file(project.projectConfigPath, JSON.stringify(newConfig, null, 4));
      if (project.modelText)
        project.zip.file(
          project.modelPath,
          buildNewModel(project.modelText, project.projectConfig.printable_area, targetProfile)
        );
      if (project.sliceInfoText)
        project.zip.file(
          project.sliceInfoPath,
          buildNewSliceInfo(project.sliceInfoText, targetProfile, project.sliced)
        );
      const prepared = plan ? applyFilamentPlan(project, plan) : Promise.resolve([]);
      return prepared.then(function (saved) {
        // Without compression:"DEFLATE" JSZip decompresses the original content and
        // rewrites it uncompressed, inflating a 3MF from tens of MB to hundreds. The level
        // is lowered when there are several targets: the mesh (which does not change
        // between them) would be recompressed from scratch for each one, and a low level
        // is much faster with a small compression loss.
        return project.zip
          .generateAsync({
            type: "blob",
            compression: "DEFLATE",
            compressionOptions: { level: compressionLevel }
          })
          .then(
            function (blob) {
              restoreEntries(project.zip, saved);
              return blob;
            },
            function (err) {
              restoreEntries(project.zip, saved);
              throw err;
            }
          );
      });
    });
  }

  function generateProject() {
    if (generating || !state || !state.targetKeys.length) return;
    const project = state;
    const keys = project.targetKeys.slice();
    const options = { compactTower: compactTowerEl.checked };
    generating = true;
    generateBtn.disabled = true;

    loadProfiles()
      .then(function (profiles) {
        if (keys.length === 1) {
          const targetProfile = profiles[keys[0]];
          outEl.textContent = "Gerando arquivo...";
          return generateSingleProject(project, targetProfile, 6, options).then(function (blob) {
            downloadBlob(blob, targetFileName(project.file.name, targetProfile));
            outEl.textContent = "Projeto convertido para " + printerBaseName(targetProfile.nome) + " baixado.";
          });
        }

        // With several targets, the mesh (identical in all of them) would be recompressed
        // from scratch for each one: a low level keeps generation fast at the cost of a
        // slightly larger .3mf.
        const finalZip = new JSZip();
        return keys
          .reduce(function (promise, key, index) {
            return promise.then(function () {
              const profile = profiles[key];
              outEl.textContent =
                "Gerando projeto " + (index + 1) + " de " + keys.length + " (" + printerBaseName(profile.nome) + ")...";
              return generateSingleProject(project, profile, 1, options).then(function (blob) {
                finalZip.file(targetFileName(project.file.name, profile), blob);
              });
            });
          }, Promise.resolve())
          .then(function () {
            outEl.textContent = "Compactando " + keys.length + " projetos em um .zip...";
            return finalZip.generateAsync({ type: "blob" });
          })
          .then(function (blob) {
            downloadBlob(blob, zipFileName(project.file.name));
            outEl.textContent = keys.length + " projetos convertidos baixados em um .zip.";
          });
      })
      .catch(function () {
        outEl.textContent = "Não foi possível gerar o(s) projeto(s) convertido(s).";
      })
      .then(function () {
        generating = false;
        // If another file was loaded in the meantime, its selection mounted the button
        // still with generating = true and left it disabled.
        if (state) generateBtn.disabled = state.targetKeys.length === 0;
      });
  }

  function processFile(file) {
    if (!file) return;
    if (!/\.3mf$/i.test(file.name)) {
      showError("Formato não suportado. Envie um arquivo .3mf.");
      return;
    }

    const id = loads.next();
    showError("");
    showLoading(true);
    panel.hidden = true;
    state = null;

    let pkg = null;
    Promise.all([ToolUtils.read3MFPackage(file), loadProfiles()])
      .then(function (results) {
        pkg = results[0];
        const profiles = results[1];
        if (!pkg.configText) throw new Error("project_settings.config não encontrado");

        const config = JSON.parse(pkg.configText);
        const geometryPromise = pkg.modelText
          ? ModelParser.parse3MFPackage(pkg.zip, pkg.modelText, pkg.modelSettingsText)
          : Promise.resolve(null);

        return Promise.all([geometryPromise, removeSlicedGcode(pkg)]).then(function (r) {
          const res = r[0];
          const sliced = r[1];
          if (!loads.isCurrent(id)) return;
          const bbox = res ? res.bbox : null;
          const plateBoxes = res
            ? ModelParser.calculatePlates(res.items, ModelParser.parsePlateAssignments(pkg.modelSettingsText))
            : null;
          const plates = ModelParser.parsePlateAssignments(pkg.modelSettingsText, true);

          state = {
            file: file,
            zip: pkg.zip,
            projectConfig: config,
            projectConfigPath: pkg.configPath,
            modelText: pkg.modelText,
            modelPath: pkg.modelPath,
            sliceInfoText: pkg.sliceInfoText,
            sliceInfoPath: pkg.sliceInfoPath,
            modelSettingsPath: pkg.modelSettingsPath,
            sliced: sliced,
            geometry: res ? { items: res.items, plates: plates } : null,
            targetKeys: []
          };
          const detectedKey = renderSource(config, profiles, bbox, plateBoxes);
          targetsData = { profiles: profiles, detectedKey: detectedKey, bbox: bbox, plateBoxes: plateBoxes };
          searchEl.value = "";
          renderTargets(profiles, detectedKey, bbox, plateBoxes, "");
          generateBtn.disabled = true;
          generateBtn.textContent = "Gerar projeto convertido";
          outEl.textContent = "";
          warningEl.hidden = true;
          selectedEl.hidden = true;
          panel.hidden = false;
        });
      })
      .catch(function (err) {
        if (!loads.isCurrent(id)) return;
        if (window.console && console.error) console.error("Conversor 3MF:", err);
        const detail = err && err.message ? " (" + err.message + ")" : "";
        showError(
          "Não foi possível ler esse arquivo 3MF. Confirme que é um projeto exportado do Bambu Studio ou Orca Slicer." +
            detail
        );
      })
      .then(function () {
        if (loads.isCurrent(id)) showLoading(false);
      });
  }

  ToolUtils.bindDropzone(dropzone, upload, processFile);

  generateBtn.addEventListener("click", generateProject);

  searchEl.addEventListener("input", function () {
    if (!targetsData) return;
    renderTargets(
      targetsData.profiles,
      targetsData.detectedKey,
      targetsData.bbox,
      targetsData.plateBoxes,
      searchEl.value
    );
  });
})();
