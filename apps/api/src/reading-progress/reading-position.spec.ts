import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SavePositionDto } from './dto/reading-progress.dto';
import { ReadingProgressService } from './reading-progress.service';

function setup(opts: { chapter?: any; purchased?: boolean }) {
  const upsert = jest.fn();
  const prisma = {
    chapter: { findFirst: jest.fn().mockResolvedValue(opts.chapter ?? null) },
    book: { findUnique: jest.fn().mockResolvedValue({ id: 'b', userId: 'author' }) },
    bookPurchase: { findFirst: jest.fn().mockResolvedValue(opts.purchased ? { id: 'p' } : null) },
    readingPosition: { upsert },
  };
  const service = new ReadingProgressService(prisma as any);
  return { upsert, save: (user: string) => service.savePosition(user, 'b', 'c', 0.5) };
}
const chapter = (number: number, isPublic = true, kind = 'CHAPTER') => ({ kind, number, book: { published: { isPublic } } });

describe('reading position', () => {
  it.each([
    ['author, any section', 'author', { chapter: chapter(5) }],
    ['buyer, any section', 'reader', { chapter: chapter(5), purchased: true }],
    ['anyone, public chapter 1', 'reader', { chapter: chapter(1) }],
  ])('saves for %s', async (_name, user, opts) => {
    const { save, upsert } = setup(opts);
    await save(user);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a locked chapter', chapter(2)],
    ['an unpublished chapter 1', chapter(1, false)],
    ['front matter numbered 1', chapter(1, true, 'FRONT_MATTER')],
  ])('refuses a non-owner on %s', async (_name, c) => {
    const { save, upsert } = setup({ chapter: c });
    await expect(save('reader')).rejects.toThrow(ForbiddenException);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('refuses a section from another book', async () => {
    await expect(setup({}).save('author')).rejects.toThrow(NotFoundException);
  });

  it.each([[-0.1, false], [1.1, false], ['0.5', false], [0, true], [1, true]])('fraction %p valid: %p', (fraction, ok) => {
    const dto = plainToInstance(SavePositionDto, { chapterId: '3f0c2a3e-52b1-4d0e-9c38-0b3a2f1d9e11', fraction });
    expect(validateSync(dto).length === 0).toBe(ok);
  });
});
