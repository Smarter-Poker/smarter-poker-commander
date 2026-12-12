/**
 * Public Website Embed & Live Promo Link Card
 *
 * Shown on /commander/displays so staff can copy a ready-to-paste iframe
 * embed snippet or public live board link for the venue's website and socials.
 */
import { Code2, Copy, CheckCircle2, ExternalLink, Share2 } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import {
  buildDisplayEmbedUrl,
  buildDisplayEmbedSnippet,
  buildPublicPromoUrl,
} from '../../../lib/commander/displayPrefs';

export default function PublicEmbedSnippetCard({ venueId, origin, copied, onCopy }) {
  if (!venueId) return null;
  const embedUrl = buildDisplayEmbedUrl(origin, venueId, { theme: 'dark' });
  const embedSnippet = buildDisplayEmbedSnippet(origin, venueId, { theme: 'dark' });
  const promoUrl = buildPublicPromoUrl(origin, venueId);

  const snippetCopied = copied === embedSnippet;
  const promoCopied = copied === promoUrl;

  return (
    <section id="display-embed" className="scroll-mt-24 px-4 pb-6" aria-label="Public Website Embed Widget">
      <SatinPanel depth="raised" className="rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#132A42] border border-[#22D3EE]/40 flex items-center justify-center shrink-0">
              <Code2 className="w-4 h-4 text-[#22D3EE]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#F2F7FF]">
                Public Live Board Website Embed
              </h2>
              <p className="text-xs text-[#9FB3C8]">
                Show Live Progressive Jackpots, High Hand Countdown, And Open Cash Games On Your Club Website (Zero PII)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => onCopy(embedSnippet, 'Website Embed Code Copied To Clipboard')}
              className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
            >
              {snippetCopied
                ? <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                : <Copy className="w-4 h-4" aria-hidden="true" />}
              {snippetCopied ? 'Copied Embed Code' : 'Copy Website Embed Code'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => onCopy(promoUrl, 'Public Promo Link Copied To Clipboard')}
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              {promoCopied
                ? <CheckCircle2 className="w-4 h-4 text-[#5AA9FF]" aria-hidden="true" />
                : <Share2 className="w-4 h-4" aria-hidden="true" />}
              {promoCopied ? 'Copied Promo Link' : 'Copy Public Promo Link'}
            </SatinButton>
            <a
              href={embedUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-3.5 rounded-lg border border-[#445E77] bg-[#132A42] text-[#86DAFF] text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <ExternalLink className="w-4 h-4" aria-hidden="true" />
              Open Widget
            </a>
          </div>
        </div>

        <code className="block rounded-lg bg-[#040D18] border border-[#2A4560] px-3 py-2 text-[11px] font-mono text-[#BDD0E2] break-all">
          {embedSnippet}
        </code>
      </SatinPanel>
    </section>
  );
}
