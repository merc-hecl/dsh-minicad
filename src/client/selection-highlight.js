import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

function selectedElements(owners, values, stride, target) {
  const start = target.index, end = start + (target.count ?? 1);
  let size = 0;
  for (const id of owners) if (id >= start && id < end) size += stride;
  const result = new values.constructor(size);
  let offset = 0;
  for (let i = 0; i < owners.length; i++) {
    if (owners[i] < start || owners[i] >= end) continue;
    result.set(values.subarray(i * stride, (i + 1) * stride), offset);
    offset += stride;
  }
  return result;
}

function outline(group, positions, clippingPlanes, target, green, contrast) {
  if (!positions.length) return;
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  function stroke(color, linewidth, order) {
    const line = new LineSegments2(geometry, new LineMaterial({
      color, linewidth, clippingPlanes, alphaToCoverage: true, transparent: true, depthWrite: false,
    }));
    line.renderOrder = order;
    group.add(line);
  }
  const edge = !target.whole && target.kind === "edges";
  if (target.hover) {
    stroke(green, 2, 5);
    return;
  }
  const width = edge ? 4 : target.whole ? 1.75 : 2.5;
  stroke(contrast, width + 1.5, edge ? 7 : 5);
  stroke(green, width, edge ? 8 : 6);
}

export function addHighlights(group, preview, targets, { surface, clipping, wire, transparent, dark }, green) {
  const contrast = dark ? 0x092819 : 0xeafff2;
  for (const target of targets) {
    if (target.kind === "edges") {
      const positions = selectedElements(preview.edgeIndices, preview.edges, 6, target);
      outline(group, positions, clipping, target, green, contrast);
      continue;
    }
    const indices = selectedElements(preview.faceIndices, preview.indices, 3, target);
    if (!indices.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", surface.geometry.getAttribute("position"));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    const opacity = target.hover ? 0.24 : target.whole ? 0.48 : 0.68;
    const material = new THREE.MeshBasicMaterial({
      color: green, transparent: true, opacity: opacity * (wire ? 0.25 : transparent ? 0.55 : 1),
      side: THREE.DoubleSide, depthWrite: false, clippingPlanes: clipping,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const fill = new THREE.Mesh(geometry, material);
    fill.renderOrder = 4;
    group.add(fill);
    if (target.hover || target.whole) continue;
    const boundary = new THREE.EdgesGeometry(geometry, 180);
    outline(group, boundary.getAttribute("position").array, clipping, target, green, contrast);
    boundary.dispose();
  }
}

export function clearHighlights(group) {
  const geometries = new Set();
  for (const item of group.children) {
    geometries.add(item.geometry);
    item.material.dispose();
  }
  for (const geometry of geometries) {
    if (!geometry.isLineSegmentsGeometry) geometry.deleteAttribute("position");
    geometry.dispose();
  }
  group.clear();
}
