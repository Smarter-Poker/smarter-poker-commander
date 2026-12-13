# Clock Rehearsal Venue Branding

Clock Setup now includes the selected room in its read-only preview URL. Rehearsal clocks also resolve their venue from the authoritative tournament response, so older preview links without a venue query load the same public room logo and name.

The rehearsal branch previously populated the clock snapshot without updating its venue state. This left the shared branding hook without a room and displayed Club Commander instead of the venue. No cached staff logo, private settings, clock writes or tenant configuration changes are used.

Regression coverage checks both level and break preview URLs, loaded venue identity, legacy deep links, and absence of live clock or heartbeat writes. The existing public branding URL/privacy and stale-room tests remain unchanged.
