// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { venueDisplayBrand, venueLogoUrl } from '../../src/lib/commander/venueDisplayBrand';
import { ClockDisplayHeader, ClockThemePreview } from '../../src/components/commander/displays/TournamentClockBoard';
import useVenueDisplayBrand from '../../src/hooks/useVenueDisplayBrand';
const sync = vi.hoisted(() => ({ callback:null }));
vi.mock('../../src/lib/commander/useCommanderSync',()=>({useCommanderSync:(_venue, callback)=>{sync.callback=callback;}}));
let root, host;
beforeEach(()=>vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true));
afterEach(()=>{if(root) act(()=>root.unmount());host?.remove();root=null;vi.unstubAllGlobals();});
function render(element) { if(!root){host=document.createElement('div');document.body.append(host);root=createRoot(host);}act(()=>root.render(element)); }
async function flush(){await act(async()=>{await Promise.resolve();await Promise.resolve();});}

it('accepts public raster/HTTP/local logo images and rejects executable or credential-bearing URLs',()=>{
  for(const url of ['https://example.com/logo.png','/images/logo.svg','data:image/png;base64,YQ=='])expect(venueLogoUrl(url)).toBe(url);
  for(const url of ['javascript:alert(1)','file:///secret','//other.example/logo','https://user:password@example.com/logo','data:image/svg+xml;base64,YQ=='])expect(venueLogoUrl(url)).toBe('');
  expect(venueDisplayBrand({id:12,name:'Other Room',logo_url:'https://example.com/other.png'},34)).toEqual({name:'',logo_url:'',custom_logo_url:''});
});

it('keeps the official logo before the venue name and falls back without a broken image',()=>{
  render(React.createElement(ClockDisplayHeader,{venueName:'Charity Room',title:'Nightly',logo:'https://example.com/official.png',fallbackLogo:'https://example.com/custom.png'}));
  let image=host.querySelector('img');
  expect(image.getAttribute('src')).toBe('https://example.com/official.png');
  expect(image.nextElementSibling.textContent).toBe('Charity Room');
  act(()=>image.dispatchEvent(new Event('error')));
  image=host.querySelector('img');
  expect(image.getAttribute('src')).toBe('https://example.com/custom.png');
  act(()=>image.dispatchEvent(new Event('error')));
  expect(host.querySelector('img')).toBeNull();
  expect(host.querySelector('[aria-label="Charity Room Mark"]')).toBeTruthy();
  expect(host.textContent).toContain('Charity Room');
});

it('clears prior-room branding synchronously and ignores delayed or mismatched responses',async()=>{
  const pending=[];
  vi.stubGlobal('fetch',vi.fn((_url,opts)=>new Promise(resolve=>pending.push({resolve,signal:opts.signal}))));
  function View({venue}){const brand=useVenueDisplayBrand(venue);return React.createElement('div',{'data-name':brand.name,'data-logo':brand.logo_url});}
  const respond=async(index,id,name,logo)=>{pending[index].resolve({ok:true,json:async()=>({success:true,data:{venue_id:id,venue_name:name,venue_logo_url:logo}})});await flush();};
  render(React.createElement(View,{venue:12}));
  await respond(0,12,'First Room','https://example.com/first.png');
  expect(host.firstElementChild.dataset.name).toBe('First Room');
  act(()=>sync.callback()); // Previous room refresh is still in flight.
  render(React.createElement(View,{venue:34}));
  expect(host.firstElementChild.dataset.logo).toBe('');
  expect(pending[1].signal.aborted).toBe(true);
  await respond(1,12,'Delayed Prior Room','https://example.com/old.png');
  await respond(2,12,'Wrong Room','https://example.com/wrong.png');
  expect(host.firstElementChild.dataset.logo).toBe('');
  act(()=>sync.callback());
  await respond(3,34,'Casino Room','https://example.com/casino.png');
  expect(host.firstElementChild.dataset.name).toBe('Casino Room');
  act(()=>sync.callback());
  await respond(4,34,'Casino Room','https://example.com/updated.png');
  expect(host.firstElementChild.dataset.logo).toBe('https://example.com/updated.png');
});

it('uses the same official venue identity in saved-theme previews without event artwork in the header',()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){} disconnect(){}});
  vi.stubGlobal('matchMedia',()=>({matches:true,addEventListener(){},removeEventListener(){}}));
  render(React.createElement(ClockThemePreview,{venueName:'Home Game',venueLogo:'https://example.com/home.png',venueFallbackLogo:'https://example.com/custom.png',displayOptions:{logo_url:'https://example.com/event-art.png'}}));
  const image=host.querySelector('header img');
  expect(image.getAttribute('src')).toBe('https://example.com/home.png');
  expect(image.nextElementSibling.textContent).toBe('Home Game');
});
