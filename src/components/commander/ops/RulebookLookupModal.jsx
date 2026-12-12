/**
 * RulebookLookupModal — Fast Searchable 2024/2026 Poker TDA Rulebook & Ruling Citation
 *
 * Lazy-loaded via next/dynamic({ ssr: false }) inside CommanderPowerHost (Cmd+K),
 * Floor Calls, and Incident Log for instant floor rulings and 1-tap rule citations.
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import {
  BookOpen, Search, X, Copy, Check, Gavel, PlusCircle, ShieldCheck,
} from 'lucide-react';
import {
  TDA_RULE_CATEGORIES,
  TDA_RULES,
  searchTdaRules,
  formatRuleCitation,
} from '../../../lib/commander/tdaRules';

async function copyTextSafe(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

export default function RulebookLookupModal({
  isOpen = true,
  onClose,
  onSelectRule = null,
  selectLabel = 'Cite Rule',
  initialQuery = '',
  initialCategory = 'All',
  initialRuleId = '',
}) {
  const [query, setQuery] = useState(initialQuery || '');
  const [category, setCategory] = useState(initialCategory || 'All');
  const [copiedId, setCopiedId] = useState('');
  const [copyFailedId, setCopyFailedId] = useState('');
  const searchInputRef = useRef(null);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    setQuery(initialQuery || '');
    setCategory(initialCategory || 'All');
    const focusTimer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
    return () => clearTimeout(focusTimer);
  }, [isOpen, initialQuery, initialCategory]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof onClose === 'function') onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const results = useMemo(() => {
    const matched = searchTdaRules(query, category);
    if (initialRuleId && !query.trim() && category === 'All') {
      const idx = matched.findIndex((r) => r.id === initialRuleId);
      if (idx > 0) {
        const copy = [...matched];
        const [picked] = copy.splice(idx, 1);
        return [picked, ...copy];
      }
    }
    return matched;
  }, [query, category, initialRuleId]);

  const handleCopy = async (rule) => {
    const citation = formatRuleCitation(rule);
    if (!citation) return;
    const ok = await copyTextSafe(citation);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    if (ok) {
      setCopyFailedId('');
      setCopiedId(rule.id);
    } else {
      setCopiedId('');
      setCopyFailedId(rule.id);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedId('');
      setCopyFailedId('');
    }, 2200);
  };

  const handleSelect = (rule) => {
    if (typeof onSelectRule !== 'function') return;
    const citation = formatRuleCitation(rule);
    onSelectRule(citation, rule);
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-5 print:hidden"
      style={{ background: 'rgba(4, 13, 24, 0.82)', backdropFilter: 'blur(4px)' }}
      onClick={() => typeof onClose === 'function' && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Poker TDA Rulebook Lookup"
        data-testid="tda-rulebook-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl overflow-hidden shadow-2xl"
        style={{
          background: '#0A1829',
          border: '1px solid #445E77',
          color: '#FFFFFF',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-5 py-4 shrink-0"
          style={{ background: '#0D192E', borderBottom: '1px solid #1E3A5F' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: '#132240', border: '1px solid #1E3A5F' }}
            >
              <BookOpen className="w-5 h-5" style={{ color: '#22D3EE' }} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold truncate" style={{ color: '#FFFFFF' }}>
                Poker TDA Rulebook Lookup
              </h2>
              <p className="text-xs truncate" style={{ color: '#9FB3C8' }}>
                2024/2026 TDA Official Rules &amp; Live Cash House Standards
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => typeof onClose === 'function' && onClose()}
            aria-label="Close TDA Rulebook"
            className="p-2 rounded-xl transition-colors shrink-0"
            style={{
              background: '#132240',
              border: '1px solid #445E77',
              color: '#A9BDD1',
            }}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Search & Category Controls */}
        <div
          className="px-5 py-3.5 space-y-3 shrink-0"
          style={{ background: '#0A1829', borderBottom: '1px solid #1E3A5F' }}
        >
          <div
            className="cmd-field-shell flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl"
            style={{ backgroundColor: '#0D192E', border: '1px solid #445E77' }}
          >
            <Search className="w-4 h-4 shrink-0" style={{ color: '#86DAFF' }} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search By Rule #, Keyword, Or Situation (E.g. 45, Oversized, String Bet, Straddle)..."
              aria-label="Search TDA Rules"
              className="flex-1 bg-transparent text-sm font-medium outline-none"
              style={{ color: '#FFFFFF' }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear Rule Search"
                className="p-1 rounded-lg"
                style={{ color: '#9FB3C8' }}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Category Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {TDA_RULE_CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className="px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap shrink-0 transition-colors"
                  style={{
                    background: active ? '#1981EC' : '#132240',
                    color: active ? '#FFFFFF' : '#A9BDD1',
                    border: `1px solid ${active ? '#5AA9FF' : '#1E3A5F'}`,
                  }}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-xs" style={{ color: '#9FB3C8' }}>
            <span>
              Showing {results.length} Of {TDA_RULES.length} Rules
            </span>
            {typeof onSelectRule === 'function' && (
              <span className="font-semibold" style={{ color: '#22D3EE' }}>
                Tap {selectLabel} To Attach Standardized Citation
              </span>
            )}
          </div>
        </div>

        {/* Rule Results List */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {results.length === 0 ? (
            <div
              className="cmd-panel rounded-xl p-10 text-center space-y-2"
              style={{ backgroundColor: '#0D192E', border: '1px solid #1E3A5F' }}
            >
              <BookOpen className="w-8 h-8 mx-auto" style={{ color: '#445E77' }} aria-hidden="true" />
              <p className="text-sm font-bold" style={{ color: '#FFFFFF' }}>
                No Matching Rules Found
              </p>
              <p className="text-xs" style={{ color: '#9FB3C8' }}>
                Try Searching By Rule Number, Action Term, Or Reset Category Filters.
              </p>
              {(query || category !== 'All') && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setCategory('All');
                  }}
                  className="mt-2 px-4 py-2 rounded-lg text-xs font-bold"
                  style={{
                    background: '#132240',
                    border: '1px solid #445E77',
                    color: '#86DAFF',
                  }}
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            results.map((rule) => {
              const citation = formatRuleCitation(rule);
              const isHouse = rule.source === 'House';
              const isHighlighted = initialRuleId && rule.id === initialRuleId;
              const isCopied = copiedId === rule.id;
              const isCopyFailed = copyFailedId === rule.id;

              return (
                <article
                  key={rule.id}
                  className="cmd-panel rounded-xl p-4 space-y-3"
                  style={{
                    backgroundColor: '#0D192E',
                    border: `1px solid ${isHighlighted ? '#22D3EE' : '#1E3A5F'}`,
                  }}
                >
                  {/* Top Row */}
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="px-2.5 py-1 rounded-lg text-xs font-bold"
                        style={{
                          background: isHouse ? 'rgba(90, 169, 255, 0.16)' : 'rgba(34, 211, 238, 0.14)',
                          color: isHouse ? '#5AA9FF' : '#22D3EE',
                          border: `1px solid ${isHouse ? 'rgba(90, 169, 255, 0.4)' : 'rgba(34, 211, 238, 0.4)'}`,
                        }}
                      >
                        {isHouse ? `Cash Rule ${rule.number}` : `Rule ${rule.number}`}
                      </span>
                      <h3 className="text-sm sm:text-base font-bold" style={{ color: '#FFFFFF' }}>
                        {rule.title}
                      </h3>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="px-2.5 py-0.5 rounded-md text-xs font-semibold"
                        style={{
                          background: '#132240',
                          color: '#86DAFF',
                          border: '1px solid #1E3A5F',
                        }}
                      >
                        {rule.category}
                      </span>
                      <span
                        className="px-2 py-0.5 rounded-md text-xs font-semibold"
                        style={{
                          background: '#0A1829',
                          color: '#9FB3C8',
                          border: '1px solid #1E3A5F',
                        }}
                      >
                        {rule.edition}
                      </span>
                    </div>
                  </div>

                  {/* Rule Summary */}
                  <p className="text-sm leading-relaxed" style={{ color: '#A9BDD1' }}>
                    {rule.summary}
                  </p>

                  {/* Floor Ruling Guidance */}
                  <div
                    className="cmd-panel rounded-lg p-3 space-y-1"
                    style={{
                      backgroundColor: '#132240',
                      borderLeft: '3px solid #22D3EE',
                      borderTop: '1px solid #1E3A5F',
                      borderRight: '1px solid #1E3A5F',
                      borderBottom: '1px solid #1E3A5F',
                    }}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold" style={{ color: '#22D3EE' }}>
                      <Gavel className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Floor Ruling Guidance</span>
                    </div>
                    <p className="text-xs leading-relaxed" style={{ color: '#FFFFFF' }}>
                      {rule.rulingGuidance}
                    </p>
                  </div>

                  {/* Action Footer */}
                  <div
                    className="flex items-center justify-between gap-2 pt-2 flex-wrap"
                    style={{ borderTop: '1px solid #1E3A5F' }}
                  >
                    <code
                      className="text-xs font-mono px-2 py-1 rounded-md truncate max-w-full"
                      style={{ background: '#0A1829', color: '#86DAFF', border: '1px solid #1E3A5F' }}
                    >
                      {citation}
                    </code>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopy(rule)}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                        style={{
                          background: isCopied
                            ? 'rgba(90, 169, 255, 0.18)'
                            : isCopyFailed
                              ? 'rgba(239, 68, 68, 0.18)'
                              : '#132240',
                          color: isCopied ? '#5AA9FF' : isCopyFailed ? '#EF4444' : '#86DAFF',
                          border: `1px solid ${isCopied ? '#5AA9FF' : isCopyFailed ? '#EF4444' : '#445E77'}`,
                        }}
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Citation Copied</span>
                          </>
                        ) : isCopyFailed ? (
                          <span>Copy Failed</span>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Copy Citation</span>
                          </>
                        )}
                      </button>

                      {typeof onSelectRule === 'function' && (
                        <button
                          type="button"
                          onClick={() => handleSelect(rule)}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                          style={{
                            background: '#1981EC',
                            color: '#FFFFFF',
                            border: '1px solid #5AA9FF',
                          }}
                        >
                          <PlusCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{selectLabel}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3 flex items-center justify-between gap-2 text-xs shrink-0"
          style={{ background: '#0D192E', borderTop: '1px solid #1E3A5F', color: '#9FB3C8' }}
        >
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: '#5AA9FF' }} aria-hidden="true" />
            <span>Floor Decisions Prioritize Fairness &amp; Best Interest Of The Game</span>
          </span>
          <button
            type="button"
            onClick={() => typeof onClose === 'function' && onClose()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-bold"
            style={{ background: '#132240', border: '1px solid #445E77', color: '#FFFFFF' }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
