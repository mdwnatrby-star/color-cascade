FLUID 60 - 2D fluid feasibility gate
====================================

index.html is the whole demo: no assets, no CDN, no network. Open it in any
browser (or drop it on a static host). Works mouse-first and touch-first.

  Drag on the canvas to draw a barrier the fluid collides with.
  Draw / Erase toggle which mode a drag is in.
  Clear removes all barriers, Reset respawns the fluid.

Physics: Clavet-style double density relaxation (position based, one density
pass + one symmetric correction pass over a spatial-hash neighbour list),
XSPH viscosity, hard wall and barrier collision. CPU, typed arrays, no
allocation in the hot loop.
Rendering: additive point-sprite density field at 1/4 CSS resolution, then a
thresholded metaball composite at 1/2 CSS resolution with density-gradient
normals, diffuse + specular + rim. The canvas is CSS-scaled, so device pixel
ratio does not multiply the cost.

URL parameters (used by the measurement harness):
  n=<count>       particle count (default 2000)
  scale=<f>       composite resolution as a fraction of CSS px (default 0.5)
  denscale=<f>    density field resolution fraction (default 0.25)
  catchup=0       exactly one physics step per frame (no accumulator catch-up)
  bench=1&dur=60  run the measurement and expose window.__BENCH__.result
  hud=1           show the on-screen counter

Measured on Chrome 159 headless, 390x844, CPU throttled 4x (see the report
that shipped with this zip). The environment has no GPU: WebGL ran on a
software rasteriser, so the frame-rate numbers are a software-rasteriser
floor, not a phone GPU.
