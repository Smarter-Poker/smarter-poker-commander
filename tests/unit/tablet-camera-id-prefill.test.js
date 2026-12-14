import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../../src/components/commander/members/AddMemberModal.jsx', import.meta.url), 'utf8');

// Exercise the actual component callback, isolating only React state and side effects.
function harness(initial) {
  const constants = src.slice(src.indexOf('const AUTHORITATIVE_BARCODE_FIELDS ='), src.indexOf('const ID_TYPES ='));
  const defaults = src.slice(src.indexOf('const FIELD_DEFAULTS ='), src.indexOf('function profileDisplayName'));
  const callback = src.slice(src.indexOf('const applyIdFields ='), src.indexOf('const processScannerPayload ='));
  return new Function('initial', `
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
  `)(initial);
}

describe('tablet camera ID fields -> enrollment form', () => {
  it('fills decoded identity fields without erasing previously populated values', () => {
    const h = harness({ first_name: '', last_name: 'Existing', id_number: '', address_city: 'Chicago', email: 'manual@example.test' });
    h.applyIdFields({ first_name: 'Sample', last_name: '', id_number: 'SYNTHETIC123', address_city: '  ', email: 'unexpected@example.test' }, {}, 'camera', null, { isBarcode: true });
    expect(h.form()).toMatchObject({ first_name: 'Sample', last_name: 'Existing', id_number: 'SYNTHETIC123', address_city: 'Chicago', email: 'manual@example.test' });
    expect(h.notice().tone).toBe('ok');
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
