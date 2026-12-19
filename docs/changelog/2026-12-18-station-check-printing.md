# Station Check prints the way a sale prints

The test slip now goes through `autoPrintReceipt`, as every receipt does, so an
iPad is tested with its own print sheet instead of always failing for want of a
USB printer. Marked steps are red and their icon keeps its size. Station Check
also runs in Safari's engine on every pull request. Postmortem entries 54 to 58.
