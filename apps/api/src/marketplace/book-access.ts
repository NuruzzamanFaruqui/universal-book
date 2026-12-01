import type { PrismaService } from '../prisma.service';

/** Who can read every section of a book: its author, or anyone who has it. */
export async function hasBookAccess(
  prisma: PrismaService,
  userId: string | undefined,
  book: { id: string; userId: string },
): Promise<boolean> {
  if (!userId) return false;
  if (book.userId === userId) return true;
  const purchase = await prisma.bookPurchase.findFirst({
    where: { bookId: book.id, buyerId: userId },
    select: { id: true },
  });
  return !!purchase;
}
