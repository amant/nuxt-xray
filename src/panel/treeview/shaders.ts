export const nodeVertex = /* glsl */ `
  attribute vec3 tint;
  attribute float hub;
  uniform float diameter;
  uniform float pixelRatio;
  uniform float selectedNode;
  uniform float hoveredNode;
  varying vec3 color;
  varying float emphasis;
  void main() {
    color = tint;
    emphasis = max(1.0 - step(0.5, abs(float(gl_VertexID) - selectedNode)),
                   0.65 * (1.0 - step(0.5, abs(float(gl_VertexID) - hoveredNode))));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = diameter * pixelRatio * (1.0 + 0.2 * hub + 0.35 * emphasis);
  }
`;

export const nodeFragment = /* glsl */ `
  uniform float glow;
  uniform float diameter;
  varying vec3 color;
  varying float emphasis;
  void main() {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    float aa = max(fwidth(d), 0.025);
    if (diameter <= 6.0 && emphasis == 0.0) {
      gl_FragColor = vec4(color, 0.82 * (1.0 - smoothstep(0.42, 0.92, d)));
      return;
    }
    float ring = 1.0 - smoothstep(0.038, 0.038 + aa, abs(d - 0.39));
    float core = 1.0 - smoothstep(0.34, 0.34 + aa, d);
    float halo = (1.0 - smoothstep(0.3, 0.98, d)) * glow;
    vec3 light = mix(color, vec3(0.86, 0.95, 1.0), ring * (0.38 + 0.38 * emphasis));
    gl_FragColor = vec4(light, max(halo, max(core * (0.4 + 0.45 * emphasis), ring)));
  }
`;

export const edgeVertex = /* glsl */ `
  attribute vec4 endpoints;
  attribute vec3 fromTint;
  attribute vec3 toTint;
  uniform vec2 viewportSize;
  uniform float curveMode;
  uniform float spread;
  uniform float segments;
  varying float across;
  varying vec3 color;

  vec2 radialTangent(vec2 point, vec2 fallback) {
    float radius = length(point);
    return radius > 0.01 ? point / radius : fallback;
  }

  void main() {
    float t = position.x / segments;
    float u = 1.0 - t;
    vec2 a = endpoints.xy;
    vec2 d = endpoints.zw;
    vec2 delta = d - a;
    vec2 b;
    vec2 c;
    if (curveMode == 0.0) {
      vec2 ray = radialTangent(d, vec2(0.0, 1.0));
      float bend = max(1.0, (length(d) - length(a)) * 0.58);
      b = a + radialTangent(a, ray) * bend;
      c = d - ray * bend;
    } else if (curveMode == 1.0) {
      b = vec2(a.x, a.y + delta.y * 0.6);
      c = vec2(d.x, d.y - delta.y * 0.6);
    } else {
      vec2 bend = vec2(-delta.y, delta.x) * 0.19;
      b = a + delta * 0.33 + bend;
      c = a + delta * 0.67 + bend;
    }
    vec2 point = u*u*u*a + 3.0*u*u*t*b + 3.0*u*t*t*c + t*t*t*d;
    vec2 tangent = u*u*(b-a) + 2.0*u*t*(c-b) + t*t*(d-c);
    vec2 normal = vec2(-tangent.y, tangent.x) / max(length(tangent), 0.0001);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(point, 0.0, 1.0);
    gl_Position.xy += position.y * normal * spread * 2.0 / viewportSize;
    across = position.y;
    color = mix(fromTint, toTint, smoothstep(0.05, 0.85, t));
  }
`;

export const edgeFragment = /* glsl */ `
  uniform float spread;
  uniform float strength;
  varying float across;
  varying vec3 color;
  void main() {
    float d = abs(across) * spread;
    float core = 1.0 - smoothstep(0.13, 0.95, d);
    float halo = (1.0 - smoothstep(0.0, spread, d)) * 0.22;
    gl_FragColor = vec4(mix(color, vec3(0.9, 0.96, 1.0), core * 0.16), strength * max(core, halo));
  }
`;
