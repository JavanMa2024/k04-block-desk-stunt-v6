import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// This cartridge is an enclosed study. It deliberately exposes only three indoor light moods:
// no rain object, wet-road shader, snow or outdoor horizon exists anywhere in this module.
const MOODS = {
  day: { env: 0.50, sun: 4.15, sunColor: 0xffd9a6, hemi: 0.62, hemiSky: 0xdcecff, hemiGround: 0xb98552, fog: 0xe9d2ae, density: 0.00042, exposure: 0.86, glow: 0.0, bloom: 0.14, threshold: 1.85, radius: 0.32, shaft: 0.055, ray: 0.10, sunDir: [-0.91, 0.27, -0.30], lamp: 0.0, skyTint: 0xffffff, skyDim: 1 },
  sunset: { env: 0.42, sun: 3.55, sunColor: 0xffa85e, hemi: 0.50, hemiSky: 0xf2b58c, hemiGround: 0x8a5a3c, fog: 0xe2a877, density: 0.00058, exposure: 0.90, glow: 0.55, bloom: 0.18, threshold: 1.55, radius: 0.36, shaft: 0.085, ray: 0.16, sunDir: [-0.94, 0.17, -0.29], lamp: 0.22, skyTint: 0xffc38f, skyDim: 0.9 },
  night: { env: 0.27, sun: 0.46, sunColor: 0x8fa9e8, hemi: 0.43, hemiSky: 0x53648f, hemiGround: 0x4a3324, fog: 0x1d2233, density: 0.00062, exposure: 0.90, glow: 1.25, bloom: 0.24, threshold: 1.30, radius: 0.38, shaft: 0.0, ray: 0.0, sunDir: [-0.62, 0.70, -0.36], lamp: 1.0, skyTint: 0x31456f, skyDim: 0.34 },
};
const ORDER = ['day', 'sunset', 'night'];
const C = (hex) => new THREE.Color(hex);

