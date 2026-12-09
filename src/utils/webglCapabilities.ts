let cachedSoftwareGl: boolean | null = null;
let cachedWebGlAvailable: boolean | null = null;

function probeWebGlCapabilities(): void {
  if (cachedSoftwareGl !== null && cachedWebGlAvailable !== null) return;
  if (typeof document === 'undefined') {
    cachedWebGlAvailable = false;
    cachedSoftwareGl = false;
    return;
  }

  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) {
      cachedWebGlAvailable = false;
      cachedSoftwareGl = true;
      return;
    }

    cachedWebGlAvailable = true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    cachedSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    cachedWebGlAvailable = false;
    cachedSoftwareGl = true;
  }
}

export function isWebGlAvailable(): boolean {
  probeWebGlCapabilities();
  return Boolean(cachedWebGlAvailable);
}

export function isSoftwareWebGl(): boolean {
  probeWebGlCapabilities();
  return Boolean(cachedSoftwareGl);
}

/**
 * Caps WebGL overlay DPR on mobile viewports and software renderers to preserve
 * smooth frame pacing and prevent GPU memory spikes.
 */
export function getSafeOverlayDpr(): number | [number, number] {
  if (isSoftwareWebGl()) return 1;
  if (typeof window !== 'undefined' && window.innerWidth < 768) {
    return [1, 1.25];
  }
  return [1, 1.5];
}
