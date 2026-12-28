import { defineProperties } from "figma:shaders"

export default function Effect() {}

export function setup(device, frame) {
  const vertexSource = `diagnostic(off,derivative_uniformity);
struct VsOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};
@vertex fn vs_main(@location(0) pos: vec2f, @location(1) uv: vec2f) -> VsOut {
  var out: VsOut;
  out.position = vec4f(pos, 0.0, 1.0);
  out.uv = uv;
  return out;
}
`
  // Pass 1: linear light, with clipped highlights pushed back above white.
  const lightSource = `diagnostic(off,derivative_uniformity);
@group(0) @binding(0) var<uniform> light: vec4f;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var source: texture_2d<f32>;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let texel = textureSampleLevel(source, linearSampler, uv, 0.0);
  // Pixels next to transparency can be mixed with the backdrop,
  // so they take their color from a few pixels further inside.
  let reach = 3.0 / vec2f(textureDimensions(source, 0));
  var inward = vec2f(0.0);
  for (var side = 0; side < 8; side++) {
    let angle = f32(side) * 0.78539816;
    let direction = vec2f(cos(angle), sin(angle));
    inward += direction * textureSampleLevel(source, linearSampler, uv + direction * reach, 0.0).a;
  }
  var color = texel;
  if (length(inward) > 0.1) {
    let inner = textureSampleLevel(source, linearSampler, uv + normalize(inward) * reach, 0.0);
    if (inner.a >= texel.a) { color = inner; }
  }
  let straight = color.rgb / max(color.a, 0.0001);
  let linear = pow(max(straight, vec3f(0.0)), vec3f(2.2));
  let luminance = dot(linear, vec3f(0.2126, 0.7152, 0.0722));
  let peak = smoothstep(0.45, 1.0, luminance);
  return vec4f(linear * (1.0 + light.x * peak * peak) * texel.a, texel.a);
}
`
  // Pass 2..n: downsampled levels keep the ray gather free of dot patterns.
  const downsampleSource = `diagnostic(off,derivative_uniformity);
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let texel = 0.5 / vec2f(textureDimensions(source, 0));
  return 0.25 * (
    textureSampleLevel(source, linearSampler, uv + texel * vec2f(-1.0, -1.0), 0.0) +
    textureSampleLevel(source, linearSampler, uv + texel * vec2f( 1.0, -1.0), 0.0) +
    textureSampleLevel(source, linearSampler, uv + texel * vec2f(-1.0,  1.0), 0.0) +
    textureSampleLevel(source, linearSampler, uv + texel * vec2f( 1.0,  1.0), 0.0));
}
`
  // Final pass: trace rays through an aberrated lens pupil.
  const lensSource = `diagnostic(off,derivative_uniformity);
struct Uniforms {
  dims: vec4f,      // width, height, blur radius, pixel scale
  focus: vec4f,     // center px, long radius, short radius
  focusAxis: vec4f, // cos, sin, falloff, focus mode
  swirl: vec4f,     // center px, field radius, swirl
  rays: vec4f,      // linear, cubic, coma, shells
  pupil: vec4f,     // vignetting, rim weight, squeeze, fringe
  extra: vec4f,     // show area, max mip, spread
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var source: texture_2d<f32>;
@group(0) @binding(3) var light: texture_2d<f32>;

fn focusDistance(point: vec2f) -> f32 {
  let delta = point - u.focus.xy;
  let local = vec2f(dot(delta, u.focusAxis.xy), dot(delta, vec2f(-u.focusAxis.y, u.focusAxis.x)));
  return length(local / u.focus.zw);
}
fn blurAmount(point: vec2f) -> f32 {
  if (u.focusAxis.w > 0.5) { return 1.0; }
  return smoothstep(0.0, 1.0, (focusDistance(point) - 1.0) / u.focusAxis.z);
}

const RAY_COUNT = 160;
const RAYS = f32(RAY_COUNT);
// Fewer rays lie further apart, so they read a softer level.
const GAP = sqrt(320.0 / RAYS);

struct Ray {
  landing: vec2f, // where the ray hits, in blur radii: x = outwards, y = around
  weight: f32,
  spacing: f32,   // distance to the neighbouring ray, in blur radii
};
// Reversed front element: a soft ball with a bright core in the middle of the
// frame gives way to a shell towards the edges: tongue, two wings, faint skirt.
fn shellRay(index: i32, open: f32, width: f32) -> Ray {
  let order = f32(index);
  let along = (order + 0.5) / RAYS;
  let part = index % 5;
  if (fract(order * 0.75487767 + 0.5) >= open) {
    // Every fifth ray builds the core; each set runs along its own spiral.
    let isCore = part == 0;
    let theta = f32(select(index - index / 5, index / 5, isCore)) * 2.39996323;
    let circle = vec2f(cos(theta), sin(theta));
    if (isCore) { return Ray(vec2f(0.1, 0.0) + 0.24 * along * circle, 1.3, 0.05); }
    let disc = sqrt(along) * circle;
    return Ray(vec2f(0.2, 0.0) + 0.8 * disc, 1.0 - 0.45 * disc.x, 0.1 / sqrt(max(1.0 - open, 0.1)));
  }
  let across = fract(f32(index / 5) * 0.61803399 + f32(part) * 0.37);
  let reach = 2.0 * across - 1.0;
  let sparse = 1.0 / sqrt(max(open, 0.1));
  // The bright part is small; only the faint skirt spreads over the full blur.
  let size = 0.4;
  if (part == 0) {
    // Tongue: starts at the tip and ends in a round bulb.
    let tongue = vec2f(0.62 * along, 0.17 * reach * sqrt(along * (1.6 - along)));
    return Ray(size * tongue, 2.6 * (1.0 - 0.6 * along), size * 0.055 * sparse);
  }
  if (part < 3) {
    // Wings: steep at the tip, then flaring out like a tent.
    let side = select(-1.0, 1.0, part == 1);
    let wing = vec2f(0.6 * pow(along, 0.85) + 0.14 * along * across, side * 1.05 * along * width);
    return Ray(size * wing, 1.9 * pow(1.0 - along, 1.2), size * (0.025 + 0.06 * along) * sparse);
  }
  let edge = 0.6 * pow(abs(reach), 0.85);
  let skirt = vec2f(mix(edge, 1.25 - 0.45 * reach * reach, along), 1.05 * reach * width);
  return Ray(skirt, 1.1 * (1.0 - 0.85 * along) * (1.0 - 0.6 * abs(reach)), 0.13 * sparse);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let dims = u.dims.xy;
  let point = uv * dims;
  let original = textureSampleLevel(source, linearSampler, uv, 0.0);
  let amount = blurAmount(point);
  let radius = u.dims.z * amount * u.extra.z;

  let fromCenter = point - u.swirl.xy;
  let distanceToCenter = length(fromCenter);
  let outward = fromCenter / max(distanceToCenter, 0.001);
  let around = vec2f(-outward.y, outward.x);
  let field = min(distanceToCenter / u.swirl.z, 1.3);
  let swirl = u.swirl.w;
  let bend = field * swirl;

  let coma = u.rays.z * bend / (1.0 + bend);
  let open = smoothstep(0.16, 0.36, bend);
  // Clipping past this point would leave no light in the corners.
  let clip = min(u.pupil.x * bend, 0.62);
  let squeeze = 1.0 / (1.0 + u.pupil.z * bend * field);
  // Above 100% the swirl also smears the blur around the center.
  let stretch = 1.0 + 0.6 * u.pupil.z * bend * field + 1.6 * u.pupil.z * max(swirl - 1.0, 0.0) * field;

  let spacing = 1.7 * radius / sqrt(RAYS);

  var total = vec4f(0.0);
  var weights = vec4f(0.0);
  for (var index = 0; index < RAY_COUNT; index++) {
    let fraction = (f32(index) + 0.5) / RAYS;
    let pupilRadius = sqrt(fraction);
    let theta = f32(index) * 2.39996323;
    let ray = pupilRadius * vec2f(cos(theta), sin(theta));

    // Aberrations: defocus, spherical, coma.
    var landing = ray * (u.rays.x + u.rays.y * fraction);
    landing += coma * vec2f(3.0 * ray.x * ray.x + ray.y * ray.y, 2.0 * ray.x * ray.y);
    landing *= vec2f(squeeze, stretch);
    var gap = spacing * (abs(u.rays.x + 2.0 * u.rays.y * fraction) + 4.0 * coma * pupilRadius);
    // Bright rims show every ray, so they need a softer level.
    gap *= 1.0 + 0.5 * u.pupil.y;

    // The barrel clips the pupil from both ends: the cat's eye.
    let clipped = max(length(ray + vec2f(clip, 0.0)), length(ray - vec2f(clip, 0.0)));
    var weight = 1.0 - smoothstep(0.96, 1.04, clipped);
    weight = select(weight, 1.0, clip < 0.001);
    weight *= mix(1.0, fraction * fraction, u.pupil.y);

    if (u.rays.w > 0.5) {
      let shell = shellRay(index, open, 0.5 + 0.5 * swirl);
      landing = shell.landing;
      weight = shell.weight * mix(1.0, 0.3 + 1.4 * length(landing), u.pupil.y);
      gap = shell.spacing * radius * GAP;
    }

    var samplePoint = point - radius * (landing.x * outward + landing.y * around);
    if (u.rays.w > 0.5) {
      // Shell wings follow the circle around the center, not a straight line.
      let turn = -landing.y * radius / max(distanceToCenter, radius);
      let curved = u.swirl.xy + (distanceToCenter - landing.x * radius) * (cos(turn) * outward + sin(turn) * around);
      samplePoint = mix(samplePoint, curved, open);
    }
    // Sparse rays read a softer level, dense ones stay crisp.
    let level = clamp(log2(max(gap, 1.0)), 0.0, u.extra.y);

    // Sharp pixels must not smear into the blurred background.
    weight *= mix(1.0, clamp(blurAmount(samplePoint) / max(amount, 0.001), 0.02, 1.0), 1.0 - u.focusAxis.w);

    // Warm core, cold edge: red light lands closer to the center than blue.
    let rim = u.pupil.w * (fraction - 0.5);
    let tint = vec4f(exp(-4.0 * rim), exp(-0.6 * rim), exp(4.0 * rim), 1.0) * weight;
    total += textureSampleLevel(light, linearSampler, samplePoint / dims, level) * tint;
    weights += tint;
  }
  let gathered = total / max(weights, vec4f(0.0001));
  let straight = gathered.rgb / max(gathered.a, 0.0001);
  // Film-like shoulder: bright bokeh keeps its color instead of clipping to white.
  let excess = max(straight - vec3f(0.7), vec3f(0.0));
  let rolled = min(straight, vec3f(0.7)) + 0.3 * excess / (excess + vec3f(0.25));
  let encoded = pow(clamp(rolled, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
  // Figma can pad a layer with empty pixels: solid pixels must stay solid.
  let alpha = max(gathered.a, original.a);
  let blurred = vec4f(encoded * alpha, alpha);
  var color = mix(original, blurred, smoothstep(0.3, 1.5, radius));
  // Keep the layer's own antialiased border.
  let border = min(point, dims - point);
  if (min(border.x, border.y) < 4.0) { color *= min(original.a / max(color.a, 0.0001), 1.0); }

  // Optional guide: solid line = sharp area, dashed line = full blur.
  if (u.extra.x > 0.5 && u.focusAxis.w < 0.5) {
    let line = 1.25 * u.dims.w;
    let distanceValue = focusDistance(point);
    let slope = max(length(vec2f(
      focusDistance(point + vec2f(1.0, 0.0)) - distanceValue,
      focusDistance(point + vec2f(0.0, 1.0)) - distanceValue)), 0.00001);
    let inner = 1.0 - smoothstep(line, line + 1.0, abs(distanceValue - 1.0) / slope);
    let delta = point - u.focus.xy;
    let dash = step(0.5, fract(atan2(delta.y, delta.x) * 60.0 / 6.2831853));
    let outer = dash * (1.0 - smoothstep(line * 0.6, line * 0.6 + 1.0, abs(distanceValue - 1.0 - u.focusAxis.z) / slope));
    let shade = 1.0 - smoothstep(line, line * 3.0, abs(distanceValue - 1.0) / slope);
    color = mix(color, vec4f(0.0, 0.0, 0.0, 1.0), max(shade, outer) * 0.35);
    color = mix(color, vec4f(1.0), max(inner, outer * 0.75));
  }
  return color;
}
`
  frame.state.vertexModule = device.createShaderModule({ code: vertexSource })
  frame.state.lightModule = device.createShaderModule({ code: lightSource })
  frame.state.downsampleModule = device.createShaderModule({ code: downsampleSource })
  frame.state.lensModule = device.createShaderModule({ code: lensSource })
  frame.state.sampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    mipmapFilter: "linear",
    addressModeU: "mirror-repeat",
    addressModeV: "mirror-repeat",
  })
  frame.state.quad = device.createBuffer({
    size: 6 * 4 * 4,
    usage: GPUBufferUsage.VERTEX,
    mappedAtCreation: true,
  })
  new Float32Array(frame.state.quad.getMappedRange()).set([
    -1, -1, 0, 1,  1, -1, 1, 1,  -1, 1, 0, 0,
    -1, 1, 0, 0,   1, -1, 1, 1,   1, 1, 1, 0,
  ])
  frame.state.quad.unmap()
  frame.state.lightUniforms = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  frame.state.lensUniforms = device.createBuffer({
    size: 112,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
}

export function render(device, frame) {
  if (frame.input == null) return
  const state = frame.state
  const params = frame.params
  const width = frame.input.physicalWidth ?? frame.input.width
  const height = frame.input.physicalHeight ?? frame.input.height
  // Figma can render a layer smaller than it is without reporting the scale,
  // so every length is a percentage of the smaller side.
  const percent = Math.min(width, height) / 100

  function createPipeline(fragmentModule, format) {
    return device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module: state.vertexModule,
        entryPoint: "vs_main",
        buffers: [{
          arrayStride: 16,
          attributes: [
            { shaderLocation: 0, format: "float32x2", offset: 0 },
            { shaderLocation: 1, format: "float32x2", offset: 8 },
          ],
        }],
      },
      fragment: { module: fragmentModule, entryPoint: "fs_main", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    })
  }
  if (state.lightPipeline == null) {
    state.lightPipeline = createPipeline(state.lightModule, "rgba16float")
    state.downsamplePipeline = createPipeline(state.downsampleModule, "rgba16float")
  }
  if (state.pipelineFormat !== frame.output.format) {
    state.lensPipeline = createPipeline(state.lensModule, frame.output.format)
    state.pipelineFormat = frame.output.format
  }

  if (state.lightWidth !== width || state.lightHeight !== height) {
    if (state.lightTexture) state.lightTexture.destroy()
    state.levels = Math.min(6, Math.floor(Math.log2(Math.max(width, height))) + 1)
    state.lightTexture = device.createTexture({
      size: [width, height, 1],
      mipLevelCount: state.levels,
      format: "rgba16float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    state.levelViews = []
    for (let level = 0; level < state.levels; level++) {
      state.levelViews.push(state.lightTexture.createView({ baseMipLevel: level, mipLevelCount: 1 }))
    }
    state.lightWidth = width
    state.lightHeight = height
  }

  // linear, cubic, coma, shells, vignetting, rim weight, squeeze, spread
  const lenses = [
    [1.16, -0.16, 0.07, 0, 0.42, 0.25, 0.45, 1],
    [1.5, -0.5, 0, 0, 0.04, 0.9, 0.05, 1.35],
    [1, 0, 0, 1, 0, 0, 0, 2.2],
  ]
  // Layers saved with the removed fourth lens fall back to the shells.
  const lens = lenses[params.lens] ?? lenses[2]
  const focus = params.focus
  const angle = focus.angle * Math.PI / 180
  const longRadius = Math.max(focus.radius * percent, 1)

  device.queue.writeBuffer(state.lightUniforms, 0, new Float32Array([params.highlights * params.highlights * 0.001, 0, 0, 0]))
  device.queue.writeBuffer(state.lensUniforms, 0, new Float32Array([
    width, height, params.blur * percent, percent / 8,
    focus.x / 100 * width, focus.y / 100 * height, longRadius, longRadius * params.oval / 100,
    Math.cos(angle), Math.sin(angle), Math.max(params.falloff / 50, 0.02), params.mode,
    params.center.x / 100 * width, params.center.y / 100 * height, Math.hypot(width, height) / 2, params.swirl / 100,
    lens[0], lens[1], lens[2], lens[3],
    lens[4], Math.min(lens[5] + params.rim / 100, 1), lens[6], params.fringe / 100,
    params.showArea ? 1 : 0, state.levels - 1, lens[7], 0,
  ]))

  const encoder = device.createCommandEncoder()
  function drawPass(pipeline, entries, view) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }))
    pass.setVertexBuffer(0, state.quad)
    pass.draw(6)
    pass.end()
  }
  const inputView = frame.input.createView()
  drawPass(state.lightPipeline, [
    { binding: 0, resource: { buffer: state.lightUniforms } },
    { binding: 1, resource: state.sampler },
    { binding: 2, resource: inputView },
  ], state.levelViews[0])
  for (let level = 1; level < state.levels; level++) {
    drawPass(state.downsamplePipeline, [
      { binding: 0, resource: state.sampler },
      { binding: 1, resource: state.levelViews[level - 1] },
    ], state.levelViews[level])
  }
  drawPass(state.lensPipeline, [
    { binding: 0, resource: { buffer: state.lensUniforms } },
    { binding: 1, resource: state.sampler },
    { binding: 2, resource: inputView },
    { binding: 3, resource: state.lightTexture.createView() },
  ], frame.output.createView())
  device.queue.submit([encoder.finish()])
}

