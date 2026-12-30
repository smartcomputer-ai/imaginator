#!/usr/bin/env python3
"""imx — "code mode" driver for Imaginator.

A tiny client over the self-describing HTTP API so whole workflows run as one
script: build grids programmatically, wait for them to settle, download
outputs, and post-process — without round-tripping every step through chat.

    from imx import Imx
    im = Imx()
    im.call("models.list")
"""
import itertools, json, os, sys, time, urllib.request, pathlib

BASE = os.environ.get("IMAGINATOR_URL", "http://localhost:8080")
TOKEN = os.environ["DESIGN_AUTH_PASSWORD"]


class Imx:
    def call(self, cmd, **body):
        req = urllib.request.Request(
            f"{BASE}/api/{cmd}", data=json.dumps(body).encode(), method="POST",
            headers={"Authorization": f"Bearer {TOKEN}", "content-type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=150) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"{cmd}: {e.code} {e.read().decode()[:500]}") from None

    def settle(self, slug, cursor, log=True):
        """Loop collections.wait until the grid is settled; return final progress."""
        while True:
            w = self.call("collections.wait", collection=slug, cursor=cursor, timeoutMs=60000)
            cursor = w["cursor"]
            st = w["progress"]["state"]
            if log:
                print(f"  [{slug}] {st} inFlight={w['inFlight']} queued={w['queued']}", file=sys.stderr)
            if st == "settled" and not w["inFlight"] and not w["queued"]:
                return w

    def download(self, asset_id, path):
        req = urllib.request.Request(f"{BASE}/assets/{asset_id}",
                                     headers={"Authorization": f"Bearer {TOKEN}"})
        with urllib.request.urlopen(req) as r:
            pathlib.Path(path).write_bytes(r.read())
        return path

    def harvest(self, slug, outdir):
        """Download every current output; return [(cell, path, cost)]."""
        out = pathlib.Path(outdir); out.mkdir(parents=True, exist_ok=True)
        col = self.call("collections.get", collection=slug)
        res = []
        for c in col["cells"]:
            for i, a in enumerate(c.get("outputs", [])):
                p = out / f"{c['row']}-{c['column']}-{i}.png"
                self.download(a, p)
                res.append((c["address"], str(p), c.get("cost") or 0.0))
        return col, res


def matrix(template, **axes):
    """Cartesian prompt expansion: matrix('{a} in {b}', a=[..], b=[..])."""
    keys = list(axes)
    for combo in itertools.product(*axes.values()):
        vals = dict(zip(keys, combo))
        yield template.format(**vals), vals
