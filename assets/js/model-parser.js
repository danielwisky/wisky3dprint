window.Wisky3D = window.Wisky3D || {};

// Node.js support: loads DOMParser from @xmldom when available (tests)
if (typeof window.DOMParser === "undefined" && typeof require !== "undefined") {
  try {
    window.DOMParser = require("@xmldom/xmldom").DOMParser;
  } catch (e) {
    // Ignore if @xmldom is not installed
  }
}

(function () {
  // ---------------------------------------------------------------------------
  // BLOCK: 3D model parsing (STL/3MF): volume, bounding box and density
  // ---------------------------------------------------------------------------

  function signedVolumeOfTriangle(p1, p2, p3) {
    return (
      (p1[0] * (p2[1] * p3[2] - p3[1] * p2[2]) -
        p1[1] * (p2[0] * p3[2] - p3[0] * p2[2]) +
        p1[2] * (p2[0] * p3[1] - p3[0] * p2[1])) /
      6.0
    );
  }

  function computeMeshVolumeMm3(triangles) {
    let total = 0;
    for (let i = 0; i < triangles.length; i++) {
      const t = triangles[i];
      total += signedVolumeOfTriangle(t[0], t[1], t[2]);
    }
    return Math.abs(total);
  }

  function triangleAreaMm2(p1, p2, p3) {
    const ux = p2[0] - p1[0],
      uy = p2[1] - p1[1],
      uz = p2[2] - p1[2];
    const vx = p3[0] - p1[0],
      vy = p3[1] - p1[1],
      vz = p3[2] - p1[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    return 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
  }

  // Surface area of the mesh (sum of the triangle areas), used to estimate the
  // volume of the walls (shell), since the total volume alone does not tell a
  // "solid wall" from an "infill core".
  function computeMeshAreaMm2(triangles) {
    let total = 0;
    for (let i = 0; i < triangles.length; i++) {
      const t = triangles[i];
      total += triangleAreaMm2(t[0], t[1], t[2]);
    }
    return total;
  }

  function computeBoundingBox(triangles) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < triangles.length; i++) {
      for (let v = 0; v < 3; v++) {
        const p = triangles[i][v];
        for (let axis = 0; axis < 3; axis++) {
          if (p[axis] < min[axis]) min[axis] = p[axis];
          if (p[axis] > max[axis]) max[axis] = p[axis];
        }
      }
    }
    return {
      minX: min[0],
      minY: min[1],
      minZ: min[2],
      maxX: max[0],
      maxY: max[1],
      maxZ: max[2]
    };
  }

  function detectBinarySTL(buffer) {
    if (buffer.byteLength < 84) return false;
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    const expectedSize = 84 + triCount * 50;
    return buffer.byteLength === expectedSize;
  }

  function parseBinarySTL(buffer) {
    const dv = new DataView(buffer);
    const triCount = dv.getUint32(80, true);
    const triangles = [];
    let offset = 84;
    for (let i = 0; i < triCount; i++) {
      offset += 12; // normal
      const v1 = [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true), dv.getFloat32(offset + 8, true)];
      offset += 12;
      const v2 = [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true), dv.getFloat32(offset + 8, true)];
      offset += 12;
      const v3 = [dv.getFloat32(offset, true), dv.getFloat32(offset + 4, true), dv.getFloat32(offset + 8, true)];
      offset += 12;
      offset += 2; // attribute byte count
      triangles.push([v1, v2, v3]);
    }
    return triangles;
  }

  function parseAsciiSTL(text) {
    const triangles = [];
    const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
    let m,
      verts = [];
    while ((m = re.exec(text)) !== null) {
      verts.push([parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])]);
      if (verts.length === 3) {
        triangles.push(verts);
        verts = [];
      }
    }
    return triangles;
  }

  function parseSTL(buffer) {
    if (detectBinarySTL(buffer)) return parseBinarySTL(buffer);
    return parseAsciiSTL(new TextDecoder("utf-8").decode(buffer));
  }

  function countOccurrences(text, segment) {
    let n = 0;
    for (let i = text.indexOf(segment); i !== -1; i = text.indexOf(segment, i + segment.length)) n++;
    return n;
  }

  // How many triangles the STL has, without building the mesh: in binary it is
  // in the header; in ASCII, one per "endfacet".
  function countTrianglesSTL(buffer) {
    if (detectBinarySTL(buffer)) return new DataView(buffer).getUint32(80, true);
    // Straight on the bytes: decoding to text here and again in parseSTL would
    // double the memory of a large ASCII STL.
    const bytes = new Uint8Array(buffer);
    const target = [101, 110, 100, 102, 97, 99, 101, 116]; // "endfacet"
    let n = 0;
    for (let i = 0; i + target.length <= bytes.length; i++) {
      if (bytes[i] !== 101) continue;
      let k = 1;
      while (k < target.length && bytes[i + k] === target[k]) k++;
      if (k === target.length) {
        n++;
        i += target.length - 1;
      }
    }
    return n;
  }

  // How many <triangle> there are in the package's .model files, without
  // parsing the XML or building the mesh, to refuse models that are too large
  // before allocating millions of arrays. It is an estimate: an object used by
  // two <item> counts only once. Reads one file at a time so as not to keep
  // every text in memory at once. `rootXmlText`/`rootPath` (optional): the root
  // 3dmodel.model already read, counted without decompressing it again.
  function countTriangles3MF(zip, rootXmlText, rootPath) {
    function count(text) {
      return countOccurrences(text, "<triangle ") + countOccurrences(text, "<triangle/");
    }
    const files = zip.file(/\.model$/i).filter(function (file) {
      return rootXmlText == null || file.name !== rootPath;
    });
    return files.reduce(
      function (promise, file) {
        return promise.then(function (total) {
          return file.async("text").then(function (text) {
            return total + count(text);
          });
        });
      },
      Promise.resolve(rootXmlText == null ? 0 : count(rootXmlText))
    );
  }

  const IDENTITY_TRANSFORM = {
    M: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ],
    t: [0, 0, 0]
  };

  // Factor to convert the unit declared in <model unit="..."> to mm. Slicers
  // (Bambu/Orca) always write in mm, but the 3MF standard allows other units.
  // Without this, a file in "centimeter" would come out with a volume/weight
  // 1000x smaller than the real one.
  const UNIT_TO_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

  function parseTransformAttr(str) {
    if (!str) return IDENTITY_TRANSFORM;
    const n = str.trim().split(/\s+/).map(Number);
    if (n.length < 12 || n.some(isNaN)) return IDENTITY_TRANSFORM;
    return {
      M: [
        [n[0], n[3], n[6]],
        [n[1], n[4], n[7]],
        [n[2], n[5], n[8]]
      ],
      t: [n[9], n[10], n[11]]
    };
  }

  function matMul3(A, B) {
    const R = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        R[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
      }
    }
    return R;
  }

  function matVec3(A, v) {
    return [
      A[0][0] * v[0] + A[0][1] * v[1] + A[0][2] * v[2],
      A[1][0] * v[0] + A[1][1] * v[1] + A[1][2] * v[2],
      A[2][0] * v[0] + A[2][1] * v[1] + A[2][2] * v[2]
    ];
  }

  // Composes parent + child transform: applies the child first (the component's
  // local space), then the parent (accumulated so far). This is how 3MF chains
  // the transforms of nested <item> and <component>.
  function composeTransform(parent, child) {
    const M = matMul3(parent.M, child.M);
    const pmt = matVec3(parent.M, child.t);
    return { M: M, t: [pmt[0] + parent.t[0], pmt[1] + parent.t[1], pmt[2] + parent.t[2]] };
  }

  function applyTransform(p, tr) {
    const v = matVec3(tr.M, p);
    return [v[0] + tr.t[0], v[1] + tr.t[1], v[2] + tr.t[2]];
  }

  function parseXmlDoc(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("xml inválido");
    return doc;
  }

  function directChild(el, tag) {
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 1 && n.nodeName.toLowerCase() === tag) return n;
    }
    return null;
  }

  function directChildren(el, tag) {
    const out = [];
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 1 && n.nodeName.toLowerCase() === tag) out.push(n);
    }
    return out;
  }

  // Loads (cached by path) the XML of an external file of the 3MF package
  // referenced by a p:path attribute (of a <component> or, in the root model,
  // of the <build> <item> itself, used by slicers such as Bambu Studio/Orca
  // when each object/plate lives in its own file under 3D/Objects/).
  function loadExternalDoc(zip, docCache, path) {
    const normalizedPath = path.replace(/^\//, "");
    let docPromise = docCache[normalizedPath];
    if (!docPromise) {
      const zipEntry = zip.file(normalizedPath);
      if (!zipEntry) return null;
      docPromise = zipEntry.async("text").then(parseXmlDoc);
      docCache[normalizedPath] = docPromise;
    }
    return { normalizedPath: normalizedPath, docPromise: docPromise };
  }

  function findObjectElement(doc, objectId) {
    const objects = doc.getElementsByTagName("object");
    for (let i = 0; i < objects.length; i++) {
      if (objects[i].getAttribute("id") === String(objectId)) return objects[i];
    }
    return null;
  }

  function emptyBbox() {
    return { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  }

  function mergeBBox(a, b) {
    return {
      minX: Math.min(a.minX, b.minX),
      minY: Math.min(a.minY, b.minY),
      minZ: Math.min(a.minZ, b.minZ),
      maxX: Math.max(a.maxX, b.maxX),
      maxY: Math.max(a.maxY, b.maxY),
      maxZ: Math.max(a.maxZ, b.maxZ)
    };
  }

  function extendBBox(bbox, p) {
    if (p[0] < bbox.minX) bbox.minX = p[0];
    if (p[1] < bbox.minY) bbox.minY = p[1];
    if (p[2] < bbox.minZ) bbox.minZ = p[2];
    if (p[0] > bbox.maxX) bbox.maxX = p[0];
    if (p[1] > bbox.maxY) bbox.maxY = p[1];
    if (p[2] > bbox.maxZ) bbox.maxZ = p[2];
    return bbox;
  }

  // Recursive traversal of a 3MF <object> (a direct mesh and/or <components>
  // pointing to other objects, in the same file or in external files via
  // p:path, the pattern used by slicers such as Bambu Studio/Orca in multi-part
  // models), shared by resolveObjectGeometry (only aggregates volume/area/bbox)
  // and resolveObjectTriangles (keeps the actual triangles, for the coloring
  // tool). For each leaf mesh found, calls `onMesh(leafTriangles, localIndices,
  // meshBbox, path, objectId, rootObjectId)` with the triangles already
  // transformed by the accumulated transform; the caller decides what to do
  // with them (add up aggregates or push into an output array). `path` is the
  // file (inside the zip) the object of this level came from, passed along as
  // is to local components and replaced by the resolved p:path for external
  // components. `rootObjectId` is the objectid of the top-level build item (the
  // one that appears in <build><item>), constant throughout the whole recursion
  // through <components>, unlike `objectId`, which changes at every level and,
  // on the leaf, is the one of the object that actually contains the <mesh>. We
  // need both because model_settings.config (plates) references the top-level
  // build item, while the export (ThreeMFWriter) needs the leaf object's
  // objectId to find the exact <triangle> to recolor. `ignoredComponents` (Set
  // of objectid, optional) applies only to the <component> of this level: see
  // parseNonSolidParts.
  function resolveObjectRecursive(
    zip,
    docCache,
    doc,
    objectId,
    accumTransform,
    path,
    onMesh,
    rootObjectId,
    ignoredComponents
  ) {
    const objectEl = findObjectElement(doc, objectId);
    if (!objectEl) return Promise.resolve();
    if (rootObjectId === undefined) rootObjectId = objectId;

    const meshEl = directChild(objectEl, "mesh");
    if (meshEl) {
      const verticesEl = directChild(meshEl, "vertices");
      const trianglesEl = directChild(meshEl, "triangles");
      const vertexEls = verticesEl ? directChildren(verticesEl, "vertex") : [];
      const meshBbox = emptyBbox();
      const vertices = vertexEls.map(function (v) {
        const p = applyTransform(
          [parseFloat(v.getAttribute("x")), parseFloat(v.getAttribute("y")), parseFloat(v.getAttribute("z"))],
          accumTransform
        );
        extendBBox(meshBbox, p);
        return p;
      });
      const triEls = trianglesEl ? directChildren(trianglesEl, "triangle") : [];
      const leafTriangles = [];
      const localIndices = [];
      triEls.forEach(function (t, localIndex) {
        const i1 = parseInt(t.getAttribute("v1"), 10);
        const i2 = parseInt(t.getAttribute("v2"), 10);
        const i3 = parseInt(t.getAttribute("v3"), 10);
        if (vertices[i1] && vertices[i2] && vertices[i3]) {
          leafTriangles.push([vertices[i1], vertices[i2], vertices[i3]]);
          localIndices.push(localIndex);
        }
      });
      if (vertexEls.length) onMesh(leafTriangles, localIndices, meshBbox, path, objectId, rootObjectId);
    }

    const componentsEl = directChild(objectEl, "components");
    if (!componentsEl) return Promise.resolve();

    const components = directChildren(componentsEl, "component").filter(function (comp) {
      return !ignoredComponents || !ignoredComponents.has(comp.getAttribute("objectid"));
    });
    const promises = components.map(function (comp) {
      const childObjectId = comp.getAttribute("objectid");
      const childTransform = parseTransformAttr(comp.getAttribute("transform"));
      const combined = composeTransform(accumTransform, childTransform);
      const compPath = comp.getAttribute("p:path");

      if (compPath) {
        const external = loadExternalDoc(zip, docCache, compPath);
        if (!external) return Promise.resolve();
        return external.docPromise.then(function (extDoc) {
          return resolveObjectRecursive(
            zip,
            docCache,
            extDoc,
            childObjectId,
            combined,
            external.normalizedPath,
            onMesh,
            rootObjectId
          );
        });
      }
      return resolveObjectRecursive(zip, docCache, doc, childObjectId, combined, path, onMesh, rootObjectId);
    });

    return Promise.all(promises);
  }

  // Only aggregates volume/area/bbox (adds up the volume of each leaf mesh in
  // absolute value, so the total does not cancel out when a component comes
  // mirrored, a transform with a negative determinant, common in symmetric
  // parts). Does not keep the resolved triangles in memory, because real
  // multi-part models (e.g. Bambu Studio miniatures) can exceed 3-4 million
  // triangles and keeping everything in arrays of arrays would blow up browser
  // memory for no reason (we only use the aggregates).
  function resolveObjectGeometry(zip, docCache, doc, objectId, accumTransform, ignoredComponents) {
    let triangleCount = 0;
    let volumeMm3 = 0;
    let areaMm2 = 0;
    let bbox = emptyBbox();

    function onMesh(leafTriangles, localIndices, meshBbox) {
      bbox = mergeBBox(bbox, meshBbox);
      if (leafTriangles.length) {
        volumeMm3 += computeMeshVolumeMm3(leafTriangles);
        areaMm2 += computeMeshAreaMm2(leafTriangles);
        triangleCount += leafTriangles.length;
      }
    }

    return resolveObjectRecursive(
      zip,
      docCache,
      doc,
      objectId,
      accumTransform,
      null,
      onMesh,
      undefined,
      ignoredComponents
    ).then(function () {
      return { triangleCount: triangleCount, volumeMm3: volumeMm3, areaMm2: areaMm2, bbox: bbox };
    });
  }

  // Bambu Studio and derivatives store in model_settings.config the type of
  // each part of an object (<object id> with <part id subtype>, where part id
  // is the objectid of the object's <component> in 3dmodel.model). Modifiers,
  // negative parts and support blockers/enforcers are not printed: added up as
  // a part, they inflated weight, time and size (a 50 mm modifier cube over a
  // small part gave "does not fit on the bed"). Ignoring the negative part
  // instead of subtracting its volume is an approximation. Returns a Map of the
  // object's objectid → Set of objectid of the components to ignore, or null.
  function parseNonSolidParts(modelSettingsText) {
    if (!modelSettingsText || typeof DOMParser === "undefined") return null;
    try {
      const doc = new DOMParser().parseFromString(modelSettingsText, "application/xml");
      if (doc.getElementsByTagName("parsererror").length) return null;
      const byObject = new Map();
      const objects = doc.getElementsByTagName("object");
      for (let i = 0; i < objects.length; i++) {
        const parts = directChildren(objects[i], "part");
        for (let j = 0; j < parts.length; j++) {
          const subtype = parts[j].getAttribute("subtype");
          if (!subtype || subtype === "normal_part") continue;
          const objectId = objects[i].getAttribute("id");
          if (!byObject.has(objectId)) byObject.set(objectId, new Set());
          byObject.get(objectId).add(parts[j].getAttribute("id"));
        }
      }
      return byObject.size ? byObject : null;
    } catch (e) {
      return null;
    }
  }

  // `modelSettingsText` (optional) is Metadata/model_settings.config: see
  // parseNonSolidParts.
  function parse3MFPackage(zip, rootXmlText, modelSettingsText) {
    const doc = parseXmlDoc(rootXmlText);
    const nonSolidParts = parseNonSolidParts(modelSettingsText);
    const unitAttr = doc.documentElement.getAttribute("unit");
    const scale = UNIT_TO_MM[unitAttr] || 1;
    const docCache = {};
    const buildEl = doc.getElementsByTagName("build")[0];
    const itemEls = buildEl ? directChildren(buildEl, "item") : [];

    // No <build>/<item> (rare): treats each top-level <object> as if it were an
    // item, with no transform.
    const items = itemEls.length
      ? itemEls
      : Array.prototype.map.call(doc.getElementsByTagName("object"), function (o) {
          return {
            getAttribute: function (name) {
              return name === "objectid" ? o.getAttribute("id") : null;
            }
          };
        });

    const objectIds = items.map(function (item) {
      return item.getAttribute("objectid");
    });
    const translations = items.map(function (item) {
      return parseTransformAttr(item.getAttribute("transform")).t;
    });
    const promises = items.map(function (item) {
      const transform = parseTransformAttr(item.getAttribute("transform"));
      const objectId = item.getAttribute("objectid");
      // 3MF Production Extension: <item> can also point to an external file via
      // p:path (the Bambu Studio/Orca pattern to separate each object/plate
      // into 3D/Objects/*.model), not only <component> (see
      // resolveObjectRecursive). Without this, the item's objectId was looked
      // up only in the root doc and, if it happened to match another object
      // defined there, the wrong geometry (from another plate) was resolved.
      const itemPath = item.getAttribute("p:path");
      // The ids in model_settings.config are those of the root 3dmodel.model:
      // an item with p:path points to an id in another file.
      const ignored = nonSolidParts && !itemPath ? nonSolidParts.get(objectId) : undefined;
      if (itemPath) {
        const external = loadExternalDoc(zip, docCache, itemPath);
        if (!external) return Promise.resolve({ triangleCount: 0, volumeMm3: 0, areaMm2: 0, bbox: emptyBbox() });
        return external.docPromise.then(function (extDoc) {
          return resolveObjectGeometry(zip, docCache, extDoc, objectId, transform, ignored);
        });
      }
      return resolveObjectGeometry(zip, docCache, doc, objectId, transform, ignored);
    });

    return Promise.all(promises).then(function (results) {
      let triangleCount = 0;
      let volumeMm3 = 0;
      let areaMm2 = 0;
      let bbox = emptyBbox();
      results.forEach(function (r) {
        triangleCount += r.triangleCount;
        areaMm2 += r.areaMm2;
        volumeMm3 += r.volumeMm3;
        bbox = mergeBBox(bbox, r.bbox);
      });
      function scaleBBox(b) {
        return {
          minX: b.minX * scale,
          minY: b.minY * scale,
          minZ: b.minZ * scale,
          maxX: b.maxX * scale,
          maxY: b.maxY * scale,
          maxZ: b.maxZ * scale
        };
      }
      return {
        triangleCount: triangleCount,
        volumeMm3: volumeMm3 * scale * scale * scale,
        areaMm2: areaMm2 * scale * scale,
        bbox: scaleBBox(bbox),
        // bbox of each top-level item (build item), in the order of `items`.
        // Used to split by plate in multi-plate files (see converter-3mf.js),
        // since the combined bbox above adds up objects that on the real
        // printer never sit together on the same bed.
        // `position` is the item's translation: the same one repositionByPlate
        // uses to find the grid cell.
        items: results.map(function (r, i) {
          return {
            objectId: objectIds[i],
            bbox: scaleBBox(r.bbox),
            position: [translations[i][0] * scale, translations[i][1] * scale]
          };
        })
      };
    });
  }

  // Same <object>/<components> traversal as resolveObjectGeometry above
  // (resolveObjectRecursive), but keeping the triangles (with the transform
  // already applied) instead of just aggregates. Used by the coloring tool,
  // which needs the real mesh to paint, not only volume/bbox.
  // `outOrigins` follows `outTriangles` index by index with {path, objectId,
  // rootObjectId, localIndex}. localIndex is the position of the triangle
  // inside the original <triangles> of that object/file; `objectId` is the leaf
  // object (used on export to reopen the original 3MF package and write the
  // color back into the exact <triangle> it came from); `rootObjectId` is the
  // objectid of the top-level build item (used to match the triangle to the
  // plate it belongs to, see mapTrianglesToPlates). The two diverge when the
  // top-level object is assembled via nested <components>.
  function resolveObjectTriangles(
    zip,
    docCache,
    doc,
    objectId,
    accumTransform,
    outTriangles,
    path,
    outOrigins,
    ignoredComponents
  ) {
    function onMesh(leafTriangles, localIndices, meshBbox, meshPath, meshObjectId, rootObjectId) {
      leafTriangles.forEach(function (tri, i) {
        outTriangles.push(tri);
        outOrigins.push({
          path: meshPath,
          objectId: meshObjectId,
          rootObjectId: rootObjectId,
          localIndex: localIndices[i]
        });
      });
    }

    return resolveObjectRecursive(
      zip,
      docCache,
      doc,
      objectId,
      accumTransform,
      path,
      onMesh,
      undefined,
      ignoredComponents
    );
  }

  // Extracts the mesh from an already opened 3MF package (JSZip) as an array of
  // triangles in the same format as parseSTL. Resolves build items, nested
  // components and external files (p:path), and converts to mm according to
  // <model unit="...">. `rootPath` is the path of the 3dmodel.model itself
  // inside the zip, used as the origin of whatever does not come from an
  // external component. Also returns `origins` (see resolveObjectTriangles),
  // used on export to edit the original package instead of recreating it. With
  // `modelSettingsText`, modifiers and support blockers are left out: they are
  // not printed, so there is nothing to paint (see parseNonSolidParts).
  function extractTriangles3MF(zip, rootXmlText, rootPath, modelSettingsText) {
    const doc = parseXmlDoc(rootXmlText);
    const nonSolidParts = parseNonSolidParts(modelSettingsText);
    const unitAttr = doc.documentElement.getAttribute("unit");
    const scale = UNIT_TO_MM[unitAttr] || 1;
    const docCache = {};
    const buildEl = doc.getElementsByTagName("build")[0];
    const itemEls = buildEl ? directChildren(buildEl, "item") : [];
    const items = itemEls.length
      ? itemEls
      : Array.prototype.map.call(doc.getElementsByTagName("object"), function (o) {
          return {
            getAttribute: function (name) {
              return name === "objectid" ? o.getAttribute("id") : null;
            }
          };
        });

    const triangles = [];
    const origins = [];
    const promises = items.map(function (item) {
      const transform = parseTransformAttr(item.getAttribute("transform"));
      const objectId = item.getAttribute("objectid");
      // Same case as parse3MFPackage: the root build <item> can also point to
      // an external file via p:path (an object/plate that lives in
      // 3D/Objects/*.model instead of inside the root 3dmodel.model). Without
      // handling it here, the triangles (and the `path` stored in origins,
      // which the export uses to reopen and repaint the right file) came from
      // the wrong doc/file.
      const itemPath = item.getAttribute("p:path");
      if (itemPath) {
        const external = loadExternalDoc(zip, docCache, itemPath);
        if (!external) return Promise.resolve();
        return external.docPromise.then(function (extDoc) {
          return resolveObjectTriangles(
            zip,
            docCache,
            extDoc,
            objectId,
            transform,
            triangles,
            external.normalizedPath,
            origins
          );
        });
      }
      const ignored = nonSolidParts ? nonSolidParts.get(objectId) : undefined;
      return resolveObjectTriangles(zip, docCache, doc, objectId, transform, triangles, rootPath, origins, ignored);
    });

    return Promise.all(promises).then(function () {
      if (scale !== 1) {
        // Neighboring triangles share the same vertex array: without marking
        // the ones already scaled, each vertex would be multiplied once per
        // triangle that uses it.
        const scaled = new Set();
        triangles.forEach(function (tri) {
          tri.forEach(function (p) {
            if (scaled.has(p)) return;
            scaled.add(p);
            p[0] *= scale;
            p[1] *= scale;
            p[2] *= scale;
          });
        });
      }
      return { triangles: triangles, origins: origins };
    });
  }

  // Finds the 3dmodel.model inside a 3MF package (JSZip already loaded). Tries
  // the standard path first (3D/3dmodel.model); some third-party packages use
  // another path, hence the fallback by file name in any folder.
  function findRootModel(zip) {
    let files = zip.file(/(^|\/)3D\/3dmodel\.model$/i);
    if (!files.length) files = zip.file(/3dmodel\.model$/i);
    return files.length ? files[0] : null;
  }

  // Finds a Metadata/ file by name (e.g. "project_settings.config"), in any
  // subfolder of the package. Anchored at the start of the file name (preceded
  // only by "/" or the start of the string) so it does not match by mistake a
  // file like "myproject_settings.config".
  function findUniqueFile(zip, fileName) {
    const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const files = zip.file(new RegExp("(^|/)" + escaped + "$", "i"));
    return files.length ? files[0] : null;
  }

  // Downloads a blob as a file, revoking the temporary URL right after. The
  // setTimeout (instead of revoking immediately) avoids cutting the download
  // short in browsers that only start actually writing the file a moment after
  // the synthetic click.
  function downloadBlob(blob, fileName) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function parse3MFProfile(configText) {
    const densityMatch = configText.match(/"filament_density"\s*:\s*\[\s*"([\d.]+)"/);
    const diameterMatch = configText.match(/"filament_diameter"\s*:\s*\[\s*"([\d.]+)"/);
    const wallsMatch = configText.match(/"wall_loops"\s*:\s*"?(\d+)"?/);
    const infillMatch = configText.match(/"sparse_infill_density"\s*:\s*"?(\d+(?:\.\d+)?)%?"?/);
    if (!densityMatch) return null;
    return {
      walls: wallsMatch ? parseInt(wallsMatch[1], 10) : null,
      infillPct: infillMatch ? parseFloat(infillMatch[1]) : null,
      density: parseFloat(densityMatch[1]),
      diameter: diameterMatch ? parseFloat(diameterMatch[1]) : null
    };
  }

  // A 3MF can contain several independent plates, each with its own arrangement
  // of parts. Without this, the combined bbox of all plates gave a "size"
  // larger than any real bed and produced false fit warnings. Reads
  // Metadata/model_settings.config and returns, per plate, the list of
  // object_id of the parts that belong to it (or null if the file has no plate
  // metadata, the case of single-plate projects). With `keepEmpty`, beds
  // without parts stay in the list (empty), so the index is the bed's, and a
  // single bed is also returned.
  function parsePlateAssignments(modelSettingsText, keepEmpty) {
    if (!modelSettingsText || typeof DOMParser === "undefined") return null;
    try {
      const doc = new DOMParser().parseFromString(modelSettingsText, "application/xml");
      if (doc.getElementsByTagName("parsererror").length) return null;
      const plateEls = doc.getElementsByTagName("plate");
      if (!plateEls.length) return null;

      const plates = [];
      for (let i = 0; i < plateEls.length; i++) {
        const instances = plateEls[i].getElementsByTagName("model_instance");
        const ids = [];
        for (let j = 0; j < instances.length; j++) {
          const metas = instances[j].getElementsByTagName("metadata");
          for (let k = 0; k < metas.length; k++) {
            if (metas[k].getAttribute("key") === "object_id") {
              ids.push(metas[k].getAttribute("value"));
            }
          }
        }
        if (ids.length || keepEmpty) plates.push(ids);
      }
      if (keepEmpty) return plates.length ? plates : null;
      return plates.length > 1 ? plates : null;
    } catch (e) {
      return null;
    }
  }

  // Merges the bbox of the items (returned by parse3MFPackage) according to the
  // object_id list of each plate, producing one bbox per plate instead of a
  // single bbox for the whole file.
  function calculatePlates(items, plateAssignments) {
    if (!plateAssignments || !items) return null;
    const plates = plateAssignments
      .map(function (ids, index) {
        let bbox = null;
        items.forEach(function (item) {
          if (ids.indexOf(item.objectId) !== -1) {
            // Merges the item's bbox into the plate's accumulated bbox
            if (!bbox) bbox = item.bbox;
            else if (item.bbox) bbox = mergeBBox(bbox, item.bbox);
          }
        });
        return { index: index + 1, bbox: bbox };
      })
      .filter(function (plate) {
        return plate.bbox;
      });
    return plates.length > 1 ? plates : null;
  }

  // Rectangle {x0, x1, y0, y1} that contains the points of a list of "XxY"
  // (each item can have several points separated by commas, as in
  // extruder_printable_area). null with no valid point.
  function pointBounds(points) {
    const xs = [];
    const ys = [];
    [].concat(points || []).forEach(function (segment) {
      String(segment)
        .split(",")
        .forEach(function (pair) {
          const xy = pair.split("x").map(Number);
          if (xy.length === 2 && !isNaN(xy[0]) && !isNaN(xy[1])) {
            xs.push(xy[0]);
            ys.push(xy[1]);
          }
        });
    });
    if (!xs.length) return null;
    return {
      x0: Math.min.apply(null, xs),
      x1: Math.max.apply(null, xs),
      y0: Math.min.apply(null, ys),
      y1: Math.max.apply(null, ys)
    };
  }

  // Center and step of the bed grid from the profile's printable_area (list of
  // "XxY", e.g. ["0x0","256x0","256x256","0x256"]).
  function plateGrid(printableArea) {
    if (!Array.isArray(printableArea)) return null;
    const m = pointBounds(printableArea);
    if (!m || !(m.x1 > m.x0 && m.y1 > m.y0)) return null;
    return {
      x0: m.x0,
      x1: m.x1,
      y0: m.y0,
      y1: m.y1,
      cx: (m.x0 + m.x1) / 2,
      cy: (m.y0 + m.y1) / 2,
      stepX: 1.2 * (m.x1 - m.x0),
      stepY: 1.2 * (m.y1 - m.y0)
    };
  }

  // Cell (column, row) of the origin grid where the point (x, y) is, and the
  // offset [dx, dy] that takes it to the same cell in the target, keeping the
  // distance from the bed center (see repositionByPlate).
  function targetCell(x, y, a, b) {
    const column = Math.round((x - a.cx) / a.stepX);
    const row = Math.round((y - a.cy) / a.stepY);
    return {
      column: column,
      row: row,
      dx: b.cx - a.cx + column * (b.stepX - a.stepX),
      dy: b.cy - a.cy + row * (b.stepY - a.stepY)
    };
  }

  // Bambu Studio and derived slicers (QIDI, Orca, Creality Print...) store bed
  // k of a project in a cell of a grid whose step is 1.2 × the printer bed's
  // width and 1.2 × its depth (rows grow toward negative Y). With beds of
  // different sizes, keeping the origin coordinates takes the parts of beds 2+
  // out of their cell and the target slicer piles everything onto bed 1 or
  // refuses the file. Each <item> of the <build> goes to the same cell in the
  // target, keeping the distance from the bed center; with a single bed the
  // part stays centered as it was in the origin. Returns null when the area of
  // one of the beds is missing.
  function repositionByPlate(modelText, sourcePrintableArea, targetPrintableArea) {
    const a = plateGrid(sourcePrintableArea);
    const b = plateGrid(targetPrintableArea);
    if (!a || !b) return null;
    return modelText.replace(/(<item\b[^>]*\btransform=")([^"]*)(")/g, function (whole, start, transform, end) {
      const parts = transform.trim().split(/\s+/);
      const x = Number(parts[9]);
      const y = Number(parts[10]);
      if (parts.length !== 12 || isNaN(x) || isNaN(y)) return whole;
      const cell = targetCell(x, y, a, b);
      parts[9] = String(+(x + cell.dx).toFixed(6));
      parts[10] = String(+(y + cell.dy).toFixed(6));
      return start + parts.join(" ") + end;
    });
  }

  // Footprint [x0, y0, x1, y1] of each item in the target, in its bed's
  // coordinates, grouped by bed. `items` are those from parse3MFPackage (global
  // bbox and position in the origin), `plates` is the object_id list per bed
  // from parsePlateAssignments with keepEmpty (null: everything on bed 1). The
  // footprint moves the same amount repositionByPlate moves the item, and loses
  // the target grid cell.
  function footprintsByPlate(items, plates, sourcePrintableArea, targetPrintableArea, plateCount) {
    const a = plateGrid(sourcePrintableArea);
    const b = plateGrid(targetPrintableArea);
    const byPlate = [];
    for (let i = 0; i < plateCount; i++) byPlate.push([]);
    if (!a || !b) return byPlate;
    (items || []).forEach(function (item) {
      const c = item.bbox;
      if (!c || !(c.maxX >= c.minX)) return;
      let index = 0;
      if (plates) {
        index = -1;
        for (let k = 0; k < plates.length; k++) {
          if (plates[k].indexOf(item.objectId) !== -1) {
            index = k;
            break;
          }
        }
      }
      if (index < 0 || index >= plateCount) return;
      const p = item.position || [(c.minX + c.maxX) / 2, (c.minY + c.maxY) / 2];
      const cell = targetCell(p[0], p[1], a, b);
      const dx = cell.dx - cell.column * b.stepX;
      const dy = cell.dy - cell.row * b.stepY;
      byPlate[index].push([c.minX + dx, c.minY + dy, c.maxX + dx, c.maxY + dy]);
    });
    return byPlate;
  }

  // Wipe tower (wipe_tower_x/y, one per bed, in bed coordinates). Neither the
  // position where the author left the tower nor the target's factory one
  // always works: checked in the slicers' CLI, the factory one falls outside
  // the bed or in the strip only one nozzle reaches (H2D, P1S) and the author's
  // one touches the parts. On each bed the tower goes to the first free place
  // between the author's (with the parts' offset) and the factory one, or, if
  // neither works, to the free point closest to the author's. Free = inside the
  // bed with a margin, outside the profile's forbidden areas (bed_exclude_area,
  // wrapping_exclude_area) and the strip only one nozzle reaches
  // (extruder_printable_area), and away from the parts. The tower takes up to
  // 40 mm of depth and the configured width, rotated by
  // wipe_tower_rotation_angle (measured in the slicers' G-code).
  const TOWER = { side: 40, margin: 6, clearance: 6, step: 5 };

  function firstNumber(value) {
    return parseFloat([].concat(value == null ? [] : value)[0]);
  }

  function towerRegion(config) {
    let m = pointBounds(config.printable_area);
    if (!m) return null;
    [].concat(config.extruder_printable_area || []).forEach(function (area) {
      const e = pointBounds(area);
      if (e)
        m = { x0: Math.max(m.x0, e.x0), x1: Math.min(m.x1, e.x1), y0: Math.max(m.y0, e.y0), y1: Math.min(m.y1, e.y1) };
    });
    if (!(m.x1 > m.x0 && m.y1 > m.y0)) return null;
    // The list can bring several rectangles joined into a single outline, 4
    // points at a time, with zero-width stretches between them (Qidi X-Max 4: 4
    // corners; Anycubic Kobra 3: 4 edges). A rectangle with half the bed or
    // more is the outline, not a forbidden area.
    const forbidden = [];
    const plateArea = (m.x1 - m.x0) * (m.y1 - m.y0);
    ["bed_exclude_area", "wrapping_exclude_area"].forEach(function (field) {
      let points = [];
      [].concat(config[field] || []).forEach(function (segment) {
        points = points.concat(String(segment).split(","));
      });
      for (let i = 0; i + 4 <= points.length; i += 4) {
        const e = pointBounds(points.slice(i, i + 4));
        if (e && e.x1 > e.x0 && e.y1 > e.y0 && (e.x1 - e.x0) * (e.y1 - e.y0) < plateArea / 2)
          forbidden.push([e.x0, e.y0, e.x1, e.y1]);
      }
    });
    return { lim: m, forbidden: forbidden };
  }

  // Rectangle the tower occupies relative to (wipe_tower_x, wipe_tower_y),
  // rotated counterclockwise as in the slicer.
  function towerFootprint(config) {
    const width = Math.max(TOWER.side, firstNumber(config.prime_tower_width) || 0);
    const angle = ((firstNumber(config.wipe_tower_rotation_angle) || 0) * Math.PI) / 180;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const corners = [
      [0, 0],
      [width, 0],
      [0, TOWER.side],
      [width, TOWER.side]
    ].map(function (p) {
      return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
    });
    function round3(v) {
      return Math.round(v * 1000) / 1000;
    }
    const xs = corners.map(function (p) {
      return p[0];
    });
    const ys = corners.map(function (p) {
      return p[1];
    });
    return [
      round3(Math.min.apply(null, xs)),
      round3(Math.min.apply(null, ys)),
      round3(Math.max.apply(null, xs)),
      round3(Math.max.apply(null, ys))
    ];
  }

  function towerSpot(config, pieces, candidates) {
    const region = towerRegion(config);
    if (!region) return null;
    const lim = region.lim,
      M = TOWER.margin,
      F = TOWER.clearance,
      t = towerFootprint(config);
    const obstacles = pieces
      .map(function (c) {
        return [c[0] - F, c[1] - F, c[2] + F, c[3] + F];
      })
      .concat(region.forbidden);
    // positions (x, y) where the whole tower, with the margin, fits on the bed
    const xMin = lim.x0 - t[0] + M,
      xMax = lim.x1 - t[2] - M;
    const yMin = lim.y0 - t[1] + M,
      yMax = lim.y1 - t[3] - M;
    // tower area (with the margin) over parts or forbidden areas
    function overlap(x, y) {
      let total = 0;
      for (let i = 0; i < obstacles.length; i++) {
        const c = obstacles[i];
        const w = Math.min(x + t[2] + M, c[2]) - Math.max(x + t[0] - M, c[0]);
        const h = Math.min(y + t[3] + M, c[3]) - Math.max(y + t[1] - M, c[1]);
        if (w > 0 && h > 0) total += w * h;
      }
      return total;
    }
    function isFree(x, y) {
      return x >= xMin && x <= xMax && y >= yMin && y <= yMax && overlap(x, y) === 0;
    }
    const valid = candidates.filter(Boolean);
    for (let k = 0; k < valid.length; k++) {
      if (isFree(valid[k][0], valid[k][1])) return valid[k];
    }
    // the free point closest to the reference; full bed: the one that covers
    // the least
    const ref = valid[0] || [xMin, yMax];
    let best = null,
      minOverlap = Infinity,
      minDist = Infinity;
    for (let x = xMin; x <= xMax; x += TOWER.step) {
      for (let y = yMin; y <= yMax; y += TOWER.step) {
        const covered = overlap(x, y);
        const dist = (x - ref[0]) * (x - ref[0]) + (y - ref[1]) * (y - ref[1]);
        if (covered < minOverlap || (covered === minOverlap && dist < minDist)) {
          best = [x, y];
          minOverlap = covered;
          minDist = dist;
        }
      }
    }
    if (best) return best;
    // bed smaller than the tower: stays at the reference, just pulled inside
    if (!valid.length) return null;
    return [
      Math.min(Math.max(ref[0], xMin), Math.max(xMin, xMax)),
      Math.min(Math.max(ref[1], yMin), Math.max(yMin, yMax))
    ];
  }

  // `sourceConfig` is the original project_settings.config (author's tower,
  // source bed), `targetConfig` the already converted one (bed, areas and
  // nozzles of the target, tower configured in the process), `targetBase` the
  // target profile (factory tower) and `footprints` the one from
  // footprintsByPlate. Returns null without a tower: turned off or with a
  // single filament, there is no change and the slicer does not print it.
  function placeTowers(sourceConfig, targetConfig, targetBase, footprints) {
    const enabled =
      String([].concat(targetConfig.enable_prime_tower == null ? "1" : targetConfig.enable_prime_tower)[0]) !== "0";
    const filamentCount = [].concat(targetConfig.filament_colour || []).length;
    if (!enabled || filamentCount < 2 || sourceConfig.wipe_tower_x == null || sourceConfig.wipe_tower_y == null)
      return null;
    const a = plateGrid(sourceConfig.printable_area);
    const b = plateGrid(targetConfig.printable_area);
    if (!a || !b) return null;
    const xs = [].concat(sourceConfig.wipe_tower_x);
    const ys = [].concat(sourceConfig.wipe_tower_y);
    let factory = [firstNumber(targetBase.wipe_tower_x), firstNumber(targetBase.wipe_tower_y)];
    if (isNaN(factory[0]) || isNaN(factory[1])) factory = null;

    // With no computed place (invalid tower region in the profile), the tower
    // just follows the parts, as in repositionTowers.
    const simple = repositionTowers(sourceConfig, sourceConfig.printable_area, targetConfig.printable_area);
    const simpleX = [].concat(simple.wipe_tower_x),
      simpleY = [].concat(simple.wipe_tower_y);
    const newX = [],
      newY = [];
    for (let i = 0; i < xs.length; i++) {
      let author = [parseFloat(xs[i]) + b.cx - a.cx, parseFloat(ys[Math.min(i, ys.length - 1)]) + b.cy - a.cy];
      if (isNaN(author[0]) || isNaN(author[1])) author = null;
      const spot = towerSpot(targetConfig, footprints[i] || [], [author, factory]);
      newX.push(spot ? String(+spot[0].toFixed(3)) : simpleX[i]);
      newY.push(spot ? String(+spot[1].toFixed(3)) : simpleY[Math.min(i, simpleY.length - 1)]);
    }
    return {
      wipe_tower_x: Array.isArray(sourceConfig.wipe_tower_x) ? newX : newX[0],
      wipe_tower_y: Array.isArray(sourceConfig.wipe_tower_y) ? newY : newY[0]
    };
  }

  // The wipe tower position (wipe_tower_x/y, one per bed, in the bed's own
  // coordinates) follows the offset repositionByPlate gives the parts, so it
  // does not land on them, and is clamped to the target bed. Returns null
  // without a tower or without a bed area.
  function repositionTowers(config, sourcePrintableArea, targetPrintableArea) {
    const a = plateGrid(sourcePrintableArea);
    const b = plateGrid(targetPrintableArea);
    if (!a || !b || config.wipe_tower_x == null || config.wipe_tower_y == null) return null;
    const width = parseFloat(config.prime_tower_width) || 35;

    function move(value, delta, minimum, maximum) {
      const n = parseFloat(value);
      if (isNaN(n)) return value;
      return String(+Math.min(Math.max(n + delta, minimum), Math.max(minimum, maximum - width)).toFixed(4));
    }
    function moveAll(values, delta, minimum, maximum) {
      if (!Array.isArray(values)) return move(values, delta, minimum, maximum);
      return values.map(function (v) {
        return move(v, delta, minimum, maximum);
      });
    }

    return {
      wipe_tower_x: moveAll(config.wipe_tower_x, b.cx - a.cx, b.x0, b.x1),
      wipe_tower_y: moveAll(config.wipe_tower_y, b.cy - a.cy, b.y0, b.y1)
    };
  }

  // Process options Bambu Studio writes with one value per nozzle variant
  // (print_extruder_variant).
  const PROCESS_OPTIONS_PER_VARIANT = [
    "bridge_speed",
    "default_acceleration",
    "enable_height_slowdown",
    "enable_overhang_speed",
    "gap_infill_speed",
    "initial_layer_acceleration",
    "initial_layer_infill_speed",
    "initial_layer_speed",
    "initial_layer_travel_acceleration",
    "inner_wall_acceleration",
    "inner_wall_speed",
    "internal_solid_infill_speed",
    "outer_wall_acceleration",
    "outer_wall_speed",
    "overhang_1_4_speed",
    "overhang_2_4_speed",
    "overhang_3_4_speed",
    "overhang_4_4_speed",
    "overhang_totally_speed",
    "slowdown_end_acc",
    "slowdown_end_height",
    "slowdown_end_speed",
    "slowdown_start_acc",
    "slowdown_start_height",
    "slowdown_start_speed",
    "small_perimeter_speed",
    "small_perimeter_threshold",
    "sparse_infill_acceleration",
    "sparse_infill_speed",
    "support_interface_speed",
    "support_speed",
    "top_solid_infill_flow_ratio",
    "top_surface_acceleration",
    "top_surface_speed",
    "travel_acceleration",
    "travel_short_distance_acceleration",
    "travel_speed",
    "travel_speed_z",
    "vertical_shell_speed"
  ];

  // Per-nozzle-variant filament options without the filament_ prefix.
  const FILAMENT_OPTIONS_PER_VARIANT = [
    "long_retractions_when_ec",
    "nozzle_temperature",
    "nozzle_temperature_initial_layer",
    "override_process_overhang_speed",
    "retraction_distances_when_ec",
    "slow_down_min_speed",
    "volumetric_speed_coefficients"
  ];

  // Bambu Studio's per-nozzle filament map (H2D, H2C), meaningless on a printer
  // that does not have them.
  const NOZZLE_MAPS = [
    "filament_nozzle_map",
    "filament_volume_map",
    "filament_extruder_compatibility",
    "enable_filament_dynamic_map"
  ];

  // Bambu Studio writes one value per nozzle variant (Standard, High Flow...)
  // in part of the filament options (filament_self_index says which filament
  // each value belongs to) and of the process options (one per
  // print_extruder_variant). With variants the target printer does not have,
  // the target slicer does not match the filaments to the nozzles and prints
  // everything on the first one. Only the values of the target's variants (or
  // the first of each filament) are kept, as the slicer does when importing the
  // project, in the target profile's format. Returns a copy of `config`.
  function adjustNozzleVariants(config, targetBase) {
    const adjusted = {};
    Object.keys(config).forEach(function (k) {
      if (NOZZLE_MAPS.indexOf(k) !== -1 && !Object.prototype.hasOwnProperty.call(targetBase, k)) return;
      adjusted[k] = config[k];
    });
    clampFilamentMap(adjusted, targetBase);
    adjustProcessVariants(adjusted, config, targetBase);
    adjustFilamentVariants(adjusted, config, targetBase);
    return adjusted;
  }

  // filament_map points each filament to an extruder (1, 2...); the ones the
  // target does not have go to the first.
  function clampFilamentMap(adjusted, targetBase) {
    const extruderCount = [].concat(targetBase.nozzle_diameter || []).length;
    if (Array.isArray(adjusted.filament_map) && extruderCount) {
      adjusted.filament_map = adjusted.filament_map.map(function (v) {
        return parseInt(v, 10) > extruderCount ? "1" : v;
      });
    }
  }

  // One value per print_extruder_variant: picks, for each target variant, the
  // origin index with the same variant (and the same extruder, when both sides
  // report print_extruder_id).
  function adjustProcessVariants(adjusted, config, targetBase) {
    const pev = config.print_extruder_variant;
    const pid = config.print_extruder_id;
    if (Array.isArray(pev) && pev.length) {
      const dev = Array.isArray(targetBase.print_extruder_variant) ? targetBase.print_extruder_variant : [pev[0]];
      const did = Array.isArray(targetBase.print_extruder_id) ? targetBase.print_extruder_id : null;
      const chosen = dev.map(function (variant, j) {
        for (let i = 0; i < pev.length; i++) {
          if (pev[i] === variant && did && pid && pid[i] === did[j]) return i;
        }
        const same = pev.indexOf(variant);
        return same === -1 ? 0 : same;
      });
      const identical =
        chosen.length === pev.length &&
        chosen.every(function (i, j) {
          return i === j && (!did || !pid || pid[i] === did[j]);
        });
      if (!identical) {
        PROCESS_OPTIONS_PER_VARIANT.forEach(function (k) {
          const v = adjusted[k];
          if (!Array.isArray(v) || v.length !== pev.length) return;
          const singleValue = Object.prototype.hasOwnProperty.call(targetBase, k) && !Array.isArray(targetBase[k]);
          adjusted[k] = singleValue
            ? v[chosen[0]]
            : chosen.map(function (i) {
                return v[i];
              });
        });
        adjusted.print_extruder_variant = dev.slice();
        adjusted.print_extruder_id = did
          ? did.slice()
          : chosen.map(function (i) {
              return pid ? pid[i] : "1";
            });
      }
    }
  }

  // filament_self_index says which filament each value belongs to. The values
  // of the target's variants are kept, or the first of each filament.
  function adjustFilamentVariants(adjusted, config, targetBase) {
    const targetVariants =
      targetBase.printer_extruder_variant ||
      targetBase.extruder_variant_list ||
      targetBase.print_extruder_variant ||
      [];
    const fev = config.filament_extruder_variant;
    const fsi = config.filament_self_index;
    if (Array.isArray(fev) && Array.isArray(fsi) && fev.length === fsi.length) {
      const byFilament = {};
      const order = [];
      fsi.forEach(function (s, i) {
        if (!byFilament[s]) {
          byFilament[s] = [];
          order.push(s);
        }
        byFilament[s].push(i);
      });
      const keep = [];
      const newVariants = [];
      const newIndexes = [];
      order.forEach(function (s, f) {
        const fromTarget = byFilament[s].filter(function (i) {
          return targetVariants.indexOf(fev[i]) !== -1;
        });
        if (!fromTarget.length) {
          keep.push(byFilament[s][0]);
          newVariants.push(targetVariants[0] || fev[byFilament[s][0]]);
          newIndexes.push(String(f + 1));
          return;
        }
        fromTarget.forEach(function (i) {
          keep.push(i);
          newVariants.push(fev[i]);
          newIndexes.push(String(f + 1));
        });
      });
      const changed =
        keep.length !== fev.length ||
        newVariants.some(function (v, i) {
          return v !== fev[i];
        });
      if (changed) {
        Object.keys(adjusted).forEach(function (k) {
          const v = adjusted[k];
          if (!Array.isArray(v) || v.length !== fev.length) return;
          if (k.indexOf("filament_") !== 0 && FILAMENT_OPTIONS_PER_VARIANT.indexOf(k) === -1) return;
          adjusted[k] = keep.map(function (i) {
            return v[i];
          });
        });
        adjusted.filament_extruder_variant = newVariants;
        adjusted.filament_self_index = newIndexes;
      }
    }
  }

  // With more than one nozzle, flush_volumes_matrix has one flush matrix
  // (filaments × filaments) per nozzle and flush_multiplier one value per
  // nozzle. The project comes with the origin's number of nozzles; the target
  // profile gives its own in flush_multiplier. Extra nozzles repeat the first
  // matrix, as the slicer does when importing the project. Returns a copy of
  // `config`.
  function adjustFlushPerNozzle(config, targetBase) {
    const adjusted = {};
    Object.keys(config).forEach(function (k) {
      adjusted[k] = config[k];
    });
    if (!Array.isArray(targetBase.flush_multiplier)) return adjusted;
    const nozzleCount = targetBase.flush_multiplier.length;

    function perNozzle(values, size) {
      const blockCount = values.length / size;
      let result = [];
      for (let b = 0; b < nozzleCount; b++) {
        const start = (b < blockCount ? b : 0) * size;
        result = result.concat(values.slice(start, start + size));
      }
      return result;
    }

    const filamentCount = [].concat(config.filament_colour || []).length;
    const matrix = config.flush_volumes_matrix;
    const block = filamentCount * filamentCount;
    if (Array.isArray(matrix) && block && matrix.length && matrix.length % block === 0) {
      adjusted.flush_volumes_matrix = perNozzle(matrix, block);
    }
    if (config.flush_multiplier != null) adjusted.flush_multiplier = perNozzle([].concat(config.flush_multiplier), 1);
    return adjusted;
  }

  // Options the source project does not even have (they only exist in the
  // target slicer) come from the target profile, as in a manual import. Without
  // this, the slicer uses its generic defaults: a Bambu project opened in Flash
  // Studio ended up with a 30° purge tower cone and prime_volume 45, instead of
  // the Creator 5 profile's 12° and 30. Lists with one value per profile
  // filament are repeated (first value) up to the project's number of
  // filaments. Returns a copy of `config`.
  function fillMissingFromProfile(config, targetBase) {
    const filled = {};
    Object.keys(config).forEach(function (k) {
      filled[k] = config[k];
    });
    const profileFilaments = [].concat(targetBase.filament_colour || []).length;
    const projectFilaments = [].concat(config.filament_colour || []).length || profileFilaments;
    Object.keys(targetBase).forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(config, k)) return;
      const value = targetBase[k];
      if (Array.isArray(value) && profileFilaments && value.length === profileFilaments) {
        filled[k] = [];
        for (let i = 0; i < projectFilaments; i++) filled[k].push(value.length ? value[0] : "");
        return;
      }
      filled[k] = Array.isArray(value) ? value.slice() : value;
    });
    return filled;
  }

  // Per-filament options without the filament_ prefix that the target profile
  // defines (the prefixed ones all go in, except PROJECT_FILAMENT_FIELDS).
  const TARGET_FILAMENT_OPTIONS = [
    "activate_air_filtration",
    "additional_cooling_fan_speed",
    "additional_fan_full_speed_layer",
    "close_additional_fan_first_x_layers",
    "close_fan_the_first_x_layers",
    "complete_print_exhaust_fan_speed",
    "cool_plate_temp",
    "cool_plate_temp_initial_layer",
    "during_print_exhaust_fan_speed",
    "enable_overhang_bridge_fan",
    "enable_pressure_advance",
    "eng_plate_temp",
    "eng_plate_temp_initial_layer",
    "fan_cooling_layer_time",
    "fan_max_speed",
    "fan_min_speed",
    "first_x_layer_fan_speed",
    "full_fan_speed_layer",
    "hot_plate_temp",
    "hot_plate_temp_initial_layer",
    "ironing_fan_speed",
    "long_retractions_when_ec",
    "nozzle_temperature",
    "nozzle_temperature_initial_layer",
    "nozzle_temperature_range_high",
    "nozzle_temperature_range_low",
    "overhang_fan_speed",
    "overhang_fan_threshold",
    "pressure_advance",
    "reduce_fan_stop_start_freq",
    "required_nozzle_HRC",
    "retraction_distances_when_ec",
    "slow_down_for_layer_cooling",
    "slow_down_layer_time",
    "slow_down_min_speed",
    "supertack_plate_temp",
    "supertack_plate_temp_initial_layer",
    "temperature_vitrification",
    "textured_plate_temp",
    "textured_plate_temp_initial_layer",
    "volumetric_speed_coefficients"
  ];

  // Per filament, these follow the project: color, type and nozzle/extruder
  // maps.
  const PROJECT_FILAMENT_FIELDS = [
    "filament_colour",
    "filament_type",
    "filament_map",
    "filament_multi_colour",
    "filament_self_index",
    "filament_nozzle_map",
    "filament_volume_map",
    "filament_extruder_compatibility",
    "filament_diameter_map"
  ];

  // Name, ID and vendor of the filament preset: the project's (Bambu PLA Lite,
  // GFA18...) does not exist in the target slicer.
  const FILAMENT_PRESET_IDENTITY = ["filament_settings_id", "filament_ids", "filament_vendor", "inherits_group"];

  // Makes the project use the target profile's presets instead of the source
  // slicer's: the process preset (print_settings_id) and, per filament, the
  // target's generic preset. Color and type stay. A filament of a type
  // different from the target's generic one (PETG on a PLA profile) keeps the
  // project's parameters and only swaps the preset identity, so it does not
  // print at another material's temperature. Returns a copy.
  function applyTargetFilamentPresets(config, targetBase) {
    const result = {};
    Object.keys(config).forEach(function (k) {
      result[k] = config[k];
    });
    if (typeof targetBase.print_settings_id === "string") result.print_settings_id = targetBase.print_settings_id;
    const projectCount = [].concat(config.filament_colour || []).length;
    const profileCount = [].concat(targetBase.filament_colour || []).length;
    if (!projectCount || !profileCount) return result;
    const projectTypes = [].concat(config.filament_type || []);
    const targetType = [].concat(targetBase.filament_type || [])[0];
    Object.keys(targetBase).forEach(function (k) {
      const value = targetBase[k];
      const isFilamentOption =
        (k.indexOf("filament_") === 0 && PROJECT_FILAMENT_FIELDS.indexOf(k) === -1) ||
        TARGET_FILAMENT_OPTIONS.indexOf(k) !== -1 ||
        FILAMENT_PRESET_IDENTITY.indexOf(k) !== -1;
      if (!isFilamentOption || !Array.isArray(value) || value.length !== profileCount) return;
      if (!Array.isArray(config[k]) || config[k].length !== projectCount) return;
      const identity = FILAMENT_PRESET_IDENTITY.indexOf(k) !== -1;
      result[k] = config[k].map(function (original, i) {
        return identity || projectTypes[i] === targetType ? value[0] : original;
      });
    });
    return result;
  }

  // Removes from the project the options the target profile does not have (from
  // a newer version of the source slicer, for example). `keep` lists the ones
  // that stay anyway. Returns a copy.
  function pruneToProfile(config, targetBase, keep) {
    const result = {};
    Object.keys(config).forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(targetBase, k) || (keep || []).indexOf(k) !== -1) result[k] = config[k];
    });
    return result;
  }

  // Options that are not part of the process preset (identity, printer and
  // plate settings), so they never count as a difference from it.
  const NON_PRESET_PROCESS_OPTIONS = [
    "filename_format",
    "flush_volumes_matrix",
    "flush_volumes_vector",
    "wipe_tower_x",
    "wipe_tower_y",
    "print_settings_id",
    "printer_settings_id",
    "inherits",
    "name",
    "from",
    "version",
    "compatible_printers",
    "compatible_printers_condition",
    "curr_bed_type",
    "post_process",
    "extruder_colour"
  ];

  // ["60"] and ["60", "60"] are the plain value 60; per-extruder values that
  // differ stay as they are.
  function unwrapSingle(value) {
    if (!Array.isArray(value) || !value.length) return value;
    return value.every(function (item) {
      return item === value[0];
    })
      ? value[0]
      : value;
  }

  function sameValue(a, b) {
    const numberA = Number(a);
    const numberB = Number(b);
    if (String(a).trim() !== "" && String(b).trim() !== "" && isFinite(numberA) && isFinite(numberB))
      return numberA === numberB;
    return String(a) === String(b);
  }

  // The slicer loads the process preset by name and only applies on top of it the
  // options listed in the first entry of different_settings_to_system. That list
  // comes from the source slicer's preset, so values that matched it (layer
  // height, speeds, shell layers) but not the target's preset fell back to the
  // target's. It becomes the options where the project differs from the target
  // profile. Per-extruder values (["60"]) become plain ones where the target
  // profile has a plain value. Returns a copy.
  function alignProcessToProfile(config, targetBase) {
    const result = {};
    Object.keys(config).forEach(function (k) {
      result[k] = config[k];
    });
    const different = [];
    Object.keys(config).forEach(function (k) {
      if (
        !Object.prototype.hasOwnProperty.call(targetBase, k) ||
        k === "different_settings_to_system" ||
        k.indexOf("filament_") === 0 ||
        PER_FILAMENT_OPTIONS.indexOf(k) !== -1 ||
        NON_PRESET_PROCESS_OPTIONS.indexOf(k) !== -1
      )
        return;
      if (!Array.isArray(targetBase[k])) result[k] = unwrapSingle(config[k]);
      if (!sameValue(result[k], targetBase[k])) different.push(k);
    });
    // One entry for the process, one per filament and one for the printer. A
    // missing or malformed list is rebuilt in that shape, otherwise the slicer
    // would ignore the project's values.
    const count = [].concat(config.filament_colour || []).length;
    const existing = config.different_settings_to_system;
    let rest;
    if (Array.isArray(existing) && existing.length === count + 2) {
      rest = existing.slice(1);
    } else {
      const printer = Array.isArray(existing) && existing.length > count + 2 ? existing[existing.length - 1] : "";
      rest = new Array(count).fill("").concat(printer);
    }
    result.different_settings_to_system = [different.sort().join(";")].concat(rest);
    return result;
  }

  // The same for each filament: its entry in different_settings_to_system lists
  // the options where the project differs from the target's filament preset. A
  // filament of another type than the target's generic one keeps the project's
  // parameters (see applyTargetFilamentPresets), and the slicer only applies
  // them over the preset if they are listed. Returns a copy.
  function alignFilamentsToProfile(config, targetBase) {
    const result = {};
    Object.keys(config).forEach(function (k) {
      result[k] = config[k];
    });
    const list = config.different_settings_to_system;
    const count = [].concat(config.filament_colour || []).length;
    if (!Array.isArray(list) || !count || list.length !== count + 2) return result;
    const entries = list.slice();
    for (let i = 0; i < count; i++) {
      const different = [];
      Object.keys(config).forEach(function (k) {
        const isFilamentOption =
          (k.indexOf("filament_") === 0 &&
            PROJECT_FILAMENT_FIELDS.indexOf(k) === -1 &&
            FILAMENT_PRESET_IDENTITY.indexOf(k) === -1) ||
          TARGET_FILAMENT_OPTIONS.indexOf(k) !== -1;
        const value = config[k];
        const target = targetBase[k];
        if (!isFilamentOption || !Array.isArray(value) || value.length !== count) return;
        if (!Array.isArray(target) || !target.length) return;
        if (!sameValue(value[i], target[0])) different.push(k);
      });
      entries[i + 1] = different.sort().join(";");
    }
    result.different_settings_to_system = entries;
    return result;
  }

  // The purge tower is sized for the largest purge of a layer, so its footprint
  // follows the purge volumes: the flush matrix (project data, not part of any
  // preset) and the per-filament vector the slicer recalculates it from.
  const PURGE_VOLUME_OPTIONS = ["flush_volumes_matrix", "flush_volumes_vector"];

  // Scales the purge volumes by `factor` (0 < factor <= 1). A volume that was
  // above zero never rounds down to zero. Returns a copy.
  function applyCompactTower(config, factor) {
    const result = {};
    Object.keys(config).forEach(function (k) {
      result[k] = config[k];
    });
    if (!(factor > 0 && factor <= 1)) return result;
    PURGE_VOLUME_OPTIONS.forEach(function (k) {
      if (!Array.isArray(config[k])) return;
      result[k] = config[k].map(function (value) {
        const volume = Number(value);
        if (!isFinite(volume) || volume <= 0) return value;
        return String(Math.max(1, Math.round(volume * factor)));
      });
    });
    return result;
  }

  // ---------------------------------------------------------------------------
  // BLOCK: Dropping filaments that no part uses (the Flash Studio does this on export)
  // ---------------------------------------------------------------------------

  // Per-filament options without the "filament_" prefix.
  const PER_FILAMENT_OPTIONS = TARGET_FILAMENT_OPTIONS.concat([
    "activate_air_filtration_during_print",
    "activate_air_filtration_on_completion",
    "activate_chamber_temp_control",
    "adaptive_pressure_advance",
    "adaptive_pressure_advance_bridges",
    "adaptive_pressure_advance_model",
    "adaptive_pressure_advance_overhangs",
    "chamber_temperature",
    "chamber_temperatures",
    "circle_compensation_speed",
    "close_optional_fan_first_x_layers",
    "cooling_perimeter_transition_distance",
    "cooling_slowdown_logic",
    "counter_coef_1",
    "counter_coef_2",
    "counter_coef_3",
    "counter_limit_max",
    "counter_limit_min",
    "default_filament_colour",
    "diameter_limit",
    "dont_slow_down_outer_wall",
    "effect_plate_temp",
    "effect_plate_temp_initial_layer",
    "fins_extrude_safe_temp",
    "first_x_layer_optional_fan_speed",
    "first_x_layer_part_fan_speed",
    "hole_coef_1",
    "hole_coef_2",
    "hole_coef_3",
    "hole_limit_max",
    "hole_limit_min",
    "idle_temperature",
    "impact_strength_z",
    "internal_bridge_fan_speed",
    "min_temperature_when_ec",
    "no_slow_down_for_cooling_on_outwalls",
    "optional_cooling_fan_speed",
    "optional_fan_full_speed_layer",
    "overhang_threshold_participating_cooling",
    "override_process_overhang_speed",
    "pellet_flow_coefficient",
    "pre_start_fan_time",
    "support_material_interface_fan_speed",
    "textured_cool_plate_temp",
    "textured_cool_plate_temp_initial_layer"
  ]);

  const FILAMENT_INDEX_OPTIONS = [
    "wall_filament",
    "sparse_infill_filament",
    "solid_infill_filament",
    "support_filament",
    "support_interface_filament",
    "wipe_tower_filament"
  ];

  const FILAMENT_INDEX_LIST_OPTIONS = ["first_layer_print_sequence", "other_layers_print_sequence"];

  // The painted extruder is stored in `paint_color` as the triangle-selector
  // nibble stream, read from the last character to the first. A nibble with
  // its low two bits set splits the triangle (children follow); otherwise it is
  // a leaf whose state sits in the top two bits, and state 3 continues in the
  // next nibbles (3 + their sum, a nibble of 15 meaning "keep adding").
  function mapPaintColor(value, mapState) {
    const input = [];
    for (let i = value.length - 1; i >= 0; i--) {
      const nibble = parseInt(value.charAt(i), 16);
      if (isNaN(nibble)) return value;
      input.push(nibble);
    }
    const output = [];
    for (let i = 0; i < input.length; i++) {
      const nibble = input[i];
      if (nibble & 3) {
        output.push(nibble);
        continue;
      }
      let state = nibble >> 2;
      if (state === 3) {
        let extra;
        do {
          i++;
          if (i >= input.length) return value;
          extra = input[i];
          state += extra;
        } while (extra === 15);
      }
      const mapped = mapState(state);
      if (mapped < 3) {
        output.push(mapped << 2);
      } else {
        output.push(12);
        let rest = mapped - 3;
        while (rest >= 15) {
          output.push(15);
          rest -= 15;
        }
        output.push(rest);
      }
    }
    return output
      .reverse()
      .map(function (n) {
        return n.toString(16).toUpperCase();
      })
      .join("");
  }

  const PAINT_COLOR_REGEX = /(\spaint_color=")([0-9A-Fa-f]+)(")/g;

  function collectPaintStates(meshText, used) {
    const seen = new Set();
    let match;
    PAINT_COLOR_REGEX.lastIndex = 0;
    while ((match = PAINT_COLOR_REGEX.exec(meshText)) !== null) {
      if (seen.has(match[2])) continue;
      seen.add(match[2]);
      mapPaintColor(match[2], function (state) {
        used.add(state);
        return state;
      });
    }
  }

  function remapPaintColors(meshText, mapState) {
    const cache = new Map();
    return meshText.replace(PAINT_COLOR_REGEX, function (whole, before, value, after) {
      if (!cache.has(value)) cache.set(value, mapPaintColor(value, mapState));
      return before + cache.get(value) + after;
    });
  }

  function modelSettingsObjects(text) {
    return text
      .split(/<object\b/)
      .slice(1)
      .map(function (chunk) {
        return chunk.split("</object>")[0];
      });
  }

  function usedFilamentsInModelSettings(text) {
    const used = new Set();
    modelSettingsObjects(text).forEach(function (chunk) {
      const objectLevel = chunk.split(/<part\b/)[0];
      if (!/key="extruder"/.test(objectLevel)) used.add(1);
    });
    const regex = /<metadata\s+key="(extruder|[a-z_]+_filament)"\s+value="(\d+)"/g;
    let match;
    while ((match = regex.exec(text)) !== null) {
      const value = parseInt(match[2], 10);
      if (value > 0) used.add(value);
    }
    return used;
  }

  function usedFilamentsInColorChanges(xmlText) {
    const used = new Set();
    const regex = /<[^>]*\sextruder="(\d+)"/g;
    let match;
    while ((match = regex.exec(xmlText)) !== null) {
      const value = parseInt(match[1], 10);
      if (value > 0) used.add(value);
    }
    return used;
  }

  function remapColorChanges(xmlText, plan) {
    return xmlText.replace(/(<[^>]*\sextruder=")(\d+)(")/g, function (whole, before, n, after) {
      const value = parseInt(n, 10);
      return value > 0 ? before + plan.mapState(value) + after : whole;
    });
  }

  function usedFilamentsInConfig(config) {
    const used = new Set();
    FILAMENT_INDEX_OPTIONS.forEach(function (k) {
      const value = parseInt(config[k], 10);
      if (value > 0) used.add(value);
    });
    FILAMENT_INDEX_LIST_OPTIONS.forEach(function (k) {
      [].concat(config[k] || []).forEach(function (item) {
        const value = parseInt(item, 10);
        if (value > 0) used.add(value);
      });
    });
    return used;
  }

  // `used` has the 1-based filament numbers some part, paint or process option
  // refers to. Returns null when there is nothing to drop (or the arrays do
  // not line up one value per filament).
  function planFilamentPruning(config, used) {
    const count = [].concat(config.filament_colour || []).length;
    if (count < 2) return null;
    const all = new Set(used);
    usedFilamentsInConfig(config).forEach(function (n) {
      all.add(n);
    });
    const outOfRange = Array.from(all).some(function (n) {
      return n > count;
    });
    if (outOfRange) return null;
    const keep = [];
    for (let i = 0; i < count; i++) {
      if (all.has(i + 1)) keep.push(i);
    }
    if (!keep.length) keep.push(0);
    if (keep.length === count) return null;
    const aligned = ["filament_self_index", "filament_extruder_variant"].every(function (k) {
      return !Array.isArray(config[k]) || config[k].length === count;
    });
    if (!aligned) return null;
    return {
      count: count,
      keep: keep,
      mapState: function (state) {
        const position = keep.indexOf(state - 1);
        return position === -1 ? state : position + 1;
      }
    };
  }

  function pruneConfigFilaments(config, plan) {
    const count = plan.count;
    const pick = function (values) {
      return plan.keep.map(function (i) {
        return values[i];
      });
    };
    const result = {};
    Object.keys(config).forEach(function (k) {
      const value = config[k];
      result[k] = value;
      if (FILAMENT_INDEX_OPTIONS.indexOf(k) !== -1) {
        const n = parseInt(value, 10);
        if (n > 0) result[k] = String(plan.mapState(n));
        return;
      }
      if (!Array.isArray(value)) return;
      if (FILAMENT_INDEX_LIST_OPTIONS.indexOf(k) !== -1) {
        result[k] = value.map(function (item) {
          const n = parseInt(item, 10);
          return n > 0 ? String(plan.mapState(n)) : item;
        });
        return;
      }
      if (k === "flush_volumes_vector" && value.length === count * 2) {
        result[k] = [].concat.apply(
          [],
          plan.keep.map(function (i) {
            return value.slice(i * 2, i * 2 + 2);
          })
        );
      } else if (k === "flush_volumes_matrix" && value.length && value.length % (count * count) === 0) {
        const blocks = value.length / (count * count);
        result[k] = [];
        for (let b = 0; b < blocks; b++) {
          plan.keep.forEach(function (row) {
            plan.keep.forEach(function (col) {
              result[k].push(value[b * count * count + row * count + col]);
            });
          });
        }
      } else if ((k === "different_settings_to_system" || k === "inherits_group") && value.length === count + 2) {
        result[k] = [value[0]].concat(pick(value.slice(1, count + 1)), [value[count + 1]]);
      } else if (k === "filament_self_index" && value.length === count) {
        result[k] = plan.keep.map(function (i, position) {
          return String(position + 1);
        });
      } else if (
        value.length === count &&
        ((k.indexOf("filament_") === 0 && k.indexOf("filament_dev_") !== 0) || PER_FILAMENT_OPTIONS.indexOf(k) !== -1)
      ) {
        result[k] = pick(value);
      }
    });
    return result;
  }

  function remapModelSettings(text, plan) {
    return text
      .replace(/(<metadata\s+key="(?:extruder|[a-z_]+_filament)"\s+value=")(\d+)(")/g, function (whole, a, n, b) {
        const value = parseInt(n, 10);
        return value > 0 ? a + plan.mapState(value) + b : whole;
      })
      .replace(
        /(<metadata\s+key="(?:filament_maps|filament_volume_maps)"\s+value=")([^"]*)(")/g,
        function (whole, a, list, b) {
          const values = list.split(" ");
          if (values.length !== plan.count) return whole;
          return (
            a +
            plan.keep
              .map(function (i) {
                return values[i];
              })
              .join(" ") +
            b
          );
        }
      );
  }

  // Groups triangle indices by plate, in a single pass over `triangleOrigins`
  // (format `{path, objectId, rootObjectId, localIndex}` per triangle, see
  // resolveObjectTriangles/extractTriangles3MF). For each triangle, compares
  // the origin's `rootObjectId` (the objectid of the top-level build item, not
  // that of the leaf object containing the mesh) against the `objectIds` (Set)
  // of each plate in `plates` (format `{index, objectIds}`, see detectPlates in
  // colorize-3mf.js) and pushes the triangle's index onto the matching plate.
  // Using rootObjectId instead of objectId is necessary because
  // model_settings.config references the top-level build item, while parts
  // assembled via nested <components> have a different leaf-mesh objectId. A
  // triangle whose rootObjectId matches no plate simply does not enter any
  // group (it should not happen in practice, since every build item belongs to
  // some plate, but it does not throw if it does).
  //
  // The same rootObjectId appearing in more than one plate is ambiguous (there
  // is no way to know which one really owns the triangle): instead of assigning
  // it to the first match as before (it could silently "steal" triangles from
  // another plate), those ambiguous ids are left out of every plate, like a
  // rootObjectId with no match at all.
  function mapTrianglesToPlates(triangleOrigins, plates) {
    const byPlate = new Map();
    plates.forEach(function (plate) {
      byPlate.set(plate.index, []);
    });

    const countById = new Map();
    plates.forEach(function (plate) {
      plate.objectIds.forEach(function (id) {
        countById.set(id, (countById.get(id) || 0) + 1);
      });
    });

    for (let t = 0; t < triangleOrigins.length; t++) {
      const origin = triangleOrigins[t];
      if (!origin) continue;
      if (countById.get(origin.rootObjectId) !== 1) continue;
      for (let i = 0; i < plates.length; i++) {
        if (plates[i].objectIds.has(origin.rootObjectId)) {
          byPlate.get(plates[i].index).push(t);
          break;
        }
      }
    }

    return byPlate;
  }

  // The same object referenced by two <item>/<component> becomes, in
  // extractTriangles3MF, two copies of the mesh with the same origin triangles
  // (path, objectId, localIndex). In the exported 3MF there is only one color
  // per origin triangle, so the copies have to be painted together. Each copy
  // is a contiguous stretch of `triangleOrigins` (onMesh pushes the whole mesh
  // at once, with increasing localIndex): the map keeps the start of each
  // stretch and, for repeated stretches, the start of all copies, instead of
  // one record per triangle. Returns null without copies.
  function mapMeshCopies(triangleOrigins) {
    const starts = [];
    const keys = [];
    for (let t = 0; t < triangleOrigins.length; t++) {
      const o = triangleOrigins[t];
      const previous = t > 0 ? triangleOrigins[t - 1] : null;
      const continues =
        o &&
        previous &&
        o.path === previous.path &&
        o.objectId === previous.objectId &&
        o.localIndex > previous.localIndex;
      if (!continues) {
        starts.push(t);
        keys.push(o ? o.path + "|" + o.objectId : null);
      }
    }

    const byKey = new Map();
    keys.forEach(function (key, i) {
      if (key === null) return;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(starts[i]);
    });

    let hasCopies = false;
    const copies = keys.map(function (key) {
      const group = key === null ? null : byKey.get(key);
      if (!group || group.length < 2) return null;
      hasCopies = true;
      return group;
    });
    return hasCopies ? { starts: starts, copies: copies } : null;
  }

  // Calls `fn(index)` for every triangle that is the same origin triangle as
  // `t` in the other copies of the mesh (see mapMeshCopies). Without creating
  // arrays: it runs for every triangle of a bucket that can have millions.
  function forEachCopy(copyMap, t, fn) {
    if (!copyMap) return;
    let low = 0;
    let high = copyMap.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (copyMap.starts[mid] <= t) low = mid;
      else high = mid - 1;
    }
    const group = copyMap.copies[low];
    if (!group) return;
    const start = copyMap.starts[low];
    for (let i = 0; i < group.length; i++) {
      if (group[i] !== start) fn(group[i] + t - start);
    }
  }

  function triangleCopies(copyMap, t) {
    const indices = [];
    forEachCopy(copyMap, t, function (index) {
      indices.push(index);
    });
    return indices;
  }

  window.Wisky3D.ModelParser = {
    parseSTL: parseSTL,
    computeBoundingBox: computeBoundingBox,
    computeMeshVolumeMm3: computeMeshVolumeMm3,
    computeMeshAreaMm2: computeMeshAreaMm2,
    emptyBbox: emptyBbox,
    directChild: directChild,
    directChildren: directChildren,
    findObjectElement: findObjectElement,
    findRootModel: findRootModel,
    findUniqueFile: findUniqueFile,
    downloadBlob: downloadBlob,
    parse3MFPackage: parse3MFPackage,
    extractTriangles3MF: extractTriangles3MF,
    parse3MFProfile: parse3MFProfile,
    parsePlateAssignments: parsePlateAssignments,
    calculatePlates: calculatePlates,
    countTriangles3MF: countTriangles3MF,
    countTrianglesSTL: countTrianglesSTL,
    hasNonSolidParts: function (modelSettingsText) {
      return !!parseNonSolidParts(modelSettingsText);
    },
    repositionByPlate: repositionByPlate,
    repositionTowers: repositionTowers,
    adjustNozzleVariants: adjustNozzleVariants,
    adjustFlushPerNozzle: adjustFlushPerNozzle,
    fillMissingFromProfile: fillMissingFromProfile,
    applyTargetFilamentPresets: applyTargetFilamentPresets,
    pruneToProfile: pruneToProfile,
    alignProcessToProfile: alignProcessToProfile,
    alignFilamentsToProfile: alignFilamentsToProfile,
    applyCompactTower: applyCompactTower,
    mapPaintColor: mapPaintColor,
    collectPaintStates: collectPaintStates,
    remapPaintColors: remapPaintColors,
    usedFilamentsInModelSettings: usedFilamentsInModelSettings,
    usedFilamentsInColorChanges: usedFilamentsInColorChanges,
    remapColorChanges: remapColorChanges,
    planFilamentPruning: planFilamentPruning,
    pruneConfigFilaments: pruneConfigFilaments,
    remapModelSettings: remapModelSettings,
    footprintsByPlate: footprintsByPlate,
    placeTowers: placeTowers,
    mapMeshCopies: mapMeshCopies,
    forEachCopy: forEachCopy,
    triangleCopies: triangleCopies,
    mapTrianglesToPlates: mapTrianglesToPlates
  };
})();
