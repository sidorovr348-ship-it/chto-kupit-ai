# Image-to-3D integration for Эй

## What is implemented in this branch

- `POST /image3d` accepts one image (data URL or base64) and returns an STL attachment.
- `GET /image3d/status` reports whether a worker URL is configured without revealing its address or token.
- The same adapter is exposed to the bounded autonomy runtime as task kind `image3d`.
- The client calls the Image to 3D Studio `POST /api/convert` endpoint, downloads the generated binary STL, and uniformly rescales it to exactly 170 mm along the Y axis.
- The preview interface has a dedicated “3D-модель” action; it submits one photo and offers the returned STL as a download.

## Required external worker

The Python Image to 3D Studio worker is a separate service; it is not installed or deployed by this repository change. Configure these variables only in the Preview environment:

- `IMAGE3D_SERVICE_URL`: HTTPS base URL of the worker, or localhost for a same-host private service.
- `IMAGE3D_SERVICE_TOKEN`: bearer token forwarded by Эй. For a remote worker, the reverse proxy in front of Studio MUST validate this token. The upstream Studio app itself does not authenticate requests.
- `IMAGE3D_TIMEOUT_MS`: optional limit, capped at 15 minutes.

The upstream Studio server currently creates its engine with default options (including an 80 mm STL export). Эй therefore downloads the binary STL and rescales all coordinates uniformly to 170 mm before returning it. Only binary STL is accepted by the adapter; unsupported output formats fail closed.

## Important deployment boundary

This branch does not deploy the worker, set Vercel environment variables, modify the VPS, restart services, or change Production. The Vercel Preview function's maximum execution duration has not yet been verified against a full TripoSR CPU/GPU run. A long-running worker or asynchronous job queue may be required if the Preview request is cut off by the platform.

## Preview checks still required

1. Set the worker URL/token in Preview only after the worker is deployed behind an authenticated private endpoint.
2. Call `GET /image3d/status` and confirm `configured: true`.
3. Submit a test photo and verify the returned STL bounds are 170 mm high, then inspect it in a slicer before printing.
