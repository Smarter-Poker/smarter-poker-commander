# Paired TV credential renewal

Paired displays previously stopped authenticating after their 180-day credential expired, even while the existing heartbeat remained active. The registered TV heartbeat now returns a replacement during the final seven days of a still-valid credential. It rechecks the original signature, expiry and current revocation state after updating the existing registered display, and preserves its pairing identity, room, device, kind and room credential version. Staff, table tablets and unbound room kiosks receive no renewal. Expired or revoked credentials and removed displays still require authorized pairing.

The TV heartbeat adopts the replacement in the canonical per-device browser store before its config read. Legacy short-code room storage is migrated without changing pairing flow. Storage replacement and refusal handling compare the credential actually sent, so a delayed response cannot overwrite or erase a fresh pairing. No new timer, grace period, migration or native permission is introduced.

Focused regressions exercise both real heartbeat handlers, current revocation at renewal, expiry/removal/device bindings, short-code compatibility, and the real heartbeat hook with delayed responses. Production and device verification remain release evidence, separate from these source checks.
