import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { EmailService } from '../email/email.service';
import { CLASSICS_EMAIL, assertNotClassics, withDisplayAuthor } from '../gutenberg/classics';

const FOLLOW_NOTIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
const SOURCE = { select: { authors: true, notice: true } };

const credited = <T extends { book: Parameters<typeof withDisplayAuthor>[0] }>(published: T): T => ({
  ...published,
  book: withDisplayAuthor(published.book),
});

@Injectable()
export class MarketplaceService {
  private readonly logger = new Logger(MarketplaceService.name);

  constructor(
    private prisma: PrismaService,
    private email: EmailService,
  ) {}

  async getPublishedBooks(genre?: string, search?: string, page = 1, limit = 12) {
    const skip = (page - 1) * limit;
    const where: any = { isPublic: true };
    if (genre) {
      where.book = { genre: { contains: genre, mode: 'insensitive' } };
    }
    if (search) {
      // Prisma cannot substring-match inside an array, so imported authors are
      // looked up first.
      const byAuthor = await this.prisma.$queryRaw<{ bookId: string }[]>`
        SELECT "bookId" FROM "BookSource" WHERE array_to_string(authors, ' ') ILIKE ${`%${search}%`}`;
      where.book = {
        ...where.book,
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { synopsis: { contains: search, mode: 'insensitive' } },
          { id: { in: byAuthor.map((row) => row.bookId) } },
        ],
      };
    }
    const [books, total] = await Promise.all([
      this.prisma.publishedBook.findMany({
        where,
        include: {
          book: {
            include: {
              user: { select: { id: true, name: true, avatarUrl: true, profilePhoto: true } },
              chapters: { select: { id: true } },
              source: SOURCE,
            },
          },
          reviews: { select: { rating: true } },
        },
        orderBy: { publishedAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.publishedBook.count({ where }),
    ]);
    return { books: books.map(credited), total, page, limit };
  }

  async getFeaturedBooks() {
    const books = await this.prisma.publishedBook.findMany({
      where: { isPublic: true, isFeatured: true },
      include: {
        book: {
          include: {
            user: { select: { id: true, name: true, avatarUrl: true, profilePhoto: true } },
            chapters: { select: { id: true } },
            source: SOURCE,
          },
        },
        reviews: { select: { rating: true } },
      },
      take: 6,
    });
    return books.map(credited);
  }

  async getNewReleases() {
    // Imported classics are left out, so they never bury new student books.
    return this.prisma.publishedBook.findMany({
      where: { isPublic: true, book: { source: null } },
      include: {
        book: {
          include: {
            user: { select: { id: true, name: true, avatarUrl: true, profilePhoto: true } },
            chapters: { select: { id: true } },
          },
        },
        reviews: { select: { rating: true } },
      },
      orderBy: { publishedAt: 'desc' },
      take: 8,
    });
  }

async getPublishedBookById(bookId: string, userId?: string) {
    const published = await this.prisma.publishedBook.findUnique({
      where: { bookId },
      include: {
        book: {
          include: {
            user: { select: { id: true, name: true, avatarUrl: true, profilePhoto: true, bio: true } },
            chapters: {
              // Front and back matter are part of the book but are not chapters:
              // including them would make the title page the free preview.
              where: { kind: 'CHAPTER' },
              select: { id: true, number: true, title: true, summary: true, content: true },
              orderBy: { number: 'asc' },
            },
            follows: true,
            source: SOURCE,
          },
        },
        reviews: {
          include: {
            reviewer: { select: { id: true, name: true, avatarUrl: true, profilePhoto: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });

    // Unpublishing only sets isPublic=false, so hide those from everyone but the author.
    if (!published) return null;
    if (!published.isPublic && published.book.userId !== userId) return null;

    // Check if user has purchased or is the author
    let hasAccess = false;
    if (userId) {
      const isAuthor = published.book.userId === userId;
      const purchase = await this.prisma.bookPurchase.findFirst({
        where: { bookId, buyerId: userId },
      });
      hasAccess = isAuthor || !!purchase;
    }

    // Only return content for chapter 1 (free preview) unless user has access
    const chapters = published.book.chapters.map((ch: any) => ({
      ...ch,
      content: ch.number === 1 || hasAccess ? ch.content : null,
    }));

    // Imported books also carry prefaces and appendices worth reading. They stay
    // out of `chapters` so that chapter 1 remains the free preview.
    const matter = published.book.source
      ? await this.prisma.chapter.findMany({
          where: { bookId, kind: { not: 'CHAPTER' } },
          select: { id: true, kind: true, number: true, title: true, content: true },
          orderBy: { number: 'asc' },
        })
      : [];
    const matterOf = (kind: string) =>
      matter.filter((m) => m.kind === kind).map((m) => ({ ...m, content: hasAccess ? m.content : null }));

    return {
      ...published,
      book: withDisplayAuthor({ ...published.book, chapters }),
      frontMatter: matterOf('FRONT_MATTER'),
      backMatter: matterOf('BACK_MATTER'),
      hasAccess,
    };
  }

  async publishBook(bookId: string, userId: string, price: number) {
    const book = await this.prisma.book.findFirst({ where: { id: bookId, userId } });
    if (!book) throw new NotFoundException('Book not found');
    const existing = await this.prisma.publishedBook.findUnique({ where: { bookId } });
    if (existing) {
      return this.prisma.publishedBook.update({ where: { bookId }, data: { price, isPublic: true } });
    }
    const published = await this.prisma.publishedBook.create({ data: { bookId, price, isPublic: true } });
    await this.prisma.activityFeed.create({
      data: { userId, type: 'BOOK_PUBLISHED', message: `published "${book.title}"`, bookId },
    });
    return published;
  }

  async unpublishBook(bookId: string, userId: string) {
    const book = await this.prisma.book.findFirst({ where: { id: bookId, userId } });
    if (!book) throw new NotFoundException('Book not found');
    return this.prisma.publishedBook.update({ where: { bookId }, data: { isPublic: false } });
  }

  async addReview(bookId: string, reviewerId: string, rating: number, comment: string) {
    const existing = await this.prisma.bookReview.findFirst({ where: { bookId, reviewerId } });
    if (existing) {
      return this.prisma.bookReview.update({ where: { id: existing.id }, data: { rating, comment } });
    }
    return this.prisma.bookReview.create({ data: { bookId, reviewerId, rating, comment } });
  }

  async followBook(userId: string, bookId: string) {
    const existing = await this.prisma.bookFollow.findUnique({
      where: { userId_bookId: { userId, bookId } },
    });
    if (existing) {
      await this.prisma.bookFollow.delete({ where: { userId_bookId: { userId, bookId } } });
      return { following: false };
    }
    await this.prisma.bookFollow.create({ data: { userId, bookId } });
    return { following: true };
  }

  async followWriter(followerId: string, writerId: string) {
    await assertNotClassics(this.prisma, writerId);
    const existing = await this.prisma.writerFollow.findUnique({
      where: { followerId_writerId: { followerId, writerId } },
    });
    if (existing) {
      await this.prisma.writerFollow.delete({ where: { followerId_writerId: { followerId, writerId } } });
      const followerCount = await this.prisma.writerFollow.count({ where: { writerId } });
      return { following: false, followerCount };
    }
    await this.prisma.writerFollow.create({ data: { followerId, writerId } });
    await this.notifyNewFollower(followerId, writerId);
    const followerCount = await this.prisma.writerFollow.count({ where: { writerId } });
    return { following: true, followerCount };
  }

  /**
   * In-app notification plus email, at most once per follower per day — the
   * endpoint toggles, so follow/unfollow/follow would otherwise mail every time.
   * Never throws: the follow is already saved.
   */
  private async notifyNewFollower(followerId: string, writerId: string) {
    if (followerId === writerId) return;
    try {
      const recent = await this.prisma.notification.findFirst({
        where: {
          userId: writerId,
          type: 'NEW_FOLLOWER',
          linkId: followerId,
          createdAt: { gte: new Date(Date.now() - FOLLOW_NOTIFY_WINDOW_MS) },
        },
        select: { id: true },
      });
      if (recent) return;

      const [writer, follower] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: writerId }, select: { name: true, email: true } }),
        this.prisma.user.findUnique({ where: { id: followerId }, select: { name: true } }),
      ]);

      await this.prisma.notification.create({
        data: {
          userId: writerId,
          type: 'NEW_FOLLOWER',
          message: `${follower?.name || 'Someone'} started following you`,
          linkId: followerId,
        },
      });
      if (!writer) return;

      await this.email.sendNewFollower({
        to: writer.email,
        recipientName: writer.name,
        followerName: follower?.name ?? null,
        followerId,
      });
    } catch (err: any) {
      this.logger.error(`Could not notify ${writerId} of follower ${followerId}: ${err?.message ?? err}`);
    }
  }

  async getActivityFeed(limit = 20) {
    return this.prisma.activityFeed.findMany({
      include: { user: { select: { id: true, name: true, avatarUrl: true, profilePhoto: true } } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  async getWriterProfile(writerId: string) {
    return this.prisma.user.findUnique({
      where: { id: writerId },
      select: {
        id: true, name: true, avatarUrl: true, profilePhoto: true, bio: true, createdAt: true,
        books: {
          where: { published: { isPublic: true } },
          include: { published: true, chapters: { select: { id: true } } },
        },
        followers: true,
        following: true,
      },
    });
  }

  async getTopWriters() {
    return this.prisma.user.findMany({
      where: { email: { not: CLASSICS_EMAIL }, books: { some: { published: { isPublic: true } } } },
      select: {
        id: true, name: true, avatarUrl: true, profilePhoto: true, bio: true,
        books: { where: { published: { isPublic: true } }, select: { id: true } },
        followers: true,
      },
      take: 6,
    });
  }

  async getUserLibrary(userId: string) {
    const purchases = await this.prisma.bookPurchase.findMany({
      where: { buyerId: userId },
      include: {
        publishedBook: {
          include: {
            book: {
              include: {
                user: { select: { id: true, name: true } },
                chapters: { select: { id: true, number: true, title: true, content: true } },
                source: SOURCE,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return purchases.map((p) => ({ ...p, publishedBook: credited(p.publishedBook) }));
  }
}
