import { expect, it } from 'vitest';
import { simulateField } from '../../src/lib/commander/simulateField';

it.each([10,11,18,54,55,100,500,1000,10000])('reconciles a practice field of %i',size=>{
  const result = simulateField(size);
  expect(result.checks.filter(c=>!c.pass)).toEqual([]);
  expect(result.entries).toBe(size+Math.floor(size/5));
  expect(result.strings).toBe(Math.ceil(size/54));
  expect(result.pool).toBe(result.entries*100+Math.floor(size/4)*50);
  expect(result.fees).toBe(result.entries*20);
});
it.each([0,9,10001,10.1,NaN])('rejects an unsafe field size %i',n=>{
  expect(()=>simulateField(n)).toThrow(RangeError);
});
