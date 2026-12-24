// @vitest-environment jsdom
/** LAW (2026-12-22): no button on the shared camera window may do nothing. */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IdCaptureModal from '../../vendor/commander-shared/src/components/commander/members/IdCaptureModal';

// jsdom has no media playback.
window.HTMLMediaElement.prototype.pause = () => {};

let devices;
let openError;
beforeEach(() => {
  devices = [{ kind: 'audioinput' }];
  openError = 'NotFoundError';
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: vi.fn(async () => devices),
      getUserMedia: vi.fn(async () => { throw Object.assign(new Error(openError), { name: openError }); }),
    },
  });
});
afterEach(() => { cleanup(); delete navigator.mediaDevices; });

const open = (props = {}) => {
  const p = { isOpen: true, onClose: vi.fn(), onComplete: vi.fn(), ...props };
  render(React.createElement(IdCaptureModal, p));
  return p;
};

describe('camera window with no camera', () => {
  it('Try Again lists the devices again and says there is still no camera', async () => {
    open();
    await screen.findByText('No Camera Found');
    fireEvent.click(screen.getByText('Try Again'));
    await screen.findByText('Still No Camera');
    expect(navigator.mediaDevices.enumerateDevices).toHaveBeenCalledOnce();
  });

  it('a camera that is there but blocked reads differently the second time', async () => {
    devices = [{ kind: 'videoinput' }];
    openError = 'NotAllowedError';
    open();
    await screen.findByText('Camera Access Blocked');
    fireEvent.click(screen.getByText('Try Again'));
    await screen.findByText('Camera Access Still Blocked');
  });

  it('Enter By Hand closes the camera, then opens the parent form', async () => {
    const order = [];
    open({ onClose: () => order.push('close'), onEnterByHand: () => order.push('hand') });
    await screen.findByText('No Camera Found');
    fireEvent.click(screen.getByText('Enter By Hand'));
    await waitFor(() => expect(order).toEqual(['close', 'hand']));
  });

  it('Enter By Hand still closes for a parent with no form', async () => {
    const p = open();
    await screen.findByText('No Camera Found');
    fireEvent.click(screen.getByText('Enter By Hand'));
    expect(p.onClose).toHaveBeenCalledOnce();
  });
});