function makeIndoorEnvironment(renderer) {
  const envScene = new THREE.Scene();
  const shell = new THREE.Mesh(new THREE.SphereGeometry(60, 24, 14), new THREE.MeshBasicMaterial({ color: 0x8f7a66, side: THREE.BackSide }));
  envScene.add(shell);
  const panel = (color, intensity, size, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size[0], size[1]), new THREE.MeshBasicMaterial({ color: C(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 0, 0); envScene.add(m);
  };
  panel(0xfff0d2, 9, [26, 20], [-42, 20, -8]);
  panel(0xbcd8ff, 3.2, [22, 16], [-30, 34, 26]);
  panel(0xffc98a, 2.2, [16, 12], [38, 16, 20]);
  panel(0xffffff, 1.3, [44, 10], [0, 52, 0]);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(envScene, 0.035).texture;
  pmrem.dispose(); envScene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  return tex;
}

const NAN_GUARD = {
  uniforms: { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uTexel; varying vec2 vUv;
    bool bad(vec4 v){ return any(isnan(v))||any(isinf(v)); }
    void main(){ vec4 c=texture2D(tDiffuse,vUv); if(bad(c)){ vec3 a=vec3(0.0); float w=0.0;
      for(int i=0;i<4;i++){ vec2 o=i==0?vec2(2.0,0.0):i==1?vec2(-2.0,0.0):i==2?vec2(0.0,2.0):vec2(0.0,-2.0); vec4 n=texture2D(tDiffuse,vUv+o*uTexel); if(!bad(n)){a+=n.rgb;w+=1.0;} }
      c=vec4(w>0.5?a/w:vec3(0.45,0.40,0.34),1.0); }
      c.rgb=clamp(c.rgb,vec3(0.0),vec3(10.0)); c.a=1.0; gl_FragColor=c; }`,
};

const GOD_RAYS = {
  uniforms: { tDiffuse: { value: null }, uSunUv: { value: new THREE.Vector2(0.5, 0.5) }, uRayCol: { value: C(0xffe2b0) }, uRayStrength: { value: 0.1 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uSunUv; uniform vec3 uRayCol; uniform float uRayStrength; varying vec2 vUv;
    void main(){ vec4 base=texture2D(tDiffuse,vUv); float inFrame=smoothstep(-0.12,0.15,uSunUv.x)*smoothstep(1.12,0.85,uSunUv.x)*smoothstep(-0.12,0.15,uSunUv.y)*smoothstep(1.12,0.85,uSunUv.y);
      float str=uRayStrength*inFrame; if(str<0.004){ gl_FragColor=base; return; }
      vec2 delta=(vUv-uSunUv)*(0.36/12.0),tc=vUv; float decay=1.0; vec3 acc=vec3(0.0);
      for(int i=0;i<12;i++){ tc-=delta; if(tc.x<0.002||tc.x>0.998||tc.y<0.002||tc.y>0.998)break; vec3 s=texture2D(tDiffuse,tc).rgb; float lum=dot(s,vec3(0.299,0.587,0.114)); acc+=s*smoothstep(1.05,1.85,lum)*decay; decay*=0.88; }
      acc*=1.0/12.0; float radial=smoothstep(0.85,0.0,length(vUv-uSunUv)); vec4 o=vec4(min(base.rgb+acc*uRayCol*str*radial,vec3(10.0)),1.0);
      if(any(isnan(o))||any(isinf(o)))o=vec4(base.rgb,1.0); gl_FragColor=o; }`,
};

export async function createAtmosphere(sceneOrOpts, rendererArg, cameraArg, worldArg) {
  const opts = sceneOrOpts?.isScene ? { scene: sceneOrOpts, renderer: rendererArg, camera: cameraArg, world: worldArg } : sceneOrOpts;
  const { scene, renderer, camera, world = {} } = opts;
  scene.environment = makeIndoorEnvironment(renderer); scene.background = C(MOODS.day.fog); scene.fog = new THREE.FogExp2(MOODS.day.fog, MOODS.day.density);
  const hemi = new THREE.HemisphereLight(MOODS.day.hemiSky, MOODS.day.hemiGround, MOODS.day.hemi); scene.add(hemi);
  const sun = new THREE.DirectionalLight(MOODS.day.sunColor, MOODS.day.sun * 0.16); scene.add(sun, sun.target);
  // Window key: a shadow-casting spot with a real mullion cookie. It projects a readable 4x3 window grid
  // over the desk, road studs and ruler ticks instead of relying on a uniformly lit directional sun.
  const cookieCanvas = document.createElement('canvas'); cookieCanvas.width = cookieCanvas.height = 512; const cctx = cookieCanvas.getContext('2d');
  cctx.fillStyle = '#fff4dc'; cctx.fillRect(0, 0, 512, 512); cctx.fillStyle = '#000'; cctx.fillRect(0, 0, 512, 20); cctx.fillRect(0, 492, 512, 20); cctx.fillRect(0, 0, 20, 512); cctx.fillRect(492, 0, 20, 512);
  for (const x of [128, 256, 384]) cctx.fillRect(x - 17, 0, 34, 512); for (const y of [171, 341]) cctx.fillRect(0, y - 17, 512, 34);
  const cookie = new THREE.CanvasTexture(cookieCanvas); cookie.colorSpace = THREE.SRGBColorSpace;
  const windowKey = new THREE.SpotLight(MOODS.day.sunColor, 5.2, 0, 0.40, 0.08, 0); windowKey.map = cookie; windowKey.castShadow = true; windowKey.shadow.mapSize.set(2048, 2048); windowKey.shadow.camera.near = 20; windowKey.shadow.camera.far = 520; windowKey.shadow.bias = -0.0004; windowKey.shadow.normalBias = 0.05; windowKey.shadow.radius = 1.6; scene.add(windowKey, windowKey.target);
  // Warm desk-lamp key for the night mood. A shadowless directional fill avoids PointLight cost and shader churn.
  const lamp = new THREE.DirectionalLight(0xffb866, 0); lamp.position.set(120, 150, 90); scene.add(lamp, lamp.target);
  const sunDir = new THREE.Vector3(...MOODS.day.sunDir).normalize(), sunTarget = sunDir.clone(), lampDir = new THREE.Vector3(0.52, 0.72, 0.46).normalize();

  // Invisible world-fixed window gobo: real moving window-grid shadows across studs, ruler ticks and paper.
  const gobo = new THREE.Group(); gobo.name = 'window_shadow_gobo';
  const gm = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
  const bar = (w, h, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 2), gm); m.position.set(x, y, 0); m.castShadow = false; m.frustumCulled = false; gobo.add(m); };
  bar(1200, 170, 0, -330); bar(1200, 150, 0, 330);
  for (const x of [-600, -330, -110, 110, 330, 600]) bar(x === -600 || x === 600 ? 80 : 70, 500, x, 0);
  for (const y of [-245, -82, 82, 245]) bar(1200, 26, 0, y);
  // Dense mullions inside the 184m shadow frustum guarantee readable window cells around the focus.
  for (const x of [-66, -22, 22, 66]) bar(6.5, 190, x, 0);
  for (const y of [-62, -21, 21, 62]) bar(190, 6.5, 0, y);
  gobo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), sunDir); scene.add(gobo);
  const goboBase = sunDir.clone().multiplyScalar(215), goboTangent = new THREE.Vector3().crossVectors(sunDir, new THREE.Vector3(0, 1, 0)).normalize();

  const shaftMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uStrength: { value: 0.055 }, uColor: { value: C(0xffe0b0) } },
    vertexShader: 'varying vec3 vW; varying vec2 vUv; void main(){ vUv=uv; vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
    fragmentShader: 'uniform float uStrength; uniform vec3 uColor; varying vec3 vW; varying vec2 vUv; void main(){ float nearFade=smoothstep(20.0,44.0,length(cameraPosition-vW)); float edge=smoothstep(0.0,0.5,vUv.x)*smoothstep(1.0,0.5,vUv.x)*smoothstep(0.0,0.2,vUv.y)*smoothstep(1.0,0.55,vUv.y); gl_FragColor=vec4(uColor*uStrength*nearFade*edge,1.0); }' });
  const shafts = new THREE.Group(); shafts.name = 'atmo_sun_shafts';
  for (let i = 0; i < 8; i++) { const m = new THREE.Mesh(new THREE.PlaneGeometry(12, 56), shaftMat), a = i / 8 * Math.PI * 2, r = 46 + (i % 3) * 22; m.position.set(Math.cos(a) * r, 20 + (i % 4) * 3, Math.sin(a) * r); m.rotation.set(0.35, a + 0.8, -0.62); m.castShadow = false; m.receiveShadow = false; m.raycast = () => {}; shafts.add(m); }
  scene.add(shafts);

  // Native emissive sub-materials only; baked prop bodies and lamp poles are never lit as lamps.
  const glow = []; scene.traverse((o) => { if (!o.isMesh) return; for (const m of Array.isArray(o.material) ? o.material : [o.material]) { const n = (m?.name || '').toLowerCase(); if (m && !glow.includes(m) && !n.includes('stylizedbaked') && (n.includes('emissive') || /bulb|window|lantern/.test(n))) glow.push(m); } });
  for (const g of glow) g.userData.baseEmissive = g.emissiveIntensity ?? 1;
  const pools = [];
  if (world.lampSpots?.length) {
    const poolMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3, uniforms: { uStrength: { value: 0 } }, vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0); }', fragmentShader: 'uniform float uStrength; varying vec2 vUv; void main(){ float d=length(vUv-0.5)*2.0; float a=smoothstep(1.0,0.0,d); gl_FragColor=vec4(vec3(1.0,0.70,0.32)*a*a*uStrength,1.0); }' });
    const pm = new THREE.InstancedMesh(new THREE.PlaneGeometry(10, 10), poolMat, world.lampSpots.length), d = new THREE.Object3D(); world.lampSpots.forEach((p, i) => { d.position.set(p.x, p.y + 0.05, p.z); d.rotation.set(-Math.PI / 2, 0, 0); d.updateMatrix(); pm.setMatrixAt(i, d.matrix); }); pm.frustumCulled = false; pm.name = 'night_road_light_pools'; scene.add(pm); pools.push(poolMat);
  }

  const nanGuard = new ShaderPass(NAN_GUARD), godRays = new ShaderPass(GOD_RAYS);
  const speedFilterPass = new ShaderPass({ uniforms: { tDiffuse: { value: null }, uBoostFx: { value: 0 }, uBurst: { value: 0 }, uReduce: { value: 0 }, uTintCol: { value: C(0xef4444) }, uAltCol: { value: C(0x3b82f6) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uBoostFx; uniform float uBurst; uniform float uReduce; uniform vec3 uTintCol; uniform vec3 uAltCol; varying vec2 vUv;
      void main(){ vec4 base=texture2D(tDiffuse,vUv); float fx=clamp(uBoostFx+uBurst*0.25,0.0,1.0); if(fx<0.01){ gl_FragColor=base; return; }
        vec2 center=vec2(0.5,0.52),dir=vUv-center; float dist=length(dir),edgeMask=smoothstep(0.24,0.88,dist)*fx; float span=0.095*mix(1.0,0.45,uReduce); vec2 stepUv=dir*(span*edgeMask/10.0); vec3 blurCol=base.rgb; float wSum=1.0;
        for(int i=1;i<=10;i++){ float w=1.0-float(i)*0.065; blurCol+=texture2D(tDiffuse,clamp(vUv-stepUv*float(i),0.002,0.998)).rgb*w; wSum+=w; }
        blurCol/=wSum; vec2 caOff=dir*(0.028*edgeMask*mix(1.0,0.35,uReduce)); float rCh=texture2D(tDiffuse,clamp(vUv+caOff,0.002,0.998)).r,bCh=texture2D(tDiffuse,clamp(vUv-caOff,0.002,0.998)).b;
        vec3 col=mix(blurCol,vec3(rCh,blurCol.g,bCh),clamp(edgeMask*0.62,0.0,0.62)); float sat=dot(col,vec3(0.299,0.587,0.114)); col=mix(vec3(sat),col,1.0+edgeMask*0.22);
        float vig=smoothstep(0.45,0.92,dist)*fx; vec3 edgeCol=mix(uTintCol,uAltCol,0.5+0.5*sin(atan(dir.y,dir.x)*2.0)); col=mix(col,col*0.90+edgeCol*0.10,clamp(vig*0.30,0.0,0.30));
        vec4 o=vec4(clamp(col,vec3(0.0),vec3(12.0)),1.0); if(any(isnan(o))||any(isinf(o)))o=base; gl_FragColor=o; }` });
  const composer = new EffectComposer(renderer); composer.addPass(new RenderPass(scene, camera)); composer.addPass(nanGuard);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1280, 720), 0.14, 0.32, 1.85); composer.addPass(bloom); composer.addPass(godRays); composer.addPass(speedFilterPass); composer.addPass(new OutputPass());

  let mood = 'day', time = 0, target = MOODS.day;
  const live = { env: target.env, sun: target.sun, hemi: target.hemi, density: target.density, exposure: target.exposure, glow: target.glow, bloom: target.bloom, threshold: target.threshold, radius: target.radius, shaft: target.shaft, ray: target.ray, lamp: target.lamp, skyDim: target.skyDim,
    sunColor: C(target.sunColor), hemiSky: C(target.hemiSky), hemiGround: C(target.hemiGround), fog: C(target.fog), skyTint: C(target.skyTint) };
  const windowSky = scene.getObjectByName('window_sky');
  const sunPoint = new THREE.Vector3(), viewPoint = new THREE.Vector3(), camFwd = new THREE.Vector3();
  const setMood = (name) => { if (!MOODS[name]) return mood; mood = name; target = MOODS[name]; sunTarget.set(...target.sunDir).normalize(); return mood; };
  const resize = (w, h, pr) => { composer.setPixelRatio(pr); composer.setSize(w, h); bloom.setSize(w, h); nanGuard.uniforms.uTexel.value.set(1 / Math.max(1, w * pr), 1 / Math.max(1, h * pr)); };
  let speedLevel = 0, speedBurst = 0, reducedMotion = false;
  const setSpeedFx = (level, isNitro = false, burst = 0) => { speedLevel += ((isNitro ? Math.max(0, level) : 0) - speedLevel) * 0.16; speedBurst = Math.max(speedBurst, Math.max(0, burst)); };
  const update = (dt, focus) => {
    time += dt; const a = Math.min(1, dt * 3.5);
    for (const key of ['env', 'sun', 'hemi', 'density', 'exposure', 'glow', 'bloom', 'threshold', 'radius', 'shaft', 'ray', 'lamp', 'skyDim']) live[key] += (target[key] - live[key]) * a;
    live.sunColor.lerp(C(target.sunColor), a); live.hemiSky.lerp(C(target.hemiSky), a); live.hemiGround.lerp(C(target.hemiGround), a); live.fog.lerp(C(target.fog), a); live.skyTint.lerp(C(target.skyTint), a);
    sunDir.lerp(sunTarget, a).normalize(); scene.environmentIntensity = live.env; sun.intensity = live.sun * 0.16; sun.color.copy(live.sunColor); hemi.intensity = live.hemi; hemi.color.copy(live.hemiSky); hemi.groundColor.copy(live.hemiGround);
    scene.fog.color.copy(live.fog); scene.fog.density = live.density; scene.background.copy(live.fog); renderer.toneMappingExposure = live.exposure; bloom.strength = live.bloom; bloom.threshold = live.threshold; bloom.radius = live.radius; shaftMat.uniforms.uStrength.value = live.shaft;
    lamp.intensity = live.lamp * 2.25; lamp.position.copy(focus).addScaledVector(lampDir, 220); lamp.target.position.copy(focus);
    if (windowSky?.material?.uniforms) { windowSky.material.uniforms.uSkyTint.value.copy(live.skyTint); windowSky.material.uniforms.uSkyDim.value = live.skyDim; }
    for (const g of glow) if (g.emissive) g.emissiveIntensity = g.userData.baseEmissive * live.glow;
    for (const p of pools) p.uniforms.uStrength.value = live.lamp * 0.62;
    sun.position.copy(focus).addScaledVector(sunDir, 300); sun.target.position.copy(focus); windowKey.position.copy(focus).addScaledVector(sunDir, 260); windowKey.target.position.copy(focus); windowKey.color.copy(live.sunColor); windowKey.intensity = live.sun * 0.56; gobo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), sunDir); gobo.position.copy(sunDir).multiplyScalar(215).addScaledVector(goboTangent, Math.sin(time * 0.11) * 26);
    // Project the real window sun into screen space; rays only appear while facing the window light.
    sunPoint.copy(camera.position).addScaledVector(sunDir, 900).project(camera); camera.getWorldDirection(camFwd); godRays.uniforms.uSunUv.value.set(sunPoint.x * 0.5 + 0.5, sunPoint.y * 0.5 + 0.5);
    godRays.uniforms.uRayStrength.value = live.ray * THREE.MathUtils.smoothstep(camFwd.dot(sunDir), 0.25, 0.75);
    speedBurst = Math.max(0, speedBurst - dt * 3.2); speedFilterPass.uniforms.uBoostFx.value = speedLevel; speedFilterPass.uniforms.uBurst.value = speedBurst; speedFilterPass.uniforms.uReduce.value = reducedMotion ? 1 : 0;
  };
  return { setMood, cycleMood: () => setMood(ORDER[(ORDER.indexOf(mood) + 1) % ORDER.length]), get mood() { return mood; }, moods: ORDER, update, resize, render: () => composer.render(), setSpeedFx, setReducedMotion: (v) => { reducedMotion = !!v; }, glowCount: glow.length, lookdev: true };
}
