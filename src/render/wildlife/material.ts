/**
 * Materials for animals: standard PBR with vertex colors, patched so the vertex shader poses each
 * instance from three vec4s (iPoseA..C) and the rig's bone weights. A depth material with the
 * same patch makes the shadow move with the wings and legs (render-core's rule for vertex motion).
 *
 * Bird pose: A = (wing flap, wing fold, neck bend, head pitch), B = (head yaw, leg tuck, leg pitch,
 * tail pitch), C = (step phase, step amplitude, wingtip flex, neck retract).
 * Mammal pose: A = (gait phase, gait amplitude, head pitch, head yaw), B = (tail lift, spine flex,
 * ears back, sit), C = (leg splay, tail sway, front leg reach, hind leg fold).
 * Positive pitch turns +Z down; positive yaw turns +Z toward +X; positive flap raises a wing.
 */
import { MeshDepthMaterial, MeshStandardMaterial, RGBADepthPacking, type Vector3, type WebGLProgramParametersWithUniforms } from 'three';

export type RigKind = 'bird' | 'mammal' | 'lizard';

const COMMON = /* glsl */ `
attribute vec2 aRig;
attribute vec4 iPoseA;
attribute vec4 iPoseB;
attribute vec4 iPoseC;
uniform vec3 uWlPiv[8];
mat3 wlRx(float a) { float c = cos(a); float s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 wlRy(float a) { float c = cos(a); float s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 wlRz(float a) { float c = cos(a); float s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }
`;

const BIRD = /* glsl */ `
void wlDeform(inout vec3 p, inout vec3 n) {
  int bone = int(aRig.x + 0.5);
  float w = aRig.y;
  if (bone == 1 || bone == 2) {
    // The neck bends forward or back about its base and can retract along its own axis, which
    // is how a pelican or heron flies with its head drawn onto its shoulders.
    vec3 N0 = uWlPiv[0];
    vec3 H0 = uWlPiv[1];
    float rr = 0.72 * iPoseC.w;
    vec3 ax = normalize(H0 - N0);
    vec3 q = bone == 2 ? p - (H0 - N0) * rr : p - ax * dot(p - N0, ax) * rr;
    mat3 R = wlRx(iPoseA.z * (bone == 2 ? 1.0 : w));
    p = N0 + R * (q - N0);
    n = R * n;
    if (bone == 2) {
      vec3 H = N0 + R * ((H0 - N0) * (1.0 - rr));
      mat3 Rh = wlRy(iPoseB.x) * wlRx(iPoseA.w);
      p = H + Rh * (p - H);
      n = Rh * n;
    }
  } else if (bone == 3 || bone == 4) {
    float sg = bone == 3 ? 1.0 : -1.0;
    vec3 q = vec3(p.x * sg, p.y, p.z);
    vec3 m = vec3(n.x * sg, n.y, n.z);
    vec3 S = uWlPiv[2];
    vec3 W = uWlPiv[3];
    float f = iPoseA.y;
    // Folding sweeps the arm back along the body, stands the feathers on edge against the flank,
    // and shortens both segments as the bones fold over each other.
    float spanIn = 1.0 - 0.74 * f;
    float spanOut = 1.0 - 0.45 * f;
    float chord = 1.0 - 0.45 * f;
    mat3 Rin = wlRz(iPoseA.x + 0.3 * f) * wlRy(1.52 * f) * wlRx(-1.5 * smoothstep(0.3, 1.0, f));
    mat3 Ro = wlRz(iPoseC.z) * wlRy(0.55 * sin(3.14159 * f) + 0.06 * f);
    vec3 qi = q;
    qi.x = S.x + (q.x - S.x) * spanIn;
    qi.z = S.z + (q.z - S.z) * chord;
    vec3 pin = S + Rin * (qi - S);
    vec3 qo = q - W;
    qo.x *= spanOut;
    qo.z = (S.z - W.z) + (q.z - S.z) * chord;
    qo = W + Ro * qo;
    qo.x -= (W.x - S.x) * (1.0 - spanIn);
    vec3 pout = S + Rin * (qo - S);
    q = mix(pin, pout, w);
    m = normalize(mix(Rin * m, Rin * (Ro * m), w));
    p = vec3(q.x * sg, q.y, q.z);
    n = vec3(m.x * sg, m.y, m.z);
  } else if (bone == 5) {
    mat3 R = wlRx(iPoseB.w);
    p = uWlPiv[4] + R * (p - uWlPiv[4]);
    n = R * n;
  } else if (bone == 6 || bone == 7) {
    float sg = bone == 6 ? 1.0 : -1.0;
    vec3 Hp = vec3(uWlPiv[5].x * sg, uWlPiv[5].y, uWlPiv[5].z);
    float ph = iPoseC.x + (bone == 6 ? 0.0 : 3.14159);
    float amp = iPoseC.y;
    float tuck = iPoseB.y;
    vec3 d = p - Hp;
    // Tucked legs fold up into the belly feathers; a stepping foot lifts as it swings forward.
    d.y *= 1.0 - 0.5 * tuck;
    d.y += w * amp * max(0.0, -cos(ph)) * uWlPiv[6].x * 0.9;
    mat3 R = wlRx(iPoseB.z + amp * sin(ph) + tuck * 1.5);
    p = Hp + R * d;
    n = R * n;
  }
}
`;

