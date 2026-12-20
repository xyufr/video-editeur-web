// GLSL ES 3.0 shaders for the compositor. One draw per layer covers the layer's cell; the fragment shader maps
// each canvas pixel back into the source picture (inverse of crop → fit → free transform), then applies the
// colour pipeline in the native order (CIColorControls → LUT → erase regions → opacity).
export const VERTEX = /* glsl */ `#version 300 es
in vec2 aPos;           // 0..1 quad
uniform vec4 uRect;     // x, y, w, h in canvas pixels (top-left origin)
uniform vec2 uCanvas;
void main() {
  vec2 p = uRect.xy + aPos * uRect.zw;
  vec2 clip = vec2(p.x / uCanvas.x * 2.0 - 1.0, 1.0 - p.y / uCanvas.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

export const MAX_ERASE = 4;

export const LAYER_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 outColor;
uniform sampler2D uTex;
uniform sampler3D uLut;
uniform vec2 uCanvas;
uniform vec4 uCell;          // cell in canvas px
uniform vec4 uPicture;       // fitted picture rect (before free transform), canvas px
uniform vec4 uCrop;          // left, top, right, bottom fractions of the rotated frame
uniform int uRotation;       // 0, 90, 180, 270 (clockwise, display rotation)
uniform vec2 uOffset;        // free transform translation, px
uniform float uScale;
uniform float uAngle;        // radians, clockwise
uniform vec2 uFlip;          // -1 or 1
uniform float uOutsideAlpha; // 1 = black bars (native), 0 = transparent outside the picture
// colour
uniform vec3 uBCS;           // brightness, contrast, saturation
uniform vec4 uExposure;      // exposure (stops), gamma, temperature, tint
uniform vec4 uTone;          // highlights, shadows, grayscale, sepia
uniform vec3 uDetail;        // blur (fraction of height), sharpen, vignette
uniform float uLutMix;       // 0 = no LUT
uniform float uLutSize;
uniform int uHasGrade;       // 0 = identity grade fast-path
uniform float uAlpha;
uniform int uTransition;     // 0 none, 1 dissolve, 2 fadeBlack, 3 fadeWhite, 4 slide, 5 zoom
uniform float uProgress;
// erase regions
uniform int uEraseCount;
uniform vec4 uErase[${MAX_ERASE}];       // canvas px rect
uniform vec4 uEraseColor[${MAX_ERASE}];  // rgb + a (a = 0: sample automatically)
uniform int uEraseMode[${MAX_ERASE}];    // 0 smart, 1 patch, 2 solid, 3 blur, 4 pixelate

vec2 pictureUV(vec2 P, out bool inside) {
  vec2 center = uPicture.xy + uPicture.zw * 0.5 + uOffset;
  vec2 d = P - center;
  float c = cos(-uAngle), s = sin(-uAngle);
  d = vec2(c * d.x - s * d.y, s * d.x + c * d.y) / max(uScale, 1e-4);
  d *= uFlip;
  vec2 uv = d / uPicture.zw + 0.5;
  inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)));
  uv = clamp(uv, 0.0, 1.0);
  // crop (in the rotated, displayed frame)
  uv = vec2(uCrop.x + uv.x * (1.0 - uCrop.x - uCrop.z), uCrop.y + uv.y * (1.0 - uCrop.y - uCrop.w));
  // displayed frame -> stored frame (undo display rotation)
  if (uRotation == 90) uv = vec2(uv.y, 1.0 - uv.x);
  else if (uRotation == 180) uv = vec2(1.0 - uv.x, 1.0 - uv.y);
  else if (uRotation == 270) uv = vec2(1.0 - uv.y, uv.x);
  return uv;
}

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 grade(vec3 c, vec2 P) {
  if (uHasGrade == 0) return c;
  // CIColorControls: saturation, brightness, contrast
  float l = dot(c, vec3(0.2125, 0.7154, 0.0721));
  c = mix(vec3(l), c, uBCS.z);
  c += uBCS.x;
  c = (c - 0.5) * uBCS.y + 0.5;
  // web extensions
  c *= exp2(uExposure.x);
  c = pow(max(c, 0.0), vec3(1.0 / max(uExposure.y, 0.05)));
  c += vec3(uExposure.z * 0.08, -uExposure.w * 0.06, -uExposure.z * 0.08);
  c.rb += uExposure.w * 0.03;
  float y = luma(clamp(c, 0.0, 1.0));
  c += uTone.x * 0.35 * smoothstep(0.45, 1.0, y) + uTone.y * 0.35 * (1.0 - smoothstep(0.0, 0.55, y));
  c = mix(c, vec3(luma(c)), uTone.z);
  vec3 sep = vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131)));
  c = mix(c, sep, uTone.w);
  c = clamp(c, 0.0, 1.0);
  if (uLutMix > 0.0) {
    vec3 coord = c * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize;
    c = mix(c, texture(uLut, coord).rgb, uLutMix);
  }
  if (uDetail.z > 0.0) {
    vec2 q = (P - (uCell.xy + uCell.zw * 0.5)) / (uCell.zw * 0.5);
    float v = smoothstep(0.55, 1.45, length(q));
    c *= 1.0 - uDetail.z * 0.85 * v;
  }
  return c;
}

vec4 layerAt(vec2 P) {
  bool inside;
  vec2 uv = pictureUV(P, inside);
  if (!inside) return vec4(0.0, 0.0, 0.0, uOutsideAlpha);
  vec3 c = texture(uTex, uv).rgb;
  return vec4(grade(c, P), 1.0);
}

vec4 detailAt(vec2 P) {
  vec4 c = layerAt(P);
  float blur = uDetail.x * uCanvas.y;
  if (blur >= 0.5) {
    vec4 sum = vec4(0.0); float wsum = 0.0;
    for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) {
      vec2 o = vec2(float(i), float(j)) / 3.0;
      float w = exp(-dot(o, o) * 2.0);
      sum += layerAt(P + o * blur) * w; wsum += w;
    }
    c = sum / wsum;
  }
  if (uDetail.y > 0.0) {
    vec4 n = (layerAt(P + vec2(1.5, 0.0)) + layerAt(P - vec2(1.5, 0.0)) + layerAt(P + vec2(0.0, 1.5)) + layerAt(P - vec2(0.0, 1.5))) * 0.25;
    c.rgb = clamp(c.rgb + (c.rgb - n.rgb) * uDetail.y * 2.5, 0.0, 1.0);
  }
  return c;
}

vec3 patchFill(vec2 P, vec4 b) {
  float l = b.x - 2.0, r = b.x + b.z + 1.0, t = b.y - 2.0, bt = b.y + b.w + 1.0;
  float u = clamp((P.x - b.x) / b.z, 0.0, 1.0), v = clamp((P.y - b.y) / b.w, 0.0, 1.0);
  vec3 H = mix(layerAt(vec2(l, P.y)).rgb, layerAt(vec2(r, P.y)).rgb, u);
  vec3 V = mix(layerAt(vec2(P.x, t)).rgb, layerAt(vec2(P.x, bt)).rgb, v);
  vec3 C = mix(mix(layerAt(vec2(l, t)).rgb, layerAt(vec2(r, t)).rgb, u), mix(layerAt(vec2(l, bt)).rgb, layerAt(vec2(r, bt)).rgb, u), v);
  return clamp(H + V - C, 0.0, 1.0);
}

vec4 erase(vec2 P, vec4 c) {
  for (int i = 0; i < ${MAX_ERASE}; i++) {
    if (i >= uEraseCount) break;
    vec4 b = uErase[i];
    if (P.x < b.x || P.y < b.y || P.x >= b.x + b.z || P.y >= b.y + b.w) continue;
    int mode = uEraseMode[i];
    if (mode == 2) {
      if (uEraseColor[i].a > 0.0) { c.rgb = uEraseColor[i].rgb; continue; }
      vec3 sum = vec3(0.0);
      float inset = min(2.0, b.z / 4.0);
      for (int k = 0; k < 16; k++) {
        float x = b.x + inset + (b.z - 2.0 * inset) * (float(k) + 0.5) / 16.0;
        sum += layerAt(vec2(x, b.y + b.w - min(1.0, b.w / 8.0) - 1.0)).rgb;
      }
      c.rgb = sum / 16.0;
    } else if (mode == 3) {
      float radius = max(4.0, min(b.z, b.w) * 0.35);
      vec3 sum = vec3(0.0);
      for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) sum += layerAt(P + vec2(float(x), float(y)) * radius / 3.0).rgb;
      c.rgb = sum / 49.0;
    } else if (mode == 4) {
      float block = max(6.0, min(b.z, b.w) / 6.0);
      vec2 cell = b.xy + (floor((P - b.xy) / block) + 0.5) * block;
      c.rgb = layerAt(min(cell, b.xy + b.zw - 1.0)).rgb;
    } else {
      vec3 bg = patchFill(P, b);
      if (mode == 1) { c.rgb = bg; continue; }
      float level = clamp(dot(abs(c.rgb - bg), vec3(0.3, 0.59, 0.11)) * 7.0 - 0.55, 0.0, 1.0);
      // Widen the stroke mask a little so outlines and shadows are covered too.
      float r = max(1.5, min(b.z, b.w) * 0.05);
      for (int k = 0; k < 4; k++) {
        vec2 o = vec2(k == 0 ? r : (k == 1 ? -r : 0.0), k == 2 ? r : (k == 3 ? -r : 0.0));
        vec2 q = clamp(P + o, b.xy, b.xy + b.zw - 1.0);
        level = max(level, clamp(dot(abs(layerAt(q).rgb - patchFill(q, b)), vec3(0.3, 0.59, 0.11)) * 7.0 - 0.55, 0.0, 1.0));
      }
      c.rgb = mix(c.rgb, bg, level);
    }
  }
  return c;
}

void main() {
  vec2 P = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  vec4 c = detailAt(P);
  if (uEraseCount > 0) c = erase(P, c);
  float a = c.a * uAlpha;
  if (uTransition == 2 || uTransition == 3) {
    vec3 tone = uTransition == 2 ? vec3(0.0) : vec3(1.0);
    if (uProgress < 0.5) { c.rgb = tone; a = uAlpha * uProgress * 2.0; }
    else c.rgb = mix(tone, c.rgb, uProgress * 2.0 - 1.0);
  }
  outColor = vec4(c.rgb * a, a);
}`;

export const OVERLAY_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uCanvas;
uniform vec4 uRect;
void main() {
  vec2 P = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  vec2 uv = (P - uRect.xy) / uRect.zw;
  outColor = texture(uTex, uv); // premultiplied
}`;
