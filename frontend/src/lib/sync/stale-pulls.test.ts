import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetWrites,
  noteAck,
  noteCleared,
  noteFailed,
  noteSent,
  noteWrite,
  stalePull,
} from './stale-pulls';

const row = (name: string) => ({ id: 'x', name });
const write = (name: string | null, base: number) =>
  noteWrite('binder', 'x', name === null ? null : row(name), base);
const send = (name: string | null) =>
  name === null
    ? noteSent([], [{ kind: 'binder', id: 'x' }])
    : noteSent([{ kind: 'binder', id: 'x', data: row(name) }], []);
const pulled = (rev: number, name: string | null) =>
  stalePull('binder', 'x', rev, name === null ? null : row(name));

beforeEach(forgetWrites);

describe('stalePull', () => {
  it('writes a row this tab knows nothing about', () => {
    expect(pulled(1, 'theirs')).toBeNull();
  });

  it('drops the row an edit was made on, and keeps a newer one', () => {
    write('mine', 5);
    expect(pulled(5, 'was')).toBe('old');
    expect(pulled(6, 'theirs')).toBeNull();
  });

  it('drops what is under the answered rev, and keeps that rev itself', () => {
    write('mine', 5);
    send('mine');
    noteAck('binder', 'x', 9);
    expect(pulled(8, 'theirs')).toBe('old');
    expect(pulled(9, 'mine')).toBeNull();
  });

  it('counts an answered delete against what is made after it', () => {
    write(null, 5);
    send(null);
    noteAck('binder', 'x', 9);
    // The Undo's row has no base: the tombstone it was made after is gone here.
    write('back', 0);
    expect(pulled(9, null)).toBe('old');
  });

  it('holds back an earlier write of its own while a later one is unanswered', () => {
    write('one', 5);
    send('one');
    write('two', 5);
    expect(pulled(7, 'one')).toBe('echo');
    expect(pulled(7, 'theirs')).toBeNull();
    noteAck('binder', 'x', 7);
    expect(pulled(7, 'one')).toBe('echo');
    send('two');
    noteAck('binder', 'x', 8);
    expect(pulled(7, 'one')).toBe('old');
    expect(pulled(8, 'two')).toBeNull();
  });

  it('writes it once the later edit fails', () => {
    write('one', 5);
    send('one');
    write('two', 5);
    noteAck('binder', 'x', 7);
    send('two');
    noteFailed('binder', 'x', 'upsert');
    expect(pulled(7, 'one')).toBeNull();
    expect(pulled(5, 'was')).toBe('old');
  });

  it('forgets a row whose delete failed, since it is put back', () => {
    write(null, 5);
    send(null);
    noteFailed('binder', 'x', 'delete');
    expect(pulled(5, 'was')).toBeNull();
  });

  it('drops a cleared kind up to the clear, and nothing written after it', () => {
    noteCleared(['card'], 20);
    expect(stalePull('card', 'c', 20, row('was'))).toBe('old');
    expect(stalePull('card', 'c', 20, null)).toBeNull();
    expect(stalePull('card', 'c', 21, row('new'))).toBeNull();
    expect(stalePull('deck', 'd', 3, row('other'))).toBeNull();
  });
});
