import { expect, it, vi } from 'vitest';
import { hasUnfinishedTurn, startNativeTurn, turnPage } from '../src/codex/turns.js';

it('accepts both embedded history and metadata pages, rejecting invalid continuations and turn identities', () => {
  const turns = [
    { id: 'a', items: [] },
    { id: 'b', itemsView: 'notLoaded' },
  ];
  expect(turnPage({ data: turns, nextCursor: null }).turns).toEqual(turns);
  expect(() => turnPage({ data: [{ items: [] }] })).toThrow('Invalid conversation history');
  expect(() => turnPage({ data: turns, backwardsCursor: 42 })).toThrow(
    'Invalid history continuation',
  );
});

it('blocks archive and automatic dispatch on unrecognized native readiness', async () => {
  const driver = {
    call: vi.fn().mockResolvedValue({ data: [{ id: 'a', status: 'futureState' }] }),
  };
  await expect(hasUnfinishedTurn(driver, 't')).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
});

it('keeps the receipt uncertain when the CLI omits a turn identity', async () => {
  const driver = { call: vi.fn().mockResolvedValue({ turn: { id: '' } }) };
  await expect(
    startNativeTurn(driver, { threadId: 't', clientUserMessageId: 'u', cwd: '/work', input: [] }),
  ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', uncertain: true });
  expect(driver.call).toHaveBeenCalledTimes(1);
});
