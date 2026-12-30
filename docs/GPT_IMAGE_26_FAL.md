# GPT Image 2.6 Sunburst via fal

Imaginator now registers two raster endpoints:

| Imaginator model ID | Purpose |
| --- | --- |
| `fal/fal-ai/gpt-image-2.6-sunburst` | Text-to-image generation; no image inputs |
| `fal/fal-ai/gpt-image-2.6-sunburst/edit` | Editing/style references; 1–16 image inputs |

Both use the existing `FAL_KEY` provider configuration. They do not use or require an OpenAI API key. Existing fal queue submission, durable request handles, polling, cancellation, reference uploads and output ingestion are reused. The models are discoverable through `list_models` and can be used in ordinary Imaginator columns through HTTP, MCP or the existing web app. No Lightspeed application/UI integration was changed.

## Settings

- `background`: `auto` (default), `transparent`, `opaque`.
- `quality`: `auto`, `low`, `medium`, `high` (default), `xhigh`, `max`.
- `reasoning_effort`: `low`, `medium`, `high` (default).
- `output_compression`: optional integer 0–100, only for JPEG or WebP.
- `enable_safety_checker`: true by default.

Common settings: `size`, `aspectRatio`, `outputFormat`. Supported output formats are PNG, JPEG, WebP. Counts: 1–10 outputs. Seeds are not supported. Use PNG or WebP for transparency; JPEG plus a transparent background is rejected locally.

Custom dimensions must be multiples of 16, with maximum edge 3840px, total pixels from 655360 through 8294400, and maximum aspect ratio 3:1. Generation defaults to fal's `landscape_4_3`; editing defaults to `auto` when size/aspect ratio is omitted. For icons, use `size: "1024x1024"` and `outputFormat: "png"` explicitly.

The adapter deliberately does not advertise GIF, SVG, masks or markup overlays. Those require additional asset-store/input support, even though the upstream service offers some of these features.

## Example column

```json
{
  "id": "sunburst-26-fal",
  "model": "fal/fal-ai/gpt-image-2.6-sunburst/edit",
  "settings": {
    "background": "transparent",
    "quality": "high",
    "reasoning_effort": "high"
  },
  "inputs": [
    { "asset": "pwvahd", "role": "reference" },
    { "asset": "2esm2g", "role": "reference" }
  ],
  "count": 1
}
```

The two asset IDs above are the existing bell and shield website references in this environment, not universal/public IDs.

## Pricing

The authenticated fal pricing API reports USD 1 per billing unit for both endpoints. A billing unit is **not** an image, and the image result does not expose the billed unit quantity. Imaginator therefore shows the unit rate but deliberately leaves generation cost unknown rather than inventing a flat per-image estimate. Check actual charges in fal's account usage/billing.

## Verification

- Provider tests cover both new registrations, request mapping, fal authentication, reference uploads, queue handles/results, invalid sizes/formats and unknown-cost behavior.
- `pnpm typecheck` passes.
- The full suite passes when invoked in an isolated test process with `AUTH_ENABLED=false`, so deployment auth does not leak into fixtures expecting an unauthenticated mock server. The explicit authentication tests still run; the live server's authentication remains enabled and unchanged.
- A separate live collection exercises the text-generation and reference-editing endpoints through MCP.

## Primary references

```text
https://fal.ai/models/fal-ai/gpt-image-2.6-sunburst/api
https://fal.ai/models/fal-ai/gpt-image-2.6-sunburst/edit/api
https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/gpt-image-2.6-sunburst
https://api.fal.ai/v1/models/pricing?endpoint_id=fal-ai/gpt-image-2.6-sunburst
```
