import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const NV_EGL = "/usr/share/glvnd/egl_vendor.d/10_nvidia.json";

// Opt-in (PW_GPU=1, never in CI): full chromium on the NVIDIA GPU via ANGLE/EGL. Measured: renders on the RTX but
// uses ~40% MORE CPU than headless-shell software rendering for these light UI specs, so it is not the default.
const gpu = !process.env.CI && process.env.PW_GPU === "1" && existsSync(NV_EGL);
const gpuLaunch = gpu
  ? {
      channel: "chromium" as const,
      args: [
        "--use-gl=angle",
        "--use-angle=gl-egl",
        "--ignore-gpu-blocklist",
        "--enable-gpu-rasterization",
        "--enable-zero-copy",
      ],
      env: {
        ...(process.env as Record<string, string>),
        __NV_PRIME_RENDER_OFFLOAD: "1",
        __GLX_VENDOR_LIBRARY_NAME: "nvidia",
        __EGL_VENDOR_LIBRARY_FILENAMES: NV_EGL,
      },
    }
  : undefined;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : 4, // --workers=N on the CLI overrides
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:1420",
    trace: "on-first-retry",
    ...(gpuLaunch && { channel: gpuLaunch.channel, launchOptions: { args: gpuLaunch.args, env: gpuLaunch.env } }),
  },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 1420",
    url: "http://localhost:1420",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
