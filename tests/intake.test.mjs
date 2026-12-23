import test from 'node:test';
import assert from 'node:assert/strict';
import { readAddIntake } from '../src/intake.js';
import { relTime } from '../src/library.js';
import { localDay } from '../src/ui.js';

const read = (address) => {
  const at = address.indexOf('#');
  return at < 0 ? readAddIntake(address) : readAddIntake(address.slice(0, at), address.slice(at));
};

test('an encoded Shortcut address is read as before', () => {
  const url = 'https://shop.example/item?id=1&color=red#size';
  assert.deepEqual(read(`?add=${encodeURIComponent(url)}&title=${encodeURIComponent('A & B')}&tag=x&tag=y&folder=Study`),
    { url, title: 'A & B', tags: ['x', 'y'], folder: 'Study' });
  assert.deepEqual(read(`?title=First&add=${encodeURIComponent(url)}&other=1`), { url, title: 'First', tags: [], folder: '' });
});

test('an address that was not encoded keeps its own & and #', () => {
  assert.equal(read('?add=https://shop.example/item?id=1&color=red#size').url, 'https://shop.example/item?id=1&color=red#size');
  const both = read('?add=https://shop.example/item?id=1&q=a%26b#size&title=A & B #2');
  assert.equal(both.url, 'https://shop.example/item?id=1&q=a%26b#size');
  assert.equal(both.title, 'A & B #2');
});

test('plus signs stay, %00 fillers go, and a missing value is reported', () => {
  assert.equal(read('?add=https%3A%2F%2Fe.com%2F%00a%2Bb&title=C++%00').url, 'https://e.com/a+b');
  assert.equal(read('?add=https%3A%2F%2Fe.com&title=C++%00').title, 'C++');
  assert.equal(read('?add=').url, '');
  assert.equal(read('?v=1'), null);
});

test('dates use the calendar day of the device', () => {
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.equal(localDay(new Date(2026, 0, 5, 0, 1)), '2026-01-05');
  const now = new Date(2026, 5, 2, 0, 10).getTime();
  assert.equal(relTime(new Date(2026, 5, 1, 23, 50).getTime(), now), 'yesterday');
  assert.equal(relTime(new Date(2026, 5, 2, 0, 1).getTime(), now), 'today');
  assert.equal(relTime(new Date(2026, 4, 31, 12).getTime(), now), '2 days ago');
});
