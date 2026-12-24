// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { TabletActionIcon } from '../../src/components/commander/tablets/TabletActionIcon';
import { CallClock } from '../../src/components/commander/tablets/DealerTools';
import TabletThemeChoices from '../../src/components/commander/tablets/TabletThemeChoices';

afterEach(cleanup);

describe('Live controls and table design previews', () => {
  it('keeps every vector reference local when the five previews share one page', () => {
    const { container } = render(React.createElement(TabletThemeChoices, { value:'cobalt-edge', onChange:()=>{} }));
    const icons = [...container.querySelectorAll('.tt-preview-key svg[data-icon]')];
    expect(icons).toHaveLength(30);
    const allIds = [...container.querySelectorAll('svg[data-icon] [id]')].map(e => e.id);
    expect(new Set(allIds).size).toBe(allIds.length);
    for (const svg of icons) {
      expect(svg.dataset.icon).toBe(svg.parentElement.dataset.tabletAction);
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      const ids = [...svg.querySelectorAll('[id]')].map(e => e.id);
      for (const [,target] of svg.innerHTML.matchAll(/(?:url\(#|href="#)([^)"]+)/g)) expect(ids).toContain(target);
    }
  });

  it('shows different artwork for calling for chips and updating stacks', () => {
    const { container, rerender } = render(React.createElement(TabletActionIcon, { action:'chips' }));
    const chipArt = container.firstElementChild.innerHTML;
    rerender(React.createElement(TabletActionIcon, { action:'update-stacks' }));
    expect(container.firstElementChild.innerHTML).not.toEqual(chipArt);
  });

  it('reflects real clock state and resets the icon when the dialog closes', () => {
    render(React.createElement(CallClock, { tableNumber:4, players:[] }));
    const button = screen.getByRole('button', { name:'Call Clock', exact:true });
    const icon = () => button.querySelector('svg').dataset.state;
    expect(icon()).toBe('idle');
    fireEvent.click(button);
    expect(icon()).toBe('active');
    const dialog = within(screen.getByRole('dialog', { name:'Call Clock', exact:true }));
    const click = name => fireEvent.click(dialog.getByRole('button', {name, exact:true}));
    click('Start Clock');
    expect(icon()).toBe('running');
    click('Pause');
    expect(icon()).toBe('paused');
    click('Resume');
    expect(icon()).toBe('running');
    click('End Clock');
    expect(icon()).toBe('idle');
  });
});
