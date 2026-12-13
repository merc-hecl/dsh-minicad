import * as THREE from "three";

export const defaultSurfaceColor = 0x8fa3b8;
export const edgeColor = 0x263548;
export const edgeOpacity = 0.46;

export function surfaceGeometry(preview) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(preview.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(preview.indices, 1));
  geometry.setAttribute("normal", new THREE.BufferAttribute(preview.normals, 3));
  return geometry;
}

export function modelSurface(preview, clippingPlanes) {
  return new THREE.Mesh(surfaceGeometry(preview), new THREE.MeshStandardMaterial({
    side: THREE.DoubleSide,
    metalness: 0.145,
    roughness: 0.43,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    ...(clippingPlanes && { clippingPlanes }),
  }));
}

export function addModelLights(scene) {
  const key = new THREE.DirectionalLight(0xfff8ee, 2.05);
  key.position.set(-80, -160, 310);
  const fill = new THREE.DirectionalLight(0xe6f2ff, 1.25);
  fill.position.set(160, 120, 95);
  scene.add(key, key.target, fill, new THREE.HemisphereLight(0xf6faff, 0xc4cee0, 1.64));
  return key;
}

export function addGroundShadow(scene, renderer, key) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  key.castShadow = true;
  const { shadow } = key;
  shadow.autoUpdate = false;
  shadow.mapSize.set(2048, 2048);
  shadow.bias = -0.00015;
  shadow.radius = 4;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ opacity: 0.125, color: 0x42536a, depthWrite: false }));
  floor.receiveShadow = true;
  floor.visible = false;
  scene.add(floor);
  const size = new THREE.Vector3();
  const direction = key.position.clone().normalize();
  function fit(bounds) {
    if (bounds.isEmpty()) return;
    const radius = bounds.getSize(size).length() * 0.8;
    if (!radius) return;
    const center = bounds.getCenter(key.target.position);
    key.position.copy(center).addScaledVector(direction, 2 * radius);
    Object.assign(shadow.camera, { left: -radius, right: radius, top: radius, bottom: -radius,
      near: radius * 0.01, far: radius * 4 });
    shadow.camera.updateProjectionMatrix();
    shadow.normalBias = radius * 0.00075;
    shadow.needsUpdate = true;
    floor.scale.set(5 * radius, 5 * radius, 1);
    floor.position.set(center.x, center.y, bounds.min.z - radius * 0.001);
  }
  return { floor, fit, dispose: () => shadow.dispose() };
}

export function surfaceColorUpdater(mesh, { faceColors, faceIndices, indices, positions }) {
  if (!faceColors.length) return color => mesh.material.color.setHex(color);
  const attribute = new THREE.BufferAttribute(new Float32Array(positions.length), 3);
  mesh.geometry.setAttribute("color", attribute);
  mesh.material.vertexColors = true;
  const rgb = new THREE.Color();
  let lastFallback;
  return fallback => {
    if (fallback === lastFallback) return;
    lastFallback = fallback;
    let lastColor = -1;
    for (let i = 0; i < faceIndices.length; i++) {
      const packed = faceColors[faceIndices[i]];
      const color = packed ? packed - 1 : fallback;
      if (color !== lastColor) {
        rgb.setHex(color);
        lastColor = color;
      }
      for (let corner = 0; corner < 3; corner++)
        attribute.setXYZ(indices[i * 3 + corner], rgb.r, rgb.g, rgb.b);
    }
    attribute.needsUpdate = true;
  };
}
