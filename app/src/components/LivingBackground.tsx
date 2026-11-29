import { useEffect, useRef } from 'react';

const VERT = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`;

const FRAG = `
precision mediump float;
uniform vec2 u_res;
uniform float u_time;
uniform float u_light;
uniform vec3 u_navy;
uniform vec3 u_violet;
uniform vec3 u_cyan;
uniform vec3 u_magenta;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float t = u_time * 0.15;
  float a = sin(uv.x * 2.4 + t) * cos(uv.y * 1.8 - t * 0.7);
  float b = sin(uv.y * 2.1 - t * 0.55 + uv.x);
  float c = cos((uv.x + uv.y) * 1.7 + t * 0.35);
  vec3 col = mix(u_navy, u_violet, smoothstep(-0.4, 0.85, a));
  col = mix(col, u_cyan, smoothstep(0.05, 0.95, b) * 0.42);
  col = mix(col, u_magenta, smoothstep(0.2, 1.0, c) * 0.28);
  float vig = smoothstep(1.15, 0.25, length(uv - vec2(0.5, 0.42)));
  col *= mix(0.72, 1.0, vig);
  col = mix(col, vec3(0.96, 0.97, 1.0), u_light * 0.72);
  gl_FragColor = vec4(col, 1.0);
}
`;

function hex(value: string): [number, number, number] {
  const n = value.replace('#', '');
  return [parseInt(n.slice(0, 2), 16) / 255, parseInt(n.slice(2, 4), 16) / 255, parseInt(n.slice(4, 6), 16) / 255];
}

function reduced(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function themeLight(): boolean {
  return document.documentElement.dataset.theme === 'light';
}

export function LivingBackground() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || reduced()) return;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) {
      canvas.dataset.fallback = '1';
      return;
    }
    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) {
      canvas.dataset.fallback = '1';
      return;
    }
    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      canvas.dataset.fallback = '1';
      return;
    }
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uRes = gl.getUniformLocation(program, 'u_res');
    const uTime = gl.getUniformLocation(program, 'u_time');
    const uLight = gl.getUniformLocation(program, 'u_light');
    const uNavy = gl.getUniformLocation(program, 'u_navy');
    const uViolet = gl.getUniformLocation(program, 'u_violet');
    const uCyan = gl.getUniformLocation(program, 'u_cyan');
    const uMagenta = gl.getUniformLocation(program, 'u_magenta');
    const navy = hex('#070914');
    const violet = hex('#6E4BFF');
    const cyan = hex('#22E0FF');
    const magenta = hex('#FF4FA3');
    gl.uniform3f(uNavy, navy[0], navy[1], navy[2]);
    gl.uniform3f(uViolet, violet[0], violet[1], violet[2]);
    gl.uniform3f(uCyan, cyan[0], cyan[1], cyan[2]);
    gl.uniform3f(uMagenta, magenta[0], magenta[1], magenta[2]);

    let raf = 0;
    let running = true;
    const resize = () => {
      const scale = 0.45;
      const w = Math.max(2, Math.floor(window.innerWidth * scale));
      const h = Math.max(2, Math.floor(window.innerHeight * scale));
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uRes, w, h);
    };
    const frame = (now: number) => {
      if (!running || document.hidden) {
        raf = 0;
        return;
      }
      gl.uniform1f(uTime, now * 0.001);
      gl.uniform1f(uLight, themeLight() ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      raf = requestAnimationFrame(frame);
    };
    const start = () => {
      if (raf || document.hidden || !running) return;
      raf = requestAnimationFrame(frame);
    };
    const onVis = () => {
      if (document.hidden) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      } else start();
    };
    resize();
    start();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVis);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(buffer);
    };
  }, []);

  return <canvas ref={ref} className="living-canvas" aria-hidden="true" />;
}
