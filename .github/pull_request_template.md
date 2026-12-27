## Summary

<!-- Explain the goal, real-world use case, and what you personally tested. You may also note the scope of any AI assistance. -->

## Related Issue & Changes

## Reproduction Steps & Expected Behavior

<!-- Include OS version, Agent version, and Studio version. For hardware changes, note USB vs. Bluetooth and firmware version. -->

## New Plugin (if applicable)

- Plugin ID, runtime (`native` / `external`), and supported platforms
- Implemented capabilities, external dependencies, data accessed, and required permissions
- Confirmed visible in Add Layer after rebuild and cleanly stops when switching away

## Verification Checklist

| Check | Pass / Fail / Untested / N/A | Notes |
| --- | --- | --- |
| Build, Node, and Rust tests | | |
| Real Agent UI & status transitions | | |
| USB and Bluetooth hardware | | |
| Layer switch, focus loss, permission revocation, disconnect & recovery | | |

- [ ] Checked permissions, compatibility, and preservation of existing configs.
- [ ] New behavior is reproducible from docs and covered by tests.
- [ ] Stripped real user data, device IDs, secrets, firmware binaries, and installer artifacts.
- [ ] Confirmed right to contribute these changes under the project's MIT license.
