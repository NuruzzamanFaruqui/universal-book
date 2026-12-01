'use client';
export const dynamic = 'force-dynamic';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import BookCover from '@/components/covers/BookCover';
import { BookOpen, ShoppingBag, Clock } from 'lucide-react';
import AppNav from '@/components/AppNav';
import { getToken as getFreshToken } from '@/lib/auth';
import { API_URL } from '@/lib/config';
import { ReadingProgressApi, type LibraryProgress } from '@/lib/reading-progress';
import ReadingProgressBar from '@/components/reading/ReadingProgressBar';



export default function LibraryPage() {
  const router = useRouter();
  const [purchases, setPurchases] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [progressByBook, setProgressByBook] = useState<Record<string, LibraryProgress>>({});

  useEffect(() => {
    const token = localStorage.getItem('ub_token');
    if (!token) { router.push('/auth/login'); return; }
    fetchPurchases();
  }, []);

  const fetchPurchases = async () => {
    // Separate request, so a progress failure never hides the library itself.
    ReadingProgressApi.getLibraryProgress()
      .then((rows) => setProgressByBook(Object.fromEntries(rows.map((r) => [r.bookId, r]))))
      .catch(() => {});
    try {
      const token = await getFreshToken();
      const res = await fetch(`${API_URL}/api/marketplace/library`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) setPurchases(await res.json());
    } catch (e) {}
    finally { setLoading(false); }
  };

  if (loading) return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center">
      <div className="text-white text-xl">Loading library...</div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      <AppNav />
      <div className="max-w-5xl mx-auto px-8 py-12">
        <div className="mb-8">
          <h1 className="text-3xl font-bold mb-2 flex items-center gap-3">
            <ShoppingBag className="text-blue-400" size={32} /> My Library
          </h1>
          <p className="text-slate-400">Books you have purchased</p>
        </div>

        {purchases.length === 0 ? (
          <div className="text-center py-24 border-2 border-dashed border-slate-700 rounded-2xl">
            <BookOpen className="mx-auto text-slate-600 mb-4" size={48} />
            <h2 className="text-xl font-semibold text-slate-400 mb-2">No books yet</h2>
            <p className="text-slate-500 mb-6">Browse the marketplace and purchase books to read them here</p>
            <Link href="/books" className="px-6 py-3 bg-blue-600 hover:bg-blue-500 rounded-lg font-semibold">
              Browse Books
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {purchases.map((purchase: any) => (
              <div key={purchase.id}
                className="relative bg-slate-800 border border-slate-700 hover:border-blue-500 rounded-xl p-4 sm:p-5 transition flex gap-4">
                <BookCover
                  url={purchase.publishedBook?.book?.coverUrl}
                  title={purchase.publishedBook?.book?.title}
                  iconSize={20}
                  className="w-20 shrink-0 self-start rounded-md"
                />
                <div className="flex-1 min-w-0">
                <h3 className="font-bold text-lg mb-1 line-clamp-2">
                  {/* Stretched over the whole card; the Read link sits above it. */}
                  <Link href={`/books/${purchase.bookId}`} className="after:absolute after:inset-0 after:content-['']">
                    {purchase.publishedBook?.book?.title}
                  </Link>
                </h3>
                <p className="text-slate-400 text-sm mb-3">by {purchase.publishedBook?.book?.user?.name || 'Anonymous'}</p>
                {progressByBook[purchase.bookId] && (
                  <div className="mb-3">
                    <ReadingProgressBar
                      compact
                      readCount={progressByBook[purchase.bookId].readCount}
                      totalChapters={progressByBook[purchase.bookId].totalChapters}
                    />
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span className="flex items-center gap-1">
                    <Clock size={12} /> {new Date(purchase.createdAt).toLocaleDateString()}
                  </span>
                  <span className="text-green-400 font-semibold">Purchased — ${purchase.amount}</span>
                </div>
                <Link
                  href={`/read/${purchase.bookId}`}
                  target="_blank"
                  rel="noopener"
                  className="relative z-10 mt-3 block text-center bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold py-2 rounded-lg"
                >
                  Read
                </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
