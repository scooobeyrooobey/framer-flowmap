(() => {
  const SEL = ".flowmap,[data-flowmap='1']";
  if (!window.ogl) return;

  const {
    Renderer,
    Camera,
    Transform,
    Plane,
    Mesh,
    Program,
    Texture,
    RenderTarget,
    Vec2,
  } = window.ogl;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  // Canvas over the whole site
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9999;";
  document.body.appendChild(canvas);

  const renderer = new Renderer({
    canvas,
    alpha: true,
    antialias: true,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
  });

  const gl = renderer.gl;
  gl.clearColor(0, 0, 0, 0);

  const camera = new Camera(gl, { near: 0.1, far: 10 });
  camera.position.z = 2;

  const scene = new Transform();

  // Flowmap sim (ping-pong)
  const FLOW_RES = 256;
  const rtA = new RenderTarget(gl, { width: FLOW_RES, height: FLOW_RES });
  const rtB = new RenderTarget(gl, { width: FLOW_RES, height: FLOW_RES });
  let flowRead = rtA;
  let flowWrite = rtB;

  const simScene = new Transform();
  const simCam = new Camera(gl, {
    left: -1,
    right: 1,
    top: 1,
    bottom: -1,
    near: 0.1,
    far: 10,
  });
  simCam.position.z = 1;

  const simProgram = new Program(gl, {
    uniforms: {
      tFlow: { value: flowRead.texture },
      uMouse: { value: new Vec2(0.5, 0.5) },
      uVel: { value: new Vec2(0, 0) },
      uDissipation: { value: 0.96 },
      uFalloff: { value: 0.35 },
      uAlpha: { value: 1.0 },
    },
    vertex: `
      attribute vec2 position;
      varying vec2 vUv;
      void main(){
        vUv = position * 0.5 + 0.5;
        gl_Position = vec4(position, 0.0, 1.0);
      }
    `,
    fragment: `
      precision highp float;
      varying vec2 vUv;

      uniform sampler2D tFlow;
      uniform vec2 uMouse;
      uniform vec2 uVel;
      uniform float uDissipation;
      uniform float uFalloff;
      uniform float uAlpha;

      float gaussian(vec2 p, float r){
        return exp(-dot(p,p) / (r*r));
      }

      void main(){
        vec4 base = texture2D(tFlow, vUv);
        base.xy *= uDissipation;

        vec2 d = vUv - uMouse;
        float stamp = gaussian(d, uFalloff) * uAlpha;

        base.xy += uVel * stamp;
        base.xy = clamp(base.xy, vec2(-1.0), vec2(1.0));
        gl_FragColor = base;
      }
    `,
  });

  const simMesh = new Mesh(gl, {
    geometry: new Plane(gl, { width: 2, height: 2 }),
    program: simProgram,
  });
  simMesh.setParent(simScene);

  const items = new Map();

  function getBgUrl(el) {
    const bg = getComputedStyle(el).backgroundImage || "";
    const m = bg.match(/url\(["']?(.*?)["']?\)/i);
    return m && m[1] ? m[1] : null;
  }

  function svgToDataUrl(svgEl) {
    const xml = new XMLSerializer().serializeToString(svgEl);
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  }

  function loadTextureFromUrl(url) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.src = url;

    const tex = new Texture(gl);
    img.onload = () => {
      tex.image = img;
    };
    img.onerror = () => {
      console.log("[flowmap] image load error:", url);
    };
    return tex;
  }

  function getSource(el) {
    const video = el.querySelector("video");
    if (video) return { type: "video", el: video };

    const img = el.querySelector("img");
    if (img && (img.currentSrc || img.src)) return { type: "img", url: img.currentSrc || img.src };

    const svg = el.querySelector("svg");
    if (svg) return { type: "img", url: svgToDataUrl(svg) };

    const bg = getBgUrl(el);
    if (bg) return { type: "img", url: bg };

    return null;
  }

  function createItem(el) {
    const src = getSource(el);
    if (!src) return null;

    const strengthAttr = parseFloat(el.getAttribute("data-flow") || "0.75");
    const strength = clamp(isFinite(strengthAttr) ? strengthAttr : 0.75, 0.05, 2.0);

    const texture =
      src.type === "video"
        ? (() => {
            const t = new Texture(gl, { generateMipmaps: false });
            t.image = src.el;
            return t;
          })()
        : loadTextureFromUrl(src.url);

    const program = new Program(gl, {
      transparent: true,
      uniforms: {
        tMap: { value: texture },
        tFlow: { value: flowRead.texture },
        uStrength: { value: strength },
        uAlpha: { value: 1.0 },
      },
      vertex: `
        attribute vec3 position;
        attribute vec2 uv;
        varying vec2 vUv;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;

        void main(){
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragment: `
        precision highp float;
        varying vec2 vUv;

        uniform sampler2D tMap;
        uniform sampler2D tFlow;
        uniform float uStrength;
        uniform float uAlpha;

        void main(){
          vec2 flow = texture2D(tFlow, vUv).xy;
          vec2 uv = vUv + flow * (0.06 * uStrength);

          vec4 c = texture2D(tMap, uv);

          float rgb = length(flow) * 0.008 * uStrength;
          vec4 cr = texture2D(tMap, uv + vec2(rgb, 0.0));
          vec4 cb = texture2D(tMap, uv - vec2(rgb, 0.0));
          c.rgb = vec3(cr.r, c.g, cb.b);

          c.a *= uAlpha;
          gl_FragColor = c;
        }
      `,
    });

    const mesh = new Mesh(gl, {
      geometry: new Plane(gl, { width: 1, height: 1 }),
      program,
    });
    mesh.setParent(scene);

    return { el, mesh, program, texture, src };
  }

  function syncItemToDom(item) {
    const r = item.el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const x = (r.left + r.width / 2 - vw / 2) / (vw / 2);
    const y = -(r.top + r.height / 2 - vh / 2) / (vh / 2);

    item.mesh.position.x = x;
    item.mesh.position.y = y;

    item.mesh.scale.x = r.width / vw;
    item.mesh.scale.y = r.height / vh;

    const visible = r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < vh;
    item.program.uniforms.uAlpha.value = visible ? 1 : 0;
  }

  function initAll() {
    document.querySelectorAll(SEL).forEach((el) => {
      if (items.has(el)) return;
      const item = createItem(el);
      if (item) items.set(el, item);
      else console.log("[flowmap] no source found for element", el);
    });
  }

  initAll();
  new MutationObserver(initAll).observe(document.documentElement, { childList: true, subtree: true });

  // Mouse
  let mx = 0.5, my = 0.5;
  let pmx = 0.5, pmy = 0.5;

  window.addEventListener(
    "mousemove",
    (e) => {
      mx = e.clientX / Math.max(1, window.innerWidth);
      my = 1 - e.clientY / Math.max(1, window.innerHeight);
    },
    { passive: true }
  );

  // Resize
  function resize() {
    renderer.setSize(window.innerWidth, window.innerHeight);
    camera.perspective({ aspect: gl.canvas.width / gl.canvas.height });
  }
  window.addEventListener("resize", resize);
  resize();

  function tick() {
    const vx = mx - pmx;
    const vy = my - pmy;
    pmx = lerp(pmx, mx, 0.15);
    pmy = lerp(pmy, my, 0.15);

    simProgram.uniforms.tFlow.value = flowRead.texture;
    simProgram.uniforms.uMouse.value.set(mx, my);
    simProgram.uniforms.uVel.value.set(vx, vy);

    renderer.render({ scene: simScene, camera: simCam, target: flowWrite });

    const tmp = flowRead;
    flowRead = flowWrite;
    flowWrite = tmp;

    items.forEach((item) => {
      if (item.src.type === "video") item.texture.needsUpdate = true;
      item.program.uniforms.tFlow.value = flowRead.texture;
      syncItemToDom(item);
    });

    renderer.render({ scene, camera });
    requestAnimationFrame(tick);
  }

  tick();
})();
