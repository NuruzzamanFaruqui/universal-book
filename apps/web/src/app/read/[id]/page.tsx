'use client';
export const dynamic = 'force-dynamic';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import DOMPurify from 'dompurify';
import BookReader, { localPositionKey } from '@/components/reader/BookReader';
import { getToken } from '@/lib/auth';
import { fetchPublishedBook } from '@/lib/published-book';
import { buildReaderBook, type ReaderBook } from '@/lib/reader-book';
import { ReadingProgressApi, type ReadingPosition } from '@/lib/reading-progress';

interface Loaded {
  book: ReaderBook;
  signedIn: boolean;
  position: ReadingPosition | null;
}

function localPosition(bookId: string): ReadingPosition | null {
  try {
    const p = JSON.parse(localStorage.getItem(localPositionKey(bookId)) || 'null');
    return p && typeof p.chapterId === 'string' && p.fraction >= 0 && p.fraction <= 1 ? p : null;
  } catch {
    return null;
  }
}

export default function ReadPage() {
  const bookId = useParams().id as string;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError('');
    (async () => {
      const token = await getToken();
      const [data, position] = await Promise.all([
        fetchPublishedBook(bookId),
        // A failed lookup only costs the reader their place, not the book.
        token ? ReadingProgressApi.getPosition(bookId).catch(() => null) : localPosition(bookId),
      ]);
      const book = buildReaderBook(data, DOMPurify);
      if (!live) return;
      document.title = book.title;
      setLoaded({ book, signedIn: !!token, position });
    })().catch((e) => {
      if (live) setError(e instanceof TypeError ? 'The book could not be loaded. Check your connection.' : e.message);
    });
    return () => { live = false; };
  }, [bookId, attempt]);

  if (loaded) {
    return <BookReader key={bookId} book={loaded.book} signedIn={loaded.signedIn} initial={loaded.position} />;
  }
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-stone-300 text-stone-800 px-6 text-center">
      {error ? (
        <>
          <p role="alert">{error}</p>
          <div className="flex gap-4">
            <button className="underline" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
            <Link className="underline" href="/books">Browse books</Link>
          </div>
        </>
      ) : <p>Opening book…</p>}
    </div>
  );
}
