# Venue identity on every waiting list and clock

TV headers now place the actual venue logo first, followed immediately by the venue name. Public and staff clock feeds, signed waiting-list settings and no-event clock standby expose only the same room's public logo. Saved event artwork cannot replace venue identity. A room's custom logo is the fallback; missing or broken images become an accessible club mark with the name retained.

Clock setup and saved-theme previews use the same venue identity. The old preset logo input is replaced with the shared venue identity preview. Existing settings events refresh branding; request cancellation and venue-ID checks prevent prior-room responses from appearing after a switch. No new polling or staff-settings expansion is introduced.

Regression coverage includes safe image locations, public/staff/signed-device projection privacy, mismatched rooms, delayed responses, settings invalidation, image load failure and actual Chromium/WebKit image loading and fallback. The previous public clock omitted the configured logo; the regression fails against that source and passes after the change. Live physical verification follows protected publication.
