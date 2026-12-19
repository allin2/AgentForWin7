# Win7 production helper — D-013

The current A9-78 preview lock records `1.4.4-d013-a9-78-office-pdf` with protocol v3 (source `595576b6`). The input lock records the source commit, build kit and helper hashes. ADR-0396 records the preview's verification scope. [Preview input lock](../../release/win7-product-v3/a9-78-pdf-r2-dev-input-lock.json) · [ADR-0396](../../docs/DECISIONS.md#adr-0396-staging-1319c146-内部开发预览限定接受与同字节发布)

## v27 perf source revision (Win10 dual build verified; Win7 validation NOT_PERFORMED)

The `native/helper` source is revision `1.4.5-d013-v27-office-pdf` (protocol v3,
profiles unchanged) with 64 KiB blocking reader threads, bounded 256 KiB
writer backpressure, lock-free post-truncation discard and a single SHA-256 file
handle bound through `CreateProcessW`. The deterministic kit generator
`build-win10-kit-a9-78-office/prepare-pdf-kit.mjs` binds it as revision
`a9-78-office-pdf-r3` and rejects stale sources that still contain `DrainStreaming`
or lack the new Kernel32 API calls. Two independent Win10 D-017 clean builds passed
with byte-identical `helper.exe` (`373,760` bytes, SHA-256
`1a511e595cbcddf8816e42735bd2d770b5a10f8107c1aa355bddb92074d42adf`);
`verify-return.mjs` returned `READY_FOR_INDEPENDENT_RETURN_REVIEW`. The development
input locks `a9-78-pdf-r3-dev-input-lock.json` (`0.3.0-a9.78.dev.4`) and
`a9-80-r3-dev-input-lock.json` (`0.3.0-a9.80.dev.2`) record this return while the r2
locks remain historical. Independent review, Win7 Sp1 x64 validation and the
performance budget remain `NOT_PERFORMED`. See
[`docs/WIN7_CONSTRAINTS.md`](../../docs/WIN7_CONSTRAINTS.md) §10 for the API registration.

## Historical v26 managed and v25 records

> **Alpha.8 version and hash record (2026-11-17, H-P2-17).** Alpha.8 shipped D-013 v26 managed
> (`1.4.1-d013-v26-managed`, protocol v3). Hashes recorded for that published helper, from
> `release/win7-product-v3/a9-alpha8-input-lock.json`:
>
> | Item | Value |
> |---|---|
> | Return ZIP | `WIN7_D013_V26_HELPER_ARTIFACTS_20261003-060935.zip` |
> | Return ZIP SHA-256 | `251674103e519b4e642c46b38d2b8af29929732a209613cfc5d3721daba47a40` |
> | `output/helper.exe` SHA-256 | `2036bf697f16db523c297d150661b43be76458eb718ca24781ebed98ab51e4b7` |
> | Lock `source_commit` | `10114503a1e79706131ea4a11a5b96bd2958807a` |
>
> Older identities stay historical and must not be reused for the current helper: v21 (validated
> helper `98964fc5…168ce5`, see `SOURCE_PROVENANCE.json`), v24 (`7f86dac8…0d1c134`) and v25 (no
> release hash). `SOURCE_PROVENANCE.json` records the v21 migration.

The historical D-013 v25 revision retains the protocol v1
low-risk profile for compatibility and adds protocol v2 profile
`a9-trusted-shell-current-user-v1` for A9 TrustedShell. The v25 profile is
not a sandbox: it runs with the current ordinary Windows user's Primary Token.

Runtime profile: MSVC v142 / Windows SDK 10.0.19041 / x64 / static CRT, targeting Win7 SP1
build 7601. The process accepts exactly one versioned JSON execution request per process through
stdin and accepts only a request-bound cooperative cancel control. Protocol v2
emits `execution_started` only after Job assignment, detached stdin, capture
readiness and child token verification, then one `execution_result`. Child
stdin is always `NUL`; output is bounded and whole-tree cleanup uses a Job.

Protocol v1 remains restricted/Low Integrity and preserves its ACL rollback
contract. Protocol v2 never creates a restricted token, lowers integrity or
modifies the working directory ACL. `deadlineMode=none` has no artificial
total or idle deadline. Environment overlays inherit the current environment,
reject secret-shaped and Electron/Node/TLS control variables, and never return
environment values through the protocol.

When the Electron host has inherited a Job on Win7, the helper never attempts
to nest another Job. It proceeds only when the current Job advertises explicit
or silent breakaway, proves the suspended restricted child is outside every
Job, and then proves assignment to its own KILL_ON_JOB_CLOSE Job. Any missing
flag, failed probe, failed breakaway, or failed reassignment remains fail-closed.

The A9 product binds the configured Shell canonical path and SHA-256 before
invocation; v25 independently re-resolves the path, recalculates SHA-256, and
checks the automatic CMD/PowerShell or user-configured explicit-Shell contract.
The historical v1 System32 allow-list remains unchanged.

No prebuilt binary is committed here. Release binaries must be produced with
the locked D-017 toolchain, assigned a new v25 release/input-lock hash, pass two
clean deterministic builds, and then pass WIN7-20. Existing v24 hashes and
WIN7-19 evidence remain historical and must not be rewritten.


## A9-30 v26 source implementation (2026-10-01)

The current source additionally declares protocol v3 / D-013 v26 and profile
`a9-trusted-shell-current-user-v2`. Frozen v24/v25 kits, hashes and candidate
contracts remain historical. v3 sends UTF-8 JSON Lines with request-bound
`execution_started`, byte-preserving Base64 output frames, truncation notices,
and a structured terminal without repeating output. Stream encodings are frozen
in the trusted request. Runner decodes and redacts before logging or publication.

The writer has a 256 KiB queue and 32 KiB frame bound. Each raw output frame is
at most 16 KiB; each stream publishes at most 1 MiB and 4,096 chunks while pipes
continue draining. A Win32-only writer thread keeps synchronous output writes
away from cancellation polling. Writer shutdown waits 5 seconds, attempts
`CancelSynchronousIo`, then waits another 5 seconds; an unjoinable writer causes
fail-closed process exit, without claiming cleanup proof. The new API registration
is in `docs/WIN7_CONSTRAINTS.md` §10.

macOS platform-neutral logic tests do not compile or execute this Win32 writer.
No v26 Windows binary, input lock or candidate is available yet. Approved clean
source, v26 build/return kit, D-017 environment verification, independent safety
review, two authorized clean builds, PE/API/CRT checks and input-lock recording
must precede assembly. Real Electron and Win7 execution are NOT_PERFORMED.

## A9-31 managed revision (local implementation)

`1.4.1-d013-v26-managed` adds request-bound v3 `release` control and
`execution_released`. Only this helper's existing Job is queried and changed:
clear KILL_ON_JOB_CLOSE, verify every other limit flag, close owned capture/process/
Job handles, then send the receipt. Failure or a lost receipt is not proof of
release. The nonblocking control loop keeps cancel responsive to partial lines.

The six templates in `build-win10-kit-v26-managed` require a separately approved
clean source commit and kit. Source extraction, managed lifecycle smoke, two
independent builds, imports/static CRT and return review precede a new managed
input lock. No managed Windows binary/lock or physical PASS is available yet.
Old v25 and A9-30 v26 source kits and evidence stay immutable.