defineProperties(Effect, {
  lens: {
    type: "number", label: "Lens", defaultValue: 0, control: "select",
    options: [
      { value: 0, label: "Swirl (classic)" },
      { value: 1, label: "Bubbles" },
      { value: 2, label: "Shells" },
    ],
  },
  blur: { type: "number", label: "Blur", defaultValue: 5, min: 0, max: 10, step: 0.1, control: "slider", unit: "%" },
  swirl: { type: "number", label: "Swirl", defaultValue: 100, min: 0, max: 250, step: 1, control: "slider", unit: "%" },
  highlights: { type: "number", label: "Highlights", defaultValue: 50, min: 0, max: 100, step: 1, control: "slider", unit: "%" },
  rim: { type: "number", label: "Bubble edge", defaultValue: 0, min: 0, max: 100, step: 1, control: "slider", unit: "%" },
  fringe: { type: "number", label: "Color fringe", defaultValue: 25, min: 0, max: 100, step: 1, control: "slider", unit: "%" },
  mode: {
    type: "number", label: "Sharp area", defaultValue: 0, control: "select",
    options: [
      { value: 0, label: "Oval" },
      { value: 1, label: "None (blur all)" },
    ],
  },
  focus: {
    type: "point-angle-radius", label: "Oval", defaultValue: { x: 50, y: 50, radius: 28, angle: 90 },
    mode: "canvas_and_ui", positionUnit: "%", radiusUnit: "%",
  },
  oval: { type: "number", label: "Oval width", defaultValue: 70, min: 5, max: 300, step: 1, control: "slider", unit: "%" },
  falloff: { type: "number", label: "Falloff", defaultValue: 45, min: 0, max: 100, step: 1, control: "slider", unit: "%" },
  showArea: { type: "boolean", label: "Show area", defaultValue: false },
  center: { type: "point", label: "Swirl center", defaultValue: { x: 50, y: 50 }, mode: "canvas_and_ui", unit: "%" },
})
