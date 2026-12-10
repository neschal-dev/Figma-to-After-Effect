# Future commercial requirements (recorded only; none are implemented or in scope for Task 1)

This is a personal tool. If it ever becomes a product, these are the areas that will need design, and which current decisions already help or would get in the way.

| Area | What would be needed | Already helpful | Would need change |
|---|---|---|---|
| **Licensing** | Offline-friendly licence keys, trial, seat limits; no mandatory cloud | Companion is a separate process that could own licence checks; local-only design | Nothing built; do not add until a distribution model exists |
| **Updates** | Signed, versioned releases for the panel (ZXP signing), companion, and Figma plugin; migration of stored data | Protocol and IR are versioned with explicit rejection of unknown majors; `clients.json` and transfer folders are self-describing | Companion needs an update mechanism; the plugin would be published through Figma Community review |
| **Diagnostics** | One-click, opt-in support bundle; no silent telemetry | Every build writes `report.json` (strategy used, warnings, AE version, timings); `selfTest()` captures the environment; logs exclude secrets by rule | A "collect diagnostics" command that zips report, logs and self-test with user consent |
| **Compatibility** | A tested matrix of AE versions, Figma versions and OS | Builder records the AE version in each report; capability probes exist | Automated multi-version testing; macOS paths; installer instead of `npm` and a junction |
| **Platform change** | CEP removal (about 2028 to 2029) forces a UXP shell | Panel is thin and Node-free; DOM calls isolated | UXP shell and a port of the ExtendScript builder (see ADR-001) |
| **Distribution of the plugin** | Figma Community publication has rules for network access | None | Local-server access is meant for development (`devAllowedDomains`); a published plugin must satisfy Figma's review of `allowedDomains` and may need a different transport |
| **Legal and attribution** | Third-party notices; respect for other tools' terms | AEUX (Apache 2.0) may be studied and reused with attribution; nothing from Overlord is copied | A notices file; legal review before any sale |
| **Privacy** | Clear statement of what leaves the machine | Nothing leaves the machine; no cloud service exists | A policy if telemetry or licensing ever calls out |
| **Support burden** | Documented error codes and recovery steps | Stable error codes in protocol and builder | User-facing documentation |

Rule for now: do not introduce payments, subscriptions, accounts or hosted services.
