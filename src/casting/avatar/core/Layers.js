/**
 * Render-layer compatibility for the host mecha renderer.
 *
 * The upstream sandbox used layer 1 for VFX, but the current game camera renders
 * layer 0 only. Keep the namespaced constants so imported materials remain
 * auditable while mapping visible effects onto the host's default layer.
 */
export const LAYER = Object.freeze({
  WORLD: 0,
  VFX: 0,
  DISTORTION: 0,
  CONTACT: 0,
});

export function setLayerRecursive(object, layer) {
  object.traverse((node) => node.layers.set(layer === 1 || layer === 2 || layer === 3 ? 0 : layer));
  return object;
}
