// ============================================================
// CAMELIAS FC — Player models (placeholder, replaced in phase 3)
// ------------------------------------------------------------
// Humans.build(info) returns { group, update(state, dt) }.
// info  = roster entry (team, charId, name...)
// state = snapshot entry (x, y, z, facing, anim...)
// ============================================================
const Humans = (function () {
  'use strict';

  function build(info) {
    const group = new THREE.Group();
    const shirt = info.team === 0 ? 0x1f5cff : 0xd42a1e;
    const ch = Shared.Engine.charById(info.charId);
    const skin = ch ? parseInt(ch.skinColor.slice(1), 16) : 0xd4956a;

    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 1.0, 10), new THREE.MeshStandardMaterial({ color: shirt }));
    body.position.y = 1.05;
    body.castShadow = true;
    group.add(body);
    const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.12, 0.6, 8), new THREE.MeshStandardMaterial({ color: 0x222222 }));
    legs.position.y = 0.3;
    legs.castShadow = true;
    group.add(legs);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), new THREE.MeshStandardMaterial({ color: skin }));
    head.position.y = 1.68;
    head.castShadow = true;
    group.add(head);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 4), new THREE.MeshStandardMaterial({ color: skin }));
    nose.position.set(0, 1.68, 0.13);
    group.add(nose);

    function update(s) {
      group.position.set(s.x, s.y, s.z);
      group.rotation.y = s.facing;
      const run = Math.hypot(s.vx, s.vz);
      body.rotation.x = Math.min(0.3, run * 0.03);
      group.visible = s.sentOff <= 0 || true;
    }
    return { group, update };
  }

  return { build };
})();
