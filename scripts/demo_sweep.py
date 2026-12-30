#!/usr/bin/env python3
"""Demo: programmatic style sweep -> settle -> harvest -> contact sheet -> cost."""
import subprocess, sys, time, os
sys.path.insert(0, os.path.dirname(__file__))
from imx import Imx, matrix

im = Imx()
slug = "codemode-demo"
try: im.call("collections.delete", collection=slug)
except Exception: pass

rows = [{"prompt": p, "notes": f"{v['style']}"} for p, v in matrix(
    "A small robot lighthouse keeper polishing the lamp at dusk, {style}",
    style=["1970s sci-fi paperback cover", "flat vector illustration, limited palette",
           "claymation still, soft studio light", "ukiyo-e woodblock print"])]

t0 = time.time()
c = im.call("collections.create", slug=slug, title="Code-mode demo sweep",
            defaults={"aspectRatio": "1:1"},
            columns=[{"model": "openrouter/google/gemini-3.1-flash-image", "id": "gemini"},
                     {"model": "openrouter/bytedance-seed/seedream-4.5", "id": "seedream"}],
            rows=rows)
im.settle(slug, c["cursor"])
col, res = im.harvest(slug, f"/tmp/{slug}")
print(f"settled in {time.time()-t0:.1f}s, {len(res)} images, est cost ${sum(r[2] for r in res):.4f}")
for addr, p, cost in res: print(f"  {addr:30s} ${cost:.4f}  {p}")

sheet = f"/tmp/{slug}/sheet.png"
subprocess.run(["bash", "-lc", f"export PATH=$HOME/.local/gfx/bin:$PATH; "
    f"/var/lib/lightspeed-envd/.agents/skills/design-toolbox/contact-sheet.sh -o {sheet} -c 4 -w 320 "
    f"-t 'rows=styles x cols=models' /tmp/{slug}/r*-gemini-0.png /tmp/{slug}/r*-seedream-0.png"], check=True)
print("sheet:", sheet)
