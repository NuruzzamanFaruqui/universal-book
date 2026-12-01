import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';

/**
 * What the rest of the app needs to know about imported books. Kept free of the
 * importer's dependencies.
 */

/** Owns every imported book. Nobody can sign in as it. */
export const CLASSICS_EMAIL = 'classics@universal-book.invalid';

/**
 * Credits an imported book to its real author instead of the account that holds
 * it. `book` must have been loaded with `source` and `user`.
 */
export function withDisplayAuthor<T extends { user: { name: string | null }; source?: { authors: string[] } | null }>(
  book: T,
): T {
  if (!book.source) return book;
  return { ...book, user: { ...book.user, name: book.source.authors.join(', ') } };
}

/** Refuses social actions aimed at the library account: nobody can answer. */
export async function assertNotClassics(prisma: PrismaService, userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (user?.email === CLASSICS_EMAIL) {
    throw new BadRequestException('Classics is a library collection, not a person.');
  }
}
