# Mailnora WebUI

Mailnora WebUI provides the administration and account interfaces for the Mailnora server. Changes on 2026-12-17 remove SEL-only dashboards, live tracing, their routes and trial promotions. Server permissions still control access.

## Development

Use Node.js 24 and npm. Run the following from this directory.

```bash
npm ci
npm run dev
```

The development API defaults to http://localhost:8080. Set VITE_API_BASE_URL in .env.development.local to use a different test server. Keep secrets out of browser builds.

## Production

Run `bash build.sh` with zip installed. This installs locked dependencies, checks TypeScript, builds with Vite and creates .ignore/webui.zip. The ZIP root must contain index.html and mailnora-app.json. Set MAILNORA_WEBUI_PATH to the absolute ZIP path before initializing the server, or mount it read-only at /usr/local/share/mailnora/webui.zip inside the container.

## License and provenance

Mailnora distributes this modified source under [AGPL-3.0-only](LICENSES/AGPL-3.0-only.txt). Files with separate permissive notices retain those terms. Original copyright notices and dual-license headers identify upstream provenance. For those files this distribution uses the AGPL option. The SEL text is retained for reference to those notices. SEL-only files and marked SEL snippets have been removed.

When deploying a modified network service, provide users a prominent way to obtain the matching source, including build scripts. For releases, export the current source tree without upstream Git history. Review dependency licenses, trademarks and deployment-specific changes before publishing.

## Copyright

Upstream source: [Stalwart WebUI 2.3.1](https://github.com/stalwartlabs/webui/tree/82f2907).

Copyright (C) 2024, Stalwart Labs LLC
