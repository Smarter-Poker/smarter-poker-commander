import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { missingIdScanFields, supplementIdScanFromFront } from '@smarter-poker/commander-shared/lib/idscan/crossCheck.mjs';

const src = fs.readFileSync(new URL('../../src/components/commander/members/AddMemberModal.jsx', import.meta.url), 'utf8');

// Exercise the actual component callback, isolating only React state and side effects.
function harness(initial) {
  const constants = src.slice(src.indexOf('const AUTHORITATIVE_BARCODE_FIELDS ='), src.indexOf('const ID_TYPES ='));
  const defaults = src.slice(src.indexOf('const FIELD_DEFAULTS ='), src.indexOf('function profileDisplayName'));
  const callback = src.slice(src.indexOf('const applyIdFields ='), src.indexOf('const processScannerPayload ='));
  return new Function('initial', 'missingIdScanFields', `
    ${constants}
    ${defaults}
    let form = { ...initial }, notice;
    const EMPTY_FORM = {};
    const formRef = { current: initial };
    const minAgeYearsRef = { current: 18 };
    const frontOcrFieldsRef = { current: null }, backBarcodeFieldsRef = { current: null };
    const attachPendingIdImages = images => Boolean(images?.front || images?.back);
    const useCallback = fn => fn;
    const setForm = update => { form = update(form); };
    const setIdNotice = value => { notice = value; };
    const noop = () => {};
    const setPortraitQuality = noop, setFlatbedSidesScanned = noop, setCrossCheckResult = noop, setIdSource = noop, setError = noop;
    const ageOn = () => null, isExpired = () => false, compareFrontAndBackId = noop;
    ${callback}
    return { applyIdFields, readIdFieldEntries, form: () => form, notice: () => notice };
  `)(initial, missingIdScanFields);
}

describe('tablet camera ID fields -> enrollment form', () => {
  it('fills decoded identity fields without erasing previously populated values', () => {
    const h = harness({ first_name: '', last_name: 'Existing', id_number: '', address_city: 'Chicago', email: 'manual@example.test' });
    h.applyIdFields({ first_name: 'Sample', last_name: '', id_number: 'SYNTHETIC123', address_city: '  ', email: 'unexpected@example.test' }, {}, 'camera', null, { isBarcode: true });
    expect(h.form()).toMatchObject({ first_name: 'Sample', last_name: 'Existing', id_number: 'SYNTHETIC123', address_city: 'Chicago', email: 'manual@example.test' });
    expect(h.notice().tone).toBe('warn');
    expect(h.notice().text).toContain('Some ID Details Could Not Be Read');
  });

  it('does not claim a successful read for attached images or an ID type alone', () => {
    const h = harness({ first_name: '', id_type: 'drivers_license' });
    h.applyIdFields({ id_type: 'drivers_license', first_name: '' }, {}, 'camera', { front: 'synthetic' });
    expect(h.form().first_name).toBe('');
    expect(h.notice().tone).toBe('warn');
    expect(h.readIdFieldEntries({ id_type: 'drivers_license' }).some(([key]) => key !== 'id_type')).toBe(false);
    expect(src).toContain('success: hasReadFields');
    expect(src).toContain("...(!hasReadFields ? { error_code: 'no_fields_read' } : {})");
  });

  it('preserves operator-entered data against non-authoritative face OCR', () => {
    const h = harness({ first_name: 'Manual', last_name: '', id_number: 'VERIFIED' });
    h.applyIdFields({ first_name: 'Other', last_name: 'Sample', id_number: 'OCR' }, { source: 'face' }, 'camera');
    expect(h.form()).toEqual({ first_name: 'Manual', last_name: 'Sample', id_number: 'VERIFIED' });
  });
});


describe('partial barcode + corroborated front OCR -> all member details', () => {
  it('fills first name, last name, expiry, DOB and ID number through the real form callback', () => {
    const back = { ok: true, fields: { id_type: 'drivers_license', id_number: 'TEST123456', date_of_birth: '1990-01-01', id_state: 'IL' }, meta: {} };
    const front = { ok: true, fields: { ...back.fields, first_name: 'Jane', last_name: 'Sample', id_expiry: '2030-01-01' } };
    const resolved = supplementIdScanFromFront(back, front);
    const h = harness({ first_name: '', last_name: '', id_expiry: '', date_of_birth: '', id_number: '', id_state: '', id_type: 'drivers_license' });
    h.applyIdFields(resolved.fields, resolved.meta, 'camera', null, { isBarcode: true, frontFields: front.fields });
    expect(h.form()).toMatchObject({ first_name: 'Jane', last_name: 'Sample', id_expiry: '2030-01-01', date_of_birth: '1990-01-01', id_number: 'TEST123456', id_state: 'IL' });
    expect(h.notice().tone).toBe('ok');
  });

  it('never lets OCR-supplemented fields overwrite staff entries or treat them as barcode evidence', () => {
    const h = harness({ first_name: 'Verified', last_name: '', id_expiry: '2031-01-01', date_of_birth: '', id_number: '' });
    h.applyIdFields({ first_name: 'Jane', last_name: 'Sample', id_expiry: '2030-01-01', date_of_birth: '1990-01-01', id_number: 'TEST123456' },
      { frontSupplementedFields: ['first_name', 'last_name', 'id_expiry'] }, 'camera', null, { isBarcode: true });
    expect(h.form()).toMatchObject({ first_name: 'Verified', last_name: 'Sample', id_expiry: '2031-01-01', date_of_birth: '1990-01-01', id_number: 'TEST123456' });
    expect(src).toContain('Object.fromEntries(Object.entries(fields).filter(([key]) => !frontSupplementedFields.has(key)))');
  });
});
