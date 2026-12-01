import { API_URL } from './config';
import { getToken } from './auth';

/** A published book as this reader may see it. Throws when it cannot be loaded. */
export async function fetchPublishedBook(bookId: string): Promise<any> {
  const token = await getToken();
  const res = await fetch(`${API_URL}/api/marketplace/books/${bookId}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 404) throw new Error('Book not found');
  if (!res.ok) throw new Error('The book could not be loaded.');
  return res.json();
}

/** Front matter, chapters, back matter, in reading order. */
export function bookSections(data: any): any[] {
  return [...(data.frontMatter ?? []), ...(data.book?.chapters ?? []), ...(data.backMatter ?? [])];
}

/** Imported chapter titles carry their own numbering. */
export function chapterLabel(data: any, chapter: { number: number; title: string }): string {
  return data.book?.source ? chapter.title : `Chapter ${chapter.number}: ${chapter.title}`;
}

/** Where an in-book link points. Its target may be in any section. */
export function findByAnchor<T extends { content?: string | null }>(sections: T[], id: string): T | undefined {
  return id ? sections.find((s) => s.content?.includes(`id="${id}"`)) : undefined;
}
