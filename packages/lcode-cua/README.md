# @lcode/lcode-cua

LCode Computer Use runtime package. The public runtime sends the repository's
14-method Computer Use contract through a newline-JSON broker to an independent
Helper process. The broker authenticates mutations with the Host capability and
generation; missing credentials, invalid responses, unavailable native support,
and denied permissions keep the existing fail-closed result shape.

The Helper uses `@crowecawcaw/xa11y` for real UIA/AX/AT-SPI application trees,
window screenshots, semantic actions, and raw input simulation. Screenshots are
emitted as official CUA frame triples (raster + frame reference + integrity
`_meta`), with the captured application/window binding carried in the frame
reference so later coordinate actions cannot silently retarget after focus
changes. The product runtime never executes native accessibility or input
drivers inside `node_repl` or the Desktop Host process.

After building the native desktop distribution, set `LCODE_CUA_PACKAGED_NODE_REPL_E2E=1`
and run `pnpm --dir packages/lcode-cua e2e:packaged-node-repl`. Match the build's
`LCODE_ENV` and `LCODE_PREVIEW_IDENTITY`. The release matrix checks the packaged
CLI, official node_repl and authenticated Helper on Windows, macOS and Linux.
The default probe stops only its own test session. On an isolated desktop with
the required grants, also set `LCODE_CUA_PACKAGED_UI_E2E=1` to observe a new test
window, set and read back Chinese text, and check its screenshot. The same
optional variable in the build repository enables this interactive CI step.

See `specs/computer-use-open-replacement.md` for the action surface, the
wire contracts, permission ownership, model compatibility, and packaging
constraints.

macOS distributions may be unsigned. The shared Helper installer defaults to
`signaturePolicy: "optional"`; bundle identity, executable architecture and runtime
resource integrity are still checked. Set `signaturePolicy: "required"` to require
code signature, TeamIdentifier and Gatekeeper verification. Main and Host use the
same installer policy. Unsigned execution does not imply verified signing identity.
The macOS SEA build adds an offline ad-hoc executable seal after injection, as
required for local execution; it uses no developer certificate or notarization.

License: Apache-2.0.
