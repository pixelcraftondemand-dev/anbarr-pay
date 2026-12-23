import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutLink, payMeLink, readPayLink, requestLink } from '../src/lib/payLink';
import { linkIn, tabsFor } from '../src/lib/places';
import type { WorkspaceSnapshot } from '../src/types';

const search = (link: string) => new URL(link).search;

test('a QR code opens the page it was made for', () => {
  const person = linkIn(search(payMeLink({ handle: '@aminata_sesay', accountNumber: '2300004512' })));
  assert.equal(person.place?.screen, 'send');
  assert.equal(person.place?.openWith.to, '2300004512');
  assert.match(person.reason!, /Nothing is paid until you agree/);

  const request = linkIn(search(requestLink('REQ-7F3A')));
  assert.deepEqual([request.place?.screen, request.place?.openWith.payCode], ['pay-request', 'REQ-7F3A']);
  assert.deepEqual(linkIn('?fundraiser=fnd-1a2b').place?.openWith, { fundraiserId: 'FND-1A2B' });
  assert.deepEqual(linkIn('?added=MVT-1234'), { added: 'MVT-1234' });
});

test('an amount and a note come along, and nonsense does not', () => {
  assert.deepEqual(linkIn('?to=isatu&amount=25.5&for=Rice').place?.openWith, { to: 'isatu', amount: 25.5, note: 'Rice' });
  assert.deepEqual(linkIn('?to=isatu&amount=-4').place?.openWith, { to: 'isatu', amount: undefined, note: undefined });
  assert.deepEqual(linkIn('?to=<script>'), {});
  assert.deepEqual(linkIn('?utm_source=whatsapp'), {});
});

test('the scanner takes our own codes only', () => {
  assert.deepEqual(readPayLink('https://anbarrpay.com/?to=2300004512'), { to: '2300004512' });
  assert.deepEqual(readPayLink(requestLink('req-7f3a')), { payCode: 'REQ-7F3A' });
  assert.deepEqual(readPayLink(checkoutLink('GCS-12AB')), { checkout: checkoutLink('GCS-12AB') });
  // A shop's code is opened again on our own address, whatever else the code carried.
  assert.deepEqual(readPayLink('https://www.anbarrpay.com/?mode=gateway&session=GCS-12AB&returnUrl=https://evil.example'), {
    checkout: checkoutLink('GCS-12AB'),
  });
  assert.equal(readPayLink('https://anbarrpay.com.evil.example/?to=isatu'), null);
  assert.equal(readPayLink('javascript:alert(1)'), null);
});

test('cards get a place in the bar only once somebody can have one', () => {
  const wallet = (cards: boolean, own: number) => ({ open: { cards }, cards: Array(own).fill({}) }) as unknown as WorkspaceSnapshot;
  assert.deepEqual(tabsFor(wallet(false, 0)).map((tab) => tab.label), ['Home', 'Services', 'Account']);
  assert.deepEqual(tabsFor(wallet(true, 0)).map((tab) => tab.label), ['Home', 'Services', 'Cards', 'Account']);
  assert.deepEqual(tabsFor(wallet(false, 1)).map((tab) => tab.label), ['Home', 'Services', 'Cards', 'Account']);
});
