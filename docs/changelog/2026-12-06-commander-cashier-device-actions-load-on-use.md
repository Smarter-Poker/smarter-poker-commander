# Cashier: NFC and thermal printer code loads on first use

The Cashier page sat exactly at its first-load size limit, so any shared change
tipped it over. The NFC tap and thermal toolbar print handlers moved to
`src/components/commander/cashier/cashierDeviceActions.js`, loaded when the
button is first pressed. Behaviour is unchanged; the page has headroom again.
