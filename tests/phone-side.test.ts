import assert from 'node:assert/strict';
import test from 'node:test';
import { moneyThatArrived } from '../src/hooks/useLiveWallet';
import { detectDeviceLabel } from '../src/lib/webauthn';
import type { LedgerTransaction, WorkspaceSnapshot } from '../src/types';

const tx = (id: string, over: Partial<LedgerTransaction> = {}) =>
  ({ id, type: 'transfer_in', status: 'completed', direction: 'credit', amount: 50, counterpartyName: 'Mohamed Kamara', ...over }) as LedgerTransaction;
const wallet = (balance: number, transactions: LedgerTransaction[]) =>
  ({ user: { balance }, transactions }) as unknown as WorkspaceSnapshot;

test('the open wallet says what arrived, and says nothing about money going out', () => {
  const before = wallet(100, [tx('a')]);
  assert.equal(moneyThatArrived(before, wallet(100, [tx('a')])), undefined);
  assert.equal(moneyThatArrived(before, wallet(150, [tx('b'), tx('a')])), 'You received SLE 50.00 from Mohamed Kamara');
  assert.equal(moneyThatArrived(before, wallet(300, [tx('c', { type: 'deposit', amount: 200 }), tx('a')])), 'SLE 200.00 added to your wallet');
  assert.equal(moneyThatArrived(before, wallet(60, [tx('d', { type: 'transfer_out', direction: 'debit' }), tx('a')])), undefined);
  assert.match(moneyThatArrived(before, wallet(200, [tx('b'), tx('e'), tx('a')]))!, /^2 payments arrived\. You have SLE 200\.00\.$/);
});

test('money that was on its way is announced when it arrives, not before', () => {
  const waiting = wallet(100, [tx('p', { status: 'pending' })]);
  assert.equal(moneyThatArrived(wallet(100, []), waiting), undefined);
  assert.equal(moneyThatArrived(waiting, wallet(150, [tx('p')])), 'You received SLE 50.00 from Mohamed Kamara');
});

test('a phone is listed by a name its owner recognises', () => {
  const app = 'Mozilla/5.0 (Linux; Android 13; TECNO KI5q Build/TP1A.220624.014; wv) AppleWebKit/537.36 AnbarrPayApp/1.0';
  assert.equal(detectDeviceLabel(app), 'TECNO KI5q');
  assert.equal(detectDeviceLabel('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36'), 'Android phone');
  assert.equal(detectDeviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone');
  assert.equal(detectDeviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Windows computer');
});
