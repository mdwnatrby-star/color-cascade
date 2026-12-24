FLUID 60 - 2D fluid feasibility gate
====================================

index.html is the whole demo: no assets, no CDN, no network. Open it in any
browser (or drop it on a static host). Touch-first, works with a mouse.

  Drag on the canvas        draw a barrier the fluid collides with
  Draw / Erase              which mode a drag is in
  Clear                     remove all barriers
  Reset                     respawn the fluid and clear the results panel
  Measure 20 seconds        run a 20 s benchmark and show the results panel

The results panel shows particles, average fps, worst frame, median frame,
frames over 32 ms, average sim ms, average draw ms, broken-particle count, and
a PASS / NEAR / FAIL verdict (PASS needs average fps >= 58 and no frame over
32 ms; NEAR needs average fps >= 50). The panel does not block drawing.

Physics: Clavet-style double density relaxation, two relaxation iterations per
step (one density pass + one symmetric correction pass each) over a
spatial-hash neighbour list, XSPH viscosity, hard wall and barrier collision.
CPU, typed arrays, no allocation in the hot loop.
Rendering: additive point-sprite density field at 1/4 CSS resolution, then a
thresholded metaball composite at 1/2 CSS resolution with density-gradient
normals, diffuse + specular + rim. The canvas is CSS-scaled, so device pixel
ratio does not multiply the cost.

URL parameters (used by the measurement harness):
  n=<count>       particle count (default 2000)
  scale=<f>       composite resolution as a fraction of CSS px (default 0.5)
  denscale=<f>    density field resolution fraction (default 0.25)
  iters=<n>       relaxation iterations per step (default 2)
  catchup=0       exactly one physics step per frame (no accumulator catch-up)
  bench=1&dur=60  run the measurement, show the panel, expose __BENCH__.result
  hud=1           show the small on-screen counter