const MAMMAL = /* glsl */ `
void wlDeform(inout vec3 p, inout vec3 n) {
  int bone = int(aRig.x + 0.5);
  float w = aRig.y;
  vec3 Sp = uWlPiv[0];
#ifdef WL_LIZARD
  mat3 Rs = wlRy(iPoseB.y);
#else
  mat3 Rs = wlRx(iPoseB.y);
#endif
  if (bone == 1) {
#ifdef WL_LIZARD
    mat3 R = wlRy(iPoseB.y * (w * 2.0 - 1.0));
#else
    mat3 R = wlRx(iPoseB.y * w);
#endif
    p = Sp + R * (p - Sp);
    n = R * n;
  } else if (bone == 2 || bone == 3) {
    vec3 r = p;
    vec3 rn = n;
    if (bone == 3) {
      float sg = p.x >= 0.0 ? 1.0 : -1.0;
      vec3 E = vec3(uWlPiv[2].x * sg, uWlPiv[2].y, uWlPiv[2].z);
      mat3 Re = wlRx(-iPoseB.z);
      r = E + Re * (p - E);
      rn = Re * n;
    }
    vec3 q = Sp + Rs * (r - Sp);
    vec3 m = Rs * rn;
    vec3 N = Sp + Rs * (uWlPiv[1] - Sp);
    mat3 Rh = wlRy(iPoseA.w) * wlRx(iPoseA.z);
    vec3 qh = N + Rh * (q - N);
    float k = bone == 3 ? 1.0 : w;
    p = mix(q, qh, k);
    n = normalize(mix(m, Rh * m, k));
  } else if (bone == 4) {
    vec3 T = uWlPiv[3];
    mat3 R = wlRy(iPoseC.y * w) * wlRx(iPoseB.x * pow(w, 0.65));
    p = T + R * (p - T);
    n = R * n;
  } else if (bone >= 5) {
    bool front = bone <= 6;
    float sg = (bone == 5 || bone == 7) ? 1.0 : -1.0;
    vec3 P = front ? uWlPiv[4] : uWlPiv[5];
    P.x *= sg;
    float len = front ? uWlPiv[6].x : uWlPiv[6].y;
    float amp = iPoseA.y;
    vec3 d = p - P;
#ifdef WL_LIZARD
    // Diagonal pairs move together; legs sweep fore and aft about the vertical and lift a little.
    float off = (front == (sg > 0.0)) ? 0.0 : 3.14159;
    float ph = iPoseA.x + off;
    mat3 R = wlRz(sg * (iPoseC.x + amp * 0.35 * max(0.0, cos(ph)))) * wlRy(sg * amp * sin(ph) + (front ? iPoseC.z : iPoseC.w) * sg);
    vec3 q = P + R * d;
    vec3 m = R * n;
#else
    // Bounding gait: the front pair lands together, then the hind pair, a beat apart.
    float off = (front ? 0.0 : 3.14159) + (sg > 0.0 ? 0.0 : 0.4);
    float ph = iPoseA.x + off;
    d.y += w * amp * max(0.0, -cos(ph)) * len * 0.45;
    float a = amp * sin(ph) + (front ? iPoseC.z - iPoseB.w * 1.25 : iPoseC.w - iPoseB.w * 0.35);
    mat3 R = wlRz(sg * iPoseC.x) * wlRx(a);
    vec3 q = P + R * d;
    vec3 m = R * n;
#endif
    if (front) {
      q = Sp + Rs * (q - Sp);
      m = Rs * m;
    }
    p = q;
    n = m;
  }
}
`;

function patch(shader: WebGLProgramParametersWithUniforms, kind: RigKind, pivots: { value: Vector3[] }, depth: boolean): void {
  shader.uniforms.uWlPiv = pivots;
  const body = kind === 'bird' ? BIRD : MAMMAL;
  const defs = kind === 'lizard' ? '#define WL_LIZARD\n' : '';
  shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${defs}${COMMON}\n${body}`);
  if (!depth) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float iShade;\nvarying float vWlShade;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWlShade = iShade;');
  }
  if (depth) {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      'vec3 transformed = vec3( position );\nvec3 wlN = vec3( 0.0, 1.0, 0.0 );\nwlDeform( transformed, wlN );',
    );
  } else {
    shader.vertexShader = shader.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3( normal );\nvec3 wlPos = vec3( position );\nwlDeform( wlPos, objectNormal );')
      .replace('#include <begin_vertex>', 'vec3 transformed = wlPos;');
  }
}

export interface AnimalMaterials {
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
  dispose(): void;
}

/** One pair per kind: the pivots differ, the programs are shared by every kind of the same rig. */
export function createAnimalMaterials(kind: RigKind, pivots: Vector3[], roughness: number): AnimalMaterials {
  const piv = { value: pivots };
  const material = new MeshStandardMaterial({ name: `ace-wildlife-${kind}`, vertexColors: true, roughness, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    patch(shader, kind, piv, false);
    // Feathers and fur scatter light; a mirror-like sky reflection at grazing angles looks like plastic.
    // Under the crowns the ground shader darkens and occludes the floor; an animal there gets the same.
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWlShade;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.22 * vWlShade;')
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectSpecular *= 0.35 * (1.0 - 0.6 * vWlShade);\nreflectedLight.indirectDiffuse *= 1.0 - 0.6 * vWlShade;');
  };
  material.customProgramCacheKey = () => `ace-wildlife-${kind}`;
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depth.onBeforeCompile = (shader) => patch(shader, kind, piv, true);
  depth.customProgramCacheKey = () => `ace-wildlife-depth-${kind}`;
  return {
    material,
    depth,
    dispose() {
      material.dispose();
      depth.dispose();
    },
  };
}
