import { useRef, useState } from 'react';
import { Edit2, Layers, Lock, Play, Printer, Search, SlidersHorizontal, Star, Trash2, Unlock } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { GAME_VARIANTS, TEMPLATE_CATEGORIES, TOURNAMENT_TYPES, formatChips } from './tournamentTemplates';
import { cardArt, cardFormat, cardGame, cardTitle, matchingTemplates } from './templateCatalog';
import { formatMinutesReadable } from '../../../lib/commander/tournamentAnalytics';
import { normalizeStructure } from '../../../lib/commander/structureValidation';
import styles from './TemplateGallery.module.css';

const PAGE_SIZE = 4;
const dollars = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const ASSETS = (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/commander/template-gallery/';

function Card({ template, venue, onLaunch, onEdit, onDelete, onPrint, onFavorite, onLock }) {
    const title = cardTitle(template);
    const history = template.calibration_stats;
    const favorite = template.is_favorite ? 'Unpin Favorite' : 'Pin Favorite';
    const lock = template.is_locked ? 'Unlock Template' : 'Lock Template';
    const levels = normalizeStructure(template.blind_structure).filter(row => row && !row.is_break);
    const durations = levels.map(l => Number(l.duration)).filter(n => n > 0);
    const min = Math.min(...durations);
    const max = Math.max(...durations);
    const stack = Number(template.starting_chips);
    const format = template.tournament_type === 'bounty' && Number(template.bounty_amount) > 0
        ? dollars.format(template.bounty_amount) + ' Knockout'
        : cardFormat(template);
    const stats = [
        ['Buy-In + Fee', dollars.format(template.buyin_amount || 0) + ' + ' + dollars.format(template.buyin_fee || 0)],
        ['Stack', stack ? formatChips(stack) : 'N/A'],
        ['Level Time', durations.length ? (min === max ? min : min + '–' + max) + ' min' : 'N/A'],
    ];
    return <article aria-label={title} className={styles.frame}>
        <SatinPanel className={styles.card}>
            <div className={styles.scene} data-template-artwork="">
                <img src={ASSETS + cardArt(template) + '.webp'} alt="" decoding="async" width="880" height="440" />
                <div className={styles.copy}>
                    <div className={styles.game}>{cardGame(template)}</div>
                    <h2 className={title.length > 23 ? styles.longTitle : undefined}>{title}</h2>
                    <div className={styles.format}>
                        {format}{levels.length > 0 && <> · {levels.length} Levels</>}
                    </div>
                </div>
                <button type="button" className={styles.sceneLink} aria-label={'Set Up ' + title}
                    onClick={() => onLaunch(template)} />
            </div>
            <dl className={styles.stats}>
                {stats.map(([label, value]) => <div key={label}>
                    <dt>{label}</dt><dd>{value}</dd>
                </div>)}
            </dl>
            <div className={styles.actions}>
                <SatinButton variant="primary" onClick={() => onLaunch(template)}>
                    <Play aria-hidden="true" />Launch Event
                </SatinButton>
                <SatinButton onClick={() => onEdit(template, false)}>
                    {venue ? <Edit2 aria-hidden="true" /> : <SlidersHorizontal aria-hidden="true" />}
                    {venue ? 'Edit' : 'Customize'}
                </SatinButton>
                <SatinButton onClick={() => onEdit(template, true)}><Layers aria-hidden="true" />Levels</SatinButton>
            </div>
            {venue && <div className={styles.venueTools}>
                <div className="flex-1">
                    {template.template_version > 1 && <span>V{template.template_version} </span>}
                    {template.is_locked && <span>Locked</span>}
                    {history?.run_count > 0 && <div>
                        Room Avg {formatMinutesReadable(history.avg_duration_minutes)} · L{history.avg_finish_level}
                        {' · '}{history.run_count} {history.run_count === 1 ? 'Run' : 'Runs'}
                    </div>}
                </div>
                <SatinButton aria-label={favorite} title={favorite} pressed={Boolean(template.is_favorite)}
                    onClick={() => onFavorite(template)}><Star aria-hidden="true" /></SatinButton>
                <SatinButton aria-label={lock} title={lock} pressed={Boolean(template.is_locked)} onClick={() => onLock(template)}>
                    {template.is_locked ? <Lock aria-hidden="true" /> : <Unlock aria-hidden="true" />}
                </SatinButton>
                <SatinButton aria-label="Print Structure Sheet" title="Print Structure Sheet"
                    onClick={() => onPrint(template)}><Printer aria-hidden="true" /></SatinButton>
                <SatinButton variant="danger" aria-label={'Delete ' + title} onClick={() => onDelete(template)}>
                    <Trash2 aria-hidden="true" />
                </SatinButton>
            </div>}
        </SatinPanel>
    </article>;
}

export default function TemplateGallery({ templates, venue, ...actions }) {
    const [query, setQuery] = useState('');
    const [game, setGame] = useState('all');
    const [format, setFormat] = useState('all');
    const [position, setPosition] = useState(1);
    const firstCard = useRef(null);
    const filtered = matchingTemplates(templates, query, game, format);
    const total = Math.ceil(filtered.length / PAGE_SIZE);
    const page = Math.min(position, total || 1);
    const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const formats = venue ? [
        { id: 'all', label: 'All Formats' }, { id: 'multiday', label: 'Multi-Day / Multi-Flight' },
        ...TOURNAMENT_TYPES.map(t => ({ id: t.value, label: t.label })),
    ] : TEMPLATE_CATEGORIES;
    const pages = Array.from({ length: total }, (_, i) => i + 1)
        .filter(n => n === 1 || n === total || Math.abs(n - page) <= 1 || (page === 1 && n === 3) || (page === total && n === total - 2));

    function go(n) {
        setPosition(n);
        firstCard.current?.focus({ preventScroll: true });
        firstCard.current?.scrollIntoView({ block: 'start' });
    }

    return <section aria-label={venue ? 'Saved Venue Templates' : 'Template Library'}>
        <div className={styles.filters}>
            <label className={styles.search}>
                <Search size={19} aria-hidden="true" />
                <input type="search" placeholder="Search Templates" aria-label="Search Templates" value={query}
                    onChange={e => { setQuery(e.target.value); setPosition(1); }} />
            </label>
            <select aria-label="Game" value={game} onChange={e => { setGame(e.target.value); setPosition(1); }}>
                <option value="all">All Games</option>
                {GAME_VARIANTS.map(g => <option key={g.value} value={g.value}>{g.label.replace('-or-', '-Or-')}</option>)}
            </select>
            <select aria-label="Format" value={format} onChange={e => { setFormat(e.target.value); setPosition(1); }}>
                {formats.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
        </div>
        <div role="status" className="sr-only">{filtered.length} Templates, Page {page} Of {total || 1}</div>
        {visible.length ? <div ref={firstCard} tabIndex={-1} className={styles.grid}>
            {visible.map(t => <Card key={t.id} template={t} venue={venue} {...actions} />)}
        </div> : <SatinPanel className="p-6 text-center space-y-3">
            {!templates.length ? <p>Choose New Template Or Customize A Library Template To Get Started.</p> : <>
                <p>No Templates Match These Filters.</p>
                <SatinButton onClick={() => { setQuery(''); setGame('all'); setFormat('all'); setPosition(1); }}>Clear Filters</SatinButton>
            </>}
        </SatinPanel>}
        {total > 1 && <nav className={styles.pager} aria-label="Template Pages">
            {pages.map((n, i) => <span key={n}>
                {n > pages[i - 1] + 1 && <span aria-hidden="true">…</span>}
                <SatinButton variant={page === n ? 'primary' : 'ghost'} aria-label={'Page ' + n}
                    aria-current={page === n ? 'page' : undefined} onClick={() => go(n)}>{n}</SatinButton>
            </span>)}
        </nav>}
    </section>;
}
