export function isEntryPrivacyOptOut(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const meta = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
    const prof = entry.profiles && typeof entry.profiles === 'object' ? entry.profiles : {};
    return Boolean(
        entry.privacy_opt_out
        || entry.anonymous_results
        || meta.privacy_opt_out
        || meta.anonymous_results
        || prof.privacy_opt_out
        || prof.anonymous_results
    );
}
