# TrustForge Mail server

This is an independent open source fork of [Stalwart 1.3.0](https://github.com/stalwartlabs/stalwart/tree/0457bd744). Changes on 2026-12-17 remove the enterprise build option, SEL-only code and SCIM crates. The server uses the OSS storage format. Multi-tenancy, enterprise telemetry and other SEL-only functions are unavailable.

## Build and run

Use a recent stable Rust toolchain, a C/C++ toolchain, CMake, pkg-config and libclang. Build the companion WebUI first with Node.js 24, npm, Bash and zip. From a checkout with the two source directories side by side, run the following in Bash.

```bash
(cd webui && bash build.sh)
export TRUSTFORGE_WEBUI_PATH="$PWD/webui/.ignore/webui.zip"
cd stalwart
cargo build --locked --release -p stalwart
mkdir -p ../trustforge-data
./target/release/stalwart --config "$PWD/../trustforge-data/config.json"
```

Use a new configuration and empty data directory for the first start. Follow the bootstrap instructions printed by the server. **A database created with the upstream AGPL/SEL build cannot be opened directly.** Back up existing data and test migration separately.

The initial Application record stores a local file URL for /admin and /account. The fallback path is ../webui/.ignore/webui.zip relative to the server working directory. For containers, mount the ZIP read-only at /usr/local/share/trustforge/webui.zip. Keep the file readable by the server. Existing Application records keep their configured URL. Update them explicitly when changing paths. External spam rules and IP data still use their configured sources.

The optional install.sh script expects TRUSTFORGE_RELEASE_URL to point at your own HTTPS release directory containing the platform archives and SHA-256 files. Building from source requires no release server.

## Development

Run cargo check --locked -p stalwart before submitting changes. Keep upstream notices and check new files and snippets for their license. The upstream [contribution guide](CONTRIBUTING.md) and [security policy](SECURITY.md) describe Stalwart Labs processes. They do not designate a maintainer for this fork.

## Funding

Part of the development of this project was funded through:

- [NGI0 Entrust Fund](https://nlnet.nl/entrust), a fund established by [NLnet](https://nlnet.nl/) with financial support from the European Commission's [Next Generation Internet](https://ngi.eu/) programme, under the aegis of DG Communications Networks, Content and Technology under grant agreement No 101069594.
- [NGI Zero Core](https://nlnet.nl/NGI0/), a fund established by [NLnet](https://nlnet.nl/) with financial support from the European Commission's programme, under the aegis of DG Communications Networks, Content and Technology under grant agreement No 101092990.

## License and provenance

TrustForge Mail distributes this modified source under [AGPL-3.0-only](LICENSES/AGPL-3.0-only.txt). Files with separate permissive notices retain those terms. Original copyright notices and dual-license headers identify upstream provenance. For those files this distribution uses the AGPL option. The SEL text is retained for reference to those notices. SEL-only files and marked SEL snippets have been removed.

When deploying a modified network service, provide users a prominent way to obtain the matching source, including build scripts. For releases, export the current source tree without upstream Git history. Review dependency licenses, trademarks and deployment-specific changes before publishing.

## Copyright

Copyright (C) 2020, Stalwart Labs LLC
